import { enumerateCalendarDays } from "../../public/calendar.js";
import { inferSequence } from "./sequence-rules.js";
import { orderItems } from "./sequence-order.js";

// This module only consumes the saved plan and the confirmed progress snapshot.
// Never look up today's library: changing a rate must not silently change a saved job.
const DAY = 86_400_000;
const positive = value => Number.isFinite(value) && value > 0;
const count = value => Number.isSafeInteger(value) && value > 0;
const display = value => Number(value.toPrecision(12));
const sum = values => Object.values(values).reduce((a, b) => a + b, 0);

function invalid(message) {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

function choices(plan) {
  const options = plan?.planOptions?.length ? plan.planOptions : [
    { id: plan?.selectedOptionId || "baseline", name: "原测算方案", workItems: plan?.workItems },
  ];
  const available = options.filter(option => option.feasible !== false && option.workItems?.length);
  if (!available.length) invalid("原测算没有可用的工序明细");
  return available.map((option, index) => ({
    ...option, id: String(option.id || "option-" + (index + 1)),
    label: String(option.name || "方案 " + (index + 1)),
  }));
}

function rows(option) {
  const seen = new Set();
  const sequences = new Set();
  return option.workItems.map((row, index) => {
    const sequence = row.sequence ?? index + 1;
    const itemId = String(row.itemId || "item-" + sequence);
    if (!count(sequence) || seen.has(itemId) || sequences.has(sequence)) invalid("原测算工序标识或序号不唯一");
    if (!positive(row.quantity)) invalid("原测算工序工程量无效");
    seen.add(itemId);
    sequences.add(sequence);
    return { ...row, itemId, sequence };
  });
}

function originalBaseline(plan) {
  const options = choices(plan);
  const primary = options.find(option => option.id === plan.selectedOptionId) ?? options[0];
  return {
    primary,
    scenarios: options.map(({ id, label }) => ({ id, label })),
    items: rows(primary).map(row => ({
      itemId: row.itemId, number: String(row.hierarchyNumber || row.sequence),
      name: row.name || "未命名工序", category: row.category || "",
      unit: row.unit || "", quantity: row.quantity,
      location: [...new Set([row.divisionRemark, row.remark].filter(Boolean))].join(" · "),
    })),
  };
}

export function weeklyBaseline(plan) {
  const { primary, ...baseline } = originalBaseline(plan);
  const sequence = constructionSequence(plan, primary, rows(primary));
  return { ...baseline, sequence };
}

function dateValue(value) {
  const time = Date.parse(value + "T00:00:00Z");
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)
      || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    invalid("请核实进度日期和原方案的开工、完工日期");
  }
  return time;
}

function progressMap(items, baseline) {
  if (!Array.isArray(items) || items.length !== baseline.length) invalid("请逐项确认所有工序的累计完成量与放行状态");
  const map = new Map(items.map(item => [item?.itemId, item]));
  for (const row of baseline) {
    const item = map.get(row.itemId);
    if (!item) invalid("工序标识缺失、重复或不属于原方案");
    if (!Number.isFinite(item.completed) || item.completed < 0 || item.completed > row.quantity) {
      invalid(row.name + "的累计完成量应在 0 到原工程量之间");
    }
    if (typeof item.released !== "boolean") invalid(row.name + "尚未确认工作面或放行状态");
  }
  return map;
}

// Versions through 0.18.0 stored rates as formatted strings, without numeric output.
// Accept only unambiguous units; never infer a rate from duration or rounded person-days.
function snapshotRate(row, equipment) {
  if (row.output !== undefined) return row.output;
  const match = /^(\d+(?:\.\d+)?(?:e[+-]?\d+)?)(.+)$/i.exec(row.productivity || "");
  const expected = row.unit + (equipment ? "/小时·台" : "/班组·8h");
  return match?.[2] === expected ? Number(match[1]) : null;
}

