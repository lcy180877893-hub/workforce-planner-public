import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { WORKFORCE_UI_URI as trialUri } from "../src/trial/chatgpt-ui.js";
import { PGlite } from "@electric-sql/pglite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from "jose";
import release from "../package.json" with { type: "json" };
import { createPublicApp, createPublicPool } from "../src/public-server.js";
import { createPublicAuth, loadPublicConfig, principalFromClaims } from "../src/public-auth.js";
import { migrateDatabase, PostgresProductivityStore, PostgresPersonalProductivityStore, seedPublicProductivity } from "../src/cloud-stores.js";

const config = loadPublicConfig({
  PUBLIC_ORIGIN: "https://workforce.example", AUTH0_ISSUER_BASE_URL: "https://synthetic.auth0.com",
  AUTH0_CLIENT_ID: "synthetic-client", AUTH0_CLIENT_SECRET: "synthetic-not-a-real-secret",
  SESSION_SECRET: "synthetic-session-secret-at-least-32-bytes", DATABASE_URL: "postgresql://test:test@localhost/test",
  ADMIN_SUBJECTS: "auth0|admin",
});
const keys = await generateKeyPair("RS256");
const jwk = await exportJWK(keys.publicKey);
const keySet = createLocalJWKSet({ keys: [{ ...jwk, kid: "synthetic-key", alg: "RS256", use: "sig" }] });
const csrf = "S".repeat(43);
const definitions = [
  { id: "synthetic-steel", name: "人工测试钢筋绑扎", division: "主体结构工程", subitem: "钢筋工程", category: "钢筋工", unit: "t", output: 10, crew: { 钢筋工: 4 } },
  { id: "synthetic-pour", name: "人工测试混凝土浇筑", division: "主体结构工程", subitem: "混凝土工程", category: "混凝土工", unit: "m³", output: 100, crew: { 混凝土工: 4 } },
].map((entry) => ({ ...entry, mode: "crew_day", status: "confirmed", workContent: entry.name }));

async function token(subject = "auth0|alice", scope = "workforce:read workforce:write", audience = config.audience, client = {}) {
  return new SignJWT({ ...client, scope, name: `Synthetic ${subject}`, isAdmin: true, roles: ["admin"] })
    .setProtectedHeader({ alg: "RS256", kid: "synthetic-key" }).setIssuer(config.issuer)
    .setAudience(audience).setSubject(subject).setIssuedAt().setExpirationTime("5m").sign(keys.privateKey);
}

