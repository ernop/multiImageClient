"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const scriptSource = fs.readFileSync(
  path.join(__dirname, "..", "wwwroot", "environment-storage.js"),
  "utf8"
);

function makeMemoryStorage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key(index) { return Array.from(data.keys())[index] ?? null; },
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(String(key), String(value)); },
    removeItem(key) { data.delete(String(key)); },
    clear() { data.clear(); },
  };
}

function loadEnvironmentStorage(fetchHandler, envOverrides = {}) {
  const calls = [];
  let reloads = 0;
  const location = {
    href: "https://example.test/env-path/",
    reload() { reloads += 1; },
    assign() {},
  };
  const document = {
    title: "",
    head: { append() {} },
    createElement() { return { textContent: "", style: {} }; },
    getElementById() { return null; },
    querySelector() { return null; },
  };
  const window = {
    MicEnvironment: {
      id: "original",
      name: "Test Env",
      user: "ernie",
      role: "admin",
      identity: "deadbeef0123456789abcdef01234567",
      legacyStorage: true,
      goalLoops: true,
      video: true,
      promptRewrite: true,
      vibecodersSharing: true,
      nightFilter: true,
      ...envOverrides,
    },
    localStorage: makeMemoryStorage(),
    sessionStorage: makeMemoryStorage(),
    addEventListener() {},
    fetch: async (input, init) => {
      calls.push({ input, init });
      return fetchHandler(input, init);
    },
  };
  const context = vm.createContext({
    window,
    document,
    location,
    URL,
    Headers,
    Request,
    Response,
    Object,
    Array,
    String,
    Error,
  });
  vm.runInContext(scriptSource, context, { filename: "environment-storage.js" });
  return {
    fetch: window.fetch,
    calls,
    reloads: () => reloads,
    identity: window.MicEnvironment.identity,
  };
}

test("same-origin api fetches attach X-Mic-Identity; non-api and cross-origin do not", async () => {
  const h = loadEnvironmentStorage(async () => new Response("{}", { status: 200 }));

  await h.fetch("api/config");
  await h.fetch("index.html");
  await h.fetch("https://other.test/env-path/api/config");

  assert.equal(h.calls.length, 3);
  assert.equal(h.calls[0].init.headers.get("X-Mic-Identity"), h.identity);
  assert.equal(h.calls[1].init, undefined);
  assert.equal(h.calls[2].init, undefined);
  assert.equal(h.reloads(), 0);
});

test("stale clientInstance 401 from /api/events/poll does not trigger location.reload()", async () => {
  const h = loadEnvironmentStorage(async () => new Response(
    JSON.stringify({ error: "client reload required" }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "X-Mic-Client-Instance-Stale": "1",
      },
    }
  ));

  const resp = await h.fetch("api/events/poll?cursor=0&clientInstance=stale");

  assert.equal(resp.status, 401);
  assert.equal(resp.headers.get("X-Mic-Client-Instance-Stale"), "1");
  assert.equal(h.reloads(), 0, "adoptRestartedServerProcess must be allowed to handle same-build wakeups");
});

test("auth or identity 401 without X-Mic-Client-Instance-Stale=1 reloads immediately", async () => {
  for (const headers of [
    {},
    { "X-Mic-Client-Instance-Stale": "0" },
    { "X-Mic-Client-Instance-Stale": "true" },
  ]) {
    const h = loadEnvironmentStorage(async () => new Response(
      JSON.stringify({ error: "not logged in" }),
      { status: 401, headers }
    ));

    const resp = await h.fetch("api/events/poll?cursor=0&clientInstance=any");

    assert.equal(resp.status, 401);
    assert.equal(h.reloads(), 1, `expected reload for headers ${JSON.stringify(headers)}`);
  }
});

test("non-401 API responses never trigger location.reload()", async () => {
  for (const status of [200, 403, 502]) {
    const h = loadEnvironmentStorage(async () => new Response("{}", { status }));
    const resp = await h.fetch("api/config");
    assert.equal(resp.status, status);
    assert.equal(h.reloads(), 0);
  }
});
