import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerProgressTools } from "../src/trial/progress-mcp.js";
import { generateWorkforcePlan } from "../src/trial/planner.js";
import { buildProjectReviewContext } from "../src/trial/project-review.js";
import { ProgressStore } from "../src/trial/progress-store.js";
import { PostgresHistoryStore, migrateDatabase } from "../src/cloud-stores.js";

// Real PostgreSQL SQL, not an in-memory mock of a store. PGlite has one backend;
// lease that connection for each complete pg-style transaction, exactly as a
// single-connection pg Pool does. This checks concurrent application calls and
// actual unique constraints, not separate PostgreSQL backend lock scheduling.
async function createPool(context) {
  const database = await PGlite.create();
  context.after(() => database.close());
  let pending = Promise.resolve();
  async function lease() {
    const previous = pending;
    let release;
    pending = new Promise((resolve) => { release = resolve; });
    await previous;
    return release;
  }
  async function query(sql, values) {
    if (sql.includes("CREATE TABLE IF NOT EXISTS")) {
      const results = await database.exec(sql);
      return results.at(-1) ?? { rows: [] };
    }
    return database.query(sql, values);
  }
  const pool = {
    async connect() {
      const release = await lease();
      return { query, release };
    },
    async query(sql, values) {
      const release = await lease();
      try { return await query(sql, values); } finally { release(); }
    },
  };
  await migrateDatabase(pool);
  const migration = await readFile(new URL("../sql/002-trial-progress.sql", import.meta.url), "utf8");
  await pool.query(migration);
  await pool.query(migration);
  return pool;
}


// Solid black and white 80 × 80 JPEGs, both using the same header.
const header = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCABQAFADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIR";
const jpeg = header + "AxEAPwD5/ooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooA//2Q==";
const image = "data:image/jpeg;base64," + jpeg;
const white = "data:image/jpeg;base64," + header + "AxEAPwD3+iiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD//2Q==";
const historyId = "a2aeea4a-d587-4230-a638-9535cdf33233";
const otherHistoryId = "48b0e72c-9834-492f-a207-aaf76ff20011";
const date = "2025-01-01";

async function baseline() {
  const definitions = [
    { id: "bars", name: "钢筋绑扎", category: "钢筋工", unit: "t", output: 1, crew: { 钢筋工: 2 } },
    { id: "pour", name: "楼板混凝土浇筑", category: "混凝土工", unit: "m³", output: 10, crew: { 混凝土工: 3 } },
  ].map((row) => ({ ...row, division: "主体结构工程", subitem: row.name, mode: "crew_day", status: "confirmed", source: "内存测试" }));
  const catalog = { find: async (id) => definitions.find((row) => row.id === id) };
  const input = {
    project: { name: "进度测试", startDate: date, endDate: "2025-01-31" },
    workItems: definitions.map(({ id, unit }, index) => ({
      itemId: id, activityId: id, divisionRemark: "A区", quantity: [5, 40][index], unit,
    })),
  };
  const { fingerprint } = await buildProjectReviewContext(input, catalog);
  const constructionReview = {
    fingerprint, summary: "同一楼板钢筋验收后浇筑", reviewedItemIds: ["bars", "pour"],
    itemDecisions: [
      { itemId: "bars", sequenceStatus: "determined", reason: "本工作面先绑扎钢筋" },
      { itemId: "pour", sequenceStatus: "determined", reason: "钢筋完成验收后开始浇筑" },
    ],
    dependencies: [{ beforeItemId: "bars", afterItemId: "pour", reason: "同一楼板钢筋必须先验收" }],
    parallelGroups: [], assumptions: [], questions: [],
  };
  const plan = await generateWorkforcePlan({ ...input, constructionReview }, catalog);
  return { id: historyId, createdAt: date + "T05:00:00Z", plan };
}


