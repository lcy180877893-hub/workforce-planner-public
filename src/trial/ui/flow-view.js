// Shared between the local page and ChatGPT. IDs, labels and units come from
// the project. Only fixed labels are interpolated into the HTML templates.
const flowGlobals = [
  ["maxPeople", "每天最多到岗人数", "人，早晚班合计"],
  ["maxCrews", "每道工序每班最多班组", "组"],
  ["maxFaces", "同时可用工作面", "个"],
  ["maxMachines", "全场可用机械", "台", 0],
  ["efficiency", "每个新增班组的效率（%）", "默认 100", 10, 100],
  ["nightFactor", "晚班工效（%）", "默认 100", 10, 100],
];
const flowPermits = [["segmentIds", "分段流水"], ["parallelIds", "整项并行"]];
const flowLimits = ["maxCrews", "maxOutput", "machinesPerCrew"];

export function flowControls() {
  return `<details class="flow-entry">
    <summary><strong>流水施工与资源限制</strong><span class="flow-overview">选填 · 未指定分段或并行</span></summary>
    <div class="flow-body">
      <div class="flow-heading">
        <h3>可搭接的工序</h3>
        <label>最多试算段数
          <select data-global="maxSegments">${[2,3,4,5,6,7,8].map(n => `<option value="${n}"${n === 4 ? " selected" : ""}>${n} 段</option>`).join("")}</select>
        </label>
      </div>
      <p><b>分段流水</b>　只勾选同一部位可按相同比例划段、独立验收和交接的工序。工期不足时自动选段数，须整项验收的工序请留空。</p>
      <p><b>整项并行</b>　请确认选中工序两两之间有独立工作面及配套资源。勾选后仍须满足技术前置。</p>
      <p>每类至少选 2 项，最多 100 项。不勾选时不新增搭接许可。每道工序的限制可单独填写。</p>
      <div class="flow-bulk" hidden>
        ${flowPermits.map(([key, label]) => `<label><input type="checkbox" autocomplete="off" data-all="${key}">全选${label}</label>`).join("")}
      </div>
      <div class="flow-rows"></div>
      <p class="flow-feedback" role="status"></p>
      <h3>全场资源</h3>
      <div class="flow-globals">
        ${flowGlobals.map(([key, label, placeholder, min = 1, max]) => `<label>${label}
          <input type="number" autocomplete="off" data-global="${key}" placeholder="${placeholder}" min="${min}" ${max ? 'max="100" step="any"' : 'step="1"'}>
        </label>`).join("")}
        <label class="flow-night"><input type="checkbox" autocomplete="off" data-global="allowNight" checked>允许试算早晚班</label>
      </div>
      <p>上限留空表示未设限制。每组或单独作业的每台机械占一个工作面。配套机械按填入的台数合并校验，两班可轮用。独立设备工序不填配套机械。</p>
      <p>例如新增班组效率为 80% 时，2 组的总产能按 1.8 组估算。安排晚班前请核实夜间施工许可和现场条件。</p>
    </div>
  </details>`;
}

function flowCreateRow() {
  const row = document.createElement("div");
  row.className = "flow-row";
  row.setAttribute("role", "group");
  row.innerHTML = `<div class="flow-op"><strong></strong><span></span></div>
    <div class="flow-picks">
      ${flowPermits.map(([key, label]) => `<label><input type="checkbox" autocomplete="off" data-permit="${key}">${label}</label>`).join("")}
    </div>
    <div class="flow-limits">
      <label>每班最多组数<input type="number" min="1" step="1" autocomplete="off" data-limit="maxCrews" placeholder="沿用全场"></label>
      <label><span class="flow-unit"></span><input type="number" min="0" step="any" autocomplete="off" data-limit="maxOutput" placeholder="材料或运输限制"></label>
      <label>每组配套机械（台）<input type="number" min="0" step="1" autocomplete="off" data-limit="machinesPerCrew" placeholder="未指定"></label>
    </div>`;
  return row;
}

const flowGlobal = (root, key) => root.querySelector(`[data-global="${key}"]`);
const flowNumber = field => field.value !== "" && Number.isFinite(field.valueAsNumber) ? field.valueAsNumber : undefined;
const flowRows = root => [...root.querySelectorAll(".flow-row")];
const flowPermit = (row, key) => row.querySelector(`[data-permit="${key}"]`);
const flowLimit = (row, key) => row.querySelector(`[data-limit="${key}"]`);

