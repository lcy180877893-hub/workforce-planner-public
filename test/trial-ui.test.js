import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { buildWorkforceUI, WORKFORCE_UI_URI, WORKFORCE_UI_MIME, uiResourceMetadata } from "../src/trial/chatgpt-ui.js";

const adapter = await readFile(new URL("../src/trial/ui/chatgpt-ui.js", import.meta.url), "utf8");
const actor = (id = "me") => ({
  account: { id, canEditProductivity: true, productivityScope: "personal" },
  trialVersion: "0.21.0",
});
const payload = {
  project: {
    startDate: "2026-10-01", endDate: "2026-11-01",
    optimization: { maxSegments: 4, maxPeople: 20, segmentIds: ["a", "b"] },
  },
  workItems: [{ itemId: "a", activityId: "one", division: "主体", quantity: 12, unit: "m" }],
};
const plan = {
  ...payload, requestId: "req1", workflow: { fingerprint: "fp" }, summary: {}, planOptions: [],
  history: { id: "snap" },
};
const history = { record: { id: "snap", plan } };

function simulate(profile = actor(), initial, state = {}) {
  let page = "planner";
  let listener;
  let fallback;
  const calls = [], messages = [], drafts = [], plans = [], records = [];
  const node = (tag) => ({
    tag, children: [], classList: { add() {} }, setAttribute() {}, addEventListener() {},
    remove() {}, append(...items) { this.children.push(...items); },
    prepend(...items) { this.children.unshift(...items); },
    after(item) { fallback = item; },
    replaceChildren(...items) { this.children = items; },
    querySelector(tag) { return this.children.find(child => child.tag === tag); },
  });
  const elements = new Map();
  const document = {
    body: node("body"), addEventListener() {}, createElement: node,
    querySelector(css) {
      if (css === ".tab.is-active") return { dataset: { tab: page } };
      if (css === "#workforce-send-fallback") return fallback;
      const tab = css.match(/\.tab\[data-tab="(.+)"\]/)?.[1];
      if (tab) return { click() { page = tab; } };
      if (!elements.has(css)) elements.set(css, node(css));
      return elements.get(css);
    },
  };
  const host = {
    ready: Promise.resolve({ connected: true }),
    onToolResult(handler) {
      listener = handler;
      if (initial) handler({ structuredContent: initial });
    },
    getState() { return state; }, setState(patch) { Object.assign(state, patch); },
    clearState() { state = {}; },
    async callTool(name, args) {
      calls.push({ name, args });
      const data = {
        list_productivity: { items: [{ id: "fresh" }] },
        get_workforce_history: history,
        prepare_project_review: { fingerprint: "fp", recommendation: { order: ["a"] } },
        view_field_progress: { revision: "r1" }, field_progress: { revision: "r2" },
      }[name];
      const envelope = { structuredContent: { ...profile, ...data } };
      listener(envelope);
      return envelope;
    },
    async sendMessage(text) { messages.push(text); },
  };
  const controller = {
    captureDraft: () => ({}), collectPlan: () => payload, restoreDraft: draft => drafts.push(draft),
    showHistoryRecord: record => records.push(record), renderPlan: result => plans.push(result),
  };
  const sandbox = { document, workforceHost: host, crypto: { randomUUID: () => "req1" }, setTimeout, clearTimeout };
  vm.runInNewContext(adapter, sandbox);
  const ui = sandbox.workforceUI;
  return {
    calls, messages, drafts, plans, records, ui, host, page: () => page, init: () => ui.initialize(controller),
    switchTo: next => { profile = next; }, emit: value => listener({ structuredContent: value }),
  };
}

