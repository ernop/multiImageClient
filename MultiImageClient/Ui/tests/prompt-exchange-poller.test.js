"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const poller = require("../wwwroot/prompt-exchange-poller.js");

function jsonResponse(body, status = 200) {
  const raw = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return raw; },
  };
}

function htmlResponse(html, status) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return html; },
  };
}

test("polls pending then succeeds and clears active state", async () => {
  const replies = [
    jsonResponse({ exchangeId: "ex-1", status: "pending" }),
    jsonResponse({ exchangeId: "ex-1", status: "pending" }),
    jsonResponse({ exchangeId: "ex-1", status: "succeeded", resultPrompt: "Done" }),
  ];
  let idx = 0;
  let activeDuringFetch = false;

  const record = await poller.poll({
    url: "/api/prompt/exchange/ex-1",
    pollIntervalMs: 1,
    fetchImpl: async () => {
      activeDuringFetch = poller.hasActivePolls();
      return replies[idx++];
    },
  });

  assert.equal(activeDuringFetch, true);
  assert.equal(poller.hasActivePolls(), false);
  assert.equal(record.status, "succeeded");
  assert.equal(record.resultPrompt, "Done");
  assert.equal(idx, 3);
});

test("survives repeated NetworkError drops and transient 502s without failing", async () => {
  const steps = [
    () => jsonResponse({ exchangeId: "ex-2", status: "pending" }),
    () => { throw new TypeError("NetworkError when attempting to fetch resource."); },
    () => { throw new TypeError("NetworkError when attempting to fetch resource."); },
    () => htmlResponse("<html>502 Bad Gateway</html>", 502),
    () => jsonResponse({ exchangeId: "ex-2", status: "succeeded", imageCount: 3, images: [] }),
  ];
  let idx = 0;
  const reconnectTransitions = [];

  const record = await poller.poll({
    url: "/api/prompt/split/ex-2",
    pollIntervalMs: 1,
    retryBaseMs: 1,
    maxBackoffMs: 2,
    fetchImpl: async () => steps[idx++](),
    onReconnectState: (state) => reconnectTransitions.push(state),
  });

  assert.equal(record.status, "succeeded");
  assert.equal(record.imageCount, 3);
  assert.deepEqual(reconnectTransitions, [true, false]);
  assert.equal(poller.hasActivePolls(), false);
});

test("surfaces server failure with provider hint metadata", async () => {
  await assert.rejects(
    () => poller.poll({
      url: "/api/prompt/split/ex-fail",
      pollIntervalMs: 1,
      fetchImpl: async () => jsonResponse({
        exchangeId: "ex-fail",
        status: "failed",
        error: "Insufficient quota",
        errorHint: "Check billing.",
        errorHintUrl: "https://platform.openai.com/settings/organization/billing/overview",
      }),
    }),
    (err) => {
      assert.equal(err.message, "Insufficient quota");
      assert.equal(err.providerHint, "Check billing.");
      assert.equal(err.providerHintUrl, "https://platform.openai.com/settings/organization/billing/overview");
      return true;
    },
  );
  assert.equal(poller.hasActivePolls(), false);
});

test("treats server-reported cancellation as AbortError", async () => {
  await assert.rejects(
    () => poller.poll({
      url: "/api/prompt/split/ex-cancel",
      pollIntervalMs: 1,
      fetchImpl: async () => jsonResponse({
        exchangeId: "ex-cancel",
        status: "failed",
        cancelled: true,
        error: "The split was cancelled before GPT-6.3 Astra replied.",
      }),
    }),
    (err) => err.name === "AbortError" && err.cancelledByServer === true,
  );
});

test("pauses when tabActivity blocks polling and resumes immediately on wakeAll", async () => {
  let allowPoll = false;
  let calls = 0;

  const promise = poller.poll({
    url: "/api/prompt/exchange/ex-idle",
    pollIntervalMs: 1,
    tabActivity: { shouldPoll: () => allowPoll },
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ exchangeId: "ex-idle", status: "succeeded", resultPrompt: "Awake" });
    },
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(calls, 0);
  assert.equal(poller.hasActivePolls(), true);

  allowPoll = true;
  poller.wakeAll();

  const record = await promise;
  assert.equal(calls, 1);
  assert.equal(record.resultPrompt, "Awake");
  assert.equal(poller.hasActivePolls(), false);
});

test("stops immediately when AbortSignal fires during backoff", async () => {
  const controller = new AbortController();
  const promise = poller.poll({
    url: "/api/prompt/split/ex-abort",
    pollIntervalMs: 60_000,
    retryBaseMs: 60_000,
    maxBackoffMs: 60_000,
    signal: controller.signal,
    fetchImpl: async () => {
      throw new TypeError("NetworkError when attempting to fetch resource.");
    },
  });

  await new Promise((r) => setTimeout(r, 15));
  controller.abort();

  await assert.rejects(() => promise, (err) => err.name === "AbortError");
  assert.equal(poller.hasActivePolls(), false);
});

test("parseJsonResponse formats HTML proxy errors safely", async () => {
  const parsed = await poller.parseJsonResponse(htmlResponse("<html><body>502 Bad Gateway</body></html>", 502));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.json, false);
  assert.equal(parsed.code, "non_json_response");
  assert.match(parsed.error, /HTTP 502/);
});
