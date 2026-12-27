import { buildScheduleOptions as buildClassicOptions } from "../scheduler.js";
import { optimizeSchedule } from "./flow-scheduler.js";

const SCENARIOS = {
  sequential: { id: "sequential", staffingMode: "single-crew-day", name: "顺序施工", shiftsPerDay: 1, hoursPerShift: 8, description: "每道工序配置1个白班班组，按推荐次序及实际技术前置施工。" },
  singleCrewOverlap: { id: "single-crew-day-overlap", staffingMode: "single-crew-day-overlap", name: "单班组白班多工序搭接", shiftsPerDay: 1, hoursPerShift: 8, description: "每道工序各配1个8小时白班班组，仅在GPT已确认独立工作面和可平行条件的工序之间搭接；不增加单项班组或跳过技术前置。" },
  multiCrewOverlap: { id: "multi-crew-day-overlap", staffingMode: "multi-crew-day-overlap", name: "多班组白班多工序搭接", shiftsPerDay: 1, hoursPerShift: 8, description: "单班组白班搭接仍不足时，在同一已确认可平行条件和技术前置下反算各工序的整数白班班组；新增班组所需的工作面、人员、设备和材料供应能力仍须现场核实，本方案为条件性资源估算。" },
  twoShift: { id: "two-shift", staffingMode: "two-shift", name: "单班组早晚班", shiftsPerDay: 2, hoursPerShift: 8, description: "每道工序早、晚班各1个班组，两套人员；不改变施工先后顺序。" },
  multiCrew: { id: "multi-crew-day", staffingMode: "multi-crew-day", name: "多班组白班", shiftsPerDay: 1, hoursPerShift: 8, description: "按工期反算每道工序所需的整数白班班组，不靠跨分部穿插赶工。" },
};
function technicalOrder(entries, dependencies) {
  const pending = entries.filter((entry) => entry.definition);
  const ordered = [];
  const completed = new Set();
  while (pending.length) {
    const index = pending.findIndex((entry) => [...(dependencies?.get(entry.result.sequence) ?? entry.result.dependsOnSequences ?? [])]
      .every((sequence) => completed.has(sequence)));
    if (index < 0) {
      const error = new Error("工序技术前后置存在循环或缺少可排程工效，无法生成施工顺序");
      error.statusCode = 400;
      throw error;
    }
    const [entry] = pending.splice(index, 1);
    ordered.push(entry);
    completed.add(entry.result.sequence);
  }
  return ordered;
}

function divisionOrder(entries, constraints, allowInterleaved = false) {
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.definition) continue;
    const divisionId = entry.result.divisionId;
    if (!groups.has(divisionId)) groups.set(divisionId, {
      divisionId, division: entry.result.division, entries: [], prerequisites: new Set(),
    });
    groups.get(divisionId).entries.push(entry);
  }
  const bySequence = new Map(entries.map((entry) => [entry.result.sequence, entry]));
  for (const group of groups.values()) {
    for (const entry of group.entries) {
      for (const sequence of entry.result.dependsOnSequences ?? []) {
        const predecessor = bySequence.get(sequence);
        if (predecessor && predecessor.result.divisionId !== group.divisionId) {
          group.prerequisites.add(predecessor.result.divisionId);
        }
      }
    }
    const constraint = constraints.get(group.divisionId);
    if (constraint) {
      if (!groups.has(constraint.afterDivisionId)) {
        const error = new Error(`分部 ${group.entries[0].result.divisionSequence} 的限制目标存在缺少可用工效的工序，无法判断何时全部完成`);
        error.statusCode = 400;
        throw error;
      }
      group.prerequisites.add(constraint.afterDivisionId);
    }
  }
  const ordered = [];
  const completed = new Set();
  const pending = [...groups.values()];
  if (allowInterleaved) {
    // A valid task graph can span divisions in both directions (e.g. structural
    // work and electrical embeds). Keep those divisions in one scheduling stage,
    // with task dependencies deciding their actual order.
    const indices = new Map();
    const low = new Map();
    const stack = [];
    const onStack = new Set();
    const components = [];
    let next = 0;
    function visit(id) {
      indices.set(id, next);
      low.set(id, next++);
      stack.push(id);
      onStack.add(id);
      for (const prerequisite of groups.get(id).prerequisites) {
        if (!indices.has(prerequisite)) {
          visit(prerequisite);
          low.set(id, Math.min(low.get(id), low.get(prerequisite)));
        } else if (onStack.has(prerequisite)) low.set(id, Math.min(low.get(id), indices.get(prerequisite)));
      }
      if (low.get(id) === indices.get(id)) {
        const component = [];
        let member;
        do {
          member = stack.pop();
          onStack.delete(member);
          component.push(groups.get(member));
        } while (member !== id);
        component.sort((a, b) => a.entries[0].result.divisionSequence - b.entries[0].result.divisionSequence);
        components.push(component);
      }
    }
    for (const id of groups.keys()) if (!indices.has(id)) visit(id);
    const owner = new Map(components.flatMap((component, index) => component.map((group) => [group.divisionId, index])));
    const remaining = components.map((component, id) => ({ id, component,
      prerequisites: new Set(component.flatMap((group) => [...group.prerequisites].map((key) => owner.get(key))).filter((key) => key !== id)),
      first: Math.min(...component.map((group) => group.entries[0].result.divisionSequence)),
    })).sort((a, b) => a.first - b.first);
    let stage = 0;
    while (remaining.length) {
      const index = remaining.findIndex((component) => [...component.prerequisites].every((id) => completed.has(id)));
      if (index < 0) throw new Error("无法排列项目施工阶段");
      const [component] = remaining.splice(index, 1);
      for (const group of component.component) ordered.push({ ...group, stage });
      completed.add(component.id);
      stage += 1;
    }
    return ordered;
  }
  while (pending.length) {
    const index = pending.findIndex((group) => [...group.prerequisites].every((id) => completed.has(id)));
    if (index < 0) {
      const error = new Error("分部限制或技术前置形成循环，无法确定分部施工顺序；请核查分部划分和限制");
      error.statusCode = 400;
      throw error;
    }
    const [group] = pending.splice(index, 1);
    ordered.push({ ...group, stage: ordered.length });
    completed.add(group.divisionId);
  }
  return ordered;
}

