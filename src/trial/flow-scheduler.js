import { enumerateCalendarDays } from "../../public/calendar.js";
import { criticalPath } from "./critical-path.js";
import { checkOptimization } from "./optimization-settings.js";

const sum = obj => Object.values(obj).reduce((a, b) => a + b, 0);
const round = n => Number(n.toFixed(4));
const key = (a,b) => a < b ? a + "/" + b : b + "/" + a;
const maxUnits = 1_000_000;
const invalid = message => { throw Object.assign(new Error(message), { statusCode: 400 }); };

// A section is a planning unit only. No inferred splitting across different
// scopes, no unconditional overlap and no rewrite of the site's release ledger.
function network(ctx, count, overlap) {
  const { graph, permitted, cfg } = ctx;
  const split = new Set(count > 1 ? cfg.segmentIds : []);
  const bySeq = new Map();
  const nodes = [];
  for (const { result: row } of graph.ordered) {
    const seq = row.sequence;
    const parts = split.has(row.itemId) ? count : 1;
    const predecessors = new Set(graph.dependencies.get(seq));
    const previous = [...bySeq.keys()];
    if (!overlap) {
      if (previous.length) predecessors.add(previous.at(-1));
    } else {
      // Within the same approved flow, earlier stages are already chained.
      let linkedStage = false;
      for (let i = previous.length - 1; i >= 0; --i) {
        const before = previous[i];
        if (parts > 1 && bySeq.get(before).length > 1) {
          // Same section follows the reviewed order. Different sections
          // may advance together, with a single roster per operation.
          if (!linkedStage) predecessors.add(before);
          linkedStage = true;
        } else if (!permitted.has(key(before, seq))) predecessors.add(before);
      }
    }
    const group = [];
    let assigned = 0;
    for (let i = 0; i < parts; ++i) {
      const prior = i ? [group[i-1]] : [];
      for (const pred of predecessors) {
        const prev = bySeq.get(pred);
        if (!prev) invalid("前置顺序未能解析，请复核工序对应关系。");
        if (parts > 1 && prev.length > 1 && !row.wholePredecessors?.includes(pred)) prior.push(prev[i]);
        else if (!i) prior.push(prev.at(-1));
      }
      const quantity = i === parts - 1 ? row.quantity - assigned : row.quantity / parts;
      assigned += quantity;
      if (!(quantity > 0)) invalid("分段工程量过小，请调整单位或减少分段。");
      const node = { id: seq + "-" + (i+1), seq, segment: parts > 1 ? i+1 : 0,
        number: row.hierarchyNumber, name: row.name, quantity, prior };
      group.push(node);
      nodes.push(node);
    }
    bySeq.set(seq, group);
  }
  return { count, nodes, bySeq, overlap };
}

function roster(ctx, entry, crews, shifts) {
  const { definition: def, result: row } = entry;
  const { cfg, limits, staffing } = ctx;
  const limit = limits.get(row.itemId) || {};
  const isDevice = def.mode === "equipment_hour";
  const raw = staffing(def, crews);
  const capacity = raw.dailyOutput * ((1 + (crews - 1) * (cfg.efficiency ?? 1)) / crews);
  const people = Object.fromEntries(Object.entries(raw.people).map(([k,v]) => [k, Math.ceil(v)]));
  const size = sum(people);
  const machines = isDevice ? crews : crews * (limit.machinesPerCrew ?? 0);
  const equipment = isDevice ? raw.equipment : machines ? { 配套机械: machines } : {};
  const pump = isDevice && def.category === "降排水";
  const supply = limit.maxOutput ?? Infinity;
  if (!(capacity > 0 && Number.isFinite(capacity) && Number.isSafeInteger(size))) invalid("班组人数或工效无效，请检查 " + row.name);
  const reason = crews > Math.min(limit.maxCrews ?? maxUnits, cfg.maxCrews ?? maxUnits) ? "每班组数"
    : size + Number(pump) > (cfg.maxPeople ?? Infinity) ? "每日到岗人数"
    : crews > (cfg.maxFaces ?? Infinity) ? "工作面"
    : machines > (cfg.maxMachines ?? Infinity) ? "机械" : null;
  const runsNight = !isDevice && shifts === 2 && size*2 <= (cfg.maxPeople ?? Infinity);
  return { crews, shifts: runsNight ? 2 : 1, people, size, pump, machines, equipment, capacity, supply,
    problem: reason && row.hierarchyNumber + " " + row.name + " 超过" + reason + "上限" };
}