function flowUpdate(root) {
  const rows = flowRows(root);
  const messages = [];
  const summary = [];
  const feedback = root.querySelector(".flow-feedback");
  const night = flowGlobal(root, "allowNight").checked;
  flowGlobal(root, "nightFactor").disabled = !night;
  root.querySelector(".flow-bulk").hidden = rows.length < 2 || rows.length > 100;
  for (const [key, label] of flowPermits) {
    const all = root.querySelector(`[data-all="${key}"]`);
    const boxes = rows.map(row => flowPermit(row, key));
    const selected = boxes.filter(box => box.checked);
    const count = selected.length;
    all.checked = count > 0 && count === rows.length;
    all.indeterminate = count > 0 && count !== rows.length;
    const problem = count === 1 ? `${label}还需至少 1 道工序，或取消该勾选。` : count > 100 ? `${label}最多 100 道工序。` : "";
    for (const box of boxes) box.setCustomValidity(box === selected[0] ? problem : "");
    if (problem) messages.push(problem);
    if (count) summary.push(`${label} ${count} 项`);
  }
  for (const row of rows) {
    const output = flowLimit(row, "maxOutput");
    output.setCustomValidity(output.valueAsNumber === 0 ? "日产量上限必须大于 0，未限制时请留空。" : "");
  }
  const limitCount = [...root.querySelectorAll('input[type="number"]')].filter(input => !input.disabled && input.value !== "").length;
  if (limitCount) summary.push(`已填 ${limitCount} 个参数`);
  if (!night) summary.push("仅白班");
  if (root.querySelector(".flow-rows").dataset.review) {
    summary.push("请复核搭接范围");
    messages.push("工序、部位或数量已变更，相关勾选已清除。如仍可搭接，请重新勾选。");
  }
  if (!rows.length) messages.push("录入有可用工效的工序后，可在此选择分段流水和整项并行。");
  feedback.textContent = messages.join(" ");
  feedback.classList.toggle("flow-alert", messages.length > 0 && rows.length > 0);
  root.querySelector(".flow-overview").textContent = summary.join(" · ") || "选填 · 未指定分段或并行";
}

// Reuse controls during typing and renumbering. Replacing a trade invalidates
// all of its limits. A changed quantity/location requires fresh permissions.
export function refreshFlowRows(root, workItems) {
  const target = root.querySelector(".flow-rows");
  if (!target) return;
  if (!target.dataset.ready) {
    target.dataset.ready = "true";
    const panel = root.querySelector(".flow-entry");
    panel.addEventListener("input", event => {
      const key = event.target.dataset.all;
      if (key || event.target.dataset.permit) delete target.dataset.review;
      if (key) {
        for (const row of flowRows(root)) flowPermit(row, key).checked = event.target.checked;
      }
      flowUpdate(root);
    });
    panel.addEventListener("invalid", () => { panel.open = true; }, true);
  }
  const previous = new Map(flowRows(root).map(row => [row.dataset.item, row]));
  let next = target.firstElementChild;
  for (const item of workItems) {
    const id = String(item.itemId);
    const trade = JSON.stringify([item.activityId, item.name, item.unit]);
    const scope = JSON.stringify([item.divisionRemark, Number(item.quantity)]);
    let row = previous.get(id);
    if (row && (row.dataset.trade !== trade || row.dataset.scope !== scope)
        && flowPermits.some(([key]) => flowPermit(row, key).checked)) target.dataset.review = "true";
    if (row && row.dataset.trade !== trade) {
      if (row === next) next = row.nextElementSibling;
      row.remove();
      row = null;
    }
    if (!row) {
      row = flowCreateRow();
      row.dataset.item = id;
      row.dataset.trade = trade;
      row.querySelector(".flow-unit").textContent = item.unit ? `日产上限（${item.unit}）` : "日产上限";
    }
    if (row.dataset.scope !== scope) {
      row.dataset.scope = scope;
      for (const [key] of flowPermits) flowPermit(row, key).checked = false;
      row.querySelector(".flow-op span").textContent =
        [item.divisionRemark, Number(item.quantity) > 0 ? `${item.quantity} ${item.unit || ""}` : ""].filter(Boolean).join(" · ");
    }
    const name = [item.hierarchyNumber, item.name].filter(Boolean).join(" · ");
    if (row.getAttribute("aria-label") !== name) {
      row.setAttribute("aria-label", name);
      row.querySelector(".flow-op strong").textContent = name;
    }
    if (next !== row) target.insertBefore(row, next);
    next = row.nextElementSibling;
    previous.delete(id);
  }
  for (const row of previous.values()) row.remove();
  flowUpdate(root);
}