function resources(row, warnings, optimization, limit) {
  if ((row.status && row.status !== "calculated") || !row.unit) return null;
  const crews = row.crewsPerShift ?? row.requiredCrews ?? row.requiredUnitsRaw;
  if (!count(crews) || ![1, 2].includes(row.shiftsPerDay)) return null;
  const shifts = optimization.allowNight === false ? 1 : row.shiftsPerDay;
  // New plans save net capacity per shift, before date/night factors. Never
  // apply marginal crew efficiency twice or derive it from rounded durations.
  const saved = row.optimizedCapacity;
  if (saved !== undefined && !positive(saved)) return null;
  if (row.mode === "equipment_hour") {
    const hourly = snapshotRate(row, true);
    const hours = row.equipmentOperatingHoursPerDay;
    const devices = Object.entries(row.requiredEquipment ?? {});
    if ((saved === undefined && (!positive(hourly) || !positive(hours))) || row.shiftsPerDay !== 1 || !devices.length
        || devices.some(([, n]) => !count(n)) || sum(row.requiredEquipment) !== crews) return null;
    return { capacity: saved ?? hourly * hours * crews, shifts, crews, people: {}, equipment: { ...row.requiredEquipment } };
  }
  const staffing = Object.entries(row.crewPerShift ?? {});
  if (!staffing.length || staffing.some(([, n]) => !positive(n)) || (row.hoursPerShift != null && row.hoursPerShift !== 8)) return null;
  if (row.mode && !["role_productivity", "crew_day"].includes(row.mode)) return null;
  let capacity = saved;
  if (saved === undefined && row.mode === "role_productivity") {
    const rates = Object.entries(row.roleProductivity ?? {});
    if (!rates.length || rates.some(([key, rate]) => !positive(rate) || !positive(row.crewPerShift[key]))) return null;
    capacity = Math.min(...rates.map(([key, rate]) => rate * row.crewPerShift[key]));
  } else if (saved === undefined) {
    const rate = snapshotRate(row, false);
    if (!positive(rate)) return null;
    capacity = rate * crews;
  }
  if (saved === undefined && optimization.efficiency != null && crews > 1) {
    capacity *= (1 + (crews - 1) * optimization.efficiency) / crews;
  }
  if (staffing.some(([, n]) => !Number.isInteger(n))) {
    warnings.add("班组折算人数含小数，按每项每班各角色向上取整安排到岗人数，产能沿用原工效。");
  }
  const people = Object.fromEntries(staffing.map(([role, n]) => [role, Math.ceil(n)]));
  const machines = crews * (limit.machinesPerCrew ?? 0);
  return { capacity, shifts, crews, people, equipment: machines ? { 配套机械: machines } : {} };
}

function parallelGroups(plan) {
  const groups = (plan.workflow?.parallelGroups ?? []).map(group => new Set(group.itemIds));
  const ids = plan.project?.optimization?.parallelIds;
  if (ids?.length > 1) groups.push(new Set(ids));
  return groups;
}

