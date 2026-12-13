"use strict";

// Polls server-owned prompt exchanges (split, rewrite/advice, condense) after
// POST acceptance. Transient network drops, mobile IP changes, and proxy 502/503/504
// blips pause and retry automatically instead of failing the running task.
// Respects MultiImageTabActivity idle limits and wakes immediately on tab reveal
// or browser online events.
(function publishPromptExchangePoller(root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MultiImagePromptExchangePoller = api;
  }
})(typeof globalThis === "object" ? globalThis : this, function createPromptExchangePollerModule(root) {
  const DefaultPollIntervalMs = 1200;
  const DefaultRetryBaseMs = 2000;
  const DefaultMaxBackoffMs = 5000;
  const TransientStatuses = new Set([0, 429, 502, 503, 504]);

  const activeWaiters = new Set();
  const activeCountListeners = new Set();
  let browserListenersWired = false;

  function notifyActiveCount() {
    for (const listener of activeCountListeners) {
      try {
        listener(activeWaiters.size);
      } catch {
        // Never break polling because a UI listener threw.
      }
    }
  }

  function wakeAll() {
    for (const waiter of [...activeWaiters]) {
      waiter.wake();
    }
  }

  function ensureBrowserWakeListeners() {
    if (browserListenersWired) return;
    browserListenersWired = true;
    if (typeof root?.addEventListener === "function") {
      root.addEventListener("online", wakeAll);
    }
    if (typeof root?.document?.addEventListener === "function") {
      root.document.addEventListener("visibilitychange", () => {
        if (!root.document.hidden) wakeAll();
      });
    }
  }

  function makeAbortError(message = "Aborted") {
    const err = new Error(message);
    err.name = "AbortError";
    return err;
  }

  async function parseJsonResponse(resp) {
    let rawText = "";
    try {
      rawText = await resp.text();
    } catch {
      rawText = "";
    }
    const trimmed = rawText.trim();
    if (trimmed.length > 0) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return {
            ok: resp.ok,
            status: resp.status,
            json: true,
            data: parsed,
            error: typeof parsed.error === "string" ? parsed.error : "",
            code: typeof parsed.code === "string" ? parsed.code : "",
          };
        }
      } catch {
        // Fall through to structured non-JSON diagnostics.
      }
    }
    let message;
    if (resp.status === 413) {
      message = "The request is too large for the server (HTTP 413).";
    } else if (resp.status === 400) {
      message = "The server or proxy rejected this request (HTTP 400, non-JSON response). Try again or reload the page.";
    } else if (resp.status === 502 || resp.status === 503 || resp.status === 504) {
      message = `The server is temporarily unavailable (HTTP ${resp.status}).`;
    } else if (resp.ok) {
      message = `Server returned an unexpected non-JSON response (HTTP ${resp.status}).`;
    } else {
      message = `Server returned HTTP ${resp.status} (non-JSON response).`;
    }
    return {
      ok: false,
      status: resp.status,
      json: false,
      data: null,
      error: message,
      code: "non_json_response",
    };
  }

  function sleepUntil(ms, signal, waiter, setTimeoutImpl, clearTimeoutImpl) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(makeAbortError());
        return;
      }
      let settled = false;
      let timerId = null;

      const finish = (isAbort) => {
        if (settled) return;
        settled = true;
        if (timerId !== null) {
          clearTimeoutImpl(timerId);
          timerId = null;
        }
        waiter.wake = () => {};
        if (signal) signal.removeEventListener("abort", onAbort);
        if (isAbort) reject(makeAbortError());
        else resolve();
      };

      const onAbort = () => finish(true);
      waiter.wake = () => finish(false);
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      if (Number.isFinite(ms)) {
        timerId = setTimeoutImpl(() => finish(false), Math.max(0, ms));
      }
    });
  }

  async function poll({
    url,
    signal = null,
    fetchImpl = (...args) => root.fetch(...args),
    tabActivity = root?.MultiImageTabActivity || null,
    pollIntervalMs = DefaultPollIntervalMs,
    retryBaseMs = DefaultRetryBaseMs,
    maxBackoffMs = DefaultMaxBackoffMs,
    setTimeoutImpl = (...args) => setTimeout(...args),
    clearTimeoutImpl = (id) => clearTimeout(id),
    onReconnectState = null,
    onUnauthorized = null,
    onPending = null,
  }) {
    if (!url) throw new Error("Poll URL is required.");
    ensureBrowserWakeListeners();

    const waiter = { wake: () => {} };
    activeWaiters.add(waiter);
    notifyActiveCount();

    let consecutiveTransientErrors = 0;
    let reconnecting = false;

    const setReconnecting = (next) => {
      if (reconnecting === next) return;
      reconnecting = next;
      try {
        onReconnectState?.(next);
      } catch {
        // Keep polling even if a status callback throws.
      }
    };

    try {
      while (true) {
        if (signal?.aborted) throw makeAbortError();

        if (tabActivity && typeof tabActivity.shouldPoll === "function" && !tabActivity.shouldPoll()) {
          await sleepUntil(Infinity, signal, waiter, setTimeoutImpl, clearTimeoutImpl);
          continue;
        }

        let response;
        try {
          response = await fetchImpl(url, signal ? { signal } : undefined);
        } catch (err) {
          if (signal?.aborted || err?.name === "AbortError") {
            throw makeAbortError();
          }
          consecutiveTransientErrors += 1;
          setReconnecting(true);
          const delay = Math.min(maxBackoffMs, retryBaseMs + (consecutiveTransientErrors - 1) * 1000);
          await sleepUntil(delay, signal, waiter, setTimeoutImpl, clearTimeoutImpl);
          continue;
        }

        if (response.status === 401) {
          if (typeof onUnauthorized === "function") {
            onUnauthorized();
          } else if (root?.location?.reload) {
            root.location.reload();
          }
          throw new Error("Sign in again.");
        }

        if (TransientStatuses.has(response.status)) {
          consecutiveTransientErrors += 1;
          setReconnecting(true);
          const delay = Math.min(maxBackoffMs, retryBaseMs + (consecutiveTransientErrors - 1) * 1000);
          await sleepUntil(delay, signal, waiter, setTimeoutImpl, clearTimeoutImpl);
          continue;
        }

        const parsed = await parseJsonResponse(response);
        if (!parsed.ok) {
          if (!parsed.json && TransientStatuses.has(parsed.status)) {
            consecutiveTransientErrors += 1;
            setReconnecting(true);
            const delay = Math.min(maxBackoffMs, retryBaseMs + (consecutiveTransientErrors - 1) * 1000);
            await sleepUntil(delay, signal, waiter, setTimeoutImpl, clearTimeoutImpl);
            continue;
          }
          const fatal = new Error(parsed.error || `HTTP ${parsed.status}`);
          fatal.status = parsed.status;
          fatal.code = parsed.code;
          throw fatal;
        }

        consecutiveTransientErrors = 0;
        setReconnecting(false);

        const record = parsed.data;
        if (record.status === "succeeded") {
          return record;
        }
        if (record.status === "failed") {
          if (record.cancelled) {
            const cancelledErr = makeAbortError(record.error || "Cancelled.");
            cancelledErr.cancelledByServer = true;
            throw cancelledErr;
          }
          const failure = new Error(record.error || "Text model request failed.");
          failure.providerHint = record.errorHint || "";
          failure.providerHintUrl = record.errorHintUrl || "";
          failure.exchangeId = record.exchangeId || "";
          throw failure;
        }

        try {
          onPending?.(record);
        } catch {
          // Ignore UI callback errors while polling.
        }
        await sleepUntil(pollIntervalMs, signal, waiter, setTimeoutImpl, clearTimeoutImpl);
      }
    } finally {
      activeWaiters.delete(waiter);
      notifyActiveCount();
    }
  }

  return Object.freeze({
    DefaultPollIntervalMs,
    DefaultRetryBaseMs,
    DefaultMaxBackoffMs,
    parseJsonResponse,
    poll,
    wakeAll,
    hasActivePolls: () => activeWaiters.size > 0,
    onActiveCountChange(listener) {
      activeCountListeners.add(listener);
      return () => activeCountListeners.delete(listener);
    },
  });
});