// Use the saved option throughout. A chart zoom or a library edit must not
// change dates, the comparison baseline or the recommendation.
export function flowReport(plan, option) {
  const path = option?.criticalPath;
  if (!path?.items?.length) return "";
  const esc = v => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const num = v => Number.isFinite(v) ? String(Number(v.toPrecision(12))) : "—";
  const start = Date.parse(plan.project?.startDate + "T00:00:00Z");
  const date = day => {
    const value = new Date(start + day * 86400000);
    return Number.isSafeInteger(day) && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : "—";
  };
  const base = plan.baselineAssessment?.requiredCalendarDays;
  const margin = option.slackDays;
  const segments = option.segmentCount || 1;
  const review = plan.optimizationReview;
  const recommended = plan.planOptions?.[0];
  const peaks = option.resourcePeaks;
  const limits = plan.project?.optimization ?? {};
  const steps = new Map(path.items.map(item => [item.id, item]));
  const rowTitle = item => `${esc(item.number ?? item.sequence)} · ${esc(item.name)}${item.segment > 0 ? "〔第 " + num(item.segment) + " 段〕" : ""}`;
  const critical = (path.pathIds ?? []).map(id => steps.get(id)).filter(Boolean);
  const metric = (label, value, unit = "天") =>
    `<div><dt>${label}</dt><dd>${num(value)} <small>${unit}</small></dd></div>`;
  const peak = (label, value, limit, unit) => `<span>${label} <b>${num(value)}</b>${limit == null ? "" : " / " + num(limit)} ${unit}</span>`;
  const table = (summary, headers, rows, note) => !rows.length ? "" : `<details>
    <summary>${summary}</summary>${note ? `<p>${note}</p>` : ""}
    <div class="flow-table" role="region" aria-label="${summary}" tabindex="0">
      <table><thead><tr>${headers.map(label => `<th scope="col">${label}</th>`).join("")}</tr></thead>
      <tbody>${rows.join("")}</tbody></table>
    </div>
  </details>`;
  const items = [...path.items].sort((a, b) => a.es - b.es || a.sequence - b.sequence || a.segment - b.segment);
  const sections = (option.workItems ?? []).filter(item => item.sections?.length > 1)
    .flatMap(item => item.sections.map(section => `<tr>
      <th scope="row">${esc(item.hierarchyNumber ?? item.sequence)} · ${esc(item.name)}${item.divisionRemark ? `<small>${esc(item.divisionRemark)}</small>` : ""}</th>
      <td>第 ${num(section.segment)} 段</td><td>${num(section.quantity)} ${esc(item.unit)}</td>
      <td>${esc(section.startDate)}</td><td>${esc(section.endDate)}</td></tr>`));
  const attempts = review?.attempts ?? [];
  return `<section class="flow-report" aria-label="工期优化与关键线路">
    <div class="flow-report-heading">
      <h3>工期优化与关键线路</h3>
      <span>${esc(option.name)} · ${segments > 1 ? num(segments) + " 段流水" : "整项施工"}</span>
    </div>
    ${review?.reason ? `<p class="flow-reason"><b>推荐${recommended ? " · " + esc(recommended.name) : ""}</b>　${esc(review.reason)}</p>` : ""}
    <dl>
      ${metric("顺序白班基准", base)}
      ${metric("当前方案", path.durationDays)}
      ${metric(base < path.durationDays ? "较基准增加" : "较基准节省", Number.isFinite(base) ? Math.abs(base - path.durationDays) : null)}
      ${metric(margin < 0 ? "超出期限" : "工期余量", Number.isFinite(margin) ? Math.abs(margin) : null)}
    </dl>
    ${peaks ? `<div class="flow-peaks"><strong>资源峰值 / 已设上限</strong>
      ${peak("每日到岗", peaks.people, limits.maxPeople, "人")}
      ${peak("工作面", peaks.faces, limits.maxFaces, "个")}
      ${peak("机械", peaks.machines, limits.maxMachines, "台")}
    </div>` : ""}
    <h4>关键线路 <small>展示其中一条线路 · 共 ${num(path.criticalIds?.length ?? items.filter(i => i.critical).length)} 个关键节点</small></h4>
    <ol class="flow-path" role="list">${critical.map(item => `<li>${rowTitle(item)}</li>`).join("")}</ol>
    <p>横道图中标有「关键」的工序总时差为零。按本方案的工期和资源安排，这些工序延误会推迟计划完工日，是否超出项目期限还取决于工期余量。</p>
    ${table("关键线路明细与时差", ["工序及施工段", "最早开始 ES", "最早完成 EF", "最迟开始 LS", "最迟完成 LF", "总时差", "自由时差", "额外等待"],
      items.map(item => `<tr><th scope="row">${rowTitle(item)}${item.critical ? '<small class="flow-badge">关键</small>' : ""}</th>
      <td>${date(item.es)}</td><td>${date(item.ef)}</td><td>${date(item.ls)}</td><td>${date(item.lf)}</td>
      <td>${num(item.totalFloat)} 天</td><td>${num(item.freeFloat)} 天</td><td>${num(item.lagDays)} 天</td></tr>`),
      "总时差为不推迟计划完工的可延后天数，自由时差为不推迟紧后工序的可延后天数。按当前工序历时固定计算。技术前置和班组调度都可能决定先后，额外等待计入本次排程，不能替代现场验收。")}
    ${table("各施工段工程量及日期", ["工序", "施工段", "工程量", "计划开工", "计划完成"], sections,
      "按选中的共同施工段分配工程量。请按现场条件复核每段边界及独立验收安排。")}
    ${table("工期试算记录（" + attempts.length + "）", ["组织方式", "段数", "工期", "结果", "依据"],
      attempts.map(attempt => `<tr><th scope="row">${esc(attempt.name)}</th><td>${num(attempt.segments || 1)}</td>
      <td>${Number.isFinite(attempt.durationDays) ? num(attempt.durationDays) + " 天" : "—"}</td>
      <td class="${attempt.feasible ? "flow-ok" : "flow-no"}">${attempt.feasible ? "可行" : "未通过"}</td>
      <td class="flow-explain">${esc(attempt.reason || "—")}</td></tr>`))}
  </section>`;
}