// Reconcile the legacy dependency formats before considering new rules. Only
// explicit handovers and technical links are gates. Rank orders ready tasks.
function constructionSequence(plan, option, items) {
  const byId = new Map(items.map(t => [t.itemId, t]));
  const bySeq = new Map(items.map(t => [t.sequence, t]));
  const number = t => String(t.hierarchyNumber || t.sequence);
  const incoming = new Map(items.map(t => [t.itemId, new Set()]));
  const links = [];
  function link(before, after) {
    if (!before || !after) invalid("原方案的前置工序无法匹配，请先复核原方案");
    const prior = incoming.get(after.itemId);
    if (!prior.has(before.itemId)) {
      prior.add(before.itemId);
      links.push({ beforeItemId: before.itemId, afterItemId: after.itemId });
    }
  }
  for (const task of items) {
    for (const n of task.dependsOnSequences ?? []) link(bySeq.get(n), task);
  }
  for (const edge of plan.workflow?.dependencies ?? []) {
    link(byId.get(edge.beforeItemId) ?? bySeq.get(edge.beforeSequence),
      byId.get(edge.afterItemId) ?? bySeq.get(edge.afterSequence));
  }
  // Older plans allowed an explicit wait on a division, subitem or task.
  for (const division of option.divisionSchedule ?? plan.divisionSchedule ?? []) {
    if (!division.afterDivision) continue;
    const prefix = String(division.afterDivision).split(" · ")[0];
    const required = items.filter(t => number(t) === prefix || number(t).startsWith(prefix + "."));
    if (!required.length) invalid("原分部等待条件无法匹配，请先复核原方案");
    for (const task of items.filter(t => t.divisionId === division.divisionId)) {
      for (const before of required) link(before, task);
    }
  }
  function follows(child, parent) {
    const seen = new Set(incoming.get(child));
    for (const id of seen) {
      if (id === parent) return true;
      for (const prior of incoming.get(id)) seen.add(prior);
    }
    return false;
  }
  const rules = inferSequence(items);
  const groups = parallelGroups(plan);
  const saved = new Map((plan.workflow?.recommendation?.items ?? []).map((row, i) => [row.itemId, i]));
  const reasons = new Map((plan.workflow?.itemDecisions ?? []).map(row => [row.itemId, row.reason]));
  const descriptions = new Map(rules.items.map(rule => [rule.itemId, rule]));
  const warnings = new Set();
  if (items.some(row => row.sections?.length > 1)) {
    warnings.add("原方案含流水段。现场按整项确认，未单独核验各段交接。七天计划仅在整项前置实际完工并放行后安排后续工序。");
  }
  const conflicts = new Map();
  const supplements = new Map();
  for (const edge of rules.dependencies) {
    const { beforeItemId: a, afterItemId: b } = edge;
    const before = byId.get(a), after = byId.get(b);
    if (follows(b, a)) continue;
    const pair = number(before) + " " + before.name + " → " + number(after) + " " + after.name;
    if (follows(a, b)) {
      // An explicit reverse path must never be removed or converted to a cycle.
      // Block the unsafe start until its real-world prerequisite is verified.
      warnings.add("原方案与建议顺序冲突（" + pair + "）。请复核原方案，未核实前置完成并放行前暂停后项。");
      if (!conflicts.has(b)) conflicts.set(b, []);
      conflicts.get(b).push(a);
      continue;
    }
    link(before, after);
    if (!supplements.has(b)) supplements.set(b, []);
    supplements.get(b).push(a);
    warnings.add("周计划补充前置（" + pair + "）。" + edge.reason);
  }
  // A pair can lose permission to overlap through an intervening handover,
  // even when the new edges do not directly reference the approved pair.
  if (supplements.size && groups.length) {
    const affected = new Set();
    for (const [id, prior] of incoming) {
      const related = groups.filter(group => group.has(id));
      if (!related.length) continue;
      const ancestors = new Set(prior);
      for (const earlier of ancestors) {
        if (related.some(group => group.has(earlier))) {
          affected.add(number(byId.get(earlier)));
          affected.add(number(byId.get(id)));
        }
        for (const prev of incoming.get(earlier)) ancestors.add(prev);
      }
    }
    if (affected.size) warnings.add("原方案部分搭接与补充前置冲突，周计划暂停该搭接。涉及工序 " + [...affected].join("、") + "。");
  }
  for (const { itemIds, message } of rules.cautions) {
    const labels = itemIds.map(id => number(byId.get(id))).join("、");
    warnings.add(labels + "　" + message);
  }
  const start = row => row.startDay ?? (row.startDate
    ? (dateValue(row.startDate) - dateValue(plan.project.startDate)) / DAY : Infinity);
  const priority = [...items].sort((a, b) => start(a) - start(b)
    || (saved.get(a.itemId) ?? Infinity) - (saved.get(b.itemId) ?? Infinity)
    || descriptions.get(a.itemId).rank - descriptions.get(b.itemId).rank || a.sequence - b.sequence);
  const ordered = orderItems(priority, links, []);
  return {
    warnings: [...warnings], scenarioLabel: option.label,
    items: ordered.map(itemId => ({
      itemId, requires: [...incoming.get(itemId)],
      reason: reasons.get(itemId) || descriptions.get(itemId).reason,
      added: supplements.get(itemId) ?? [], conflict: conflicts.get(itemId) ?? [],
    })),
  };
}

function prerequisites(tasks, sequence) {
  const byId = new Map(tasks.map(t => [t.itemId, t]));
  return sequence.items.map(({ itemId, requires, conflict }, index) => {
    const task = byId.get(itemId);
    task.order = index;
    const unresolved = conflict.map(id => byId.get(id)).find(p => p.completed < p.quantity || !p.released);
    const blocked = requires.map(id => byId.get(id)).find(previous => !previous.cleared);
    task.cleared = !unresolved && !blocked && task.completed === task.quantity && task.released;
    if (unresolved) task.hold = "顺序冲突，待核实 " + unresolved.number + " " + unresolved.name + " 完工并放行";
    else if (blocked) task.hold = "待前置 " + blocked.number + " " + blocked.name + " 完工并确认放行";
    else if (!task.released) task.hold = task.completed === task.quantity ? "已完成，待确认放行" : "工作面尚未确认可施工";
    else if (task.completed < task.quantity && !task.resource) task.hold = "原方案工效、单位或班组信息不可用";
    return task;
  });
}