async function setup(t) {
  const pool = await createPool(t);
  const record = await baseline();
  const owner = "synthetic-owner";
  for (const id of [historyId,otherHistoryId]) {
    await pool.query("INSERT INTO public_plan_history(id,user_id,plan) VALUES ($1,$2,$3)",
      [id,owner,JSON.stringify(record.plan)]);
  }
  const history = new PostgresHistoryStore(pool,owner);
  let clock = Date.parse("2025-01-01T21:05:00Z");
  const store = (user=owner) => new ProgressStore(pool,user,{now:()=>clock});
  // The conversation arrives on a different stateless request from the app.
  async function connect() {
    const server = new McpServer({name:"progress-cloud-test",version:"1.0.0"});
    registerProgressTools(server,store(),history);
    const client = new Client({ name: "progress-test", version: "1.0.0" });
    t.after(async()=>{await client.close();await server.close();});
    const [front, back] = InMemoryTransport.createLinkedPair();
    await server.connect(back);
    await client.connect(front);
    return client;
  }
  let client = await connect();
  const conversation = await connect();
  const call = (name, args) => conversation.callTool({ name, arguments: args });
  const field = (action, args = {}) => client.callTool({
    name: "field_progress", arguments: { action, historyId, date, ...args },
  });
  async function run(action, args) {
    const result = await field(action, args);
    checkSuccess(result);
    return result.structuredContent;
  }
  async function upload() {
    const { revision } = await run("read");
    return run("upload", { ...photo, revision });
  }
  return { client, call, field, run, upload, advance: ms => { clock += ms; },
    reopen: async () => { client = await connect(); }, pool, store, history };
}

function checkSuccess(result) {
  assert.ok(!result.isError, result.content?.find((c) => c.type === "text")?.text.slice(0, 250));
}

async function reject(request) {
  assert.equal((await request).isError, true, "MCP 应拒绝该请求");
}

const photo = { itemId: "bars", location: "A区", image, thumbnail: image };
const observations = [{ itemId: "bars", observation: "画面不清晰，无法确认数量或是否验收。" }];
function confirmation(state, completed = 2) {
  return {
    revision: state.revision, acknowledged: true, scenarioId: "sequential",
    items: [
      { itemId: "bars", completed, released: true },
      { itemId: "pour", completed: 0, released: true },
    ],
  };
}


test("现场进度只允许界面确认，照片和识别草稿不能直接启动七日测算", async (t) => {
  const { client, field, call, run, upload, reopen } = await setup(t);
  const tools = (await client.listTools()).tools;
  const find = (name) => tools.find((row) => row.name === name);
  assert.deepEqual(find("field_progress")._meta.ui.visibility, ["app"]);
  assert.deepEqual(find("view_field_progress")._meta.ui.visibility, ["app"]);
  assert.equal(find("view_field_progress").annotations.readOnlyHint, true);
  const uiRead = await client.callTool({ name: "view_field_progress", arguments: { action: "read", historyId, date } });
  assert.equal(uiRead.structuredContent.status, "empty");
  await reject(client.callTool({ name: "view_field_progress", arguments: { action: "plan", historyId, date } }));
  assert.equal(find("read_progress_photo").annotations.readOnlyHint, true);
  assert.equal(find("draft_photo_observations").annotations.readOnlyHint, false);

  const empty = await run("read");
  assert.equal(empty.status, "empty");
  assert.equal(empty.items.length, 2);
  await reject(field("confirm", confirmation(empty)));
  await reject(field("plan", { revision: empty.revision }));

  const draft = await upload();
  assert.equal(draft.status, "draft");
  assert.equal(draft.photos.length, 1);
  assert.equal(draft.photos[0].image, undefined, "普通读操作不返回原图");
  const later = await run("read", { date: "2025-01-02" });
  await reject(field("upload", { ...photo, image: white, date: "2025-01-02", revision: later.revision }));
  const other = await run("read", { historyId: otherHistoryId });
  assert.equal(other.status, "empty", "同名同工序的另一个测算应单独跟踪");
  assert.equal(other.photos.length, 0);
  assert.equal(other.dates.length, 0);
  const photoId = draft.photos[0].id;
  assert.equal((await run("preview", { photoId })).image, image);
  await reject(field("preview", { photoId, historyId: otherHistoryId }));
  await reject(field("preview", { photoId, date: "2025-01-02" }));
  const { ticket } = await run("submit", { revision: draft.revision });
  assert.ok(ticket);
  await reject(call("read_progress_photo", { ticket, index: 0 }));
  await reject(call("read_progress_photo", { ticket, index: 2 }));
  const read = await call("read_progress_photo", { ticket, index: 1 });
  checkSuccess(read);
  const picture = read.content.find((part) => part.type === "image");
  assert.equal(picture.mimeType, "image/jpeg");
  assert.equal(picture.data, jpeg);
  assert.ok(read.content.some((part) => part.type === "text" && part.text.includes("bars")));
  await reject(call("draft_photo_observations", { ticket, observations: [{ ...observations[0], itemId: "pour" }] }));
  await reject(call("draft_photo_observations", { ticket, observations: [{ ...observations[0], completed: 5, released: true }] }));
  checkSuccess(await call("draft_photo_observations", { ticket, observations }));

  const observed = await run("read");
  assert.equal(observed.status, "draft");
  assert.equal(observed.items[0].observation, observations[0].observation);
  assert.equal(observed.items[0].completed, 0);
  assert.equal(observed.items[0].released, false);
  assert.equal(observed.weekly, null);
  await reject(field("plan", { revision: observed.revision }));
  await reject(field("confirm", confirmation(draft)));
  await reject(field("confirm", { ...confirmation(observed), acknowledged: false }));
  await reject(field("confirm", confirmation(observed, 6)));
  await reject(field("confirm", { ...confirmation(observed), items: confirmation(observed).items.slice(0, 1) }));

  const confirmed = await run("confirm", confirmation(observed));
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.weekly, null, "确认与生成计划必须分两步");
  await reject(call("draft_photo_observations", { ticket, observations }));
  await reject(field("remove", { revision: confirmed.revision, photoId: draft.photos[0].id }));
  const { weekly } = await run("plan", { revision: confirmed.revision });
  assert.equal(weekly.startDate, "2025-01-02");
  assert.equal(weekly.endDate, "2025-01-08");
  assert.deepEqual(weekly.days.map((row) => row.headcount), [2, 2, 2, 0, 0, 0, 0]);
  assert.ok(weekly.days.every((day) => day.tasks.every((task) => task.itemId !== "pour")),
    "预测钢筋完工不等于验收，不能自动放行混凝土浇筑");
  await reopen(); // A fresh MCP server/store reads the existing plan.
  const stored = await run("read");
  assert.deepEqual(stored.weekly, weekly);

  const reopened = await run("revise", { revision: stored.revision });
  assert.equal(reopened.status, "draft");
  assert.equal(reopened.weekly, null);
  await reject(field("plan", { revision: reopened.revision }));
  await reject(field("plan", { revision: stored.revision }));
});

