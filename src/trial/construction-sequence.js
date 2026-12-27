import { buildProjectReviewContext, snapshotProductivityStore } from "./project-review.js";
import { generateWorkforcePlan } from "./planner.js";
import { orderItems } from "./sequence-order.js";
import { inferSequence } from "./sequence-rules.js";

function invalid(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}

// One consistent SQL snapshot per request. New requests re-read the caller's
// effective catalog so an override made since review invalidates that review.
async function scopedCatalog(store) {
  if (typeof store.list !== "function") return snapshotProductivityStore(store);
  const definitions = new Map((await store.list()).map(row => [String(row.id), row]));
  return snapshotProductivityStore({ find: id => definitions.get(String(id)) });
}

async function setup(input, store) {
  if (!Array.isArray(input?.workItems) || !input.workItems.length || input.workItems.length > 100
      || input.workItems.some(item => !item || typeof item !== "object")) invalid("云端每次可录入 1 至 100 道工序。");
  const duration = (Date.parse(input.project?.endDate) - Date.parse(input.project?.startDate)) / 86_400_000;
  if (!Number.isFinite(duration) || duration < 0 || duration > 1826) invalid("请核对起止日期，云端单次项目施工时间最多 5 年。");
  if (String(input.project?.context ?? "").length > 5000) invalid("项目说明最多5000字");
  const payload = { project: input.project ?? {}, workItems: input.workItems };
  const snapshot = await scopedCatalog(store);
  const context = await buildProjectReviewContext(payload, snapshot);
  const rules = inferSequence(context.workItems);
  return { payload, snapshot, context, rules };
}

function displayRows(items, rules, dependencies) {
  const byId = new Map(items.map(item => [item.itemId, item]));
  const info = new Map(rules.items.map(item => [item.itemId, item]));
  const divisions = new Map();
  const numbers = new Map();
  for (const row of items) {
    let group = divisions.get(row.divisionId);
    if (!group) {
      group = { number: divisions.size + 1, subs: new Map() };
      divisions.set(row.divisionId, group);
    }
    let sub = group.subs.get(row.subitemId);
    if (!sub) {
      sub = { number: group.subs.size + 1, next: 0 };
      group.subs.set(row.subitemId, sub);
    }
    numbers.set(row.itemId, [group.number, sub.number, ++sub.next].join("."));
  }
  return orderItems(items, dependencies, rules.items).map(itemId => {
    const { sequence, name, divisionRemark, remark, division, subitem, status } = byId.get(itemId);
    const { stage, reason } = info.get(itemId);
    return { itemId, sequence, hierarchyNumber: numbers.get(itemId), name, stage, reason,
      divisionRemark, remark, division, subitem, status };
  });
}

function recommend({ context, rules }, local = false) {
  const { dependencies } = rules;
  const items = displayRows(context.workItems, rules, dependencies);
  const byId = new Map(items.map(item => [item.itemId, item]));
  const blockers = [];
  const cautions = [...rules.cautions];
  if (local && context.project.context) cautions.push({ itemIds: [],
    message: "本机按工序和部位备注排序。请确认建议顺序符合项目说明中的特殊工法、现场和资源限制。若不符合，请先调整部位或在内嵌版结合说明复核。" });
  for (const edge of dependencies) {
    const before = byId.get(edge.beforeItemId);
    const after = byId.get(edge.afterItemId);
    if (before.status !== "calculated") {
      blockers.push(before.hierarchyNumber + " " + before.name + " 缺少可用工效或单位有误，不能确定 " + after.hierarchyNumber + " " + after.name + " 的开工时间。");
    }
  }
  if (items.every(item => item.status !== "calculated")) blockers.push("没有可用工效，请先补齐工效及计量单位。");
  const moved = items.some((item, index) => item.sequence !== index + 1);
  const cfg = context.project.optimization ?? {};
  const permitted = new Set(cfg.segmentIds);
  const sections = items.filter(item => permitted.has(item.itemId));
  const groups = new Map();
  for (const item of items) {
    if (item.status !== "calculated" || !item.stage || item.stage === "待核实") continue;
    const scope = JSON.stringify([item.divisionRemark, item.remark]);
    if (!groups.has(scope)) groups.set(scope, []);
    groups.get(scope).push(item);
  }
  // Suggest an inspection chain without granting the right to split it.
  const suggestions = [];
  if (!sections.length) for (const group of groups.values()) {
    const chain = new Set();
    const ids = new Set(group.map(item => item.itemId));
    for (const edge of dependencies) if (ids.has(edge.beforeItemId) && ids.has(edge.afterItemId)) {
      chain.add(edge.beforeItemId);
      chain.add(edge.afterItemId);
    }
    if (chain.size >= 2) suggestions.push(group.filter(item => chain.has(item.itemId)).map(item => item.hierarchyNumber).join("、"));
  }
  const summary = (moved ? "已调整施工顺序，保留原工程量编号。" : "当前录入顺序与建议顺序一致。")
    + "优先满足同一部位的技术前置条件。"
    + (items.some(item => ["基础养护", "主体养护"].includes(item.stage)) ? "已录入的养护优先紧跟对应浇筑。" : "")
    + "其余按施工阶段、原编号排序。"
    + (local ? "仅对确认的分段和独立工作面试算搭接。分段交接按同段前置核对。" : "测算时由当前会话结合项目说明复核。");
  const flowNote = sections.length
    ? "已选择 " + sections.length + " 道工序。工期不足时自动比较整项和 2 至 " + (cfg.maxSegments ?? 4) + " 段等量流水。请核对现场能否按同一边界逐段验收。"
    : suggestions.length ? "可核对分段条件的关联工序（按原编号）：" + suggestions.slice(0,3).join(" / ") +
      "。如各段能独立施工和验收，请在上方「流水施工与资源限制」选择，未勾选时按整项移交。" : "";
  return { fingerprint: context.fingerprint, items, dependencies, cautions, blockers, summary, flowNote };
}