function add(map, key, n) {
  const total = (map.get(key) ?? 0) + n;
  if (!count(total)) invalid("原方案人员或设备数量无效");
  map.set(key, total);
}

function scheduleDay(day, tasks, deadline, projectStart, canOverlap, optimization, warnings) {
  const trades = new Map(), equipment = new Map(), byTrade = new Map();
  const active = [];
  let pumping = false;
  let faces = 0, machines = 0, headcount = 0;
  // Preserve the original order for non-overlapping tasks. A technical predecessor,
  // unlike a staffing sequence, is never released by a forecast within this week.
  const unfinished = tasks.filter(t => t.remaining > 0);
  for (const task of unfinished) {
    if (day.date < projectStart || task.hold) continue;
    // An older snapshot can put the technical successor first on the calendar.
    // Do not let its obsolete dates block its own prerequisite.
    if (unfinished.some(other => other.order < task.order && other.finish < task.start)) continue;
    if (active.some(other => !canOverlap(task.itemId, other.itemId))) continue;
    const { capacity, shifts, crews, people, equipment: devices } = task.resource;
    const perShift = capacity * day.factor;
    if (!positive(perShift)) invalid("原方案工效或日历比例超出可测算范围");
    const supply = task.limit.maxOutput ?? Infinity;
    let worked = shifts === 2 && Math.min(task.remaining, supply) > perShift * (1 + 1e-12) ? 2 : 1;
    const devicesNeeded = sum(devices);
    const isPump = task.row.mode === "equipment_hour" && task.category === "降排水";
    const electrician = isPump && !pumping ? 1 : 0;
    const personnel = sum(people);
    // The same machines and workfaces can be reused at night. Each actual
    // roster counts separately towards daily arrivals, plus one pump attendant.
    const maxPeople = optimization.maxPeople ?? Infinity;
    const remainingPlaces = maxPeople - headcount - electrician;
    const exceeded = [
      crews > Math.min(task.limit.maxCrews ?? Infinity, optimization.maxCrews ?? Infinity) && "单项班组",
      faces + crews > (optimization.maxFaces ?? Infinity) && "工作面",
      machines + devicesNeeded > (optimization.maxMachines ?? Infinity) && "机械",
      personnel > remainingPlaces && "每日人数",
    ].filter(Boolean);
    if (exceeded.length) {
      task.waitReason = "受" + exceeded.join("、") + "上限限制";
      warnings.add(task.number + " " + task.name + task.waitReason + "，部分日期无法安排，请复核资源。");
      continue;
    }
    if (worked === 2 && personnel * 2 > remainingPlaces) {
      worked = 1;
      warnings.add(task.number + " " + task.name + "因每日人数上限，部分日期仅安排白班。");
    }
    const available = Math.min(supply, perShift * (worked === 2 ? 1 + (optimization.nightFactor ?? 1) : 1));
    if (!positive(available)) invalid("原方案日供应量或班次产能无效");
    const output = task.remaining <= available * (1 + 1e-12) ? task.remaining : available;
    task.remaining -= output;
    task.planned += output;
    faces += crews;
    machines += devicesNeeded;
    headcount += personnel * worked + electrician;
    for (const [role, n] of Object.entries(people)) add(trades, role, n * worked);
    if (personnel) add(byTrade, task.category || task.name, personnel * worked);
    for (const [name, n] of Object.entries(devices)) add(equipment, name, n);
    if (isPump) pumping = true;
    active.push({
      itemId: task.itemId, name: task.name, location: task.location, number: task.number, category: task.category,
      quantity: display(output), unit: task.unit, crewsPerShift: crews, shifts: worked,
      crewPerShift: people, equipment: devices,
    });
  }
  if (pumping) {
    add(trades, "电工", 1);
    add(byTrade, "电工", 1);
  }
  const people = Object.fromEntries(trades);
  return { ...day, overdue: day.date > deadline, headcount: sum(people), trades: people,
    byTrade: Object.fromEntries(byTrade), equipment: Object.fromEntries(equipment), tasks: active };
}