export function flowSettings(root, workItems) {
  if (!root.querySelector(".flow-rows")) return undefined;
  const settings = {};
  const night = flowGlobal(root, "allowNight").checked;
  if (!night) settings.allowNight = false;
  for (const [key] of flowGlobals) {
    const input = flowGlobal(root, key);
    const value = flowNumber(input);
    if (value === undefined || input.disabled) continue;
    settings[key] = key === "efficiency" || key === "nightFactor" ? value / 100 : value;
  }
  const ids = new Set(workItems.map(item => String(item.itemId)));
  for (const row of flowRows(root)) {
    const itemId = row.dataset.item;
    if (!ids.has(itemId)) continue;
    for (const [key] of flowPermits) {
      if (flowPermit(row, key).checked) (settings[key] ??= []).push(itemId);
    }
    const limit = { itemId };
    for (const key of flowLimits) {
      const value = flowNumber(flowLimit(row, key));
      if (value !== undefined) limit[key] = value;
    }
    if (Object.keys(limit).length > 1) (settings.limits ??= []).push(limit);
  }
  if (settings.segmentIds) settings.maxSegments = Number(flowGlobal(root, "maxSegments").value);
  return Object.keys(settings).length ? settings : undefined;
}

export function restoreFlowSettings(root, workItems, settings = {}) {
  refreshFlowRows(root, workItems);
  if (!root.querySelector(".flow-rows")) return;
  delete root.querySelector(".flow-rows").dataset.review;
  settings ??= {};
  flowGlobal(root, "allowNight").checked = settings.allowNight !== false;
  flowGlobal(root, "maxSegments").value = settings.maxSegments ?? 4;
  for (const [key] of flowGlobals) {
    const value = settings[key];
    flowGlobal(root, key).value = value == null ? "" : key === "efficiency" || key === "nightFactor"
      ? Number((value * 100).toPrecision(12)) : value;
  }
  const limits = new Map((settings.limits || []).map(item => [String(item.itemId), item]));
  for (const row of flowRows(root)) {
    for (const [key] of flowPermits) flowPermit(row, key).checked = settings[key]?.includes(row.dataset.item) === true;
    for (const key of flowLimits) flowLimit(row, key).value = limits.get(row.dataset.item)?.[key] ?? "";
  }
  flowUpdate(root);
}