test("拒绝无效、重复及过期照片请求，撤掉照片后旧识别不能回填", async (t) => {
  const { run, field, call } = await setup(t);
  await reject(field("read", { date: "2025-02-30" }));
  await reject(field("read", { date: "2025-01-03" }));
  const { revision } = await run("read");
  for (const bad of [{ image: "data:image/jpeg;base64,ZmFrZQ==" }, { location: " " }, { itemId: "unknown" }]) {
    await reject(field("upload", { revision, ...photo, ...bad }));
  }
  const attempts = await Promise.all([1, 2].map(() => field("upload", { revision, ...photo })));
  assert.equal(attempts.filter((result) => !result.isError).length, 1);
  const draft = await run("read");
  assert.equal(draft.photos.length, 1);
  await reject(field("upload", { ...photo, revision: draft.revision }));
  const { ticket } = await run("submit", { revision: draft.revision });
  checkSuccess(await call("read_progress_photo", { ticket, index: 1 }));
  const removed = await run("remove", { revision: draft.revision, photoId: draft.photos[0].id });
  assert.equal(removed.photos.length, 0);
  await reject(call("read_progress_photo", { ticket, index: 1 }));
  await reject(call("draft_photo_observations", { ticket, observations }));
  await reject(field("confirm", confirmation(removed)));
});

test("浏览器 JPEG 色彩配置在存储前被去除，不能附带原始定位信息", async t => {
  const { run, field } = await setup(t);
  const { revision } = await run("read");
  const withSegment = marker => {
    const bytes = Buffer.from(jpeg, "base64");
    return "data:image/jpeg;base64," + Buffer.concat([bytes.subarray(0, 2),
      Buffer.from([255, marker, 0, 16]), Buffer.from("ICC_PROFILE\0\x01\x01"), bytes.subarray(2)]).toString("base64");
  };
  await reject(field("upload", { ...photo, revision, image: withSegment(0xe1) }));
  const state = await run("upload", { ...photo, revision, image: withSegment(0xe2) });
  assert.equal((await run("preview", { photoId:state.photos[0].id })).image, image);
  await reject(field("upload", { ...photo, revision: state.revision }));
});