function dayAt(ctx, i) {
  if (i >= 36600) return;
  if (i >= ctx.calendar.length) {
    const date = offset => new Date(ctx.epoch + 86400000 * offset).toISOString().slice(0,10);
    const last = Math.min(36599, Math.max(i + 92, ctx.calendar.length * 2 - 1));
    if (date(last).length !== 10) return;
    ctx.calendar.push(...enumerateCalendarDays({ ...ctx.project, startDate: date(ctx.calendar.length), endDate: date(last) }));
  }
  return ctx.calendar[i];
}

// Non-preemptive placement. If a later day conflicts, move the whole
// operation/section. Record the actual blocking job for resource-aware CPM.
function simulate(ctx, net, units, shifts) {
  const { cfg } = ctx;
  const resources = new Map();
  for (const entry of ctx.graph.ordered) {
    const n = entry.result.sequence;
    const r = roster(ctx, entry, units.get(n) ?? 1, shifts);
    if (r.problem) return { problem: r.problem };
    resources.set(n, r);
  }
  const slots = [], tasks = [], placed = new Map();
  let anyOverlap = false, anyNight = false, anyPipeline = false;
  const reasons = new Set();
  for (const node of net.nodes) {
    const r = resources.get(node.seq);
    const prior = node.prior.map(t => placed.get(t.id));
    let start = prior.reduce((d,t) => Math.max(d,t.endDay + 1), 0);
    let blocker;
    let usage;
    for (;;) {
      usage = [];
      let remaining = node.quantity;
      while (remaining > 0) {
        const i = start + usage.length;
        const day = dayAt(ctx, i);
        if (!day) return { problem: "工期超过可预测范围，请核查日产上限及工程量" };
        const white = day.factor * r.capacity;
        const booked = slots[i];
        const wantNight = r.shifts === 2 && Math.min(remaining, r.supply) > white * (1 + 1e-12);
        const night = wantNight && (booked?.people ?? 0) + r.size * 2 <= (cfg.maxPeople ?? Infinity);
        if (wantNight && !night) reasons.add("每日到岗人数");
        const output = Math.min(r.supply, white * (night ? 1 + (cfg.nightFactor ?? 1) : 1));
        const worked = night ? 2 : 1;
        const people = r.size * worked + Number(r.pump && !booked?.pump);
        const constraint = booked && (booked.people + people > (cfg.maxPeople ?? Infinity) ? "每日到岗人数"
          : booked.machines + r.machines > (cfg.maxMachines ?? Infinity) ? "机械"
          : booked.faces + r.crews > (cfg.maxFaces ?? Infinity) ? "工作面" : "");
        if (constraint) {
          reasons.add(constraint);
          const active = booked.tasks.filter(t => {
            const other = resources.get(t.sequence);
            return constraint === "机械" ? other.machines : constraint === "工作面" || other.size || other.pump;
          });
          blocker = active.reduce((best,t) => t.endDay < best.endDay ? t : best, active[0] || booked.tasks[0]);
          // Retry from the next date (night or seasonal demand can change).
          start = i + 1;
          break;
        }
        if (!(output > 0 && Number.isFinite(output))) invalid("产能超出可计算范围");
        usage.push({ worked, people, factor: day.factor });
        remaining = remaining <= output * (1 + 1e-12) ? 0 : remaining - output;
      }
      if (remaining === 0) break;
    }
    const end = start + usage.length - 1;
    const drivers = [...prior];
    if (blocker && blocker.endDay < start) drivers.push(blocker);
    // Keep only the controlling section of each predecessor for a compact DAG.
    const links = drivers.map(t => t.id);
    const task = { id: node.id, number: node.number, name: node.name, sequence: node.seq, segment: node.segment,
      startDay: start, endDay: end, predecessors: links };
    placed.set(node.id,task);
    tasks.push(task);
    let activeShifts = 0, effectiveDays = 0;
    const dayOnlyDates = [];
    usage.forEach(({ worked, people, factor }, j) => {
      const i = start + j;
      const day = slots[i] ??= { people: 0, faces: 0, machines: 0, tasks: [], pump: false };
      if (day.tasks.length) anyOverlap = true;
      if (node.segment && day.tasks.some(t => t.segment && t.segment !== node.segment)) anyPipeline = true;
      if (worked === 2) anyNight = true;
      if (r.shifts === 2 && worked === 1 && i !== end) dayOnlyDates.push(ctx.calendar[i].date);
      day.people += people;
      day.faces += r.crews;
      day.machines += r.machines;
      day.pump ||= r.pump;
      day.tasks.push(task);
      activeShifts += worked;
      effectiveDays += factor * (worked === 2 ? 1 + (cfg.nightFactor ?? 1) : 1);
    });
    task.part = { segment: node.segment, quantity: node.quantity, startDay: start, endDay: end,
      startDate: ctx.calendar[start].date, endDate: ctx.calendar[end].date,
      durationDays: usage.length, activeShifts, lastDayShifts: usage.at(-1).worked, effectiveDays: round(effectiveDays),
      ...(dayOnlyDates.length ? { dayOnlyDates } : {}) };
  }
  const durationDays = slots.length;
  return { durationDays, feasible: durationDays <= ctx.days.length, slots, tasks, placed, resources, units, shifts,
    anyOverlap, anyNight, anyPipeline, net, delays: [...reasons] };
}

