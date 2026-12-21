#nullable enable
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging;


namespace MultiImageClient
{
    public partial class UiWorkflow
    {
        private static void MapPromptToolRoutes(
            WebApplication app,
            Settings settings,
            UiAuth? auth,
            UiJobRegistry jobs,
            UiJobRunner runner,
            ConcurrentDictionary<string, Task> activeJobs,
            UiVisibilityStore visibility,
            UiCommunityStore community,
            UiPromptArchive promptArchive,
            UiPromptExchangeRunner promptExchangeRunner)
        {
            var visualRewriteSessions = new ConcurrentDictionary<string, RewriteVisualSessionState>(StringComparer.Ordinal);
            var visualJsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
            static IResult RejectPromptTool(
                string route,
                int statusCode,
                string code,
                string actor,
                string model,
                string errorMessage)
            {
                Logger.Log(FormatPromptToolRejectionLog(route, statusCode, code, actor, model, errorMessage));
                return Results.Json(new { error = errorMessage, code }, statusCode: statusCode);
            }

            static async Task<(IFormCollection? Form, IResult? Error)> TryReadPromptFormAsync(
                HttpRequest request,
                string route,
                string actor)
            {
                try
                {
                    return (await request.ReadFormAsync(), null);
                }
                catch (Exception ex) when (ex is InvalidDataException or BadHttpRequestException or IOException)
                {
                    return (null, RejectPromptTool(
                        route,
                        400,
                        "malformed_form",
                        actor,
                        "",
                        "The request form could not be read. Try again or reload the page."));
                }
            }

            static (string Text, string Url) ComputeExchangeActionHint(UiClaudePromptExchangeRecord exchange)
            {
                if (exchange.Status != "failed" || string.IsNullOrWhiteSpace(exchange.Error))
                {
                    return ("", "");
                }
                var def = ManagerCatalog.FindByModel(exchange.Model);
                if (def == null)
                {
                    return ("", "");
                }
                ProviderActionHints.Hint? hint = exchange.Purpose == PromptSplit.Purpose
                    ? PromptSplit.ActionHintForStoredFailure(exchange.Error, def.Provider)
                    : DirectedPromptRewrite.IsCancelledError(exchange.Error)
                        ? null
                        : ProviderActionHints.ForProvider(def.Provider, exchange.Error);
                return (hint?.Text ?? "", hint?.Url ?? "");
            }

            app.MapPost("/api/prompt/advice", async (HttpRequest request) =>
            {
                var authUser = request.HttpContext.Items["micUser"] as string ?? "";
                var (form, formError) = await TryReadPromptFormAsync(request, "/api/prompt/advice", authUser);
                if (formError != null) return formError;
                var requestedModel = form!["model"].ToString().Trim();
                var restore = requestedModel == "restore";
                var rawInstruction = form["instruction"].ToString().Trim();
                var directed = !restore && rawInstruction.Length == 0;
                ManagerDefinition? definition = null;
                if (!restore)
                {
                    if (directed && requestedModel.Length == 0)
                    {
                        return RejectPromptTool(
                            "/api/prompt/advice", 400, "invalid_instruction", authUser, requestedModel,
                            "Prompt edit instruction must not be empty");
                    }
                    var modelInput = requestedModel.Length > 0 ? requestedModel : DirectedPromptRewrite.AdviceModel;
                    definition = DirectedPromptRewrite.ResolveModel(modelInput);
                    if (definition == null)
                    {
                        return RejectPromptTool(
                            "/api/prompt/advice", 400, "unknown_model", authUser, modelInput,
                            $"Unknown prompt rewrite model '{modelInput}'.");
                    }
                    var problem = ManagerCatalog.DescribeAvailabilityProblem(definition, settings);
                    if (problem != null)
                    {
                        return RejectPromptTool(
                            "/api/prompt/advice", 400, "model_unavailable", authUser, definition.Model, problem);
                    }
                }
                var model = restore ? "restore" : definition!.Model;
                var prompt = form["prompt"].ToString();
                var instruction = directed ? DirectedPromptRewrite.Instruction
                    : restore ? "Restore a saved prompt version." : rawInstruction;
                if (!restore && string.IsNullOrWhiteSpace(prompt))
                {
                    return RejectPromptTool(
                        "/api/prompt/advice", 400, "empty_prompt", authUser, model, "prompt is empty");
                }
                if (prompt.Length > 100_000)
                {
                    return RejectPromptTool(
                        "/api/prompt/advice", 400, "prompt_too_long", authUser, model,
                        "prompt must be 100,000 characters or fewer");
                }
                if (instruction.Length == 0)
                {
                    return RejectPromptTool(
                        "/api/prompt/advice", 400, "invalid_instruction", authUser, model,
                        "Prompt edit instruction must not be empty");
                }
                if (!TryResolveCreatorName(
                    form["user"].ToString(),
                    authUser,
                    community,
                    out var actorDisplay,
                    out var identityError))
                {
                    return RejectPromptTool(
                        "/api/prompt/advice", 400, "invalid_user", authUser, model, identityError);
                }
                var identityKey = PromptExchangeIdentityKey(authUser, actorDisplay);
                if (restore)
                {
                    var sourceId = form["exchangeId"].ToString();
                    var side = form["side"].ToString();
                    if (sourceId.Length == 0 || (side != "original" && side != "result"))
                    {
                        return RejectPromptTool(
                            "/api/prompt/advice", 400, "invalid_restore", actorDisplay, model,
                            "Select an exact saved prompt version.");
                    }
                    var source = community.ReadClaudePromptExchanges(identityKey, 1, exchangeId: sourceId).SingleOrDefault();
                    if (source == null || (side == "result" && source.Status != "succeeded"))
                    {
                        return RejectPromptTool(
                            "/api/prompt/advice", 400, "restore_unavailable", actorDisplay, model,
                            "This saved prompt version is unavailable.");
                    }
                    if (side == "result" && source.Purpose == PromptSplit.Purpose)
                    {
                        return RejectPromptTool(
                            "/api/prompt/advice", 400, "restore_split_result", actorDisplay, model,
                            "A split holds one prompt per image. Restore its source prompt, or use set active on a part's job card.");
                    }
                    var restoredPrompt = side == "original" ? source.OriginalPrompt : source.ResultPrompt;
                    var restoreInstruction = $"Restore {sourceId} / {side}.";
                    var restoreExchange = community.StartClaudePromptExchange(
                        identityKey,
                        actorDisplay,
                        model,
                        restoreInstruction,
                        prompt,
                        "",
                        "",
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    community.CompleteClaudePromptExchange(
                        restoreExchange.Id,
                        "",
                        restoredPrompt,
                        "",
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    Logger.Log($"UI prompt edit {restoreExchange.Id} completed for '{actorDisplay}' ({model}).");
                    return Results.Json(new
                    {
                        status = "succeeded",
                        replacement = restoredPrompt,
                        model,
                        modelLabel = "",
                        originalPrompt = prompt,
                        exchangeId = restoreExchange.Id,
                    });
                }

                var slotLease = DirectedPromptRewrite.TryBeginSlot(out var busy);
                if (slotLease == null)
                {
                    return RejectPromptTool("/api/prompt/advice", 409, "busy", actorDisplay, model, busy);
                }
                UiClaudePromptExchangeRecord exchange;
                try
                {
                    var wirePrompt = ClaudeService.BuildPromptAdviceWirePrompt(instruction, prompt);
                    exchange = community.StartClaudePromptExchange(
                        identityKey,
                        actorDisplay,
                        model,
                        instruction,
                        prompt,
                        ClaudeService.PromptAdviceSystemPrompt,
                        wirePrompt,
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    var def = definition!;
                    Logger.Log($"UI prompt edit {exchange.Id} accepted for '{actorDisplay}' ({model}).");
                    promptExchangeRunner.Start(
                        exchange.Id,
                        identityKey,
                        async ct =>
                        {
                            string rawResponse;
                            string replacement;
                            string failure;
                            try
                            {
                                var result = await DirectedPromptRewrite.RewriteAsync(
                                    model, instruction, prompt, settings, ct, slotAlreadyHeld: true);
                                rawResponse = result.RawResponse;
                                replacement = result.ResultPrompt;
                                failure = result.Error;
                            }
                            catch (Exception ex)
                            {
                                rawResponse = "";
                                replacement = "";
                                failure = ct.IsCancellationRequested
                                    ? $"The rewrite was cancelled before {def.Label} replied."
                                    : ex.Message;
                            }
                            community.CompleteClaudePromptExchange(
                                exchange.Id,
                                rawResponse,
                                replacement,
                                failure,
                                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                            if (failure.Length > 0)
                            {
                                var actionHint = DirectedPromptRewrite.IsCancelledError(failure)
                                    ? null
                                    : ProviderActionHints.ForProvider(def.Provider, failure);
                                Logger.Log($"UI prompt edit {exchange.Id} failed for '{actorDisplay}': {failure}"
                                    + (actionHint != null
                                        ? $"\nUI prompt edit next step: {actionHint.Text} -> {actionHint.Url}"
                                        : ""));
                            }
                            else
                            {
                                Logger.Log($"UI prompt edit {exchange.Id} completed for '{actorDisplay}' ({model}).");
                            }
                        },
                        lease: slotLease);
                }
                catch
                {
                    slotLease.Dispose();
                    throw;
                }
                return Results.Json(
                    new
                    {
                        exchangeId = exchange.Id,
                        status = "pending",
                        modelKey = definition!.Key,
                        model,
                        modelLabel = definition.Label,
                        originalPrompt = prompt,
                        createdAtUnixMs = exchange.RequestedAtUnixMs,
                    },
                    statusCode: 202);
            });

            // Condenses the prompt for the named targets only. The reply never
            // edits the composer prompt; a job sends the condensed prompt to
            // exactly those targets. See docs/prompt-length-limits.md.
            // One request per identity, prompt, and limit runs at a time, so
            // several tabs cannot send the same text to the provider twice.
            var condenseInFlight = new ConcurrentDictionary<string, byte>(StringComparer.Ordinal);
            app.MapPost("/api/prompt/condense", async (HttpRequest request) =>
            {
                var authUser = request.HttpContext.Items["micUser"] as string ?? "";
                var (form, formError) = await TryReadPromptFormAsync(request, "/api/prompt/condense", authUser);
                if (formError != null) return formError;
                var requestedModel = form!["model"].ToString().Trim();
                var modelInput = requestedModel.Length > 0 ? requestedModel : DirectedPromptRewrite.CondenseModel;
                var definition = DirectedPromptRewrite.ResolveModel(modelInput);
                if (definition == null)
                {
                    return RejectPromptTool(
                        "/api/prompt/condense", 400, "unknown_model", authUser, modelInput,
                        $"Unknown prompt condense model '{modelInput}'.");
                }
                var problem = ManagerCatalog.DescribeAvailabilityProblem(definition, settings);
                if (problem != null)
                {
                    return RejectPromptTool(
                        "/api/prompt/condense", 400, "model_unavailable", authUser, definition.Model, problem);
                }
                var model = definition.Model;
                var modelLabel = definition.Label;
                var prompt = UiJobRunner.PromptFromFormField(form["prompt"].ToString());
                if (prompt.Length == 0)
                {
                    return RejectPromptTool(
                        "/api/prompt/condense", 400, "empty_prompt", authUser, model, "prompt is empty");
                }
                if (prompt.Length > 100_000)
                {
                    return RejectPromptTool(
                        "/api/prompt/condense", 400, "prompt_too_long", authUser, model,
                        "prompt must be 100,000 characters or fewer");
                }
                if (!TryResolveCreatorName(
                    form["user"].ToString(),
                    authUser,
                    community,
                    out var actorDisplay,
                    out var identityError))
                {
                    return RejectPromptTool(
                        "/api/prompt/condense", 400, "invalid_user", authUser, model, identityError);
                }
                var identityKey = PromptExchangeIdentityKey(authUser, actorDisplay);
                UiPromptCondensePlan plan;
                try
                {
                    if (!form.ContainsKey("generatorExtraTexts"))
                    {
                        throw new InvalidDataException("A condense request must include generatorExtraTexts.");
                    }
                    var keys = form["generators"].ToString()
                        .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                    plan = UiJobRunner.PlanPromptCondense(
                        keys,
                        prompt,
                        ParseGeneratorExtraTexts(form, keys),
                        imageAttached: form["imageAttached"].ToString() == "true");
                }
                catch (InvalidDataException ex)
                {
                    return RejectPromptTool(
                        "/api/prompt/condense", 400, "invalid_condense_plan", actorDisplay, model, ex.Message);
                }
                var instruction = DirectedPromptRewrite.CondenseInstruction(plan.Budget, plan.SourceCharacters);
                if (form["fresh"].ToString() != "true")
                {
                    var stored = community.FindSucceededClaudePromptExchange(
                        identityKey,
                        DirectedPromptRewrite.CondensePurpose,
                        model,
                        instruction,
                        prompt);
                    if (stored != null)
                    {
                        return Results.Json(new
                        {
                            status = "succeeded",
                            exchangeId = stored.Id,
                            modelKey = definition.Key,
                            model,
                            modelLabel,
                            condensedPrompt = stored.ResultPrompt,
                            budget = plan.Budget,
                            generators = plan.Keys,
                            reused = true,
                        });
                    }
                }
                var flightKey = $"{identityKey}\n{model}\n{instruction}\n{prompt}";
                if (!condenseInFlight.TryAdd(flightKey, 0))
                {
                    return RejectPromptTool(
                        "/api/prompt/condense", 409, "busy", actorDisplay, model,
                        "This prompt is already being condensed for this limit, possibly in another tab. "
                        + "Press condense again after it finishes.");
                }
                var slotLease = DirectedPromptRewrite.TryBeginSlot(out var slotBusy);
                if (slotLease == null)
                {
                    condenseInFlight.TryRemove(flightKey, out _);
                    return RejectPromptTool("/api/prompt/condense", 409, "busy", actorDisplay, model, slotBusy);
                }
                UiClaudePromptExchangeRecord exchange;
                try
                {
                    exchange = community.StartClaudePromptExchange(
                        identityKey,
                        actorDisplay,
                        model,
                        instruction,
                        prompt,
                        ClaudeService.PromptAdviceSystemPrompt,
                        ClaudeService.BuildPromptAdviceWirePrompt(instruction, prompt),
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        DirectedPromptRewrite.CondensePurpose);
                    Logger.Log($"UI prompt condense {exchange.Id} accepted for '{actorDisplay}' ({model}, budget={plan.Budget:N0}).");
                    promptExchangeRunner.Start(
                        exchange.Id,
                        identityKey,
                        async ct =>
                        {
                            string rawResponse;
                            string condensed;
                            string failure;
                            try
                            {
                                var result = await DirectedPromptRewrite.RewriteAsync(
                                    model, instruction, prompt, settings, ct, slotAlreadyHeld: true);
                                rawResponse = result.RawResponse;
                                failure = result.Error;
                                condensed = failure.Length == 0
                                    ? result.ResultPrompt.Replace("\r\n", "\n").Replace('\r', '\n').Trim()
                                    : "";
                                if (failure.Length == 0)
                                {
                                    failure = UiJobRunner.DescribeCondensedPromptProblem(condensed, plan, modelLabel) ?? "";
                                }
                                if (failure.Length > 0)
                                {
                                    condensed = "";
                                }
                            }
                            catch (Exception ex)
                            {
                                rawResponse = "";
                                condensed = "";
                                failure = ct.IsCancellationRequested
                                    ? $"The condense was cancelled before {modelLabel} replied."
                                    : ex.Message;
                            }
                            community.CompleteClaudePromptExchange(
                                exchange.Id,
                                rawResponse,
                                condensed,
                                failure,
                                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                            if (failure.Length > 0)
                            {
                                var actionHint = DirectedPromptRewrite.IsCancelledError(failure)
                                    ? null
                                    : ProviderActionHints.ForProvider(definition.Provider, failure);
                                Logger.Log($"UI prompt condense {exchange.Id} failed for '{actorDisplay}': {failure}"
                                    + (actionHint != null
                                        ? $"\nUI prompt condense next step: {actionHint.Text} -> {actionHint.Url}"
                                        : ""));
                            }
                            else
                            {
                                Logger.Log($"UI prompt condense {exchange.Id} completed for '{actorDisplay}': "
                                    + $"{condensed.EnumerateRunes().Count():N0} of {plan.Budget:N0} characters for {string.Join(", ", plan.Keys)}.");
                            }
                        },
                        lease: slotLease,
                        onFinally: () => condenseInFlight.TryRemove(flightKey, out _));
                }
                catch
                {
                    slotLease.Dispose();
                    condenseInFlight.TryRemove(flightKey, out _);
                    throw;
                }
                return Results.Json(
                    new
                    {
                        status = "pending",
                        exchangeId = exchange.Id,
                        modelKey = definition.Key,
                        model,
                        modelLabel,
                        budget = plan.Budget,
                        generators = plan.Keys,
                        reused = false,
                        createdAtUnixMs = exchange.RequestedAtUnixMs,
                    },
                    statusCode: 202);
            });

            // Asks the configured writer model whether the prompt serves better
            // as several images and stores its plan asynchronously. Once accepted,
            // execution is detached from the originating HTTP request; browsers
            // poll GET /api/prompt/split/{exchangeId}. See docs/prompt-split-prd.md.
            app.MapPost("/api/prompt/split", async (HttpRequest request) =>
            {
                var authUser = request.HttpContext.Items["micUser"] as string ?? "";
                var (form, formError) = await TryReadPromptFormAsync(request, "/api/prompt/split", authUser);
                if (formError != null) return formError;
                var requestedModel = form!["model"].ToString().Trim();
                if (requestedModel.Length == 0)
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "missing_model", authUser, "",
                        "Prompt split model is required.");
                }
                var definition = PromptSplit.ResolveModel(requestedModel);
                if (definition == null)
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "unknown_model", authUser, requestedModel,
                        $"Unknown prompt split model '{requestedModel}'.");
                }
                var problem = ManagerCatalog.DescribeAvailabilityProblem(definition, settings);
                if (problem != null)
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "model_unavailable", authUser, definition.Model, problem);
                }
                var prompt = UiJobRunner.PromptFromFormField(form["prompt"].ToString());
                if (prompt.Length == 0)
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "empty_prompt", authUser, definition.Model, "prompt is empty");
                }
                if (prompt.Length > PromptSplit.MaxSourceChars)
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "prompt_too_long", authUser, definition.Model,
                        $"prompt must be {PromptSplit.MaxSourceChars:N0} characters or fewer");
                }
                var instruction = UiJobRunner.PromptFromFormField(form["instruction"].ToString());
                if (instruction.Length == 0)
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "invalid_instruction", authUser, definition.Model,
                        "The split instruction must not be empty.");
                }
                var styleNote = UiJobRunner.PromptFromFormField(form["styleNote"].ToString());
                if (!TryResolveCreatorName(
                    form["user"].ToString(),
                    authUser,
                    community,
                    out var actorDisplay,
                    out var identityError))
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "invalid_user", authUser, definition.Model, identityError);
                }
                var identityKey = PromptExchangeIdentityKey(authUser, actorDisplay);
                var imageAttached = form["imageAttached"].ToString() == "true";
                var requestedShape = form["shape"].ToString().Trim().ToLowerInvariant();
                if (requestedShape.Length == 0)
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "missing_shape", actorDisplay, definition.Model,
                        "Output shape is required (positive integer W:H or auto).");
                }
                if (!UiShapeMapping.IsKnownShape(requestedShape))
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "unknown_shape", actorDisplay, definition.Model,
                        $"Unknown output shape '{requestedShape}'.");
                }
                int partBudget;
                try
                {
                    var keys = form["generators"].ToString()
                        .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                    if (keys.Length == 0)
                    {
                        partBudget = PromptSplit.DefaultUnconstrainedPartBudget;
                    }
                    else
                    {
                        if (!form.ContainsKey("generatorExtraTexts"))
                        {
                            throw new InvalidDataException("A split request must include generatorExtraTexts.");
                        }
                        partBudget = PromptSplit.PartBudget(
                            keys,
                            ParseGeneratorExtraTexts(form, keys),
                            imageAttached: imageAttached);
                    }
                }
                catch (InvalidDataException ex)
                {
                    return RejectPromptTool(
                        "/api/prompt/split", 400, "invalid_targets", actorDisplay, definition.Model, ex.Message);
                }
                var lease = PromptSplit.TryBegin(identityKey, out var busy);
                if (lease == null)
                {
                    return RejectPromptTool("/api/prompt/split", 409, "busy", actorDisplay, definition.Model, busy);
                }
                UiClaudePromptExchangeRecord exchange;
                try
                {
                    var userMessage = PromptSplit.BuildUserMessage(
                        instruction,
                        styleNote,
                        partBudget,
                        prompt,
                        requestedShape,
                        imageAttached);
                    exchange = community.StartClaudePromptExchange(
                        identityKey,
                        actorDisplay,
                        definition.Model,
                        PromptSplit.RecordedInstruction(instruction, styleNote),
                        prompt,
                        PromptSplit.SystemPrompt,
                        userMessage,
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        PromptSplit.Purpose);
                    Logger.Log($"UI prompt split {exchange.Id} accepted for '{actorDisplay}' ({definition.Model}, budget={partBudget:N0}).");
                    promptExchangeRunner.Start(
                        exchange.Id,
                        identityKey,
                        async ct =>
                        {
                            var outcome = await PromptSplit.RequestAsync(
                                ManagerCatalog.Build(definition, settings),
                                userMessage,
                                partBudget,
                                definition.Label,
                                ct);
                            community.CompleteClaudePromptExchange(
                                exchange.Id,
                                outcome.RawResponse,
                                outcome.Plan == null ? "" : PromptSplit.Serialize(outcome.Plan),
                                outcome.Error,
                                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                            var tokens = $"{outcome.InputTokens?.ToString("N0") ?? "unknown"} input and "
                                + $"{outcome.OutputTokens?.ToString("N0") ?? "unknown"} output tokens";
                            if (outcome.Plan == null)
                            {
                                var actionHint = PromptSplit.ActionHint(outcome, definition.Provider);
                                Logger.Log($"UI prompt split {exchange.Id} failed for '{actorDisplay}' ({tokens}): {outcome.Error}"
                                    + (actionHint != null
                                        ? $"\nUI prompt split next step: {actionHint.Text} -> {actionHint.Url}"
                                        : ""));
                            }
                            else
                            {
                                Logger.Log($"UI prompt split {exchange.Id} completed for '{actorDisplay}': "
                                    + $"{outcome.Plan.ImageCount} image(s), {tokens}.");
                            }
                        },
                        lease: lease);
                }
                catch
                {
                    lease.Dispose();
                    throw;
                }
                return Results.Json(
                    new
                    {
                        exchangeId = exchange.Id,
                        status = "pending",
                        modelKey = definition.Key,
                        model = definition.Model,
                        modelLabel = definition.Label,
                        partBudget,
                        createdAtUnixMs = exchange.RequestedAtUnixMs,
                    },
                    statusCode: 202);
            });

            // Returns the stored source prompt, instruction, style note, status,
            // and plan for one split exchange so running cards can poll safely
            // across disconnects and split groups can inspect, re-split, or re-render.
            app.MapGet("/api/prompt/split/{exchangeId}", (string exchangeId, string? jobId, HttpContext ctx) =>
            {
                var exchange = community.GetClaudePromptExchangeById(exchangeId);
                if (exchange == null || exchange.Purpose != PromptSplit.Purpose)
                {
                    return Results.NotFound(new { error = $"Split {exchangeId} was not found.", code = "not_found" });
                }
                var authUser = ctx.Items["micUser"] as string ?? "";
                var permitted = auth == null;
                if (!permitted && authUser.Length > 0)
                {
                    var callerIdentity = PromptExchangeIdentityKey(authUser, authUser);
                    if (string.Equals(exchange.IdentityKey, callerIdentity, StringComparison.Ordinal))
                    {
                        permitted = true;
                    }
                }
                if (!permitted)
                {
                    var candidate = !string.IsNullOrWhiteSpace(jobId) ? jobs.Get(jobId.Trim()) : null;
                    if (candidate != null
                        && !visibility.IsPromptHidden(candidate.Id)
                        && string.Equals(candidate.Split?.ExchangeId, exchange.Id, StringComparison.Ordinal))
                    {
                        permitted = true;
                    }
                    else
                    {
                        permitted = jobs.ListChronological().Any(j =>
                            !visibility.IsPromptHidden(j.Id)
                            && string.Equals(j.Split?.ExchangeId, exchange.Id, StringComparison.Ordinal));
                    }
                }
                if (!permitted)
                {
                    return Results.NotFound(new { error = $"Split {exchangeId} was not found.", code = "not_found" });
                }
                var (instruction, styleNote) = PromptSplit.ParseRecordedInstruction(exchange.Instruction);
                PromptSplitPlan? plan = null;
                if (exchange.Status == "succeeded" && !string.IsNullOrWhiteSpace(exchange.ResultPrompt))
                {
                    try
                    {
                        plan = PromptSplit.ParseStored(exchange.ResultPrompt);
                    }
                    catch (InvalidDataException ex)
                    {
                        Logger.Log($"UI prompt split {exchange.Id} stored plan is corrupt: {ex.Message}");
                        return Results.Json(
                            new { error = $"Stored split plan {exchange.Id} is corrupt: {ex.Message}", code = "corrupt_split_plan" },
                            statusCode: 500);
                    }
                }
                var (errorHint, errorHintUrl) = ComputeExchangeActionHint(exchange);
                ctx.Response.Headers.CacheControl = "no-store";
                return Results.Json(new
                {
                    exchangeId = exchange.Id,
                    status = exchange.Status,
                    model = exchange.Model,
                    modelKey = ManagerCatalog.FindByModel(exchange.Model)?.Key ?? "",
                    modelLabel = PromptSplit.ModelLabel(exchange.Model),
                    sourcePrompt = exchange.OriginalPrompt,
                    instruction,
                    styleNote,
                    createdAtUnixMs = exchange.RequestedAtUnixMs,
                    completedAtUnixMs = exchange.CompletedAtUnixMs,
                    error = exchange.Error,
                    cancelled = exchange.Status == "failed" && PromptSplit.IsCancelledError(exchange.Error),
                    errorHint,
                    errorHintUrl,
                    imageCount = plan?.ImageCount ?? 0,
                    reason = plan?.Reason ?? "",
                    suggestedShape = plan?.SuggestedShape,
                    images = plan?.Parts.Select(part => new { title = part.Title, prompt = part.Prompt }).ToArray()
                        ?? Array.Empty<object>(),
                });
            });

            // Reads one saved prompt-rewrite or condense exchange owned by the caller
            // so running tasks can poll safely across disconnects and reloads.
            app.MapGet("/api/prompt/exchange/{exchangeId}", (string exchangeId, string? user, HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                var cleanId = (exchangeId ?? "").Trim();
                if (cleanId.Length == 0 || cleanId.Length > 80)
                {
                    return Results.BadRequest(new { error = "Exchange id is invalid.", code = "invalid_id" });
                }
                var exchange = community.GetClaudePromptExchangeById(cleanId);
                if (exchange == null || exchange.Purpose == PromptSplit.Purpose)
                {
                    return Results.NotFound(new { error = $"Prompt exchange {cleanId} was not found.", code = "not_found" });
                }
                if (auth != null)
                {
                    var authUser = ctx.Items["micUser"] as string ?? "";
                    var callerIdentity = authUser.Length > 0 ? PromptExchangeIdentityKey(authUser, authUser) : "";
                    if (callerIdentity.Length == 0
                        || !string.Equals(exchange.IdentityKey, callerIdentity, StringComparison.Ordinal))
                    {
                        return Results.NotFound(new { error = $"Prompt exchange {cleanId} was not found.", code = "not_found" });
                    }
                }
                var (errorHint, errorHintUrl) = ComputeExchangeActionHint(exchange);
                return Results.Json(new
                {
                    exchangeId = exchange.Id,
                    status = exchange.Status,
                    purpose = exchange.Purpose,
                    model = exchange.Model,
                    modelKey = ManagerCatalog.FindByModel(exchange.Model)?.Key ?? "",
                    modelLabel = PromptSplit.ModelLabel(exchange.Model),
                    sourcePrompt = exchange.OriginalPrompt,
                    instruction = exchange.Instruction,
                    resultPrompt = exchange.ResultPrompt,
                    replacement = exchange.ResultPrompt,
                    error = exchange.Error,
                    cancelled = exchange.Status == "failed" && DirectedPromptRewrite.IsCancelledError(exchange.Error),
                    errorHint,
                    errorHintUrl,
                    createdAtUnixMs = exchange.RequestedAtUnixMs,
                    completedAtUnixMs = exchange.CompletedAtUnixMs,
                });
            });

            // Starts an iterative low-res draft + naive blind visual viewer test loop
            // inside Compose -> Rewrite. Accepts multipart/form-data (including optional
            // attached composer input images so Designer and Draft Maker see them while
            // naive viewers see ONLY the rendered draft). Stores the final prompt in
            // ui_claude_prompt_exchanges so "Use in prompt" and "Render" keep full provenance.
            app.MapPost("/api/prompt/rewrite-visual", async (HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                var authUser = ctx.Items["micUser"] as string ?? "";
                if (!ctx.Request.HasFormContentType)
                {
                    return RejectPromptTool("/api/prompt/rewrite-visual", 400, "invalid_content_type", authUser, "", "Expected multipart/form-data submission.");
                }
                IFormCollection form;
                try
                {
                    form = await ctx.Request.ReadFormAsync(ctx.RequestAborted);
                }
                catch (Exception ex) when (ex is InvalidDataException or BadHttpRequestException)
                {
                    return RejectPromptTool("/api/prompt/rewrite-visual", 400, "malformed_form", authUser, "", $"Could not read submission ({ex.Message}).");
                }

                List<string>? reviewerModels = null;
                var rawReviewers = form["reviewerModels"].ToString();
                if (!string.IsNullOrWhiteSpace(rawReviewers))
                {
                    try
                    {
                        reviewerModels = JsonSerializer.Deserialize<List<string>>(rawReviewers, visualJsonOptions);
                    }
                    catch (JsonException ex)
                    {
                        return RejectPromptTool("/api/prompt/rewrite-visual", 400, "invalid_reviewers_json", authUser, form["model"].ToString(), $"Invalid reviewerModels JSON: {ex.Message}");
                    }
                }

                int? maxRounds = null;
                var rawMaxRounds = form["maxRounds"].ToString().Trim();
                if (rawMaxRounds.Length > 0)
                {
                    if (!int.TryParse(rawMaxRounds, out var parsedRounds))
                    {
                        return RejectPromptTool("/api/prompt/rewrite-visual", 400, "invalid_rounds", authUser, form["model"].ToString(), "Rounds must be a whole number.");
                    }
                    maxRounds = parsedRounds;
                }

                var testInitialPromptDirectly = string.Equals(
                    form["testInitialPromptDirectly"].ToString().Trim(),
                    "true",
                    StringComparison.OrdinalIgnoreCase);

                var req = new RewriteVisualRequest(
                    Model: form["model"].ToString(),
                    Prompt: form["prompt"].ToString(),
                    Instruction: form["instruction"].ToString(),
                    User: form["user"].ToString(),
                    MaxRounds: maxRounds,
                    DraftGenerator: form["draftGenerator"].ToString(),
                    Shape: form["shape"].ToString(),
                    ReviewerModels: reviewerModels,
                    NaiveViewerPrompt: form["naiveViewerPrompt"].ToString(),
                    TestInitialPromptDirectly: testInitialPromptDirectly);

                if (!TryResolveCreatorName(req.User, authUser, community, out var actorDisplay, out var identityError))
                {
                    return RejectPromptTool("/api/prompt/rewrite-visual", 400, "invalid_user", authUser, req.Model ?? "", identityError);
                }
                var identityKey = PromptExchangeIdentityKey(authUser, actorDisplay);

                var diskProblem = DescribeDiskCapacityProblem(settings);
                if (diskProblem != null)
                {
                    return RejectPromptTool("/api/prompt/rewrite-visual", 503, "disk_capacity", actorDisplay, req.Model ?? "", diskProblem);
                }

                var uploadFiles = new List<IFormFile>();
                foreach (var f in form.Files.GetFiles("images"))
                {
                    if (f != null && f.Length > 0) uploadFiles.Add(f);
                }
                foreach (var f in form.Files.GetFiles("image"))
                {
                    if (f != null && f.Length > 0) uploadFiles.Add(f);
                }

                var savedInputs = new List<(RewriteVisualInputImage Input, string ContentType)>();
                try
                {
                    for (var i = 0; i < uploadFiles.Count; i++)
                    {
                        var (path, bytes, contentType, width, height) = await SaveInputImageAsync(uploadFiles[i], settings, $"vr_input{i}");
                        var info = new UiGoalLoopImageInfo(contentType, width, height, bytes.LongLength);
                        savedInputs.Add((new RewriteVisualInputImage(path, info, bytes, width, height), contentType));
                    }
                }
                catch (InvalidDataException ex)
                {
                    DeleteRejectedJobInputs(savedInputs.Select(s => s.Input.Path));
                    return RejectPromptTool("/api/prompt/rewrite-visual", 400, "invalid_input_image", actorDisplay, req.Model ?? "", ex.Message);
                }

                var inputImages = savedInputs.Select(s => s.Input).ToArray();
                var (ok, plan, errorCode, errorMsg) = RewriteVisualLoop.ValidateRequest(req, settings, runner, inputImages);
                if (!ok || plan == null)
                {
                    DeleteRejectedJobInputs(savedInputs.Select(s => s.Input.Path));
                    return RejectPromptTool("/api/prompt/rewrite-visual", 400, errorCode, actorDisplay, req.Model ?? "", errorMsg);
                }

                var slotLease = DirectedPromptRewrite.TryBeginSlot(out var busy);
                if (slotLease == null)
                {
                    DeleteRejectedJobInputs(savedInputs.Select(s => s.Input.Path));
                    return RejectPromptTool("/api/prompt/rewrite-visual", 409, "busy", actorDisplay, plan.Designer.Model, busy);
                }

                UiClaudePromptExchangeRecord exchange;
                try
                {
                    var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    var wirePrompt = plan.TestInitialPromptDirectly
                        ? plan.SourcePrompt
                        : RewriteVisualLoop.BuildInitialDesignPrompt(plan.SourcePrompt, plan.Instruction, inputImages.Length);
                    var recordedInstruction = string.IsNullOrWhiteSpace(plan.Instruction)
                        ? DirectedPromptRewrite.Instruction
                        : plan.Instruction;
                    exchange = community.StartClaudePromptExchange(
                        identityKey,
                        actorDisplay,
                        plan.Designer.Model,
                        recordedInstruction,
                        plan.SourcePrompt,
                        ClaudeService.PromptAdviceSystemPrompt,
                        wirePrompt,
                        nowMs,
                        RewriteVisualLoop.Purpose);

                    // Prune old finished sessions to keep RAM bounded.
                    if (visualRewriteSessions.Count > 100)
                    {
                        var cutoff = DateTimeOffset.UtcNow.AddHours(-24).ToUnixTimeMilliseconds();
                        foreach (var kv in visualRewriteSessions.ToArray())
                        {
                            if (kv.Value.Status != "pending" && kv.Value.CreatedAtUnixMs < cutoff)
                                visualRewriteSessions.TryRemove(kv.Key, out _);
                        }
                    }

                    var sessionState = new RewriteVisualSessionState(exchange.Id, identityKey, plan, nowMs);
                    visualRewriteSessions[exchange.Id] = sessionState;
                    Logger.Log(
                        $"UI visual rewrite {exchange.Id} accepted for '{actorDisplay}' "
                        + $"({plan.Designer.Model}, rounds={plan.MaxRounds}, draft={plan.DraftGenerator}, reviewers={plan.Reviewers.Count}, inputs={inputImages.Length}).");

                    var inputPaths = inputImages.Select(x => x.Path).ToArray();
                    var primaryInputWidth = inputImages.Length > 0 ? inputImages[0].Width : 0;
                    var primaryInputHeight = inputImages.Length > 0 ? inputImages[0].Height : 0;
                    promptExchangeRunner.Start(
                        exchange.Id,
                        identityKey,
                        async ct =>
                        {
                            string finalPrompt = "";
                            string failure = "";
                            bool wasCancelled = false;
                            try
                            {
                                var runResult = await RewriteVisualLoop.ExecuteAsync(
                                    plan,
                                    settings,
                                    sessionState,
                                    async (roundPrompt, roundNum, token) =>
                                    {
                                        if (!runner.TryAcquireJobAdmission(out var admission))
                                        {
                                            throw new InvalidOperationException($"The UI queue is full ({runner.MaxPendingJobs} pending jobs). Try again shortly.");
                                        }
                                        var genKeys = new List<string> { plan.DraftGenerator };
                                        var draftJob = new UiJob
                                        {
                                            Prompt = roundPrompt,
                                            CreatedBy = actorDisplay,
                                            CreatorLogin = authUser,
                                            InputImagePaths = inputPaths,
                                            InputImageWidth = primaryInputWidth,
                                            InputImageHeight = primaryInputHeight,
                                            GeneratorKeys = genKeys,
                                            IsInternalDraft = true,
                                        };
                                        var spec = new UiJobSpec
                                        {
                                            GeneratorKeys = genKeys,
                                            Quality = RewriteVisualLoop.DefaultDraftQuality,
                                            Moderation = "low",
                                            ImageCount = 1,
                                            Shape = plan.Shape,
                                            Detail = RewriteVisualLoop.DefaultDraftDetail,
                                            GeneratorExtraTexts = new Dictionary<string, string>(StringComparer.Ordinal),
                                            CondensedPrompts = new Dictionary<string, UiCondensedPrompt>(StringComparer.Ordinal),
                                        };
                                        try
                                        {
                                            jobs.Add(draftJob);
                                            for (var i = 0; i < savedInputs.Count; i++)
                                            {
                                                var s = savedInputs[i];
                                                draftJob.StoreImage("input", i, s.Input.RawBytes, s.ContentType, s.Input.Path);
                                            }
                                            draftJob.Emit(new
                                            {
                                                type = "accepted",
                                                gens = genKeys,
                                                hasImage = draftJob.HasInputImage,
                                                inputCount = draftJob.InputImageCount,
                                                inputWidth = draftJob.HasInputImage ? draftJob.InputImageWidth : (int?)null,
                                                inputHeight = draftJob.HasInputImage ? draftJob.InputImageHeight : (int?)null,
                                                shape = plan.Shape,
                                                detail = spec.Detail,
                                                quality = spec.Quality,
                                                moderation = spec.Moderation,
                                                n = 1,
                                                generatorExtraTexts = spec.GeneratorExtraTexts,
                                                prompt = roundPrompt,
                                                at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                                            });
                                            var runTask = runner.RunJobAsync(draftJob, spec);
                                            activeJobs[draftJob.Id] = runTask;
                                            try
                                            {
                                                await runTask;
                                            }
                                            finally
                                            {
                                                activeJobs.TryRemove(draftJob.Id, out _);
                                            }
                                            var parsed = ExtractStudioGenResult(draftJob, plan.DraftGenerator);
                                            if (!parsed.Ok || string.IsNullOrWhiteSpace(parsed.ImageUrl))
                                            {
                                                throw new InvalidOperationException(string.IsNullOrWhiteSpace(parsed.Error)
                                                    ? $"Draft render failed in round {roundNum}."
                                                    : parsed.Error);
                                            }
                                            var loaded = await runner.TryGetImageBytesIncludingHostedAsync(draftJob, plan.DraftGenerator, 0);
                                            if (loaded == null || loaded.Value.Bytes.Length == 0)
                                            {
                                                throw new InvalidOperationException($"Could not load draft image bytes from job '{draftJob.Id}'.");
                                            }
                                            var rawBytes = loaded.Value.Bytes;
                                            var mime = DescriberImageFormat.DetectMime(rawBytes);
                                            var identified = Raster.Identify(rawBytes);
                                            var w = parsed.Width ?? identified.Width;
                                            var h = parsed.Height ?? identified.Height;
                                            var info = new UiGoalLoopImageInfo(mime, w, h, rawBytes.LongLength);
                                            var localUrl = $"/api/jobs/{Uri.EscapeDataString(draftJob.Id)}/images/{Uri.EscapeDataString(plan.DraftGenerator)}/0";
                                            return new RewriteVisualDraftResult(
                                                JobId: draftJob.Id,
                                                ImageUrl: localUrl,
                                                ThumbUrl: localUrl + "?thumb=1",
                                                Size: parsed.Size,
                                                Width: w > 0 ? w : null,
                                                Height: h > 0 ? h : null,
                                                CostUsd: parsed.CostUsd,
                                                ImageInfo: info,
                                                RawBytes: rawBytes);
                                        }
                                        finally
                                        {
                                            admission?.Dispose();
                                        }
                                    },
                                    ct: ct);
                                finalPrompt = runResult.FinalPrompt;
                            }
                            catch (Exception ex)
                            {
                                wasCancelled = ct.IsCancellationRequested || ex is OperationCanceledException;
                                failure = wasCancelled
                                    ? $"The visual rewrite test was cancelled ({plan.Designer.Label})."
                                    : ex.Message;
                                sessionState.MarkFailed(failure, wasCancelled);
                            }

                            var serializedSession = JsonSerializer.Serialize(sessionState.ToStatusJson());
                            community.CompleteClaudePromptExchange(
                                exchange.Id,
                                serializedSession,
                                failure.Length == 0 ? finalPrompt : "",
                                failure,
                                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                            if (failure.Length > 0)
                            {
                                Logger.Log($"UI visual rewrite {exchange.Id} failed for '{actorDisplay}': {failure}");
                            }
                            else
                            {
                                Logger.Log($"UI visual rewrite {exchange.Id} completed for '{actorDisplay}' (${sessionState.TotalCostUsd:F4}).");
                            }
                        },
                        slotLease);
                    slotLease = null;
                }
                finally
                {
                    slotLease?.Dispose();
                }

                return Results.Json(new
                {
                    exchangeId = exchange.Id,
                    status = "pending",
                    purpose = RewriteVisualLoop.Purpose,
                    modelKey = plan.Designer.Key,
                    model = plan.Designer.Model,
                    modelLabel = plan.Designer.Label,
                    originalPrompt = plan.SourcePrompt,
                    createdAtUnixMs = exchange.RequestedAtUnixMs,
                }, statusCode: StatusCodes.Status202Accepted);
            });

            app.MapGet("/api/prompt/rewrite-visual/{exchangeId}", (string exchangeId, string? jobId, HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                var cleanId = (exchangeId ?? "").Trim();
                if (cleanId.Length == 0 || cleanId.Length > 80)
                {
                    return Results.BadRequest(new { error = "Exchange id is invalid.", code = "invalid_id" });
                }
                var exchange = community.GetClaudePromptExchangeById(cleanId);
                if (exchange == null || !string.Equals(exchange.Purpose, RewriteVisualLoop.Purpose, StringComparison.Ordinal))
                {
                    return Results.NotFound(new { error = $"Visual rewrite {cleanId} was not found.", code = "not_found" });
                }
                var authUser = ctx.Items["micUser"] as string ?? "";
                var permitted = auth == null;
                if (!permitted && authUser.Length > 0)
                {
                    var callerIdentity = PromptExchangeIdentityKey(authUser, authUser);
                    if (string.Equals(exchange.IdentityKey, callerIdentity, StringComparison.Ordinal))
                    {
                        permitted = true;
                    }
                }
                if (!permitted)
                {
                    var candidate = !string.IsNullOrWhiteSpace(jobId) ? jobs.Get(jobId.Trim()) : null;
                    if (candidate != null
                        && !visibility.IsPromptHidden(candidate.Id)
                        && string.Equals(candidate.Rewrite?.ExchangeId, exchange.Id, StringComparison.Ordinal))
                    {
                        permitted = true;
                    }
                    else
                    {
                        permitted = jobs.ListChronological().Any(j =>
                            !j.IsInternalDraft
                            && !visibility.IsPromptHidden(j.Id)
                            && string.Equals(j.Rewrite?.ExchangeId, exchange.Id, StringComparison.Ordinal));
                    }
                }
                if (!permitted)
                {
                    return Results.NotFound(new { error = $"Visual rewrite {cleanId} was not found.", code = "not_found" });
                }
                var (errorHint, errorHintUrl) = ComputeExchangeActionHint(exchange);
                if (visualRewriteSessions.TryGetValue(cleanId, out var live))
                {
                    return Results.Json(live.ToStatusJson(errorHint, errorHintUrl));
                }
                if (exchange.Status != "pending" && !string.IsNullOrWhiteSpace(exchange.RawResponse))
                {
                    return Results.Content(exchange.RawResponse, "application/json; charset=utf-8");
                }
                return Results.Json(new
                {
                    exchangeId = exchange.Id,
                    status = exchange.Status,
                    purpose = exchange.Purpose,
                    model = exchange.Model,
                    modelKey = ManagerCatalog.FindByModel(exchange.Model)?.Key ?? "",
                    modelLabel = PromptSplit.ModelLabel(exchange.Model),
                    sourcePrompt = exchange.OriginalPrompt,
                    instruction = exchange.Instruction,
                    resultPrompt = exchange.ResultPrompt,
                    replacement = exchange.ResultPrompt,
                    rounds = Array.Empty<object>(),
                    error = exchange.Error,
                    cancelled = exchange.Status == "failed" && DirectedPromptRewrite.IsCancelledError(exchange.Error),
                    errorHint,
                    errorHintUrl,
                    createdAtUnixMs = exchange.RequestedAtUnixMs,
                    completedAtUnixMs = exchange.CompletedAtUnixMs,
                });
            });

            // Explicit user-triggered cancellation for a background prompt exchange
            // (split, rewrite/advice, or condense). Disconnects never cancel work;
            // only this endpoint cancels an active run.
            app.MapPost("/api/prompt/exchange/{exchangeId}/cancel", (string exchangeId, HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                var cleanId = (exchangeId ?? "").Trim();
                var authUser = ctx.Items["micUser"] as string ?? "";
                if (cleanId.Length == 0 || cleanId.Length > 80)
                {
                    return RejectPromptTool(
                        "/api/prompt/exchange/cancel", 400, "invalid_id", authUser, "", "Exchange id is invalid.");
                }
                var exchange = community.GetClaudePromptExchangeById(cleanId);
                if (exchange == null)
                {
                    return RejectPromptTool(
                        "/api/prompt/exchange/cancel", 404, "not_found", authUser, "",
                        $"Prompt exchange {cleanId} was not found.");
                }
                string? requiredIdentity = null;
                if (auth != null)
                {
                    requiredIdentity = authUser.Length > 0 ? PromptExchangeIdentityKey(authUser, authUser) : "";
                    if (requiredIdentity.Length == 0
                        || !string.Equals(exchange.IdentityKey, requiredIdentity, StringComparison.Ordinal))
                    {
                        return RejectPromptTool(
                            "/api/prompt/exchange/cancel", 404, "not_found", authUser, "",
                            $"Prompt exchange {cleanId} was not found.");
                    }
                }
                var cancelled = promptExchangeRunner.TryCancel(exchange.Id, requiredIdentity);
                Logger.Log(
                    $"UI prompt exchange {exchange.Id} cancel requested by '{(authUser.Length > 0 ? authUser : exchange.ActorDisplay)}' "
                    + $"(cancelled={cancelled}, status={exchange.Status}).");
                return Results.Json(new
                {
                    exchangeId = exchange.Id,
                    cancelled,
                    status = exchange.Status,
                });
            });

            app.MapGet("/api/prompt/advice/history", (
                string? user,
                int? limit,
                long? beforeTime,
                string? beforeId,
                HttpContext ctx) =>
            {
                if (beforeTime.HasValue != !string.IsNullOrEmpty(beforeId))
                    return Results.BadRequest(new { error = "History requires both cursor fields." });
                var authUser = ctx.Items["micUser"] as string ?? "";
                if (!TryResolveCreatorName(
                    user,
                    authUser,
                    community,
                    out var actorDisplay,
                    out var identityError))
                {
                    return Results.BadRequest(new { error = identityError });
                }
                var identityKey = PromptExchangeIdentityKey(authUser, actorDisplay);
                var records = community.ReadClaudePromptExchanges(identityKey, limit ?? 50, beforeTime, beforeId);
                return Results.Json(new
                {
                    exchanges = records.Select(record => new
                    {
                        record.Id,
                        record.RequestedAtUnixMs,
                        record.CompletedAtUnixMs,
                        actor = record.ActorDisplay,
                        record.Model,
                        record.Instruction,
                        record.OriginalPrompt,
                        record.SystemPrompt,
                        record.WirePrompt,
                        record.RawResponse,
                        record.ResultPrompt,
                        record.Status,
                        record.Error,
                        record.Purpose,
                    }),
                });
            });

            const long MaxCharacterImageBytes = 10L * 1024 * 1024;
            var characterImagesDir = Path.Combine(settings.ImageDownloadBaseFolder, "UiCharacterImages");

            static string RasterExtension(RasterFormat format) => format switch
            {
                RasterFormat.Png => ".png",
                RasterFormat.Jpeg => ".jpg",
                RasterFormat.Webp => ".webp",
                RasterFormat.Gif => ".gif",
                RasterFormat.Bmp => ".bmp",
                _ => throw new InvalidDataException($"Unsupported image format '{format}'."),
            };

            static void TryDeleteCharacterImageFile(string dir, string? fileName)
            {
                if (string.IsNullOrWhiteSpace(fileName)) return;
                if (fileName.IndexOfAny(new[] { '/', '\\' }) >= 0 || fileName.Contains("..", StringComparison.Ordinal))
                    return;
                var fullPath = Path.Combine(dir, fileName);
                try
                {
                    if (File.Exists(fullPath)) File.Delete(fullPath);
                }
                catch (Exception ex)
                {
                    Logger.Log($"UI character image cleanup failed for '{fileName}': {ex.Message}");
                }
            }

            static object SerializeSubjectTag(
                UiSubjectTagRecord record,
                string callerIdentityKey,
                bool callerIsAdmin,
                UiProfileSnapshot profiles)
            {
                var isOwner = string.Equals(record.IdentityKey, callerIdentityKey, StringComparison.Ordinal);
                var isPublic = string.Equals(record.Visibility, UiCommunityStore.SubjectVisibilityPublic, StringComparison.Ordinal);
                var canEdit = isOwner || (callerIsAdmin && isPublic);
                var ownerLogin = record.IdentityKey.StartsWith("login:", StringComparison.Ordinal)
                    ? record.IdentityKey["login:".Length..]
                    : "";
                var ownerDisplay = ownerLogin.Length > 0
                    ? profiles.ResolveDisplay(ownerLogin, record.ActorDisplay)
                    : (string.Equals(record.ActorDisplay, "local", StringComparison.OrdinalIgnoreCase) ? "" : record.ActorDisplay);
                return new
                {
                    id = record.Id,
                    name = record.Name,
                    kind = record.Kind,
                    visibility = record.Visibility,
                    isOwner,
                    canEdit,
                    ownerDisplay,
                    searchQuery = isOwner ? record.SearchQuery : "",
                    model = record.Model,
                    description = record.Description,
                    sourceSummary = isOwner ? record.SourceSummary : "",
                    matchedPromptsCount = isOwner ? record.MatchedPromptsCount : 0,
                    updatedAtUnixMs = record.UpdatedAtUnixMs,
                    hasImage = record.ImageFile.Length > 0,
                    imageUrl = record.ImageFile.Length > 0
                        ? $"api/prompt/subjects/{Uri.EscapeDataString(record.Id)}/image?v={record.UpdatedAtUnixMs}"
                        : "",
                    imageWidth = record.ImageWidth,
                    imageHeight = record.ImageHeight,
                };
            }

            static object SerializeMatchedPrompts(IEnumerable<UiSubjectTagMatchedPrompt> matches) => matches.Select(m => new
            {
                source = m.Source,
                recordId = m.RecordId,
                createdAtUtc = m.CreatedAtUtc,
                prompt = m.Prompt,
            }).ToList();

            // Characters belong to the signed-in account and may be private
            // (owner only) or public (shared with everyone in this environment).
            // The auth-off local instance has one owner.
            (string IdentityKey, string Actor, bool IsAdmin, PromptSubjectSearchScope Scope) CharacterIdentity(HttpContext ctx)
            {
                var authUser = ctx.Items["micUser"] as string ?? "";
                var isAdmin = authUser.Length == 0 || string.Equals(authUser, UiLoginLinks.OwnerLogin, StringComparison.Ordinal);
                return authUser.Length > 0
                    ? ("login:" + authUser, authUser, isAdmin, PromptSubjectSearchScope.ForAccount(authUser))
                    : ("local", "local", isAdmin, PromptSubjectSearchScope.LocalOwner);
            }

            app.MapGet("/api/prompt/subjects", (HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                var identity = CharacterIdentity(ctx);
                var profiles = community.SnapshotProfiles();
                return Results.Json(new
                {
                    subjects = community.ListSubjectTags(identity.IdentityKey)
                        .Select(record => SerializeSubjectTag(record, identity.IdentityKey, identity.IsAdmin, profiles)),
                });
            });

            app.MapPost("/api/prompt/subjects/search", async (HttpRequest request) =>
            {
                var form = await request.ReadFormAsync();
                var identity = CharacterIdentity(request.HttpContext);
                var archiveForCaller = IsPromptArchiveAdmin(request.HttpContext, auth) ? promptArchive : null;
                try
                {
                    var matches = PromptSubjectSynthesis.SearchAllHistory(
                        settings, form["name"].ToString(), form["query"].ToString(),
                        jobs, community, visibility, identity.Scope, archiveForCaller);
                    return Results.Json(new { matches = SerializeMatchedPrompts(matches) });
                }
                catch (InvalidDataException ex)
                {
                    return Results.BadRequest(new { error = ex.Message });
                }
            });

            app.MapPost("/api/prompt/subjects/synthesize", async (HttpRequest request) =>
            {
                var form = await request.ReadFormAsync();
                var identity = CharacterIdentity(request.HttpContext);
                var archiveForCaller = IsPromptArchiveAdmin(request.HttpContext, auth) ? promptArchive : null;
                var id = form["id"].ToString().Trim();
                var name = form["name"].ToString();
                var kind = form["kind"].ToString();
                var query = form["query"].ToString();
                var requestedVisibility = form["visibility"].ToString().Trim();
                using var lease = PromptSubjectSynthesis.TryBeginSynthesis(identity.IdentityKey);
                if (lease == null)
                {
                    return Results.Json(
                        new { error = "A description is already being written for your account. Wait for it to finish." },
                        statusCode: 409);
                }
                try
                {
                    // Check target permissions and name collisions before the paid model call.
                    var targetVisibility = requestedVisibility.Length > 0
                        ? UiCommunityStore.NormalizeSubjectVisibility(requestedVisibility)
                        : UiCommunityStore.SubjectVisibilityPrivate;
                    if (id.Length > 0)
                    {
                        var visibleTarget = community.GetVisibleSubjectTagById(identity.IdentityKey, id)
                            ?? throw new InvalidDataException("That character no longer exists.");
                        var isOwner = string.Equals(visibleTarget.IdentityKey, identity.IdentityKey, StringComparison.Ordinal);
                        if (!isOwner && !(identity.IsAdmin && visibleTarget.Visibility == UiCommunityStore.SubjectVisibilityPublic))
                        {
                            throw new UnauthorizedAccessException("Only the creator of this character can edit it.");
                        }
                        if (requestedVisibility.Length == 0)
                        {
                            targetVisibility = visibleTarget.Visibility;
                        }
                        var holder = community.GetSubjectTagByName(visibleTarget.IdentityKey, name);
                        if (holder != null && holder.Id != visibleTarget.Id)
                        {
                            throw new InvalidDataException($"You already have a character named {holder.Name}. Edit that one instead.");
                        }
                    }
                    else if (community.GetSubjectTagByName(identity.IdentityKey, name) is { } existingByName)
                    {
                        throw new InvalidDataException($"You already have a character named {existingByName.Name}. Edit that one instead.");
                    }
                    if (targetVisibility == UiCommunityStore.SubjectVisibilityPublic
                        && community.GetPublicSubjectTagByName(name) is { } publicHolder
                        && publicHolder.Id != id)
                    {
                        throw new InvalidDataException(
                            $"A public character named {publicHolder.Name} already exists on this site. Choose another name or keep yours private.");
                    }
                    var matches = PromptSubjectSynthesis.SearchAllHistory(
                        settings, name, query, jobs, community, visibility, identity.Scope, archiveForCaller);
                    var synthesized = await PromptSubjectSynthesis.SynthesizeSubjectAsync(
                        settings, name, kind, query, form["model"].ToString(), matches,
                        form["notes"].ToString(), ct: request.HttpContext.RequestAborted);
                    var saved = community.SaveSubjectTag(
                        identity.IdentityKey, identity.Actor, id,
                        synthesized.Name, synthesized.Kind, query, synthesized.Model,
                        synthesized.Description, synthesized.SourceSummary,
                        synthesized.MatchedPrompts, synthesized.RawResponse,
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        targetVisibility,
                        allowAdminPublicEdit: identity.IsAdmin);
                    var profiles = community.SnapshotProfiles();
                    Logger.Log(
                        $"UI character '{saved.Name}' ({saved.Kind}, {saved.Visibility}) written by {saved.Model} from {saved.MatchedPromptsCount} past prompt(s) for '{identity.Actor}'.");
                    return Results.Json(new
                    {
                        subject = SerializeSubjectTag(saved, identity.IdentityKey, identity.IsAdmin, profiles),
                        matches = SerializeMatchedPrompts(synthesized.MatchedPrompts),
                    });
                }
                catch (UnauthorizedAccessException ex)
                {
                    return Results.Json(new { error = ex.Message }, statusCode: 403);
                }
                catch (InvalidDataException ex)
                {
                    return Results.BadRequest(new { error = ex.Message });
                }
                catch (InvalidOperationException ex)
                {
                    return Results.BadRequest(new { error = ex.Message });
                }
                catch (OperationCanceledException) when (request.HttpContext.RequestAborted.IsCancellationRequested)
                {
                    return Results.Empty;
                }
                catch (Exception ex)
                {
                    Logger.Log($"UI character synthesis failed for '{identity.Actor}': {ex.Message}");
                    return Results.Json(new { error = ex.Message }, statusCode: 502);
                }
            });

            app.MapPost("/api/prompt/subjects/describe-image", async (HttpRequest request) =>
            {
                var identity = CharacterIdentity(request.HttpContext);
                if (string.IsNullOrWhiteSpace(settings.GoogleGeminiApiKey))
                {
                    return Results.BadRequest(new { error = "Set GoogleGeminiApiKey in settings.json to describe photos." });
                }
                if (!request.HasFormContentType)
                {
                    return Results.BadRequest(new { error = "Upload a photo as multipart form data under the 'image' field." });
                }
                var form = await request.ReadFormAsync();
                var file = form.Files["image"];
                if (file == null || file.Length == 0)
                {
                    return Results.BadRequest(new { error = "Attach or choose a photo first." });
                }
                if (file.Length > MaxCharacterImageBytes)
                {
                    return Results.BadRequest(new { error = $"Character photo must be {MaxCharacterImageBytes / (1024 * 1024)} MiB or smaller." });
                }
                byte[] bytes;
                using (var ms = new MemoryStream((int)Math.Min(file.Length, MaxCharacterImageBytes)))
                using (var stream = file.OpenReadStream())
                {
                    var buffer = new byte[64 * 1024];
                    long total = 0;
                    int read;
                    while ((read = await stream.ReadAsync(buffer, request.HttpContext.RequestAborted)) > 0)
                    {
                        total += read;
                        if (total > MaxCharacterImageBytes)
                        {
                            return Results.BadRequest(new { error = $"Character photo must be {MaxCharacterImageBytes / (1024 * 1024)} MiB or smaller." });
                        }
                        ms.Write(buffer, 0, read);
                    }
                    bytes = ms.ToArray();
                }
                try
                {
                    Raster.Identify(bytes);
                }
                catch (Exception ex) when (ex is InvalidDataException or NotSupportedException or ArgumentException)
                {
                    return Results.BadRequest(new { error = $"Could not read that image: {ex.Message}" });
                }
                using var lease = PromptSubjectSynthesis.TryBeginSynthesis(identity.IdentityKey);
                if (lease == null)
                {
                    return Results.Json(
                        new { error = "A description is already being written for your account. Wait for it to finish." },
                        statusCode: 409);
                }
                try
                {
                    var prompt = PromptSubjectSynthesis.BuildPhotoDescriptionPrompt(
                        form["name"].ToString(),
                        form["kind"].ToString());
                    var describer = new GeminiVisionDescriber(settings.GoogleGeminiApiKey, GeminiVisionDescriber.DefaultModel);
                    var raw = await describer.DescribeImageAsync(bytes, prompt, maxTokens: 320, temperature: 0.2f);
                    var description = PromptSubjectSynthesis.NormalizePhotoDescription(raw);
                    Logger.Log($"UI character photo described with {GeminiVisionDescriber.DefaultModel} for '{identity.Actor}'.");
                    return Results.Json(new
                    {
                        description,
                        model = GeminiVisionDescriber.DefaultModel,
                    });
                }
                catch (InvalidDataException ex)
                {
                    return Results.BadRequest(new { error = ex.Message });
                }
                catch (OperationCanceledException) when (request.HttpContext.RequestAborted.IsCancellationRequested)
                {
                    return Results.Empty;
                }
                catch (Exception ex)
                {
                    Logger.Log($"UI character photo describe failed for '{identity.Actor}': {ex.Message}");
                    return Results.Json(new { error = ex.Message }, statusCode: 502);
                }
            });

            app.MapPost("/api/prompt/subjects", async (HttpRequest request) =>
            {
                var form = await request.ReadFormAsync();
                var identity = CharacterIdentity(request.HttpContext);
                var id = form["id"].ToString().Trim();
                var requestedVisibility = form["visibility"].ToString().Trim();
                try
                {
                    // A hand edit keeps the record's sources but is no longer
                    // the model's text, so the model becomes "manual".
                    UiSubjectTagRecord? existing = null;
                    if (id.Length > 0)
                    {
                        existing = community.GetVisibleSubjectTagById(identity.IdentityKey, id)
                            ?? throw new InvalidDataException("That character no longer exists.");
                        var isOwner = string.Equals(existing.IdentityKey, identity.IdentityKey, StringComparison.Ordinal);
                        if (!isOwner && !(identity.IsAdmin && existing.Visibility == UiCommunityStore.SubjectVisibilityPublic))
                        {
                            throw new UnauthorizedAccessException("Only the creator of this character can edit it.");
                        }
                    }
                    var targetVisibility = requestedVisibility.Length > 0
                        ? UiCommunityStore.NormalizeSubjectVisibility(requestedVisibility)
                        : (existing?.Visibility ?? UiCommunityStore.SubjectVisibilityPrivate);
                    var description = form["description"].ToString().Trim();
                    var unchanged = existing != null && existing.Description == description;
                    var saved = community.SaveSubjectTag(
                        identity.IdentityKey, identity.Actor, id,
                        form["name"].ToString(), form["kind"].ToString(), form["query"].ToString(),
                        unchanged ? existing!.Model : "manual",
                        description,
                        existing?.SourceSummary ?? "",
                        existing?.MatchedPrompts,
                        unchanged ? existing!.RawResponse : "",
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        targetVisibility,
                        allowAdminPublicEdit: identity.IsAdmin);
                    var profiles = community.SnapshotProfiles();
                    Logger.Log($"UI character '{saved.Name}' ({saved.Kind}, {saved.Visibility}) saved for '{identity.Actor}'.");
                    return Results.Json(new
                    {
                        subject = SerializeSubjectTag(saved, identity.IdentityKey, identity.IsAdmin, profiles),
                    });
                }
                catch (UnauthorizedAccessException ex)
                {
                    return Results.Json(new { error = ex.Message }, statusCode: 403);
                }
                catch (InvalidDataException ex)
                {
                    return Results.BadRequest(new { error = ex.Message });
                }
            });

            app.MapGet("/api/prompt/subjects/{id}/image", (string id, HttpContext ctx) =>
            {
                var identity = CharacterIdentity(ctx);
                var record = community.GetVisibleSubjectTagById(identity.IdentityKey, id);
                if (record == null || record.ImageFile.Length == 0)
                {
                    return Results.NotFound(new { error = "This character has no reference photo." });
                }
                if (record.ImageFile.IndexOfAny(new[] { '/', '\\' }) >= 0
                    || record.ImageFile.Contains("..", StringComparison.Ordinal))
                {
                    return Results.NotFound(new { error = "This character has no reference photo." });
                }
                var fullPath = Path.Combine(characterImagesDir, record.ImageFile);
                if (!File.Exists(fullPath))
                {
                    return Results.NotFound(new { error = "Character reference photo file is missing." });
                }
                ctx.Response.Headers.CacheControl = "private, max-age=3600";
                ctx.Response.Headers["X-Content-Type-Options"] = "nosniff";
                return Results.File(fullPath, record.ImageMime);
            });

            app.MapPost("/api/prompt/subjects/{id}/image", async (string id, HttpRequest request) =>
            {
                var identity = CharacterIdentity(request.HttpContext);
                var existing = community.GetVisibleSubjectTagById(identity.IdentityKey, id);
                if (existing == null)
                {
                    return Results.NotFound(new { error = "That character no longer exists." });
                }
                var isOwner = string.Equals(existing.IdentityKey, identity.IdentityKey, StringComparison.Ordinal);
                if (!isOwner && !(identity.IsAdmin && existing.Visibility == UiCommunityStore.SubjectVisibilityPublic))
                {
                    return Results.Json(new { error = "Only the creator of this character can change its photo." }, statusCode: 403);
                }
                if (!request.HasFormContentType)
                {
                    return Results.BadRequest(new { error = "Upload a photo as multipart form data under the 'image' field." });
                }
                var form = await request.ReadFormAsync();
                var file = form.Files["image"];
                if (file == null || file.Length == 0)
                {
                    return Results.BadRequest(new { error = "Choose an image file to upload." });
                }
                if (file.Length > MaxCharacterImageBytes)
                {
                    return Results.BadRequest(new { error = $"Character photo must be {MaxCharacterImageBytes / (1024 * 1024)} MiB or smaller." });
                }
                byte[] bytes;
                using (var ms = new MemoryStream((int)Math.Min(file.Length, MaxCharacterImageBytes)))
                using (var stream = file.OpenReadStream())
                {
                    var buffer = new byte[64 * 1024];
                    long total = 0;
                    int read;
                    while ((read = await stream.ReadAsync(buffer, request.HttpContext.RequestAborted)) > 0)
                    {
                        total += read;
                        if (total > MaxCharacterImageBytes)
                        {
                            return Results.BadRequest(new { error = $"Character photo must be {MaxCharacterImageBytes / (1024 * 1024)} MiB or smaller." });
                        }
                        ms.Write(buffer, 0, read);
                    }
                    bytes = ms.ToArray();
                }
                RasterInfo info;
                try
                {
                    info = Raster.Identify(bytes);
                }
                catch (Exception ex) when (ex is InvalidDataException or NotSupportedException or ArgumentException)
                {
                    return Results.BadRequest(new { error = $"Could not read that image: {ex.Message}" });
                }
                var ext = RasterExtension(info.Format);
                var newFileName = $"{existing.Id}-{Guid.NewGuid():N}"[..Math.Min(existing.Id.Length + 13, 45)] + ext;
                Directory.CreateDirectory(characterImagesDir);
                if (!OperatingSystem.IsWindows())
                {
                    try
                    {
                        File.SetUnixFileMode(
                            characterImagesDir,
                            UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
                    }
                    catch { }
                }
                var targetPath = Path.Combine(characterImagesDir, newFileName);
                var tempPath = targetPath + ".tmp";
                try
                {
                    await File.WriteAllBytesAsync(tempPath, bytes, request.HttpContext.RequestAborted);
                    if (!OperatingSystem.IsWindows())
                    {
                        File.SetUnixFileMode(tempPath, UnixFileMode.UserRead | UnixFileMode.UserWrite);
                    }
                    File.Move(tempPath, targetPath, overwrite: true);
                }
                catch
                {
                    try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { }
                    throw;
                }
                try
                {
                    var (updated, previousFile) = community.UpdateSubjectTagImage(
                        identity.IdentityKey,
                        existing.Id,
                        newFileName,
                        info.MimeType,
                        info.Width,
                        info.Height,
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        allowAdminPublicEdit: identity.IsAdmin);
                    if (previousFile.Length > 0 && !string.Equals(previousFile, newFileName, StringComparison.Ordinal))
                    {
                        TryDeleteCharacterImageFile(characterImagesDir, previousFile);
                    }
                    var profiles = community.SnapshotProfiles();
                    Logger.Log($"UI character '{updated.Name}' reference photo updated ({info.Width}x{info.Height} {info.MimeType}) for '{identity.Actor}'.");
                    return Results.Json(new
                    {
                        subject = SerializeSubjectTag(updated, identity.IdentityKey, identity.IsAdmin, profiles),
                    });
                }
                catch (UnauthorizedAccessException ex)
                {
                    TryDeleteCharacterImageFile(characterImagesDir, newFileName);
                    return Results.Json(new { error = ex.Message }, statusCode: 403);
                }
                catch (InvalidDataException ex)
                {
                    TryDeleteCharacterImageFile(characterImagesDir, newFileName);
                    return Results.BadRequest(new { error = ex.Message });
                }
                catch
                {
                    TryDeleteCharacterImageFile(characterImagesDir, newFileName);
                    throw;
                }
            });

            app.MapPost("/api/prompt/subjects/{id}/image/delete", (string id, HttpContext ctx) =>
            {
                var identity = CharacterIdentity(ctx);
                try
                {
                    var (updated, previousFile) = community.UpdateSubjectTagImage(
                        identity.IdentityKey,
                        id,
                        "",
                        "",
                        0,
                        0,
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        allowAdminPublicEdit: identity.IsAdmin);
                    TryDeleteCharacterImageFile(characterImagesDir, previousFile);
                    var profiles = community.SnapshotProfiles();
                    Logger.Log($"UI character '{updated.Name}' reference photo removed for '{identity.Actor}'.");
                    return Results.Json(new
                    {
                        subject = SerializeSubjectTag(updated, identity.IdentityKey, identity.IsAdmin, profiles),
                    });
                }
                catch (UnauthorizedAccessException ex)
                {
                    return Results.Json(new { error = ex.Message }, statusCode: 403);
                }
                catch (InvalidDataException ex)
                {
                    return Results.BadRequest(new { error = ex.Message });
                }
            });

            app.MapPost("/api/prompt/subjects/delete", async (HttpRequest request) =>
            {
                var form = await request.ReadFormAsync();
                var identity = CharacterIdentity(request.HttpContext);
                try
                {
                    if (!community.DeleteSubjectTagReturningImage(
                        identity.IdentityKey,
                        form["id"].ToString(),
                        out var previousFile,
                        allowAdminPublicEdit: identity.IsAdmin))
                    {
                        return Results.NotFound(new { error = "That character no longer exists." });
                    }
                    TryDeleteCharacterImageFile(characterImagesDir, previousFile);
                    Logger.Log($"UI character {form["id"]} deleted by '{identity.Actor}'.");
                    return Results.Json(new { deleted = true });
                }
                catch (UnauthorizedAccessException ex)
                {
                    return Results.Json(new { error = ex.Message }, statusCode: 403);
                }
                catch (InvalidDataException ex)
                {
                    return Results.BadRequest(new { error = ex.Message });
                }
            });
            app.MapGet("/api/jobs/{jobId}/retrospective", (string jobId, HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                var cleanId = (jobId ?? "").Trim();
                if (cleanId.Length == 0 || cleanId.Length > 80)
                {
                    return Results.BadRequest(new { error = "Job id is invalid.", code = "invalid_id" });
                }
                var job = jobs.Get(cleanId);
                if (job == null || job.IsInternalDraft || visibility.IsPromptHidden(job.Id))
                {
                    return Results.NotFound(new { error = $"Job {cleanId} was not found.", code = "not_found" });
                }
                var authUser = ctx.Items["micUser"] as string ?? "";
                var canActorTrigger = auth == null
                    || string.Equals(authUser, job.CreatorLogin, StringComparison.Ordinal)
                    || string.Equals(authUser, UiLoginLinks.OwnerLogin, StringComparison.Ordinal);
                var exchange = job.Rewrite != null && !string.IsNullOrWhiteSpace(job.Rewrite.ExchangeId)
                    ? community.GetClaudePromptExchangeById(job.Rewrite.ExchangeId)
                    : null;
                var designerOk = TryResolveRetrospectiveDesigner(
                    job,
                    exchange,
                    settings,
                    out var originalDesigner,
                    out var unavailableReason);
                var record = community.GetJobRetrospective(job.Id);
                JsonNode? parsedResult = null;
                if (record != null
                    && string.Equals(record.Status, "succeeded", StringComparison.Ordinal)
                    && !string.IsNullOrWhiteSpace(record.ResultJson))
                {
                    try
                    {
                        parsedResult = JsonNode.Parse(record.ResultJson);
                    }
                    catch (JsonException)
                    {
                        parsedResult = null;
                    }
                }
                var status = record?.Status ?? "none";
                if (status == "succeeded" && parsedResult == null)
                {
                    status = "failed";
                }
                return Results.Json(new
                {
                    jobId = job.Id,
                    status,
                    eligible = job.Rewrite != null && designerOk,
                    canTrigger = canActorTrigger && job.Rewrite != null && designerOk && job.IsDone,
                    jobDone = job.IsDone,
                    originalDesignerModel = originalDesigner?.Model ?? exchange?.Model ?? job.Rewrite?.Model ?? "",
                    originalDesignerLabel = originalDesigner?.Label
                        ?? (!string.IsNullOrWhiteSpace(exchange?.Model) ? PromptSplit.ModelLabel(exchange!.Model)
                            : !string.IsNullOrWhiteSpace(job.Rewrite?.Model) ? PromptSplit.ModelLabel(job.Rewrite!.Model) : ""),
                    unavailableReason = job.Rewrite == null ? "This job was not created through a prompt designer." : unavailableReason,
                    result = parsedResult,
                    error = record?.Error ?? "",
                    costUsd = record?.CostUsd ?? 0.0,
                    requestedAtUnixMs = record?.RequestedAtUnixMs,
                    completedAtUnixMs = record?.CompletedAtUnixMs,
                });
            });

            app.MapPost("/api/jobs/{jobId}/retrospective", (string jobId, HttpContext ctx) =>
            {
                ctx.Response.Headers.CacheControl = "no-store";
                var authUser = ctx.Items["micUser"] as string ?? "";
                var cleanId = (jobId ?? "").Trim();
                if (cleanId.Length == 0 || cleanId.Length > 80)
                {
                    return RejectPromptTool("/api/jobs/retrospective", 400, "invalid_id", authUser, "", "Job id is invalid.");
                }
                var job = jobs.Get(cleanId);
                if (job == null || job.IsInternalDraft || visibility.IsPromptHidden(job.Id))
                {
                    return RejectPromptTool("/api/jobs/retrospective", 404, "not_found", authUser, "", $"Job {cleanId} was not found.");
                }
                var canActorTrigger = auth == null
                    || string.Equals(authUser, job.CreatorLogin, StringComparison.Ordinal)
                    || string.Equals(authUser, UiLoginLinks.OwnerLogin, StringComparison.Ordinal);
                if (!canActorTrigger)
                {
                    return RejectPromptTool(
                        "/api/jobs/retrospective", 403, "forbidden", authUser, "",
                        "Only the job creator or site owner can start a designer review.");
                }
                var rawForce = ctx.Request.Query["force"].ToString().Trim();
                var force = string.Equals(rawForce, "1", StringComparison.Ordinal)
                    || string.Equals(rawForce, "true", StringComparison.OrdinalIgnoreCase);

                var (started, record, errorCode, errorMsg, statusCode) = TryLaunchJobRetrospective(
                    job,
                    force,
                    settings,
                    jobs,
                    runner,
                    community);
                if (errorMsg != null)
                {
                    return RejectPromptTool("/api/jobs/retrospective", statusCode, errorCode ?? "retrospective_error", authUser, job.Rewrite?.Model ?? "", errorMsg);
                }
                JsonNode? existingParsed = null;
                if (record != null
                    && string.Equals(record.Status, "succeeded", StringComparison.Ordinal)
                    && !string.IsNullOrWhiteSpace(record.ResultJson))
                {
                    try { existingParsed = JsonNode.Parse(record.ResultJson); } catch (JsonException) { existingParsed = null; }
                }
                return Results.Json(new
                {
                    jobId = job.Id,
                    started,
                    status = record?.Status ?? "pending",
                    result = existingParsed,
                    costUsd = record?.CostUsd ?? 0.0,
                    requestedAtUnixMs = record?.RequestedAtUnixMs,
                    completedAtUnixMs = record?.CompletedAtUnixMs,
                }, statusCode: started || record?.Status == "pending" ? StatusCodes.Status202Accepted : StatusCodes.Status200OK);
            });
        }

        private static bool HasSucceededFinalImage(UiJob job)
        {
            var (events, _) = job.ReadFrom(0);
            foreach (var rawLine in events)
            {
                if (string.IsNullOrWhiteSpace(rawLine)) continue;
                try
                {
                    using var doc = JsonDocument.Parse(rawLine);
                    var root = doc.RootElement;
                    if (RewriteVisualLoop.OptionalStringField(root, "type") != "gen-result") continue;
                    var gen = RewriteVisualLoop.OptionalStringField(root, "gen");
                    if (!UiJobRunner.IsImageGeneratorKey(gen)) continue;
                    if (root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True
                        && root.TryGetProperty("images", out var imgsEl) && imgsEl.ValueKind == JsonValueKind.Array
                        && imgsEl.GetArrayLength() > 0)
                    {
                        return true;
                    }
                }
                catch (JsonException) { }
            }
            return false;
        }

        private static bool TryResolveRetrospectiveDesigner(
            UiJob job,
            UiClaudePromptExchangeRecord? exchange,
            Settings settings,
            out ManagerDefinition? designer,
            out string unavailableReason)
        {
            designer = null;
            unavailableReason = "";
            if (job.Rewrite == null)
            {
                unavailableReason = "This job has no prompt designer lineage.";
                return false;
            }
            var modelName = !string.IsNullOrWhiteSpace(exchange?.Model)
                ? exchange!.Model
                : job.Rewrite.Model;
            if (string.IsNullOrWhiteSpace(modelName))
            {
                unavailableReason = "The original prompt designer model was not recorded on this job.";
                return false;
            }
            var def = ManagerCatalog.FindByModel(modelName) ?? DirectedPromptRewrite.ResolveModel(modelName);
            if (def == null)
            {
                unavailableReason = $"The original designer model '{modelName}' is no longer in the model catalog.";
                return false;
            }
            var problem = ManagerCatalog.DescribeAvailabilityProblem(def, settings);
            if (problem != null)
            {
                unavailableReason = $"Original designer {def.Label} is currently unavailable: {problem}";
                return false;
            }
            designer = def;
            return true;
        }

        private static (bool Started, UiJobRetrospectiveRecord? Record, string? ErrorCode, string? ErrorMessage, int StatusCode)
            TryLaunchJobRetrospective(
                UiJob job,
                bool force,
                Settings settings,
                UiJobRegistry jobs,
                UiJobRunner runner,
                UiCommunityStore community)
        {
            if (job.Rewrite == null)
            {
                return (false, null, "no_rewrite_lineage", "This job was not created through a prompt designer.", 400);
            }
            if (!job.IsDone)
            {
                return (false, null, "job_still_running", "Wait for the final render job to finish before running the designer review.", 409);
            }
            var exchange = !string.IsNullOrWhiteSpace(job.Rewrite.ExchangeId)
                ? community.GetClaudePromptExchangeById(job.Rewrite.ExchangeId)
                : null;
            if (!TryResolveRetrospectiveDesigner(job, exchange, settings, out var designer, out var unavailableReason) || designer == null)
            {
                return (false, null, "designer_unavailable", unavailableReason, 400);
            }

            var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var (started, record) = community.TryStartJobRetrospective(
                job.Id,
                job.Rewrite.ExchangeId,
                designer.Model,
                designer.Model,
                nowMs,
                force);
            if (!started)
            {
                return (false, record, null, null, 200);
            }

            Logger.Log($"UI designer retrospective started for job {job.Id} using original designer {designer.Label} ({designer.Model}).");
            _ = Task.Run(async () =>
            {
                try
                {
                    var evidence = await BuildRetrospectiveEvidenceAsync(
                        job,
                        exchange,
                        designer,
                        jobs,
                        runner,
                        CancellationToken.None);
                    if (evidence.FinalImages.Count == 0 && evidence.Drafts.Count == 0)
                    {
                        throw new InvalidOperationException("No rendered final images or draft images could be loaded for this job.");
                    }
                    var (resultJson, costUsd) = await DesignerRetrospectiveRunner.ExecuteAsync(
                        evidence,
                        settings,
                        ct: CancellationToken.None);
                    community.CompleteJobRetrospective(
                        job.Id,
                        resultJson,
                        "",
                        costUsd,
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    Logger.Log($"UI designer retrospective completed for job {job.Id} ({designer.Label}, ${costUsd:F4}).");
                }
                catch (Exception ex)
                {
                    community.CompleteJobRetrospective(
                        job.Id,
                        "",
                        ex.Message,
                        0.0,
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    Logger.Log($"UI designer retrospective failed for job {job.Id} ({designer.Label}): {ex.Message}");
                }
            });

            return (true, record, null, null, 202);
        }

        private static async Task<DesignerRetrospectiveEvidence> BuildRetrospectiveEvidenceAsync(
            UiJob job,
            UiClaudePromptExchangeRecord? exchange,
            ManagerDefinition designer,
            UiJobRegistry jobs,
            UiJobRunner runner,
            CancellationToken ct)
        {
            var inputImages = new List<RewriteVisualInputImage>();
            for (var i = 0; i < job.InputImageCount; i++)
            {
                var loadedInput = await runner.TryGetImageBytesIncludingHostedAsync(job, "input", i, cancellationToken: ct);
                if (loadedInput == null || loadedInput.Value.Bytes.Length == 0) continue;
                var bytes = loadedInput.Value.Bytes;
                var mime = DescriberImageFormat.DetectMime(bytes);
                if (!mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase)) continue;
                var identified = Raster.Identify(bytes);
                var info = new UiGoalLoopImageInfo(mime, identified.Width, identified.Height, bytes.LongLength);
                var path = i < job.InputImagePaths.Count ? job.InputImagePaths[i] : "";
                inputImages.Add(new RewriteVisualInputImage(path, info, bytes, identified.Width, identified.Height));
            }

            var drafts = new List<DesignerRetrospectiveDraftSnapshot>();
            var selectedRound = 0;
            var stopReason = "";
            var commOutcome = "";
            var designBriefSummary = "";
            var draftCostUsd = 0.0;

            if (exchange != null
                && string.Equals(exchange.Purpose, RewriteVisualLoop.Purpose, StringComparison.Ordinal)
                && !string.IsNullOrWhiteSpace(exchange.RawResponse))
            {
                try
                {
                    using var doc = JsonDocument.Parse(exchange.RawResponse);
                    var root = doc.RootElement;
                    if (root.ValueKind == JsonValueKind.Object)
                    {
                        if (root.TryGetProperty("selectedRound", out var srEl) && srEl.TryGetInt32(out var sr) && sr > 0)
                            selectedRound = sr;
                        stopReason = RewriteVisualLoop.OptionalStringField(root, "stopReason");
                        commOutcome = RewriteVisualLoop.OptionalStringField(root, "communicationOutcome");
                        if (root.TryGetProperty("totalCostUsd", out var tcEl) && tcEl.TryGetDouble(out var tc) && double.IsFinite(tc) && tc > 0)
                            draftCostUsd = tc;

                        if (root.TryGetProperty("designBrief", out var dbEl) && dbEl.ValueKind == JsonValueKind.Object)
                        {
                            var bsb = new StringBuilder();
                            var goal = RewriteVisualLoop.OptionalStringField(dbEl, "communicationGoal");
                            if (goal.Length > 0) bsb.AppendLine($"Communication goal: {goal}");
                            if (dbEl.TryGetProperty("essentialBeats", out var ebEl) && ebEl.ValueKind == JsonValueKind.Array)
                            {
                                var beats = new List<string>();
                                foreach (var b in ebEl.EnumerateArray())
                                {
                                    if (b.ValueKind != JsonValueKind.Object) continue;
                                    var bid = RewriteVisualLoop.OptionalStringField(b, "id");
                                    var bmean = RewriteVisualLoop.OptionalStringField(b, "meaning");
                                    if (bmean.Length > 0) beats.Add(bid.Length > 0 ? $"{bid}: {bmean}" : bmean);
                                }
                                if (beats.Count > 0) bsb.AppendLine("Essential beats: " + string.Join("; ", beats));
                            }
                            var strat = RewriteVisualLoop.OptionalStringField(dbEl, "visualStrategy");
                            if (strat.Length > 0) bsb.AppendLine($"Visual strategy: {strat}");
                            designBriefSummary = bsb.ToString().Trim();
                        }

                        if (root.TryGetProperty("rounds", out var roundsEl) && roundsEl.ValueKind == JsonValueKind.Array)
                        {
                            var idx = 0;
                            foreach (var rEl in roundsEl.EnumerateArray())
                            {
                                idx++;
                                if (rEl.ValueKind != JsonValueKind.Object) continue;
                                var roundNum = rEl.TryGetProperty("round", out var rnEl) && rnEl.TryGetInt32(out var rn) && rn > 0 ? rn : idx;
                                var draftJobId = RewriteVisualLoop.OptionalStringField(rEl, "draftJobId");
                                var draftGen = RewriteVisualLoop.OptionalStringField(rEl, "draftGenerator");
                                var draftGenLabel = RewriteVisualLoop.OptionalStringField(rEl, "draftGeneratorLabel");
                                if (draftGenLabel.Length == 0 && draftGen.Length > 0)
                                    draftGenLabel = GeneratorPresentation.UiDisplayName(draftGen);
                                var promptBefore = RewriteVisualLoop.OptionalStringField(rEl, "promptBefore");
                                var wordsBefore = rEl.TryGetProperty("promptWordsBefore", out var wbEl) && wbEl.TryGetInt32(out var wb) && wb > 0
                                    ? wb
                                    : RewriteVisualLoop.CountWords(promptBefore);
                                var prefRound = rEl.TryGetProperty("preferredRound", out var prEl) && prEl.TryGetInt32(out var pr) && pr > 0
                                    ? pr
                                    : roundNum;

                                var naiveReadings = new List<(string ReviewerLabel, string Takeaway)>();
                                if (rEl.TryGetProperty("naiveReadings", out var nrEl) && nrEl.ValueKind == JsonValueKind.Array)
                                {
                                    foreach (var item in nrEl.EnumerateArray())
                                    {
                                        if (item.ValueKind != JsonValueKind.Object) continue;
                                        var rl = RewriteVisualLoop.OptionalStringField(item, "reviewerLabel");
                                        if (rl.Length == 0) rl = RewriteVisualLoop.OptionalStringField(item, "reviewerModel");
                                        var tw = RewriteVisualLoop.OptionalStringField(item, "takeaway");
                                        if (tw.Length > 0) naiveReadings.Add((rl.Length > 0 ? rl : "Viewer", tw));
                                    }
                                }

                                UiGoalLoopImageInfo? draftInfo = null;
                                byte[]? draftBytes = null;
                                if (draftJobId.Length > 0 && draftGen.Length > 0)
                                {
                                    var draftJob = jobs.Get(draftJobId);
                                    if (draftJob != null)
                                    {
                                        var loaded = await runner.TryGetImageBytesIncludingHostedAsync(draftJob, draftGen, 0, cancellationToken: ct);
                                        if (loaded != null && loaded.Value.Bytes.Length > 0)
                                        {
                                            var mime = DescriberImageFormat.DetectMime(loaded.Value.Bytes);
                                            if (mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase))
                                            {
                                                var identified = Raster.Identify(loaded.Value.Bytes);
                                                draftBytes = loaded.Value.Bytes;
                                                draftInfo = new UiGoalLoopImageInfo(mime, identified.Width, identified.Height, draftBytes.LongLength);
                                            }
                                        }
                                    }
                                }

                                drafts.Add(new DesignerRetrospectiveDraftSnapshot(
                                    Round: roundNum,
                                    DraftJobId: draftJobId,
                                    DraftGeneratorLabel: draftGenLabel.Length > 0 ? draftGenLabel : "Draft maker",
                                    PromptBefore: promptBefore,
                                    PromptWordsBefore: wordsBefore,
                                    Comparison: RewriteVisualLoop.OptionalStringField(rEl, "comparison"),
                                    Landed: RewriteVisualLoop.OptionalStringField(rEl, "landed"),
                                    Gaps: RewriteVisualLoop.OptionalStringField(rEl, "gaps"),
                                    CommunicationOutcome: RewriteVisualLoop.OptionalStringField(rEl, "communicationOutcome"),
                                    RevisionType: RewriteVisualLoop.OptionalStringField(rEl, "revisionType"),
                                    Hypothesis: RewriteVisualLoop.OptionalStringField(rEl, "hypothesis"),
                                    PreferredRound: prefRound,
                                    NaiveReadings: naiveReadings,
                                    ImageInfo: draftInfo,
                                    RawBytes: draftBytes));
                            }
                        }
                    }
                }
                catch (JsonException ex)
                {
                    Logger.Log($"UI designer retrospective: could not parse visual exchange {exchange.Id} RawResponse JSON: {ex.Message}");
                }
            }

            if (selectedRound <= 0 && drafts.Count > 0)
            {
                selectedRound = Math.Clamp(drafts[^1].PreferredRound, 1, drafts.Count);
            }

            var selectedTestedPrompt = selectedRound >= 1 && selectedRound <= drafts.Count
                ? drafts[selectedRound - 1].PromptBefore
                : (!string.IsNullOrWhiteSpace(exchange?.ResultPrompt) ? exchange!.ResultPrompt : (job.Prompt ?? ""));

            // Inspect durable job events for condensed prompts, final images, costs, and failed makers.
            var (events, _) = job.ReadFrom(0);
            var condensedByGen = new Dictionary<string, string>(StringComparer.Ordinal);
            var finalImages = new List<DesignerRetrospectiveFinalImage>();
            var failedMakers = new List<(string MakerKey, string MakerLabel, string Error)>();
            var finalRenderCostUsd = 0.0;

            foreach (var rawLine in events)
            {
                if (string.IsNullOrWhiteSpace(rawLine)) continue;
                using var evDoc = JsonDocument.Parse(rawLine);
                var root = evDoc.RootElement;
                var type = RewriteVisualLoop.OptionalStringField(root, "type");
                if (type == "accepted" && root.TryGetProperty("condensedPrompts", out var cpEl) && cpEl.ValueKind == JsonValueKind.Array)
                {
                    foreach (var cp in cpEl.EnumerateArray())
                    {
                        if (cp.ValueKind != JsonValueKind.Object) continue;
                        var cpPrompt = RewriteVisualLoop.OptionalStringField(cp, "prompt");
                        if (cpPrompt.Length == 0) continue;
                        if (cp.TryGetProperty("generators", out var gensEl) && gensEl.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var g in gensEl.EnumerateArray())
                            {
                                var gk = (g.GetString() ?? "").Trim();
                                if (gk.Length > 0) condensedByGen[gk] = cpPrompt;
                            }
                        }
                    }
                }
                else if (type == "gen-result")
                {
                    var genKey = RewriteVisualLoop.OptionalStringField(root, "gen");
                    if (genKey.Length == 0 || !UiJobRunner.IsImageGeneratorKey(genKey)) continue;
                    var genLabel = GeneratorPresentation.UiDisplayName(genKey);
                    var genCost = 0.0;
                    if (root.TryGetProperty("cost", out var costEl) && costEl.TryGetDouble(out var c) && double.IsFinite(c) && c > 0)
                    {
                        genCost = c;
                        finalRenderCostUsd += c;
                    }
                    var isOk = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
                    if (!isOk)
                    {
                        var err = RewriteVisualLoop.OptionalStringField(root, "error");
                        failedMakers.Add((genKey, genLabel, err.Length > 0 ? err : "Generation failed."));
                        continue;
                    }
                    var size = RewriteVisualLoop.OptionalStringField(root, "size");
                    var hasCondensed = condensedByGen.TryGetValue(genKey, out var effectivePrompt) && !string.IsNullOrWhiteSpace(effectivePrompt);
                    var usedPrompt = hasCondensed ? effectivePrompt! : (job.Prompt ?? "");
                    var imageCount = 0;
                    if (root.TryGetProperty("images", out var imgsEl) && imgsEl.ValueKind == JsonValueKind.Array)
                    {
                        imageCount = imgsEl.GetArrayLength();
                    }
                    for (var imgIdx = 0; imgIdx < imageCount; imgIdx++)
                    {
                        var loaded = await runner.TryGetImageBytesIncludingHostedAsync(job, genKey, imgIdx, cancellationToken: ct);
                        if (loaded == null || loaded.Value.Bytes.Length == 0) continue;
                        var bytes = loaded.Value.Bytes;
                        var mime = DescriberImageFormat.DetectMime(bytes);
                        if (!mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase)) continue;
                        var identified = Raster.Identify(bytes);
                        var info = new UiGoalLoopImageInfo(mime, identified.Width, identified.Height, bytes.LongLength);
                        var localUrl = $"/api/jobs/{Uri.EscapeDataString(job.Id)}/images/{Uri.EscapeDataString(genKey)}/{imgIdx}";
                        finalImages.Add(new DesignerRetrospectiveFinalImage(
                            MakerKey: genKey,
                            MakerLabel: imageCount > 1 ? $"{genLabel} #{imgIdx + 1}" : genLabel,
                            Index: imgIdx,
                            ImageUrl: localUrl,
                            ThumbUrl: localUrl + "?thumb=1",
                            Size: size.Length > 0 ? size : $"{identified.Width}x{identified.Height}",
                            CostUsd: imageCount > 0 ? genCost / imageCount : genCost,
                            EffectivePrompt: usedPrompt,
                            WasCondensed: hasCondensed,
                            ImageInfo: info,
                            RawBytes: bytes));
                    }
                }
            }

            var originalPrompt = !string.IsNullOrWhiteSpace(exchange?.OriginalPrompt)
                ? exchange!.OriginalPrompt
                : (job.Rewrite?.SourcePrompt ?? "");
            var instruction = !string.IsNullOrWhiteSpace(exchange?.Instruction)
                ? exchange!.Instruction
                : (job.Rewrite?.Instruction ?? "");
            var userEdited = !string.Equals((job.Prompt ?? "").Trim(), (selectedTestedPrompt ?? "").Trim(), StringComparison.Ordinal);

            return new DesignerRetrospectiveEvidence(
                JobId: job.Id,
                ExchangeId: job.Rewrite?.ExchangeId ?? "",
                OriginalDesigner: designer,
                Reviewer: designer,
                OriginalPrompt: originalPrompt,
                Instruction: instruction,
                SelectedTestedPrompt: selectedTestedPrompt ?? "",
                SelectedRound: selectedRound,
                FinalSubmittedPrompt: job.Prompt ?? "",
                UserEditedFinalPrompt: userEdited,
                DesignBriefSummary: designBriefSummary,
                StopReason: stopReason,
                CommunicationOutcome: commOutcome,
                DraftCostUsd: draftCostUsd,
                FinalRenderCostUsd: finalRenderCostUsd,
                InputImages: inputImages,
                Drafts: drafts,
                FinalImages: finalImages,
                FailedMakers: failedMakers);
        }

        // Owner of stored Claude prompt exchanges: the login when signed in,
        // otherwise the resolved creator name.
        private static string PromptExchangeIdentityKey(string authUser, string actorDisplay)
            => authUser.Length > 0
                ? "login:" + authUser
                : "display:" + actorDisplay.ToUpperInvariant();

    }
}