async function fixture(t, { sessionSubject = null, trialBinding = null } = {}) {
  // Real PostgreSQL SQL with an exclusive single-backend pool lease. This does
  // not claim to simulate independent PostgreSQL backend lock scheduling.
  const database = await PGlite.create();
  let pending = Promise.resolve();
  async function lease() {
    const previous = pending; let release;
    pending = new Promise((resolve) => { release = resolve; });
    await previous; return release;
  }
  const execute = async (sql, values) => sql.includes("CREATE TABLE IF NOT EXISTS")
    ? (await database.exec(sql)).at(-1) : database.query(sql, values);
  const pool = {
    async connect() { const release = await lease(); return { query: execute, release }; },
    async query(sql, values) { const release = await lease(); try { return await execute(sql, values); } finally { release(); } },
  };
  await migrateDatabase(pool);
  const admin = new PostgresProductivityStore(pool, { isAdmin: true });
  for (const definition of definitions) await admin.upsert(definition);
  // Only an injected SDK double can establish fixture cookies. There is no
  // production switch, header or request field that bypasses OIDC verification.
  const auth = createPublicAuth({ ...config, trialBinding }, { jwtKeySet: keySet, oidcFactory: (options) => (req, _res, next) => {
    if (sessionSubject) {
      req[options.session.name] = { workforceCsrf: csrf };
      req.oidc = { isAuthenticated: () => true, idTokenClaims: { iss: config.issuer, sub: sessionSubject, name: "Synthetic cookie user" } };
    }
    next();
  } });
  const app = createPublicApp({ config, pool, auth });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await database.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function call(path, { bearer, method = "GET", body, headers = {}, redirect = "follow" } = {}) {
    const response = await fetch(origin + path, { method, redirect, headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...headers,
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const raw = await response.text();
    return { status: response.status, headers: response.headers, raw,
      body: response.headers.get("content-type")?.includes("application/json") ? JSON.parse(raw) : raw };
  }
  return { call, pool, origin };
}

function projectInput() {
  return { project: { name: "合成多账号项目", context: "整体施工，不分区流水；其他准备工作已完成", startDate: "2026-10-01", endDate: "2026-11-01" },
    workItems: [
      { itemId: "steel-work", divisionId: "structure", subitemId: "steel-sub", activityId: "synthetic-steel", quantity: 20, unit: "t" },
      { itemId: "pour-work", divisionId: "structure", subitemId: "pour-sub", activityId: "synthetic-pour", quantity: 100, unit: "m³" },
    ] };
}
function review(context) {
  return { fingerprint: context.fingerprint, summary: "合成测试，钢筋整项完成验收后浇筑",
    reviewedItemIds: ["steel-work", "pour-work"],
    itemDecisions: ["steel-work", "pour-work"].map((itemId) => ({ itemId, sequenceStatus: "determined", reason: "测试条件已明确整体技术先后与独立资源" })),
    dependencies: [{ beforeItemId: "steel-work", afterItemId: "pour-work", reason: "钢筋整项完成并验收后才浇筑" }],
    parallelGroups: [], assumptions: [], questions: [] };
}

test("trial binds verified subject AND OAuth client, protects resources and preserves history", async (t) => {
  const id = principalFromClaims({ iss: config.issuer, sub: "auth0|alice" }, config).id;
  const trialBinding = createHash("sha256").update(`account-trial-v1:${id}:embedded`).digest("hex");
  const { origin, pool, call } = await fixture(t, { trialBinding, sessionSubject: "auth0|alice" });
  async function connect(subject, claims, scope) {
    const headers = { "X-User-ID": id, "X-Trial-Version": "0.21.0" };
    if (subject) headers.Authorization = "Bearer " + await token(subject, scope, config.audience, claims);
    const client = new Client({ name: "synthetic", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", origin), { requestInit: { headers } }));
    t.after(() => client.close());
    return client;
  }
  const tool = (client, name, args = {}) => client.callTool({ name, arguments: args });
  for (const [subject, claims] of [[null, {}], ["auth0|alice", {}], ["auth0|bob", { azp: "embedded" }],
    ["auth0|alice", { azp: "colleagues" }], ["auth0|alice", { azp: "embedded", client_id: "conflicting" }]]) {
    const other = await connect(subject, claims);
    assert.equal((await tool(other, "get_current_profile")).structuredContent.trialVersion, undefined);
    assert.ok(!(await other.listTools()).tools.some(t => t.name === "field_progress"));
    assert.ok(!(await other.listResources()).resources.some(r => r.uri === trialUri));
    await assert.rejects(other.readResource({ uri: trialUri }));
    assert.ok((await tool(other, "open_workforce_planner", { page: "progress" })).isError);
  }
  const reader = await connect("auth0|alice", { client_id: "embedded" }, "workforce:read");
  assert.equal((await tool(reader, "get_current_profile")).structuredContent.trialVersion, "0.21.0");
  const blocked = await tool(reader, "field_progress", { action: "revise", historyId: crypto.randomUUID(), date: "2026-10-01" });
  assert.ok(blocked.isError && blocked._meta["mcp/www_authenticate"]);
  const owner = await connect("auth0|alice", { azp: "embedded" });
  const run = async (name, args = {}) => {
    const result = await tool(owner, name, args);
    assert.ok(!result.isError, result.content[0]?.text);
    assert.equal(result.structuredContent.account.id, id);
    return result.structuredContent;
  };
  const { tools } = await owner.listTools();
  assert.deepEqual(tools.find(t => t.name === "field_progress")._meta.ui.visibility, ["app"]);
  assert.equal(tools.find(t => t.name === "open_workforce_planner")._meta.ui.resourceUri, trialUri);
  assert.equal((await run("open_workforce_planner", { page: "progress" })).ui.page, "progress");
  for (const uri of [trialUri, "ui://workforce/public-planner-v0.21.5.html"]) {
    const html = (await owner.readResource({ uri })).contents[0].text;
    assert.ok(html.includes("view_field_progress") && !html.includes(id));
  }
  const input = projectInput();
  input.project.optimization = { maxPeople: 8, allowNight: false };
  const prepared = await run("prepare_project_review", input);
  assert.ok(prepared.recommendation);
  assert.equal(prepared.project.optimization.maxPeople, 8);
  const submission = { ...input, constructionReview: review(prepared), requestId: "synthetic-01" };
  const plan = await run("generate_workforce_plan", submission);
  assert.ok(plan.optimizationReview);
  const historyId = plan.history.id;
  await migrateDatabase(pool);
  assert.equal((await run("generate_workforce_plan", submission)).history.id, historyId);
  assert.equal((await run("list_workforce_history")).items.length, 1);
  const daily = await run("view_field_progress", { action: "read", historyId, date: "2026-10-01" });
  assert.ok(daily.revision);
  assert.equal((await call("/src/trial/ui/app.js")).status, 404);
  assert.equal((await call("/ready")).status, 200);
});

test("website serves public mode at every HTML entry; no private files or cache", async (t) => {
  const { call } = await fixture(t);
  const root = await call("/");
  assert.equal(root.status, 200);
  assert.ok(root.raw.indexOf("/public-release.js") < root.raw.indexOf("/public-mode.js"));
  assert.match(root.headers.get("cache-control"), /no-store/);
  assert.match(root.headers.get("content-security-policy"), /frame-ancestors 'self'/);
  for (const path of ["/index.html", "/INDEX.HTML", "/%69ndex.html", "/index.html/"]) {
    const response = await call(path, { redirect: "manual" });
    assert.equal(response.status, 302, path); assert.equal(response.headers.get("location"), "/");
  }
  for (const path of ["/.env", "/data/plan-history.json", "/src/cloud-stores.js", "/release-manifest.json"]) assert.equal((await call(path)).status, 404);
  assert.match((await call("/public-release.js")).raw, /WORKFORCE_PUBLIC_MODE = true/);
  assert.equal((await call("/health")).body.version, release.version);
  assert.equal((await call("/ready")).status, 200);
  assert.equal((await call("/api/session")).body.authenticated, false);
});

test("HTTP identity is verified JWT, never body, role, account hint or wrong audience", async (t) => {
  const { call } = await fixture(t);
  for (const path of ["/api/productivity", "/api/workforce-history"]) {
    const rejected = await call(path, { headers: { "X-User-Id": "auth0|admin" } });
    assert.equal(rejected.status, 401); assert.match(rejected.headers.get("www-authenticate"), /error_description=/);
  }
  assert.equal((await call("/api/productivity", { bearer: "bad-token" })).status, 401);
  assert.equal((await call("/api/productivity", { bearer: await token("auth0|alice", undefined, "wrong-audience") })).status, 401);
  const alice = await token();
  const session = await call("/api/session", { bearer: alice });
  assert.equal(session.body.user.isAdmin, false, "forged JWT role is ignored even when token is signed");
  assert.equal(session.body.user.canEditProductivity, true);
  assert.equal(session.body.user.productivityScope, "personal");
  assert.equal((await call("/api/productivity", { bearer: alice })).body.items.length, 2);
  assert.equal((await call("/api/productivity", { bearer: alice, headers: { "X-Workforce-Account": "other-user" } })).status, 401);
  assert.equal((await call("/api/productivity", { bearer: alice, method: "POST", body: { ...definitions[0], isAdmin: true, userId: "auth0|admin" } })).status, 400);
  assert.equal((await call("/api/productivity/synthetic-steel", { bearer: alice, method: "DELETE" })).status, 200);
  const readOnly = await call("/api/project-review", { bearer: await token("auth0|reader", "workforce:read"), method: "POST", body: projectInput() });
  assert.equal(readOnly.status, 403); assert.match(readOnly.headers.get("www-authenticate"), /insufficient_scope/);
  assert.equal((await call("/api/productivity/synthetic-steel", { bearer: await token("auth0|admin"), method: "PUT", body: { ...definitions[0], output: 11 } })).status, 200);
});

test("HTTP edits, additions and hides belong only to the verified account, including admin sessions", async (t) => {
  const { call, pool } = await fixture(t);
  const alice = await token(); const bob = await token("auth0|bob"); const admin = await token("auth0|admin");
  const sharedBefore = (await pool.query("SELECT id, entry FROM public_productivity ORDER BY id")).rows;
  const saved = await call("/api/productivity/synthetic-steel", { bearer: alice, method: "PUT", body: { ...definitions[0], output: 25 } });
  assert.equal(saved.status, 200, saved.raw);
  assert.equal(saved.body.saved.catalogScope, "personal");
  assert.equal(saved.body.saved.hasPersonalOverride, true);
  const added = await call("/api/productivity", { bearer: alice, method: "POST", body: { ...definitions[0], id: "alice-only", name: "仅甲个人工序" } });
  assert.equal(added.status, 200);
  const aliceList = (await call("/api/productivity", { bearer: alice })).body.items;
  const bobList = (await call("/api/productivity", { bearer: bob })).body.items;
  assert.equal(aliceList.length, 3);
  assert.equal(bobList.length, 2);
  assert.equal(aliceList.find((entry) => entry.id === "synthetic-steel").output, 25);
  assert.equal(bobList.find((entry) => entry.id === "synthetic-steel").output, 10);
  assert.equal((await call("/api/productivity/alice-only", { bearer: bob, method: "DELETE" })).status, 404);
  assert.equal((await call("/api/productivity/synthetic-pour", { bearer: alice, method: "DELETE" })).status, 200);
  assert.equal((await call("/api/productivity", { bearer: alice })).body.items.some((entry) => entry.id === "synthetic-pour"), false);
  assert.equal((await call("/api/productivity", { bearer: bob })).body.items.some((entry) => entry.id === "synthetic-pour"), true);
  assert.equal((await call("/api/productivity/synthetic-steel", { bearer: admin, method: "PUT", body: { ...definitions[0], output: 99 } })).status, 200);
  assert.deepEqual((await pool.query("SELECT id, entry FROM public_productivity ORDER BY id")).rows, sharedBefore,
    "all public API writes including administrators are personal overlays");
  assert.equal((await pool.query("SELECT count(*)::integer AS total FROM public_plan_history")).rows[0].total, 0);
  assert.equal((await pool.query("SELECT count(*)::integer AS total FROM public_plan_usage")).rows[0].total, 0);
});

test("HTTP prepare and generate use the current owner's rates and stale reviews cannot create history", async (t) => {
  const { call } = await fixture(t);
  const alice = await token(); const bob = await token("auth0|bob"); const input = projectInput();
  const before = await call("/api/project-review", { bearer: alice, method: "POST", body: input });
  const edit = await call("/api/productivity/synthetic-steel", { bearer: alice, method: "PUT", body: { ...definitions[0], output: 20 } });
  assert.equal(edit.status, 200);
  const after = await call("/api/project-review", { bearer: alice, method: "POST", body: input });
  const other = await call("/api/project-review", { bearer: bob, method: "POST", body: input });
  assert.equal(other.body.fingerprint, before.body.fingerprint);
  assert.notEqual(after.body.fingerprint, before.body.fingerprint);
  assert.equal(after.body.workItems[0].productivity.output, 20);
  const stale = await call("/api/workforce-plan", { bearer: alice, method: "POST", body: { ...input, requestId: "stale-personal-review", constructionReview: review(before.body) } });
  assert.equal(stale.status, 400);
  assert.equal((await call("/api/workforce-history", { bearer: alice })).body.items.length, 0);
  const request = { ...input, requestId: "personal-reviewed-plan", constructionReview: review(after.body) };
  const saved = await call("/api/workforce-plan", { bearer: alice, method: "POST", body: request });
  assert.equal(saved.status, 200, saved.raw);
  assert.equal(saved.body.account.productivityScope, "personal");
  await call("/api/productivity/synthetic-steel", { bearer: alice, method: "PUT", body: { ...definitions[0], output: 30 } });
  const replay = await call("/api/workforce-plan", { bearer: alice, method: "POST", body: request });
  assert.equal(replay.body.history.id, saved.body.history.id, "same saved request remains immutable after later rate edits");
  assert.deepEqual(replay.body.workItems, saved.body.workItems);
});

test("authenticated MCP requests are wired to the same personal store as the website API", async (t) => {
  const { call, pool } = await fixture(t);
  const alice = await token(); const bob = await token("auth0|bob");
  const tool = (name, args, bearer = alice) => call("/mcp", { bearer, method: "POST",
    headers: { Accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
  const updated = await tool("upsert_productivity", { id: definitions[0].id, output: 45, userId: "forged-bob" });
  assert.equal(updated.status, 200, updated.raw);
  assert.equal(updated.body.result.isError, undefined);
  assert.equal(updated.body.result.structuredContent.saved.output, 45);
  assert.equal(updated.body.result.structuredContent.saved.name, definitions[0].name);
  assert.equal(updated.body.result.structuredContent.saved.workContent, definitions[0].workContent);
  assert.equal(updated.body.result.structuredContent.account.productivityScope, "personal");
  assert.equal((await call("/api/productivity", { bearer: alice })).body.items.find((entry) => entry.id === definitions[0].id).output, 45);
  assert.equal((await call("/api/productivity", { bearer: bob })).body.items.find((entry) => entry.id === definitions[0].id).output, 10);
  const prepared = await tool("prepare_project_review", projectInput());
  assert.equal(prepared.body.result.structuredContent.workItems[0].productivity.output, 45);
  const bobId = principalFromClaims({ iss: config.issuer, sub: "auth0|bob" }, config).id;
  assert.equal((await new PostgresPersonalProductivityStore(pool, bobId).find(definitions[0].id)).output, 10);
  assert.equal((await pool.query("SELECT entry FROM public_productivity WHERE id=$1", [definitions[0].id])).rows[0].entry.output, 10);
});

test("remote MCP guest calculates a 200 m trench from shared rates without storing a plan", async (t) => {
  const { call, pool, origin } = await fixture(t);
  await seedPublicProductivity(pool);
  const alice = await token();
  const activityId = "cross-project-41";
  const personalEdit = await call(`/api/productivity/${activityId}`, { method: "PUT", bearer: alice, body: { output: 25 } });
  assert.equal(personalEdit.status, 200, personalEdit.raw);
  const privateEntry = await call("/api/productivity", { method: "POST", bearer: alice,
    body: { ...definitions[0], id: "alice-only", name: "甲的个人工序" } });
  assert.equal(privateEntry.status, 200, privateEntry.raw);

  const client = new Client({ name: "guest-integration-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", origin)));
  t.after(() => client.close());
  async function guestTool(name, args) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    assert.equal(result.structuredContent.accessMode, "guest");
    assert.equal(result.structuredContent.account, null);
    return result.structuredContent;
  }
  const catalog = await guestTool("list_productivity", {});
  assert.ok(!catalog.items.some((entry) => entry.id === "alice-only"));
  assert.ok(!catalog.items.some((entry) => entry.id === "synthetic-steel"), "runtime imports are outside the released guest catalog");
  assert.equal(catalog.items.find((entry) => entry.id === activityId).output, 100);
  const input = {
    project: { name: "游客沟槽测算", startDate: "2026-11-17", endDate: "2026-11-21", context: "单一工作面，开挖前置条件均已满足。" },
    workItems: [{ itemId: "trench", activityId, quantity: 200, unit: "m" }],
  };
  const prepared = await guestTool("prepare_project_review", input);
  assert.equal(prepared.workItems[0].productivity.output, 100);
  const constructionReview = {
    fingerprint: prepared.fingerprint, summary: "单项沟槽开挖采用白班顺序施工。",
    reviewedItemIds: ["trench"], itemDecisions: [{ itemId: "trench", sequenceStatus: "determined", reason: "已满足开工条件。" }],
    dependencies: [], parallelGroups: [], assumptions: [], questions: [],
  };
  const plan = await guestTool("generate_workforce_plan", { ...input, constructionReview });
  assert.equal(plan.saved, false);
  assert.equal(plan.history, undefined);
  assert.equal(plan.planOptions[0].finishDate, "2026-11-18");
  assert.equal(plan.planOptions[0].summary.conservativePeakHeadcount, 4);
  assert.equal(plan.planOptions[0].summary.totalPersonDays, 8);
  const retry = await guestTool("generate_workforce_plan", { ...input, constructionReview, requestId: "guest-trench" });
  assert.equal(retry.requestId, "guest-trench");
  assert.equal(retry.saved, false);
  assert.equal((await pool.query("SELECT COUNT(*)::integer AS count FROM public_plan_history")).rows[0].count, 0);
  assert.equal((await pool.query("SELECT COUNT(*)::integer AS count FROM public_plan_usage")).rows[0].count, 0);

  const invalidToken = await call("/mcp", { method: "POST", bearer: "expired-or-invalid",
    headers: { Accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_productivity", arguments: {} } } });
  assert.equal(invalidToken.status, 401);
  assert.match(invalidToken.headers.get("www-authenticate"), /invalid_token/u);
});

test("complete reviewed workflow saves once, preserves construction order and isolates two users", async (t) => {
  const { call } = await fixture(t);
  const alice = await token(); const bob = await token("auth0|bob");
  const input = projectInput();
  assert.equal((await call("/api/workforce-plan", { bearer: alice, method: "POST", body: input })).status, 400, "cannot generate without complete review");
  const prepared = await call("/api/project-review", { bearer: alice, method: "POST", body: input });
  assert.equal(prepared.status, 200);
  assert.match(prepared.body.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal((await call("/api/workforce-history", { bearer: alice })).body.items.length, 0, "prepare never saves history");
  const request = { ...input, constructionReview: review(prepared.body), requestId: "synthetic-idempotent-request", userId: "forged-other-user" };
  const saved = await call("/api/workforce-plan", { bearer: alice, method: "POST", body: request });
  assert.equal(saved.status, 200, saved.raw);
  assert.ok(saved.body.planOptions.length > 0);
  for (const option of saved.body.planOptions) {
    const steel = option.workItems.find((item) => item.itemId === "steel-work");
    const pour = option.workItems.find((item) => item.itemId === "pour-work");
    assert.ok(steel.endDate < pour.startDate, "every option must keep finish-to-start order");
    assert.ok(option.summary.totalPersonDays > 0);
  }
  const id = saved.body.history.id;
  const replay = await call("/api/workforce-plan", { bearer: alice, method: "POST", body: request });
  assert.equal(replay.status, 200); assert.equal(replay.body.history.id, id);
  assert.equal((await call("/api/workforce-history", { bearer: alice })).body.items.length, 1);
  const conflict = await call("/api/workforce-plan", { bearer: alice, method: "POST", body: { ...request, project: { ...input.project, name: "changed" } } });
  assert.equal(conflict.status, 409);
  for (const method of ["GET", "DELETE"]) assert.equal((await call(`/api/workforce-history/${id}`, { bearer: bob, method })).status, 404);
  assert.deepEqual((await call("/api/workforce-history", { bearer: bob })).body.items, []);
  const bobSaved = await call("/api/workforce-plan", { bearer: bob, method: "POST", body: request });
  assert.equal(bobSaved.status, 200); assert.notEqual(bobSaved.body.history.id, id);
  assert.notEqual(bobSaved.body.account.id, saved.body.account.id);
  assert.equal((await call(`/api/workforce-history/${id}`, { bearer: alice })).body.record.plan.workflow.mode, "gpt");
  assert.equal((await call(`/api/workforce-history/${id}`, { bearer: alice, method: "DELETE" })).status, 200);
  assert.equal((await call("/api/workforce-history", { bearer: alice })).body.items.length, 0);
  assert.equal((await call("/api/workforce-history", { bearer: bob })).body.items.length, 1);
});

test("cookie writes need Origin plus CSRF; website cookies never authenticate MCP", async (t) => {
  const { call } = await fixture(t, { sessionSubject: "auth0|cookie" });
  const input = projectInput();
  const current = await call("/api/session");
  assert.equal(current.body.csrfToken, csrf);
  assert.equal((await call("/api/project-review", { method: "POST", body: input })).status, 403);
  assert.equal((await call("/api/project-review", { method: "POST", body: input, headers: { Origin: "https://attacker.example", "X-CSRF-Token": csrf } })).status, 403);
  assert.equal((await call("/api/project-review", { method: "POST", body: input, headers: { Origin: config.origin, "X-CSRF-Token": csrf } })).status, 200);
  assert.equal((await call("/api/project-review", { method: "POST", bearer: "invalid", body: input, headers: { Origin: config.origin, "X-CSRF-Token": csrf } })).status, 401);
  const mcp = await call("/mcp", { method: "POST", headers: { Accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_profile", arguments: {} } } });
  assert.equal(mcp.status, 200, mcp.raw);
  assert.equal(mcp.body.result.isError, true);
  assert.match(mcp.body.result._meta["mcp/www_authenticate"][0], /error_description=/);
  assert.equal((await call("/mcp", { method: "POST", headers: { Origin: "https://attacker.example" }, body: {} })).status, 403);
});

test("database URL cannot disable verified TLS through pg parser overrides", async () => {
  for (const suffix of ["", "?ssl=false", "?ssl=0", "?sslmode=disable", "?sslmode=no-verify", "?sslcert=bad&sslkey=bad&sslrootcert=bad"]) {
    const pool = createPublicPool({ databaseUrl: `postgresql://test:test@localhost/test${suffix}` });
    assert.equal(new pool.Client(pool.options).connectionParameters.ssl.rejectUnauthorized, true, suffix);
    await pool.end();
  }
  assert.throws(() => createPublicPool({ databaseUrl: "postgresql://test:test@localhost/test?options=-csearch_path%3Dunsafe" }));
  assert.throws(() => createPublicPool({ databaseUrl: "postgresql://test@localhost/test" }));
  assert.throws(() => createPublicPool({ databaseUrl: "http://test:test@localhost/test" }));
  assert.notEqual(principalFromClaims({ iss: config.issuer, sub: "auth0|alice" }, config).id, "auth0|alice");
});
