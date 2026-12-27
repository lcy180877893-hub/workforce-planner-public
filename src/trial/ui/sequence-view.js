// Shared by the private site and the inline ChatGPT app. Keep project text out of attributes.
export function sequenceMarkup(recommendation, { interactive = false } = {}) {
  if (!recommendation) return "";
  const { items = [], dependencies = [], cautions = [], blockers = [], summary, flowNote } = recommendation;
  const escape = value => String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const positions = new Map(items.map((item, index) => [item.itemId, index + 1]));
  const incoming = new Map(items.map(item => [item.itemId, []]));
  for (const edge of dependencies) incoming.get(edge.afterItemId)?.push(edge);
  const taskLabel = id => {
    const position = positions.get(id);
    return position ? `第 ${position} 步 · ${escape(items[position - 1].name)}` : "未匹配工序";
  };
  const stage = item => {
    const location = [...new Set([item.divisionRemark, item.remark].filter(Boolean))].join(" · ");
    const source = item.hierarchyNumber ? `原编号 ${escape(item.hierarchyNumber)}` : `录入第 ${escape(item.sequence)} 项`;
    const path = [item.division, item.subitem].filter(Boolean).join(" / ");
    return `<div class="seq-task">
      <div class="seq-title"><strong>${escape(item.name)}</strong>
        ${item.stage && item.stage !== item.name ? `<span class="seq-stage">${escape(item.stage)}</span>` : ""}
        ${item.status && item.status !== "calculated" ? '<span class="seq-missing">工效不可用</span>' : ""}
      </div>
      ${location ? `<div class="seq-location">${escape(location)}</div>` : ""}
      <span class="seq-source">${source}${path ? ` · ${escape(path)}` : ""}</span>
    </div>`;
  };
  const requirements = item => {
    const edges = incoming.get(item.itemId);
    if (!edges.length) return '<span class="seq-soft">未识别到已录入的技术前置</span>';
    edges.sort((a, b) => positions.get(a.beforeItemId) - positions.get(b.beforeItemId));
    return `<div class="seq-chips"><strong>须先完成</strong>
      ${edges.map(edge => `<span>${taskLabel(edge.beforeItemId)}</span>`).join("")}
    </div>`;
  };
  const steps = (start, end) => `<ol class="seq-steps" role="list" start="${start + 1}">
    ${items.slice(start, end).map((item, index) => {
      const reasons = [...new Set([item.reason, ...incoming.get(item.itemId).map(edge => edge.reason)].filter(Boolean))];
      return `<li>
        <span class="seq-number">${start + index + 1}</span>
        ${stage(item)}
        <div class="seq-basis">${requirements(item)}
          ${reasons.length ? `<p>${escape(reasons[0])}</p>` : ""}
          ${reasons.length > 1 ? `<details><summary>查看前置依据</summary>${reasons.slice(1).map(text => `<p>${escape(text)}</p>`).join("")}</details>` : ""}
        </div>
      </li>`;
    }).join("")}
  </ol>`;
  const confirm = interactive && !blockers.length;
  const firstCount = items.length > 8 ? 5 : items.length;
  return `<section class="seq-view" aria-label="施工顺序建议">
    <div class="seq-top"><h3>施工顺序建议</h3>
      <span>${items.length} 道工序 · ${dependencies.length} 条前置关系</span>
    </div>
    ${summary ? `<p class="seq-summary">${escape(summary)}</p>` : ""}
    ${flowNote ? `<p class="seq-summary flow-tip">${escape(flowNote)}</p>` : ""}
    <p class="seq-key">左侧编号表示建议先后。标有「须先完成」的工序需等待所列前置项，其他工序能否同时施工仍需核对工作面和资源。</p>
    ${firstCount ? steps(0, firstCount) : ""}
    ${firstCount < items.length ? `<details class="seq-more"><summary>查看后续 ${items.length - firstCount} 道工序</summary>${steps(firstCount)}</details>` : ""}
    ${blockers.length ? `<div class="seq-blockers"><strong>暂不能测算，请先处理以下问题</strong>
      <ul>${blockers.map(text => `<li>${escape(text)}</li>`).join("")}</ul>
    </div>` : ""}
    ${cautions.length ? `<div class="seq-cautions">
      <strong>${confirm ? "请逐项核对后勾选" : "现场核对事项"} · ${cautions.length} 项</strong>
      ${cautions.map(({ itemIds, message }, index) => {
        const references = [...new Set(itemIds ?? [])].map(id => positions.get(id)).filter(Boolean).sort((a, b) => a - b);
        const note = `<span>${references.length ? `<b>第 ${references.join("、")} 步</b> ` : ""}${escape(message)}</span>`;
        return confirm
          ? `<label><input type="checkbox" class="seq-ack" data-index="${index}" autocomplete="off" />${note}</label>`
          : `<p>${note}</p>`;
      }).join("")}
    </div>` : ""}
  </section>`;
}
