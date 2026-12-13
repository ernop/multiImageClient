using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using MultiImageClient;
using Xunit;

namespace MultiImageClient.Tests;

public sealed class PromptExchangeAsyncTests
{
    private sealed class FlagLease : IDisposable
    {
        public int DisposeCount { get; private set; }
        public void Dispose() => DisposeCount++;
    }

    [Fact]
    public async Task RunnerExecutesDetachedWorkAndReleasesResourcesOnCompletion()
    {
        var runner = new UiPromptExchangeRunner();
        var lease = new FlagLease();
        var finallyCount = 0;
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        runner.Start(
            "ex-run-1",
            "login:alice",
            async ct =>
            {
                started.TrySetResult();
                await release.Task.WaitAsync(ct);
            },
            lease: lease,
            onFinally: () => Interlocked.Increment(ref finallyCount));

        await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(1, runner.RunningCount);
        Assert.True(runner.IsRunning("ex-run-1"));

        release.TrySetResult();
        await runner.WaitForDrainAsync(TimeSpan.FromSeconds(5));

        Assert.Equal(0, runner.RunningCount);
        Assert.False(runner.IsRunning("ex-run-1"));
        Assert.Equal(1, lease.DisposeCount);
        Assert.Equal(1, finallyCount);
    }

    [Fact]
    public async Task RunnerTryCancelEnforcesOwnerIdentityAndCancelsWorkToken()
    {
        var runner = new UiPromptExchangeRunner();
        var lease = new FlagLease();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cancelled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        runner.Start(
            "ex-cancel-1",
            "login:alice",
            async ct =>
            {
                started.TrySetResult();
                try
                {
                    await Task.Delay(Timeout.Infinite, ct);
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested)
                {
                    cancelled.TrySetResult();
                }
            },
            lease: lease);

        await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.False(runner.TryCancel("ex-cancel-1", "login:bob"));
        Assert.True(runner.IsRunning("ex-cancel-1"));

        Assert.True(runner.TryCancel("ex-cancel-1", "login:alice"));
        await cancelled.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await runner.WaitForDrainAsync(TimeSpan.FromSeconds(5));

        Assert.Equal(0, runner.RunningCount);
        Assert.Equal(1, lease.DisposeCount);
    }

    [Fact]
    public async Task RunnerWaitForDrainCancelsStragglersAfterGracePeriod()
    {
        var runner = new UiPromptExchangeRunner();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var observedCancel = false;

        runner.Start(
            "ex-drain-1",
            "login:alice",
            async ct =>
            {
                started.TrySetResult();
                try
                {
                    await Task.Delay(Timeout.Infinite, ct);
                }
                catch (OperationCanceledException)
                {
                    observedCancel = true;
                }
            });

        await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await runner.WaitForDrainAsync(TimeSpan.FromMilliseconds(50));

        Assert.True(observedCancel);
        Assert.Equal(0, runner.RunningCount);
    }

    [Fact]
    public void CommunityStoreFailAbandonedPendingExchangesClosesOnlyPendingRows()
    {
        var dir = Path.Combine(Path.GetTempPath(), "mic-pending-exchanges", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            var settings = new Settings { ImageDownloadBaseFolder = dir };
            var store = new UiCommunityStore(settings);

            var pending = store.StartClaudePromptExchange(
                "login:alice", "Alice", "gpt-6.3-astra", "split", "source 1", "sys", "wire", 1000, PromptSplit.Purpose);
            var succeeded = store.StartClaudePromptExchange(
                "login:alice", "Alice", "gpt-6.3-astra", "split", "source 2", "sys", "wire", 1001, PromptSplit.Purpose);
            store.CompleteClaudePromptExchange(succeeded.Id, "raw", "{\"imageCount\":1,\"reason\":\"one\",\"images\":[]}", "", 1050);
            var alreadyFailed = store.StartClaudePromptExchange(
                "login:alice", "Alice", "gpt-6.3-astra", "rewrite", "source 3", "sys", "wire", 1002);
            store.CompleteClaudePromptExchange(alreadyFailed.Id, "", "", "provider error", 1060);

            var closed = store.FailAbandonedPendingExchanges(2000, "The server restarted before the text model finished.");

            Assert.Equal(1, closed);
            var pendingAfter = store.GetClaudePromptExchangeById(pending.Id)!;
            Assert.Equal("failed", pendingAfter.Status);
            Assert.Equal("The server restarted before the text model finished.", pendingAfter.Error);
            Assert.Equal(2000, pendingAfter.CompletedAtUnixMs);

            var succeededAfter = store.GetClaudePromptExchangeById(succeeded.Id)!;
            Assert.Equal("succeeded", succeededAfter.Status);

            var failedAfter = store.GetClaudePromptExchangeById(alreadyFailed.Id)!;
            Assert.Equal("failed", failedAfter.Status);
            Assert.Equal("provider error", failedAfter.Error);
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void DirectedPromptRewriteTryBeginSlotReleasesIdempotently()
    {
        var leases = new List<IDisposable>();
        try
        {
            for (var i = 0; i < 8; i++)
            {
                var lease = DirectedPromptRewrite.TryBeginSlot(out var problem);
                Assert.NotNull(lease);
                Assert.Equal("", problem);
                leases.Add(lease!);
            }

            var overflow = DirectedPromptRewrite.TryBeginSlot(out var busy);
            Assert.Null(overflow);
            Assert.Contains("already running", busy);

            // Double-disposing one lease must release exactly one slot.
            leases[0].Dispose();
            leases[0].Dispose();

            var recovered = DirectedPromptRewrite.TryBeginSlot(out _);
            Assert.NotNull(recovered);
            leases[0] = recovered!;

            var stillFull = DirectedPromptRewrite.TryBeginSlot(out _);
            Assert.Null(stillFull);
        }
        finally
        {
            foreach (var lease in leases) lease.Dispose();
        }
    }

    [Fact]
    public void PromptSplitActionHintForStoredFailureSkipsDeclinesAndCancellations()
    {
        Assert.Null(PromptSplit.ActionHintForStoredFailure(
            "GPT-6.3 Astra declined to split this prompt, so nothing was sent. Its reason: quota mentioned in prompt.",
            "openai"));
        Assert.Null(PromptSplit.ActionHintForStoredFailure(
            "The split was cancelled before GPT-6.3 Astra replied.",
            "openai"));

        var hint = PromptSplit.ActionHintForStoredFailure(
            "GPT-6.3 Astra request failed: HTTP 429 You exceeded your current quota",
            "openai");
        Assert.NotNull(hint);
        Assert.Contains("openai", hint!.Url, StringComparison.OrdinalIgnoreCase);
    }
}