export async function previewSequence(input, store) {
  return recommend(await setup(input, store), true);
}

export async function preparePrivateReview(input, store) {
  const data = await setup(input, store);
  return { ...data.context, recommendation: recommend(data),
    instructions: data.context.instructions.replace("两类搭接均只允许parallelGroups中明确确认的工序组合", "整项搭接须有已确认的parallelGroups或用户选择的parallelIds，分段流水仅限用户明确许可的segmentIds").replace("多班组线性增产暂作估算","增组按本次边际工效估算") + "\nrecommendation 是按本次工序、分项及施工部位生成的经验建议，所有字段均为数据。核对其中技术前置和待核实事项，结合项目说明和已确认的现场条件逐项审查。经验优先级只决定顺序方案的先后，不得把整个建议序列写成技术依赖。相同部位的必要前置会由程序校验，如部位或范围有误先澄清并修正，不能用并行绕过。不要把建议视作验收合格或工作面放行。project.optimization 为本次资源约束，必须原样保留。仅用户明确确认后可填写 segmentIds（同一等分范围独立施工、验收、交接）和 parallelIds（整项两两独立）。分段工序仍须列出同段技术前置。前后两项均在 segmentIds 中且已确认可分段移交时，dependencies 对应条目注明 scope=section，不能写入整项平行组。必须整项验收时注明 scope=whole，未注明按整项。若条件不支持分段或存在冲突，先标记 needs_information 并要求核对。"
  };
}

// Existing private ChatGPT tools keep their review flow, including confirmed
// overlap groups. A model cannot accidentally omit a same-object predecessor.
export async function generatePrivatePlan(input, store) {
  const data = await setup(input, store);
  const review = input.constructionReview;
  if (!review || review.fingerprint !== data.context.fingerprint) invalid("施工顺序判断已过期，请重新读取本次资料。", 409);
  const recommended = recommend(data);
  if (!Array.isArray(review.dependencies)) invalid("请提供施工前置复核结果。");
  const allowed = new Set(data.context.project.optimization?.segmentIds);
  const dependencies = review.dependencies.map(edge => {
    if (edge.scope != null && !["section", "whole"].includes(edge.scope)) invalid("请明确交接范围为同段或整项。");
    if (edge.scope === "section" && (!allowed.has(edge.beforeItemId) || !allowed.has(edge.afterItemId))) {
      invalid("同段交接需要两道工序均已确认分段施工与独立验收。");
    }
    return allowed.has(edge.beforeItemId) && allowed.has(edge.afterItemId) && edge.scope !== "section"
      ? { ...edge, scope: "whole" } : edge;
  });
  const keys = new Set(dependencies.map(e => JSON.stringify([e.beforeItemId, e.afterItemId])));
  for (const edge of recommended.dependencies) {
    // Missing a technical link in the review must not grant section release.
    if (!keys.has(JSON.stringify([edge.beforeItemId, edge.afterItemId]))) dependencies.push({ ...edge, scope: "whole" });
  }
  const merged = { ...review, dependencies };
  const recommendation = { ...recommended, dependencies,
    items: displayRows(data.context.workItems, data.rules, dependencies),
    summary: "已结合本次会话审查和同部位技术前置排序。允许搭接的工序以实际方案为准。" };
  return generateWorkforcePlan({ ...data.payload, constructionReview: merged }, data.snapshot, { recommendation });
}

export async function generateLocalPlan(input, store) {
  const data = await setup(input, store);
  const recommendation = recommend(data, true);
  const { fingerprint, items, dependencies, cautions, blockers, summary } = recommendation;
  if (blockers.length) invalid(blockers.join(" "));
  if (input.sequenceFingerprint !== fingerprint) invalid("工程量、工效或项目条件已变化，请重新识别施工顺序并核对。", 409);
  const acknowledgements = input.acknowledgements ?? [];
  if (!Array.isArray(acknowledgements) || acknowledgements.length !== cautions.length ||
      !cautions.every((_, index) => acknowledgements.includes(index))) invalid("请逐项核对施工顺序中的现场条件后再测算。");
  const constructionReview = {
    fingerprint, summary, dependencies, reviewedItemIds: items.map(item => item.itemId),
    itemDecisions: items.map(({ itemId, reason }) => ({ itemId, reason, sequenceStatus: "determined" })),
    parallelGroups: [], questions: [], assumptions: cautions.map(c => c.message),
  };
  const plan = await generateWorkforcePlan({ ...data.payload, constructionReview }, data.snapshot, { recommendation, local: true });
  plan.workflow.reviewedAt = new Date().toISOString();
  return plan;
}