test("trial bundle is a versioned, self-contained MCP resource with all five sections", async () => {
  const html = await buildWorkforceUI();
  assert.equal(WORKFORCE_UI_URI, "ui://workforce/account-trial-v0.21.0.html");
  assert.equal(WORKFORCE_UI_MIME, "text/html;profile=mcp-app");
  assert.deepEqual(uiResourceMetadata.ui.csp, { connectDomains: [], resourceDomains: [], frameDomains: [] });
  assert.deepEqual([...html.matchAll(/<button [^>]*data-tab="(\w+)"/g)].map(m => m[1]),
    ["planner", "progress", "ratios", "history", "library"]);
  for (const text of ["账号试用版 v0.21.0", "分段流水", "关键线路", "资源", "横道图", "柱状图", "现场照片", "确认", "7 天"]) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(!/localStorage|sessionStorage|widgetState|setWidgetState|fetch\(|localhost|<script[^>]*src=|<link rel="stylesheet"/i.test(html));
  const scripts = [...html.matchAll(/<script>([\s\S]+?)<\/script>/g)];
  assert.equal(scripts.length, 4);
  for (const [, code] of scripts) new vm.Script(code);
});

test("only a verified trial profile can open and re-read the current catalog", async () => {
  for (const invalid of [{}, { ...actor(), trialVersion: "0.20.0" }, { ...actor(), accessMode: "guest" }]) {
    const guest = simulate(invalid);
    await assert.rejects(guest.init(), /未获/);
    assert.deepEqual(guest.calls.map(e => e.name), ["get_current_profile"]);
  }
  const app = simulate(actor(), { ...actor(), ui: { page: "progress" }, bootstrap: { items: [{ id: "stale" }] } });
  const library = await app.ui.api("/api/productivity");
  await app.init();
  assert.equal(app.page(), "progress");
  assert.equal(library.items[0].id, "fresh");
  assert.deepEqual(app.calls.map(e => e.name), ["get_current_profile", "list_productivity"]);
  await assert.rejects(app.ui.api("/api/web-only"), /不支持/);
});

test("old cards, drafts, settings and delayed results from another account are ignored", async () => {
  const app = simulate(actor(), { ...actor("other"), ...history }, {
    workforceAccountId: "other", trialVersion: "0.21.0", workforceDraft: {}, workforceSettings: { secret: "test" },
  });
  await app.init();
  app.emit({ ...actor("other"), ...plan });
  app.emit({ ...actor("other"), ...history });
  assert.equal(app.ui.storage.getItem("secret"), null);
  assert.equal(app.drafts.length + app.records.length + app.plans.length, 0);
  await app.ui.api("/api/workforce-history/snap");
  assert.equal(app.records[0].id, "snap");
  assert.equal(app.page(), "history");
});

test("legacy open_workforce_planner is only a tab hint after live trial profile verification", async () => {
  const open = { account: actor().account, ui: { page: "history" }, bootstrap: { productivity: [], history: [] } };
  const app = simulate(actor(), open);
  assert.equal(app.page(), "planner");
  await app.init();
  assert.equal(app.page(), "history");
  assert.equal(app.records.length, 0);
  for (const invalid of [{ ...open, account: actor("other").account }, { ...open, ...history }]) {
    const other = simulate(actor(), invalid);
    await other.init();
    assert.equal(other.page(), "planner");
    assert.equal(other.records.length, 0);
  }
});

test("scope and profile are rechecked before every mutation and photo prompt", async () => {
  for (const mutate of [
    ui => ui.api("/api/productivity/one", { method: "PUT", body: "{}" }),
    ui => ui.api("/api/productivity/one", { method: "DELETE" }),
    ui => ui.api("/api/workforce-history/snap", { method: "DELETE" }),
    ui => ui.progress("field_progress", { action: "confirm" }),
    ui => ui.sendPhotoPrompt("test"),
  ]) {
    const app = simulate();
    await app.init();
    app.switchTo(actor("other"));
    await assert.rejects(mutate(app.ui), /账号已经切换/);
    assert.deepEqual(app.calls.map(e => e.name), ["get_current_profile", "get_current_profile"]);
    assert.equal(app.messages.length, 0);
    assert.deepEqual(app.host.getState(), {});
  }
  const profile = actor();
  profile.account.productivityScope = "shared";
  const readOnly = simulate(profile);
  await readOnly.init();
  await assert.rejects(readOnly.ui.api("/api/productivity", { method: "POST", body: "{}" }), /编辑权限/);
});

test("construction review, photo operations and results stay within the current ChatGPT app", async () => {
  const app = simulate();
  await app.init();
  const review = await app.ui.api("/api/construction-sequence", { method: "POST", body: JSON.stringify(payload) });
  assert.equal(review.order[0], "a");
  assert.equal((await app.ui.progress("view_field_progress", { action: "read" })).revision, "r1");
  assert.equal((await app.ui.progress("field_progress", { action: "confirm" })).revision, "r2");
  await app.ui.requestPlan(payload);
  assert.equal(app.messages.length, 1);
  assert.deepEqual(app.calls.map(e => e.name), [
    "get_current_profile", "prepare_project_review", "view_field_progress",
    "get_current_profile", "field_progress", "prepare_project_review",
  ]);
  assert.match(app.messages[0], /generate_workforce_plan/);
  assert.match(app.messages[0], /"maxSegments": 4/);
  assert.match(app.messages[0], /"maxPeople": 20/);
  assert.ok(!app.calls.some(e => e.name === "generate_workforce_plan"));
  app.emit({ ...actor("other"), ...plan });
  assert.equal(app.plans.length, 0);
  app.emit({ ...actor(), ...plan });
  app.emit({ ...actor(), ...plan });
  assert.equal(app.plans.length, 1);
  assert.equal(app.plans[0].account, undefined);
  assert.equal(app.plans[0].requestId, "req1");
});

test("editing a personal catalog item invalidates previously prepared requests", async () => {
  const app = simulate();
  await app.init();
  await app.ui.requestPlan(payload);
  await app.ui.api("/api/productivity/one", { method: "PUT", body: JSON.stringify({ name: "test" }) });
  const call = app.calls.at(-1);
  assert.equal(call.name, "upsert_productivity");
  assert.equal(call.args.id, "one");
  assert.equal(app.host.getState().workforcePending, null);
  app.emit({ ...actor(), ...plan });
  assert.equal(app.plans.length, 0);
});

test("MCP bridge uses only the current host, with panel-scoped drafts and no legacy widget state", async () => {
  const bridge = await readFile(new URL("../src/trial/ui/chatgpt-bridge.js", import.meta.url), "utf8");
  const origin = "https://chatgpt.com";
  const listeners = {};
  const calls = [];
  const parent = {
    postMessage(request, target) {
      assert.equal(target, origin);
      calls.push(request);
      if (!request.id) return;
      const respond = (sender, source, result) => listeners.message({
        origin: sender, source, data: { jsonrpc: "2.0", id: request.id, result },
      });
      queueMicrotask(() => {
        respond("https://unrelated.invalid", parent, { structuredContent: actor("other") });
        respond(origin, {}, { structuredContent: actor("other") });
        respond(origin, parent, { structuredContent: actor() });
      });
    },
  };
  const window = {
    parent, location: { ancestorOrigins: [origin] }, setTimeout, clearTimeout,
    addEventListener(name, listener) { listeners[name] = listener; },
    openai: {
      get widgetState() { assert.fail("legacy state read"); },
      setWidgetState() { assert.fail("persistent state write"); },
      callTool() { assert.fail("unexpected duplicate transport"); },
    },
  };
  vm.runInNewContext(bridge, { window, document: {}, URL });
  const host = window.workforceHost;
  assert.equal((await host.ready).mode, "mcp-apps");
  host.setState({ draft: "test" });
  assert.equal(host.getState().draft, "test");
  assert.equal((await host.callTool("get_current_profile")).structuredContent.account.id, "me");
  assert.deepEqual(calls.map(r => r.method), ["ui/initialize", "ui/notifications/initialized", "tools/call"]);
  assert.equal(calls[0].params.appInfo.version, "0.21.0");
  assert.equal(calls[2].params.name, "get_current_profile");
  host.clearState();
  assert.equal(host.getState().draft, undefined);
});
