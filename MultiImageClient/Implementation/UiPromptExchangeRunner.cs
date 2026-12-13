#nullable enable
using System;
using System.Collections.Concurrent;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace MultiImageClient
{
    // Runs accepted prompt-tool exchanges (split, rewrite/advice, condense) in
    // background tasks detached from the originating HTTP connection.
    // Disk (ui_claude_prompt_exchanges) stays the source of truth; RAM holds
    // only cancellation and drain handles for active runs.
    public sealed class UiPromptExchangeRunner
    {
        private sealed class ActiveExchange
        {
            private readonly object _cancelSync = new();
            private bool _disposed;

            public required string IdentityKey { get; init; }
            public required CancellationTokenSource Cts { get; init; }
            public required Task Completion { get; init; }

            public bool TryCancel()
            {
                lock (_cancelSync)
                {
                    if (_disposed || Cts.IsCancellationRequested)
                    {
                        return false;
                    }
                    Cts.Cancel();
                    return true;
                }
            }

            public void DisposeCts()
            {
                lock (_cancelSync)
                {
                    if (_disposed)
                    {
                        return;
                    }
                    _disposed = true;
                    Cts.Dispose();
                }
            }
        }

        private readonly ConcurrentDictionary<string, ActiveExchange> _active = new(StringComparer.Ordinal);

        public int RunningCount => _active.Count;

        public bool IsRunning(string exchangeId)
            => !string.IsNullOrWhiteSpace(exchangeId) && _active.ContainsKey(exchangeId);

        public void Start(
            string exchangeId,
            string identityKey,
            Func<CancellationToken, Task> work,
            IDisposable? lease = null,
            Action? onFinally = null)
        {
            if (string.IsNullOrWhiteSpace(exchangeId))
            {
                throw new ArgumentException("Exchange id is required.", nameof(exchangeId));
            }
            if (work == null)
            {
                throw new ArgumentNullException(nameof(work));
            }

            var cts = new CancellationTokenSource();
            var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var entry = new ActiveExchange
            {
                IdentityKey = identityKey ?? "",
                Cts = cts,
                Completion = done.Task,
            };

            if (!_active.TryAdd(exchangeId, entry))
            {
                cts.Dispose();
                lease?.Dispose();
                onFinally?.Invoke();
                throw new InvalidOperationException($"Prompt exchange '{exchangeId}' is already running.");
            }

            _ = Task.Run(async () =>
            {
                try
                {
                    await work(cts.Token);
                }
                catch (Exception ex)
                {
                    Logger.Log($"UI prompt exchange {exchangeId} background task failed unexpectedly: {ex.Message}");
                }
                finally
                {
                    try
                    {
                        lease?.Dispose();
                    }
                    catch (Exception ex)
                    {
                        Logger.Log($"UI prompt exchange {exchangeId} lease release failed: {ex.Message}");
                    }
                    try
                    {
                        onFinally?.Invoke();
                    }
                    catch (Exception ex)
                    {
                        Logger.Log($"UI prompt exchange {exchangeId} cleanup failed: {ex.Message}");
                    }
                    _active.TryRemove(exchangeId, out _);
                    entry.DisposeCts();
                    done.TrySetResult();
                }
            });
        }

        public bool TryCancel(string exchangeId, string? requiredIdentityKey = null)
        {
            if (string.IsNullOrWhiteSpace(exchangeId))
            {
                return false;
            }
            if (!_active.TryGetValue(exchangeId, out var entry))
            {
                return false;
            }
            if (requiredIdentityKey != null
                && !string.Equals(entry.IdentityKey, requiredIdentityKey, StringComparison.Ordinal))
            {
                return false;
            }
            return entry.TryCancel();
        }

        public async Task WaitForDrainAsync(TimeSpan gracePeriod)
        {
            var snapshot = _active.Values.ToArray();
            if (snapshot.Length == 0)
            {
                return;
            }
            Logger.Log(
                $"UI shutdown: waiting up to {(int)Math.Ceiling(gracePeriod.TotalSeconds)} seconds for "
                + $"{snapshot.Length} active prompt exchange(s).");
            var all = Task.WhenAll(snapshot.Select(entry => entry.Completion));
            if (await Task.WhenAny(all, Task.Delay(gracePeriod)) == all)
            {
                return;
            }
            Logger.Log("UI shutdown: cancelling remaining prompt exchange(s) after grace period.");
            foreach (var entry in snapshot)
            {
                entry.TryCancel();
            }
            await Task.WhenAny(all, Task.Delay(TimeSpan.FromSeconds(2)));
        }
    }
}