// Bounded search. Try the driving path first, then scale the remaining
// requirements together (parallel critical paths may have to shrink at once).
// Re-run the full calendar every time; adding a crew may consume another face.
function accelerate(ctx, net, shifts, seed) {
  const bySeq = new Map(ctx.graph.ordered.map(entry => [entry.result.sequence, entry]));
  const ceiling = new Map();
  for (const [seq,entry] of bySeq) {
    const r = roster(ctx, entry, 1, shifts);
    if (r.problem) return { problem: r.problem };
    const cfg = ctx.cfg;
    const max = Math.min(maxUnits, cfg.maxCrews ?? Infinity, cfg.maxFaces ?? Infinity,
      ctx.limits.get(entry.result.itemId)?.maxCrews ?? Infinity,
      r.machines ? Math.floor((cfg.maxMachines ?? Infinity) / r.machines) : Infinity);
    const perPart = Math.min(entry.result.quantity / net.bySeq.get(seq).length, r.supply);
    const minFactor = ctx.minFactor;
    const useful = 1 + Math.max(0, Math.ceil((perPart / (minFactor * r.capacity) - 1) / (cfg.efficiency ?? 1) - 1e-12));
    // Fractional role requirements are rounded after pooling crews.
    let high = Math.min(max, useful), low = 1;
    if (cfg.maxPeople != null && r.size) {
      while (low < high) {
        const mid = Math.ceil((low+high)/2);
        if (roster(ctx,entry,mid,shifts).problem) high = mid-1;
        else low = mid;
      }
    }
    ceiling.set(seq, high);
  }
  let best = seed;
  let tries = 0;
  const budget = Math.max(16, Math.min(140, Math.floor(60000 / Math.max(1,net.nodes.length))));
  const run = units => {
    if (++tries > budget) return null;
    const result = simulate(ctx, net, units, shifts);
    return result.problem ? null : result;
  };
  const improves = (trial, old) => trial && (old?.durationDays == null || trial.durationDays < old.durationDays);
  for (let pass = 0; pass < 12 && !best.feasible && best.tasks && tries < budget / 2; pass++) {
    const cpm = criticalPath(best.tasks);
    const critical = new Set(cpm.items.filter(t => t.critical && t.endDay > t.startDay)
      .sort((a,b) => (b.endDay - b.startDay) - (a.endDay - a.startDay)).map(t => t.sequence));
    let next = best;
    const combined = new Map(best.units);
    for (const seq of critical) {
      const n = best.units.get(seq) ?? 1;
      const max = ceiling.get(seq);
      if (n >= max) continue;
      const count = Math.min(max, n + Math.max(1, Math.ceil(n * (best.durationDays / ctx.days.length - 1))));
      combined.set(seq,count);
      if (tries < budget / 3) {
        const trial = run(new Map(best.units).set(seq, count));
        if (improves(trial, next)) next = trial;
        if (next.feasible) break;
      }
    }
    if (!next.feasible) {
      const trial = run(combined);
      if (improves(trial, next)) next = trial;
    }
    if (best === next) break;
    best = next;
  }
  if (!best.feasible) {
    for (let scale = 2; scale <= 2097152 && tries < budget; scale *= 2) {
      const trial = run(new Map([...ceiling].map(([seq,max]) => [seq, Math.min(scale,max)])));
      if (improves(trial,best)) best = trial;
      if (best.feasible || [...ceiling.values()].every(max => max <= scale)) break;
    }
  }
  if (best.feasible) {
    const slack = new Map(criticalPath(best.tasks).items.map(t => [t.sequence, t.totalFloat]));
    for (const [seq,n] of [...best.units].sort(([a],[b]) => slack.get(b) - slack.get(a))) {
      let lo = 1, hi = n;
      while (lo < hi && tries < budget) {
        const middle = Math.floor((lo + hi) / 2);
        const trial = run(new Map(best.units).set(seq,middle));
        if (trial?.feasible) { best = trial; hi = middle; }
        else lo = middle + 1;
      }
    }
  }
  return best;
}

