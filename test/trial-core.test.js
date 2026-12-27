import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import {
  PostgresHistoryStore, PostgresProductivityStore, PostgresPersonalProductivityStore, migrateDatabase,
} from "../src/cloud-stores.js";
import { preparePrivateReview, generatePrivatePlan } from "../src/trial/construction-sequence.js";
import { criticalPath } from "../src/trial/critical-path.js";
import { buildWeeklyPlan } from "../src/trial/weekly-plan.js";

// Deliberately synthetic rates and a backwards order. No local database or real project data.
const names = ["沟槽开挖", "管道安装", "闭水试验/水压试验", "管道包封", "沟槽回填"];
const ids = names.map((_, i) => "op-" + i);
const store = {
  list: async () => ids.map((id, i) => ({
    id, name: names[i], category: "管道工", division: "室外及附属工程", subitem: "室外管网安装",
    output: 100, crew: { 技工: 1 }, mode: "crew_day", unit: "m", status: "confirmed",
  })),
};

function payload(settings = {}, endDate = "2026-10-08") {
  return {
    project: { startDate: "2026-10-01", endDate, optimization: { segmentIds: ids, maxPeople: 4, ...settings } },
    workItems: [...ids].reverse().map(id => ({
      itemId: id, activityId: id, quantity: 400, unit: "m", divisionRemark: "合成测试项目",
    })),
  };
}

function reviewed(input, context) {
  return { ...input, constructionReview: {
    fingerprint: context.fingerprint, summary: "合成测试", reviewedItemIds: ids, parallelGroups: [], assumptions: [], questions: [],
    dependencies: context.recommendation.dependencies.map(edge => ({ ...edge, scope: "section" })),
    itemDecisions: ids.map(itemId => ({ itemId, sequenceStatus: "determined", reason: "已核对分段及交接条件" })),
  } };
}

test("trial: auto-order, optimize, trace, and roll a confirmed seven-day forecast", async () => {
  const input = payload();
  const ctx = await preparePrivateReview(input, store);
  assert.deepEqual(ctx.recommendation.items.map(item => item.name), names);
  assert.equal(ctx.recommendation.dependencies.length, 4);
  const plan = await generatePrivatePlan(reviewed(input, ctx), store);
  assert.equal(plan.selectedOptionId, "pipeline-single");
  assert.equal(plan.baselineAssessment.requiredCalendarDays, 20);
  assert.deepEqual(plan.optimizationReview.attempts.slice(0, 4).map(a => a.durationDays), [20, 12, 14, 8]);
  const [option] = plan.planOptions;
  assert.equal(option.segmentCount, 4);
  assert.equal(option.criticalPath.items.length, 20);
  assert.equal(option.resourcePeaks.people, 4);
  assert.equal(option.summary.totalPersonDays, 20);
  assert.deepEqual(plan.workItems.map(item => item.sections.map(s => s.startDay)),
    [[4, 5, 6, 7], [3, 4, 5, 6], [2, 3, 4, 5], [1, 2, 3, 4], [0, 1, 2, 3]]);
  const progress = { date: "2026-10-01", items: ids.map(itemId => ({ itemId, completed: 0, released: true })) };
  const week = buildWeeklyPlan(plan, progress);
  assert.equal(week.days.length, 7);
  assert.equal(week.days[0].date, "2026-10-02");
  assert.deepEqual(week.days[0].tasks.map(task => task.itemId), [ids[0]]);
});

test("trial: omitting a link or its handover scope never authorizes segmented handover", async () => {
  const input = payload({ maxCrews: 1, allowNight: false });
  const ctx = await preparePrivateReview(input, store);
  for (const omitted of ["scope", "dependency"]) {
    const submission = reviewed(input, ctx);
    const deps = submission.constructionReview.dependencies;
    if (omitted === "scope") delete deps[1].scope;
    else deps.splice(1, 1);
    await assert.rejects(generatePrivatePlan(submission, store), /无法满足/);
  }
});

test("trial: feasibility respects daily people, working faces and machine constraints", async () => {
  for (const cap of [
    { maxPeople: 1 }, { maxFaces: 1 },
    { maxMachines: 1, limits: ids.map(itemId => ({ itemId, machinesPerCrew: 1 })) },
  ]) {
    const input = payload({ ...cap, maxCrews: 1, allowNight: false });
    const ctx = await preparePrivateReview(input, store);
    await assert.rejects(generatePrivatePlan(reviewed(input, ctx), store), /无法满足/);
  }
});

test("trial: CPM distinguishes total and free float and tracks the actual driving sequence", () => {
  const task = (id, startDay, endDay, ...predecessors) => ({ id, startDay, endDay, predecessors });
  const path = criticalPath([
    task("合流", 6, 6, "短2", "长"), task("短2", 3, 3, "短1"), task("短1", 2, 2, "起点"),
    task("起点", 0, 1), task("长", 2, 5, "起点"),
  ]);
  assert.deepEqual(path.pathIds, ["起点", "长", "合流"]);
  const short = path.items.find(item => item.id === "短1");
  assert.equal(short.totalFloat, 2);
  assert.equal(short.freeFloat, 0);
});

test("trial: PostgreSQL personal catalog changes invalidate only the owner's review and plans stay private", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  const query = async (sql, args) => sql.includes("CREATE TABLE IF NOT EXISTS")
    ? (await db.exec(sql)).at(-1) : db.query(sql, args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  await migrateDatabase(pool);
  const catalog = new PostgresProductivityStore(pool, { isAdmin: true });
  const synthetic = await store.list();
  for (const row of synthetic) await catalog.upsert(row);
  const first = new PostgresPersonalProductivityStore(pool, "synthetic-A");
  const second = new PostgresPersonalProductivityStore(pool, "synthetic-B");
  const input = payload({}, "2026-10-24");
  const ctx = await preparePrivateReview(input, first);
  const submission = reviewed(input, ctx);
  await first.upsert({ ...synthetic[0], output: 50 });
  await assert.rejects(generatePrivatePlan(submission, first), /过期/);
  assert.equal((await preparePrivateReview(input, second)).fingerprint, ctx.fingerprint);
  const revised = await preparePrivateReview(input, first);
  const plan = await generatePrivatePlan(reviewed(input, revised), first);
  assert.equal(plan.baselineAssessment.requiredCalendarDays, 24);
  assert.equal(plan.planOptions.length, 1);
  const owner = new PostgresHistoryStore(pool, "synthetic-A");
  const other = new PostgresHistoryStore(pool, "synthetic-B");
  const { id } = await owner.add(plan);
  assert.equal((await owner.get(id)).plan.workItems.length, ids.length);
  await assert.rejects(other.get(id), { statusCode: 404 });
  assert.deepEqual(await other.list(), []);
});