export function buildWeeklyPlan(plan, { date, scenarioId, items }) {
  const baseline = originalBaseline(plan);
  const chosen = scenarioId ?? plan.selectedOptionId ?? baseline.scenarios[0].id;
  const option = choices(plan).find(o => o.id === chosen);
  if (!option) invalid("所选班组方案不属于原测算");
  const progress = progressMap(items, baseline.items);
  const asOf = dateValue(date);
  const { startDate: projectStart, endDate: deadline, calendarRules, optimization = {} } = plan.project ?? {};
  const limits = new Map((optimization.limits ?? []).map(limit => [limit.itemId, limit]));
  if (dateValue(projectStart) > dateValue(deadline)) invalid("原方案完工日期早于开工日期");
  const next = days => new Date(asOf + days * DAY).toISOString().slice(0, 10);
  const startDate = next(1), endDate = next(7);
  const days = enumerateCalendarDays({ calendarRules, startDate, endDate });
  const warnings = new Set();
  if (!calendarRules) warnings.add("原方案未保存日历，采用默认季节和斋月比例。");
  if (startDate < projectStart) warnings.add("项目开工日前不安排劳动力。");
  const details = new Map(rows(option).map(row => [row.itemId, row]));
  if (details.size !== baseline.items.length) invalid("所选方案工序数量与原测算不符");
  const tasks = baseline.items.map(item => {
    const row = details.get(item.itemId);
    if (!row || row.quantity !== item.quantity || (row.unit || "") !== item.unit) invalid("所选方案工程量或单位与原测算不符");
    const { completed, released } = progress.get(item.itemId);
    const remaining = item.quantity - completed;
    const limit = limits.get(item.itemId) ?? {};
    const resource = remaining > 0 && resources(row, warnings, optimization, limit);
    if (remaining > 0 && !resource) warnings.add(item.number + " " + item.name + " 缺少可用工效或班组，未安排人员。");
    const offset = key => row[key + "Day"] ?? (row[key + "Date"] ? (dateValue(row[key + "Date"]) - dateValue(projectStart)) / DAY : null);
    return { ...item, row, resource, limit, completed, released, remaining, planned: 0, hold: "",
      start: offset("start") ?? Infinity, finish: offset("end") ?? Infinity };
  });
  const sequence = constructionSequence(plan, option, [...details.values()]);
  for (const warning of sequence.warnings) warnings.add(warning);
  const order = prerequisites(tasks, sequence);
  const groups = parallelGroups(plan);
  const canOverlap = (a, b) => groups.some(group => group.has(a) && group.has(b));
  const schedule = days.map(day => scheduleDay(day, order, deadline, projectStart, canOverlap, optimization, warnings));
  if (tasks.some(t => t.hold)) warnings.add("暂缓工序不计入到岗人数。预计完工不等于验收放行，请确认后更新计划。");
  if (schedule.some(day => day.overdue && day.tasks.length) || (endDate >= deadline && tasks.some(t => t.remaining > 0))) {
    warnings.add("按已确认条件存在超期风险，原期限后的安排仅供补救评估，请复核资源及工期。");
  }
  if (schedule.some(day => day.tasks.some(task => task.shifts === 2))) warnings.add("早晚班分别配置人员，未开工的晚班不计人日。");
  if (schedule.some(day => day.tasks.some(task => task.crewsPerShift > 1))) warnings.add("多班组沿用原方案，请核实工作面、机械和材料能否满足。");
  if (schedule.some(day => day.tasks.some(task => task.category === "降排水" && Object.keys(task.equipment).length))) {
    warnings.add("当天所有降排水泵合用 1 名电工。");
  }
  const results = tasks.map(({ row, resource, cleared, start, finish, order, limit, waitReason, ...item }) => {
    if (item.remaining > 0 && !item.planned && !item.hold) item.hold = waitReason || "本周未排入，待原方案前序或工作面腾出";
    return { ...item, planned: display(item.planned), remaining: display(item.remaining) };
  });
  return {
    date, startDate, endDate, deadline, scenarioId: option.id, scenarioLabel: option.label,
    peakHeadcount: Math.max(...schedule.map(day => day.headcount)),
    totalPersonDays: schedule.reduce((total, day) => total + day.headcount, 0),
    days: schedule, items: results, warnings: [...warnings],
  };
}