test("按工序合并照片，每张须读到，过期请求不能使用或跨照片批次回填", async (t) => {
  const { run, call, upload, advance } = await setup(t);
  const first = await upload();
  const { ticket: initial } = await run("submit", { revision: first.revision });
  const pair = await run("upload", { ...photo, image: white, thumbnail: white, revision: first.revision });
  await reject(call("read_progress_photo", { ticket: initial, index: 1 }));
  const { ticket: expired } = await run("submit", { revision: pair.revision });
  advance(31 * 60_000);
  await reject(call("read_progress_photo", { ticket: expired, index: 1 }));
  const { ticket } = await run("submit", { revision: pair.revision });
  assert.notEqual(ticket, expired);
  const one = await call("read_progress_photo", { ticket, index: 1 });
  checkSuccess(one);
  assert.equal(one.structuredContent.count, 2);
  checkSuccess(await call("read_progress_photo", { ticket, index: 1 }));
  await reject(call("draft_photo_observations", { ticket, observations }));
  checkSuccess(await call("read_progress_photo", { ticket, index: 2 }));
  await reject(call("draft_photo_observations", { ticket, observations: [...observations, ...observations] }));
  checkSuccess(await call("draft_photo_observations", { ticket, observations }));
  await reject(call("draft_photo_observations", { ticket, observations }));
  await reject(call("read_progress_photo", { ticket, index: 1 }));
});

test("跨日继承上次确认累计量，不重复计量，不继承施工许可，不回改已有后续记录的历史日", async (t) => {
  const { run, field, upload } = await setup(t);
  const first = await run("confirm", confirmation(await upload(), 3));
  const tomorrow = "2025-01-02";
  const second = await run("read", { date: tomorrow });
  assert.equal(second.photos.length, 0);
  assert.equal(second.items[0].previous, 3);
  assert.equal(second.items[0].completed, 3);
  assert.equal(second.items[0].released, false);
  assert.equal(second.weekly, null);
  await reject(field("upload", { ...photo, date: tomorrow, revision: second.revision }));
  const next = await run("upload", { ...photo, image: white, thumbnail: white, date: tomorrow, revision: second.revision });
  await reject(field("confirm", { date: tomorrow, ...confirmation(next, 2) }));
  const done = await run("confirm", { date: tomorrow, ...confirmation(next, 5) });
  const { weekly } = await run("plan", { date: tomorrow, revision: done.revision });
  assert.deepEqual(weekly.days.map((row) => row.headcount), [3, 3, 3, 3, 0, 0, 0]);
  const locked = await run("read");
  assert.equal(locked.readOnly, true);
  assert.equal(locked.items[0].completed, first.items[0].completed);
  await reject(field("revise", { revision: locked.revision }));
});


test("trial photo and progress ownership survives new server instances, deleting own history clears related photos only",async t=>{
  const {pool, store, history, upload, run} = await setup(t);
  const original = await history.get(historyId);
  const state = await upload();
  const { ticket } = await run("submit",{revision:state.revision});
  const other = store("synthetic-stranger");
  const day = { date,historyId };
  // Even passing an untrusted history adapter cannot override the verified owner.
  await assert.rejects(other.perform(history,"read",day),{statusCode:404});
  await assert.rejects(other.perform(history,"preview",{...day,photoId:state.photos[0].id}),{statusCode:404});
  await assert.rejects(other.perform(history,"remove",{...day,photoId:state.photos[0].id,revision:state.revision}),{statusCode:404});
  await assert.rejects(other.readPhoto(history,ticket,1),{statusCode:409});
  await assert.rejects(other.draft(history,ticket,observations),{statusCode:409});
  const photoRead = await store().readPhoto(history,ticket,1);
  assert.equal(photoRead.itemId,"bars");
  assert.equal((await store().draft(history,ticket,observations)).status,"draft");
  assert.deepEqual(await history.get(historyId),original);
  await history.delete(historyId);
  for (const table of ["trial_photos","trial_reports"]) {
    assert.equal((await pool.query("SELECT * FROM "+table)).rows.length,0);
  }
  assert.equal((await history.get(otherHistoryId)).id,otherHistoryId);
  await assert.rejects(store().perform(history,"read",day),{statusCode:404});
});