function summarize(ctx, run, scenario) {
  const { slots, resources, net, placed, durationDays } = run;
  const cpm = criticalPath(run.tasks.map(({part,...task}) => task));
  const critical = new Set(cpm.criticalIds);
  const workItems = ctx.prepared.map(({ result: row, definition: def }) => {
    if (!def) return { ...row };
    const r = resources.get(row.sequence);
    const sections = net.bySeq.get(row.sequence).map(({id}) => ({ ...placed.get(id).part, critical: critical.has(id) }));
    const first = sections[0], last = sections.at(-1);
    const add = key => sections.reduce((a,s) => a + s[key], 0);
    const activeShifts = add("activeShifts");
    const peakShifts = activeShifts > add("durationDays") ? 2 : 1;
    const multiply = n => Object.fromEntries(Object.entries(r.people).map(([k,v]) => [k,v*n]));
    return { ...row,
      ...(def.mode === "equipment_hour" ? { requiredEquipment: r.equipment, requiredUnitsRaw: r.crews, equipmentOperatingHoursPerDay: 10 }
        : def.mode === "role_productivity" ? { roleProductivity: def.roleProductivity }
        : { requiredCrews: r.crews, totalCrewRosters: r.crews*peakShifts, standardCrewSize: sum(def.crew) }),
      optimizedCapacity: r.capacity, crewsPerShift: r.crews, shiftsPerDay: peakShifts, hoursPerShift: def.mode === "equipment_hour" ? null : 8,
      crewPerShift: r.people, peakCrew: multiply(peakShifts), personDaysByTrade: multiply(activeShifts),
      startDay: first.startDay, endDay: last.endDay, startDate: first.startDate, endDate: last.endDate, durationDays: add("durationDays"),
      activeShifts, effectiveDays: round(add("effectiveDays")), lastDayShifts: last.lastDayShifts,
      critical: sections.some(s => s.critical),
      ...(sections.length > 1 ? { sections } : first.dayOnlyDates ? {dayOnlyDates:first.dayOnlyDates} : {}) };
  });
  const divisionSchedule = ctx.graph.divisions.map(group => {
    const rows = workItems.filter(item => item.divisionId === group.divisionId && item.status === "calculated");
    return { divisionId: group.divisionId, division: group.division, divisionSequence: rows[0].divisionSequence,
      divisionRemark: rows[0].divisionRemark, afterDivision: null,
      startDate: ctx.days[Math.min(...rows.map(r=>r.startDay))].date, endDate:ctx.days[Math.max(...rows.map(r=>r.endDay))].date };
  }).sort((a,b) => a.startDate.localeCompare(b.startDate));
  const tradePeak = new Map(), tradePeakPerShift = new Map(), tradePersonDays = new Map(), equipmentPeak = new Map();
  const increment = (m,k,v) => m.set(k,(m.get(k)||0)+v);
  const peak = (m,k,v) => m.set(k,Math.max(m.get(k)||0,v));
  const actualPairs = new Set();
  const resourcePeaks = {people:0,faces:0,machines:0};
  let peakOnShiftHeadcount = 0, totalPersonDays = 0;
  slots.forEach((slot,day) => {
    const daily = new Map(), white = new Map(), machines = new Map();
    for (const field of Object.keys(resourcePeaks)) resourcePeaks[field] = Math.max(resourcePeaks[field],slot[field]);
    for (const task of slot.tasks) {
      const r = resources.get(task.sequence);
      const worked = day === task.endDay ? task.part.lastDayShifts :
        task.part.dayOnlyDates?.includes(ctx.days[day].date) ? 1 : r.shifts;
      for (const [key,n] of Object.entries(r.people)) {
        increment(daily,key,n*worked);
        increment(white,key,n);
      }
      for (const [key,n] of Object.entries(r.equipment)) increment(machines,key,n);
    }
    if (slot.pump) {increment(daily,"电工",1);increment(white,"电工",1);}
    for (const [role,n] of daily) { peak(tradePeak,role,n); increment(tradePersonDays,role,n); }
    for (const [role,n] of white) peak(tradePeakPerShift,role,n);
    for (const [name,n] of machines) peak(equipmentPeak,name,n);
    totalPersonDays += slot.people;
    peakOnShiftHeadcount = Math.max(peakOnShiftHeadcount, [...white.values()].reduce((a,b)=>a+b,0));
    if (ctx.permitted.size) for (let i=0;i<slot.tasks.length;i++) {
      for (let j=i+1;j<slot.tasks.length;j++) {
        const pair = key(slot.tasks[i].sequence,slot.tasks[j].sequence);
        if (ctx.permitted.has(pair)) actualPairs.add(pair);
      }
    }
  });
  const calculatedItems = ctx.graph.ordered.length;
  return { ...scenario, feasible:true, workItems, divisionSchedule, criticalPath:cpm, resourcePeaks,
    segmentCount:net.count, finishDate:ctx.days[durationDays-1].date, slackDays:ctx.days.length-durationDays,
    ...(actualPairs.size ? {overlapBasis: [...actualPairs].slice(0,200).map(pair => ctx.permitted.get(pair)),
      overlapBasisTotal:actualPairs.size,overlapBasisTruncated:actualPairs.size>200} : {}),
    summary:{calculatedItems,missingItems:ctx.prepared.length-calculatedItems, totalPersonDays,
      averageHeadcount:round(totalPersonDays/ctx.days.length), conservativePeakHeadcount:resourcePeaks.people,peakOnShiftHeadcount,
      tradePeak:Object.fromEntries(tradePeak),tradePeakPerShift:Object.fromEntries(tradePeakPerShift),
      tradePersonDays:Object.fromEntries(tradePersonDays),equipmentPeak:Object.fromEntries(equipmentPeak)} };
}