function staffing(definition, teams) {
  if (definition.mode === "equipment_hour") {
    return {
      dailyOutput: definition.output * 10 * teams,
      people: {},
      equipment: { [definition.equipment?.[0] ?? definition.name]: teams },
    };
  }
  if (definition.mode === "role_productivity") {
    const targetOutput = definition.baseOutput * teams;
    const people = Object.fromEntries(
      Object.entries(definition.roleProductivity).map(([role, rate]) => [role, Math.ceil(targetOutput / rate - 1e-12)]),
    );
    return {
      dailyOutput: Math.min(...Object.entries(people).map(([role, count]) => count * definition.roleProductivity[role])),
      people,
      equipment: {},
    };
  }
  return {
    dailyOutput: definition.output * teams,
    people: Object.fromEntries(Object.entries(definition.crew).map(([role, count]) => [role, count * teams])),
    equipment: {},
  };
}

function invalidSchedule(message) {
  const error = new Error(message);
  error.statusCode = 400;
  throw error;
}

// The original resource options retain the same division stages. The reviewed
// overlap option separately removes only those artificial whole-stage edges.
function scheduleGraph(prepared, constraints, allowInterleaved, includeDivisionStages = true) {
  technicalOrder(prepared);
  const divisions = divisionOrder(prepared, constraints, allowInterleaved);
  const stages = new Map();
  for (const group of divisions) stages.set(group.stage, [...(stages.get(group.stage) ?? []), ...group.entries]);
  const dependencies = new Map(prepared.filter((entry) => entry.definition)
    .map((entry) => [entry.result.sequence, new Set(entry.result.dependsOnSequences ?? [])]));
  for (const group of divisions) {
    const preceding = includeDivisionStages ? stages.get(group.stage - 1) ?? [] : [];
    const constraint = constraints.get(group.divisionId);
    const targets = constraint ? prepared.filter((entry) =>
      entry.result.divisionId === constraint.afterDivisionId
      && (!constraint.afterSubitemId || entry.result.subitemId === constraint.afterSubitemId)
      && (!constraint.afterItemId || entry.result.itemId === constraint.afterItemId)) : [];
    if (constraint && (!targets.length || targets.some((entry) => !entry.definition))) {
      invalidSchedule("分部限制目标存在缺少可用工效的工序，无法判断何时全部完成");
    }
    for (const entry of group.entries) {
      const required = dependencies.get(entry.result.sequence);
      for (const previous of [...preceding, ...targets]) required.add(previous.result.sequence);
    }
  }
  return { divisions, dependencies, ordered: technicalOrder(prepared, dependencies) };
}

export function buildScheduleOptions(prepared, days, effectiveDays, constraints = new Map(), options = {}) {
  const { preferredOrder, allowInterleaved = false, project, parallelGroups = [] } = options;
  // Keep the stable solver in a single place. The authenticated trial always
  // provides a fingerprinted, reviewed order to activate the resource solver.
  if (!preferredOrder) return buildClassicOptions(prepared, days, effectiveDays, constraints, options);
  const positions = new Map(preferredOrder.map((id, i) => [id, i]));
  const priority = [...prepared].sort((a,b) => positions.get(a.result.itemId) - positions.get(b.result.itemId));
  const graph = scheduleGraph(priority, constraints, allowInterleaved, false);
  return optimizeSchedule({ prepared, graph, days, project, parallelGroups, staffing, scenarios: SCENARIOS });
}