const orgReason = "本人确认具备独立工作面、独立班组和配套资源。";
export function optimizeSchedule({ prepared, graph, days, project, parallelGroups, staffing, scenarios }) {
  const cfg = checkOptimization(project.optimization, prepared.map(e => e.result)) ?? {};
  if (!graph.ordered.length) invalid("没有可排程的工序，请补齐工效。");
  if (days.length > 36600) invalid("本次工期超出试算范围。");
  const permitted = new Map();
  const seqById = new Map(graph.ordered.map(e=>[e.result.itemId,e.result.sequence]));
  const groups = [...parallelGroups];
  if (cfg.parallelIds) groups.push({itemIds:cfg.parallelIds, reason:orgReason});
  for (const {itemIds,reason} of groups) {
    for (let i=0;i<itemIds.length;i++) for(let j=i+1;j<itemIds.length;j++) {
      const a = seqById.get(itemIds[i]), b = seqById.get(itemIds[j]);
      if (a && b) permitted.set(key(a,b),{itemIds:[itemIds[i],itemIds[j]],reason});
    }
  }
  const ctx = { prepared, graph, days, project, permitted, staffing, cfg, calendar:[...days],
    epoch: Date.parse(project.startDate), minFactor:Math.min(...days.map(d=>d.factor)),
    limits:new Map((cfg.limits??[]).map(l=>[l.itemId,l])) };
  const serial = network(ctx,1,false);
  const base = simulate(ctx,serial,new Map(),1);
  if (base.problem && !base.problem.includes("预测范围")) invalid("顺序单班组也无法满足资源限制。" + base.problem);
  const options = [], attempts = [], unavailable = [];
  const missingItems = prepared.length - graph.ordered.length;
  const assessment = {feasible:!!base.feasible, availableCalendarDays:days.length, requiredCalendarDays:base.durationDays ?? null,
    finishDate:base.durationDays ? ctx.calendar[base.durationDays-1].date : null,
    overrunDays:base.durationDays ? Math.max(0,base.durationDays-days.length) : null,
    assessedItems:graph.ordered.length,missingItems,isComplete:missingItems===0,
    reason: (base.problem || (base.feasible ? "每道工序1个白班班组可按期完成。" :
      "顺序单白班需" + base.durationDays + "天，超出工期" + (base.durationDays-days.length) + "天。"))
      + (missingItems ? "仅计算已匹配工效的部分。" : "") };
  const activeBounds = [cfg.maxPeople && "到岗人数", cfg.maxCrews && "单项组数", cfg.maxFaces && "工作面",
    cfg.maxMachines != null && "机械",cfg.limits?.some(l => l.maxOutput) && "日产供应",
    cfg.limits?.some(l => l.maxCrews) && "工序组数", cfg.allowNight === false && "仅白班"].filter(Boolean).join("、");
  const record = (scenario,run,opts={}) => {
    const reject = run.problem || (!run.feasible ? "超过期限" + (run.durationDays-days.length) + "天" :
      opts.pipeline && !run.anyPipeline ? "未形成跨段同时作业" :
      opts.overlap && !run.anyOverlap ? "未形成实际搭接" :
      opts.night && !run.anyNight ? "无需晚班或受人数、供应限制" :
      opts.multi && ![...run.units.values()].some(n => n>1) ? "没有实际增组" : "");
    const delay = run.delays?.length ? "，已为" + run.delays.join("、") + "错峰" : "";
    attempts.push({name:scenario.name,segments:run.net?.count ?? opts.count ?? 1, durationDays:run.durationDays,
      feasible:!reject,reason:(reject || "满足工期与已填上限") + delay});
    if (reject) {
      if (!opts.pipeline) unavailable.push({id:scenario.id,name:scenario.name,reason:reject + delay});
      return;
    }
    return summarize(ctx, run, scenario);
  };
  const normal = record(scenarios.sequential,base);
  if (normal) options.push(normal);
  else {
    const networks = [];
    if (permitted.size) networks.push(network(ctx,1,true));
    if (cfg.segmentIds) for (let n=2;n<=(cfg.maxSegments??4);n++) {
      const discrete = graph.ordered.find(({result:r}) => cfg.segmentIds.includes(r.itemId)
        && /^(栋|套|个|台|根|处|座|件|井|扇|组|段|台套)$/.test(r.unit) && !Number.isInteger(r.quantity / n));
      if (discrete) attempts.push({name:"等量流水",segments:n,feasible:false,
        reason: discrete.result.name + " 按" + discrete.result.unit + "计量，无法整数等分。"});
      else networks.push(network(ctx,n,true));
    }
    const single = new Map();
    function compare(multi,night) {
      const candidates = [];
      for(const net of networks) {
        const pipeline = net.count>1;
        const id = night ? "multi-crew-shift-overlap" : pipeline ? (multi ? "pipeline-multi" : "pipeline-single")
          : multi ? scenarios.multiCrewOverlap.id : scenarios.singleCrewOverlap.id;
        const name = night ? "多班组早晚班搭接" : pipeline ? (multi ? "多班组白班流水" : "单班组白班流水")
          : multi ? scenarios.multiCrewOverlap.name : scenarios.singleCrewOverlap.name;
        const scenario = {id,staffingMode:id,name,hoursPerShift:8,shiftsPerDay:night ? 2 : 1,
          description: pipeline ? net.count+" 段等量流水，各段独立验收交接，同一工序的班组逐段转场。"
           : "只在已确认的独立工作面搭接，按实际技术前置和资源上限排班。"};
        const seed = night ? simulate(ctx,net,new Map(),2) : single.get(net) || simulate(ctx,net,new Map(),1);
        if (!multi) single.set(net, seed);
        const run = multi && !seed.feasible ? accelerate(ctx, net, scenario.shiftsPerDay,seed) : seed;
        if (night && run.units && ![...run.units.values()].some(n=>n>1)) {
          scenario.id = scenario.staffingMode = "single-crew-shift-overlap";
          scenario.name = "单班组早晚班搭接";
        }
        const candidate = record(scenario,run,{multi:multi&&!night,night,overlap:true,pipeline,count:net.count});
        if (candidate) {
          candidates.push(candidate);
        }
      }
      candidates.sort((a,b) => a.summary.totalPersonDays - b.summary.totalPersonDays ||
        a.criticalPath.durationDays-b.criticalPath.durationDays || a.resourcePeaks.people-b.resourcePeaks.people ||
        a.segmentCount-b.segmentCount);
      if (candidates.length) options.push(candidates[0]);
    }
    compare(false,false);
    if (!options.length) compare(true,false);
    if (!networks.length) unavailable.push({id:"overlap",name:"流水及搭接",reason:cfg.segmentIds
      ? "选中工序无法按计量单位等分，请核实分段范围" : "未确认分段独立验收或平行作业条件"});
    const night = cfg.allowNight !== false ? simulate(ctx,serial,new Map(),2) : null;
    if (night) {
      const result = record(scenarios.twoShift,night,{night:true});
      if (result) options.push(result);
    }
    const day = record(scenarios.multiCrew,accelerate(ctx,serial,1,base),{multi:true});
    if (day) options.push(day);
    if (!options.length && night) {
      compare(true,true);
      const scenario = { ...scenarios.twoShift,id:"multi-crew-shift",staffingMode:"multi-crew-shift",
        name:"多班组早晚班",description:"逐项增加必要班组，早晚各配一套人员，按实际使用班次计人日。"};
      const last = record(scenario,accelerate(ctx,serial,2,night),{multi:true,night:true});
      if(last) options.push(last);
    }
    if (!options.length) {
      const shortest = attempts.filter(a=>a.durationDays).sort((a,b)=>a.durationDays-b.durationDays)[0];
      invalid("已试算方案均无法满足工期。" + (shortest ? "最短试算 " + shortest.durationDays + " 天，可用 " + days.length + " 天。" : assessment.reason)
        + (activeBounds ? "请复核已设上限（" + activeBounds + "）。" : "")
        + (shortest?.reason || "") + " 请核查交接条件或调整工期与资源。");
    }
  }
  const first = options[0];
  const reason = (base.feasible ? "顺序白班满足工期，无需拆段或增配。" :
    first.segmentCount>1 || first.id.includes("overlap") ?
    "先比较获准的白班搭接和流水，仅在需要时增组。同一档优先人日少，其次工期短、每日人数少、段数少。" :
    "单班组白班未能按期完成，按可行的增班或增组方案比较。")
    + (missingItems ? "缺少工效的工序未参与比较。" : "")
    + (activeBounds ? "已检查" + activeBounds + "限制。" : "未设置资源上限的项目需另核进场能力。");
  return { options, unavailable, baselineAssessment:assessment, optimizationReview:{reason,attempts} };
}
