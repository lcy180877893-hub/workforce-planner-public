// Daily reports belong to a specific saved plan. Nothing in this view is cached
// in the planner's widget state or in browser storage.
(() => {
  "use strict";
  const esc = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const fmt = value => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 4 });
  const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Riyadh" }).format(new Date());
  const timestamp = value => new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const title = row => [row.number, row.name, row.location].filter(Boolean).join(" · ");
  const jpeg = url => /^data:image\/jpeg;base64,[a-z\d+/]+=*$/i.test(url) ? url : "";
  const checked = value => value ? " checked" : "";
  const disabled = value => value ? " disabled" : "";
  const option = (id, name, current) => `<option value="${esc(id)}"${id === current ? " selected" : ""}>${esc(name)}</option>`;
  const countList = (counts, unit) => Object.entries(counts ?? {}).filter(([, n]) => n > 0)
    .map(([role, n]) => esc(role) + " " + fmt(n) + unit).join("、");

  // Re-encode to flatten orientation, drop photo metadata and bound tunnel traffic.
  function encode(bitmap, maxSide, maxBytes) {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("当前设备无法处理图片，请更换浏览器。");
    for (let edge = maxSide; edge >= 64; edge = Math.floor(edge * 0.75)) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.72, 0.6]) {
        const image = canvas.toDataURL("image/jpeg", quality);
        if (image.length * 0.75 <= maxBytes && jpeg(image)) return image;
      }
    }
    throw new Error("照片压缩失败，请换一张较小的照片。");
  }

  async function compressPhoto(file) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 25 * 1024 ** 2) {
      throw new Error("请选择 25 MB 以内的 JPG、PNG 或 WebP 照片。");
    }
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error("照片无法读取，请检查图片格式或另存为 JPG 后重试。");
    }
    try {
      return { image: encode(bitmap, 1600, 330 * 1024), thumbnail: encode(bitmap, 190, 12 * 1024) };
    } finally { bitmap.close(); }
  }

  function weeklyMarkup(plan) {
    const { days, items, warnings, peakHeadcount } = plan;
    const season = { winter: "冬季", summer: "夏季", ramadan: "斋月" };
    const peak = Math.max(1, peakHeadcount);
    return `<div class="fp-result">
      <div class="fp-summary">
        <div><strong>${esc(plan.startDate)} 至 ${esc(plan.endDate)}</strong>
          <small>${esc(plan.scenarioLabel)} · 原完工期限 ${esc(plan.deadline)}</small></div>
        <div><strong>${fmt(peakHeadcount)} 人</strong><small>单日配备峰值</small></div>
        <div><strong>${fmt(plan.totalPersonDays)} 人日</strong><small>7 天投入</small></div>
      </div>
      <div class="fp-chart" aria-label="每天配备人数，点击柱子查看当天明细">${days.map((day, i) =>
        `<button type="button" data-action="day" data-index="${i}" class="${day.overdue ? "fp-overdue" : ""}" aria-label="${esc(day.date)}，${fmt(day.headcount)} 人，查看明细">
          <span class="fp-track"><span style="height:${100 * day.headcount / peak}%"><b>${fmt(day.headcount)}</b></span></span>
          <span>${esc(day.date.slice(5).replace("-", "/"))}</span>
        </button>`).join("")}</div>
      <p class="fp-note">每日配备人数含各班次人员。点击柱子展开当日安排。${days.some(day => day.overdue) ? "橙色日期已超出原工期。" : ""}</p>
      ${warnings?.length ? `<div class="notice"><strong>排程提醒</strong><ul>${warnings.map(text => `<li>${esc(text)}</li>`).join("")}</ul></div>` : ""}
      <h3>每日人员与工序</h3>
      ${days.map((day, i) => `<details id="fp-day-${i}" class="fp-day"${i === 0 ? " open" : ""}>
        <summary>${esc(day.date)} · ${fmt(day.headcount)} 人${day.overdue ? " · 超期" : ""}
          <small>${esc(season[day.type] ?? day.type)} ${fmt(day.factor * 100)}%</small>
        </summary>
        ${day.tasks.length ? `<div class="fp-day-info">
          ${countList(day.byTrade, " 人") ? `<p>工种　${countList(day.byTrade, " 人")}</p>` : ""}
          ${countList(day.trades, " 人") ? `<p>人员　${countList(day.trades, " 人")}</p>` : ""}
          ${countList(day.equipment, " 台") ? `<p>机械　${countList(day.equipment, " 台")}</p>` : ""}
          ${day.tasks.map(task => `<div class="fp-task"><div><strong>${esc(title(task))}</strong>
            <small>${countList(task.equipment, " 台") || fmt(task.crewsPerShift) + " 组/班 × " + fmt(task.shifts) + " 班"}${countList(task.crewPerShift, " 人") ? " · 每班 " + countList(task.crewPerShift, " 人") : ""}</small>
            </div><b>${fmt(task.quantity)} ${esc(task.unit)}</b></div>`).join("")}</div>`
          : '<p class="fp-note">当日没有可排工序。</p>'}
      </details>`).join("")}
      <h3>7 天后剩余工程量</h3>
      ${items.map(item => `<div class="fp-task"><div><strong>${esc(title(item))}</strong>
        <small>计划完成 ${fmt(item.planned)} ${esc(item.unit)}</small>
        ${item.hold ? `<small class="fp-hold">${esc(item.hold)}</small>` : ""}</div>
        <b>${fmt(item.remaining)} ${esc(item.unit)}</b></div>`).join("")}
    </div>`;
  }

  const releaseText = complete => complete ? "已验收或满足后续施工条件" : "工作面、材料及机具已就绪";
  const phase = day => day.status === "confirmed" ? "已确认" : day.status === "draft" ? "待确认" : "待上传";
  const keyOf = day => ({ historyId: day.historyId, date: day.date });
  const request = day => ({ ...keyOf(day), revision: day.revision });
  const rowAt = (day, itemId) => day.items.find(item => item.itemId === itemId);
  const sameScope = (a, b) => a && b && a.historyId === b.historyId && a.date === b.date;
  const photoIds = day => day.photos.map(photo => photo.id).join("|");
  const heading = (step, label, right = "") => `<div class="section-heading compact">
    <div><span class="step">${step}</span><h2>${label}</h2></div>${right}</div>`;

  function sequenceMarkup(day) {
    const sequence = day.sequence;
    if (!sequence?.items?.length) return "";
    const work = new Map(day.items.map(row => [row.itemId, row]));
    const numbers = ids => esc(ids.map(id => work.get(id)?.number).join("、"));
    const conflict = sequence.items.some(row => row.conflict.length);
    const warnings = sequence.warnings ?? [];
    const visible = sequence.items.length <= 6 ? sequence.items.length : 4;
    const steps = sequence.items.map((row, index) => `<li>
      <span>${index + 1}</span>
      <div><strong>${esc(title(work.get(row.itemId)))}</strong>
        <small>${row.requires.length ? "待 " + numbers(row.requires) + " 完成并放行。" : ""}${esc(row.reason)}</small>
        ${row.added.length ? `<small class="fp-hold">周计划补充前置　${numbers(row.added)}</small>` : ""}
        ${row.conflict.length ? `<small class="fp-hold">与原方案冲突，须先复核　${numbers(row.conflict)}</small>` : ""}
      </div></li>`);
    return `<section class="panel fp-sequence">
      <div class="fp-head"><h2>施工顺序推荐</h2><strong class="status ${conflict ? "warn" : "good"}">${conflict ? "顺序冲突" : steps.length + " 项工序"}</strong></div>
      <p class="fp-note">${sequence.scenarioLabel ? "基准方案为“" + esc(sequence.scenarioLabel) + "”。" : ""}${conflict ? "原方案和经验顺序存在冲突，以下保留原前置。请先核实标出的问题，暂缓相关施工。" : "按技术前置及原方案安排排序，名称前保留原编号。相邻工序不一定互为前置，搭接仍需原方案允许。"}
      ${day.weekly ? "此处仅供复核，已保存的周计划保持不变。" : "周计划依据所选班组方案和当天实测进度，逐项核对放行条件。"}</p>
      <ol>${steps.slice(0, visible).join("")}</ol>
      ${steps.length > visible ? `<details><summary>查看其余 ${steps.length - visible} 项工序</summary><ol start="${visible + 1}">${steps.slice(visible).join("")}</ol></details>` : ""}
      ${warnings.length ? `<details class="fp-checks"${conflict || warnings.length < 3 ? " open" : ""}>
        <summary>现场需核实 ${warnings.length} 项</summary>
        <ul>${warnings.map(message => `<li>${esc(message)}</li>`).join("")}</ul></details>` : ""}
    </section>`;
  }

  function photoMarkup(day, editable) {
    const canUpload = editable && day.photos.length < 6;
    return `<section class="panel">
      ${heading("01", "现场照片", `<strong class="status good">${day.photos.length} / 6 张</strong>`)}
      ${canUpload ? `<div class="fp-fields">
        <label>对应工序<select id="fp-item">${day.items.map(item => option(item.itemId, title(item))).join("")}</select></label>
        <label>拍摄部位<input id="fp-location" type="text" maxlength="120" placeholder="楼栋、楼层或作业区" required></label>
        </div>
        <div class="fp-actions fp-upload">
          <label>选择同一工序、同一部位的照片<input id="fp-files" type="file" accept="image/jpeg,image/png,image/webp" multiple></label>
          <button class="button secondary" data-action="upload" type="button" disabled>上传照片</button>
        </div>
        <p class="fp-note">支持 JPG、PNG、WebP，每张不超过 25 MB。上传会把压缩照片保存到你的云端账号。请求识别后，当前 ChatGPT 会话可读取这批照片。请先遮挡人脸和敏感信息。按日期从早到晚录入，新增日期后此前的记录仅供查看。</p>` : ""}
      <div class="fp-photos">${day.photos.map((photo, index) => `<figure>
        <button type="button" data-action="preview" data-index="${index}" aria-label="查看照片 ${index+1}">
          <img src="${jpeg(photo.thumbnail)}" alt="${esc(photo.location)}">
        </button>
        <figcaption>${esc(rowAt(day, photo.itemId)?.name)}
          <small>${esc(photo.location)}</small>
          ${editable ? `<button type="button" class="text-button danger" data-action="remove" data-index="${index}">移除照片</button>` : ""}
        </figcaption></figure>`).join("")}</div>
      ${editable && day.photos.length ? `<div class="fp-actions">
        <button class="button primary" data-action="submit" type="button">${apiLabel(day)}</button>
        <button class="button secondary" data-action="check" type="button">刷新识别结果</button>
      </div>
      <p class="fp-note" id="fp-analysis" role="status"></p>
      <div id="fp-fallback" hidden>
        <p class="notice">如当前对话尚未收到请求，请将下方内容复制到这个账号的当前 ChatGPT 对话。临时编号仅用于本次看图，有效期 30 分钟，请勿转发。</p>
        <textarea rows="4" readonly aria-label="照片识别请求"></textarea>
        <button type="button" class="text-button" data-action="select">全选请求文字</button>
      </div>` : ""}
    </section>`;
  }

  function apiLabel(day) {
    return day.analysisPending ? "重新发送识别请求" : "请 ChatGPT 识别进度";
  }

  function progressRow(item, i) {
    return `<div class="fp-row">
      <div><strong>${esc(title(item))}</strong><small>上次累计 ${fmt(item.previous ?? 0)} / 总量 ${fmt(item.quantity)} ${esc(item.unit)}</small>
        <p class="fp-observation" id="fp-observation-${i}" hidden></p></div>
      <label>累计完成量（${esc(item.unit)}）<input data-quantity="${i}" id="fp-qty-${i}" type="number" inputmode="decimal"
        min="${esc(item.previous ?? 0)}" max="${esc(item.quantity)}" step="any" required value="${esc(item.completed ?? item.previous ?? 0)}"></label>
      <label class="fp-check"><input type="checkbox" id="fp-release-${i}"${checked(item.released)}>
        <span id="fp-caption-${i}">${releaseText(item.completed === item.quantity)}</span></label>
    </div>`;
  }

  function reviewMarkup(day, editable) {
    const confirmed = day.status === "confirmed";
    return `<section class="panel">
      ${heading("02", "确认进度", `<strong class="status ${confirmed ? "good" : "warn"}">${phase(day)}</strong>`)}
      <label>原测算方案<select id="fp-scenario"${disabled(!editable)}>${day.scenarios.map(row => option(row.id, row.label, day.scenarioId)).join("")}</select></label>
      <p class="fp-note">${day.previousDate ? "上次确认于 " + esc(day.previousDate) + "。" : ""}${confirmed ? "本次确认于 " + esc(timestamp(day.confirmedAt)) + "（沙特时间）。" : ""}
      逐项核对开工至当天的累计量，同一部位多张照片只计一次。未勾选的工序暂停排班或暂不放行后续施工。照片仅作参考，验收需现场核实。</p>
      <fieldset class="fp-rows"${disabled(!editable)}>${day.items.map(progressRow).join("")}</fieldset>
      ${editable ? `<label class="fp-check fp-ack"><input type="checkbox" id="fp-ack">
        <span>我已核对${day.sequence?.warnings?.length ? "施工顺序提示、" : ""}全部累计量、工作面及放行条件，以表中填写的数据为准。</span></label>
        <button type="button" class="button primary" data-action="confirm" disabled>确认当日进度</button>
        <p id="fp-confirm-note" class="fp-note"></p>` : ""}
      ${confirmed && !day.readOnly ? `<div class="fp-actions">
        <button type="button" class="text-button" data-action="revise">修正当日进度</button></div>` : ""}
    </section>
    <section class="panel" id="fp-plan">
      ${heading("03", "未来 7 天劳动力计划")}
      ${day.weekly ? weeklyMarkup(day.weekly) : `<p class="fp-note">${day.readOnly ? "该日未生成计划。" : !confirmed
        ? "确认进度后，按次日起的 7 个日历天排班。"
        : "按已确认的剩余工程量、原方案班组、施工顺序和日历工效测算，不改写原测算历史。"}</p>
        <button type="button" class="button primary" data-action="plan"${disabled(!confirmed || day.readOnly)}>生成 7 天计划</button>`}
    </section>`;
  }

  window.mountFieldProgress = function (root, api) {
    root.innerHTML = `<fieldset class="fp-workspace">
      <section class="panel">
        <div class="fp-head"><h2>每日施工进度</h2><button class="text-button" data-action="reload" type="button">刷新记录</button></div>
        <div class="fp-fields fp-scope">
          <label>关联测算历史<select id="fp-history"></select></label>
          <label>施工日期（沙特当地）<input type="date" id="fp-date" max="${today()}" value="${today()}"></label>
        </div>
        <p class="fp-note" id="fp-meta"></p>
        <label id="fp-archive" hidden>已记录日期<select id="fp-dates"></select></label>
        <p class="notice" id="fp-lock" hidden>已有后续记录，本日仅供查阅。请在最新日期更新现场进度。</p>
      </section>
      <div id="fp-body"></div>
    </fieldset>
    <p id="fp-status" class="fp-status" role="status" hidden></p>
    <dialog class="fp-dialog">
      <h3></h3><p></p><img alt="现场照片预览" hidden>
      <div class="fp-actions"><button type="button" class="button secondary" data-close>取消</button>
      <button type="button" class="button primary" data-accept>继续</button></div>
    </dialog>`;

    const $ = selector => root.querySelector(selector);
    const actionButton = action => $(`[data-action="${action}"]`);
    const form = $(".fp-workspace");
    const select = $("#fp-history");
    const date = $("#fp-date");
    const body = $("#fp-body");
    let current, records = [], busy = false, dirty = false;
    let pollTimer, attempt = 0, statusTimer, epoch = 0;

    function message(text, error = false) {
      clearTimeout(statusTimer);
      const target = $("#fp-status");
      target.hidden = !text;
      target.textContent = text;
      target.classList.toggle("fp-error", error);
      if (!error && !busy) statusTimer = setTimeout(() => { target.hidden = true; }, 6000);
    }

    function dialog(label, note, image = "") {
      const box = $(".fp-dialog");
      box.querySelector("h3").textContent = label;
      box.querySelector("p").textContent = note;
      const preview = box.querySelector("img");
      preview.hidden = !image;
      if (image) preview.src = image;
      const close = box.querySelector("[data-close]");
      const accept = box.querySelector("[data-accept]");
      accept.hidden = Boolean(image);
      accept.textContent = label;
      close.textContent = image ? "关闭" : "取消";
      close.onclick = () => box.close("cancel");
      accept.onclick = () => box.close("accept");
      box.returnValue = "";
      box.showModal();
      return new Promise(resolve => {
        box.onclose = () => {
          preview.removeAttribute("src");
          resolve(box.returnValue === "accept");
        };
      });
    }

    async function run(operation) {
      if (busy) return;
      epoch++; // A read that began before a user action must never change its inputs.
      busy = true;
      clearTimeout(pollTimer);
      form.disabled = true;
      message("");
      try {
        const note = await operation();
        busy = false;
        message(note || "");
      } catch (error) {
        message(error.message || "无法完成操作，请刷新记录后重试。", true);
      } finally {
        busy = false;
        form.disabled = false;
        schedulePoll();
      }
    }

    function quantities() {
      return current.items.map((item, i) => ({
        itemId: item.itemId, completed: $(`#fp-qty-${i}`).valueAsNumber, released: $(`#fp-release-${i}`).checked,
      }));
    }

    function resetLocation() {
      if ($("#fp-location")) $("#fp-location").value = String(rowAt(current, $("#fp-item").value)?.location ?? "").slice(0, 120);
    }

    function sync() {
      if (!current) return;
      const upload = actionButton("upload");
      if (upload) upload.disabled = !$("#fp-location").value.trim() || !$("#fp-files").files.length || !$("#fp-item").value;
      if (!$("#fp-ack")) return;
      const note = $("#fp-confirm-note");
      const valid = current.items.length && quantities().every((row, i) => Number.isFinite(row.completed)
        && row.completed >= (current.items[i].previous ?? 0) && row.completed <= current.items[i].quantity);
      const reason = !current.photos.length ? "请先上传至少 1 张现场照片。" : !valid ? "累计量需在上次确认量与总量之间。"
        : $("#fp-files")?.files.length ? "还有待上传的照片，请先上传或取消选择。"
        : current.analysisPending ? "正在等待识别。现在按现场实测值手动确认，将停止接收本次识别结果。"
        : !current.items.some(item => item.observation) ? "暂无识别草稿，可发起识别或按现场实测值手动确认。"
        : "识别文字不改变累计量，请根据现场实测值填写。";
      note.textContent = reason;
      actionButton("confirm").disabled = !current.photos.length || !valid || !$("#fp-ack").checked || Boolean($("#fp-files")?.files.length);
    }

    function observations() {
      current.items.forEach((item, i) => {
        const target = $(`#fp-observation-${i}`);
        target.hidden = !item.observation;
        target.textContent = item.observation ? `识别草稿　${item.observation}` : "";
      });
      if ($("#fp-analysis")) {
        actionButton("submit").textContent = apiLabel(current);
        $("#fp-analysis").textContent = current.analysisPending
          ? "正在等待 ChatGPT 返回识别文字，本页会自动检查。"
          : current.items.some(item => item.observation)
            ? "已收到识别草稿，请在下方逐项核对。照片不能证明验收合格。"
            : "发起识别后，当前 ChatGPT 对话将读取当日照片和关联工序。照片无法精确计量。";
      }
      if ($("#fp-ack")) $("#fp-ack").checked = false;
      sync();
    }

    // Uploading another photo must not reset the user's manual progress edits.
    function show(day, retain = false) {
      const preserve = retain && sameScope(day, current);
      const previous = preserve && dirty ? {
        items: quantities(), scenarioId: $("#fp-scenario").value,
      } : null;
      const item = preserve && $("#fp-item")?.value;
      const location = $("#fp-location")?.value;
      current = day;
      dirty = Boolean(previous);
      $("#fp-lock").hidden = day.readOnly !== true;
      const archived = day.dates || [];
      $("#fp-archive").hidden = archived.length === 0;
      $("#fp-dates").innerHTML = option("", "选择日期查看记录") +
        archived.map(row => option(row.date, row.date + " · " + phase(row), day.date)).join("");
      const earlier = archived.find(row => row.date < day.date && row.status === "draft");
      if (earlier && !day.readOnly) {
        body.innerHTML = `<section class="panel"><h2>上次进度尚未确认</h2>
          <p class="fp-note">请先确认 ${esc(earlier.date)} 的累计工程量，或移除该日草稿中的全部照片，再上传当天照片。</p>
          <div class="fp-actions"><button type="button" class="button secondary" data-action="earlier">查看 ${esc(earlier.date)} 草稿</button></div></section>`;
        return;
      }
      const editable = day.status !== "confirmed" && !day.readOnly;
      body.innerHTML = sequenceMarkup(day) + photoMarkup(day, editable) + reviewMarkup(day, editable);
      if (item && $("#fp-item")) {
        $("#fp-item").value = item;
        $("#fp-location").value = location;
      } else resetLocation();
      if (previous && editable) {
        $("#fp-scenario").value = previous.scenarioId;
        day.items.forEach((row, i) => {
          const old = previous.items.find(item => item.itemId === row.itemId);
          if (old) {
            $(`#fp-qty-${i}`).value = Number.isFinite(old.completed) ? old.completed : "";
            $(`#fp-release-${i}`).checked = old.released;
            $(`#fp-caption-${i}`).textContent = releaseText(old.completed === row.quantity);
          }
        });
      }
      observations();
      attempt = 0;
    }

    async function load(refreshList = false) {
      if ((dirty || $("#fp-files")?.files.length) && !(await dialog("放弃未提交的改动", "切换或刷新将清除未确认的手填数据和未上传照片。已上传的照片及已确认记录将保留。"))) {
        select.value = current.historyId;
        date.value = current.date;
        $("#fp-dates").value = current.date;
        return;
      }
      const historyId = select.value;
      dirty = false;
      current = null;
      body.replaceChildren();
      $("#fp-lock").hidden = $("#fp-archive").hidden = true;
      $("#fp-meta").textContent = "";
      message("正在读取测算记录…");
      if (refreshList) {
        records = await api.history();
        select.innerHTML = records.map(record => option(record.id, [
          timestamp(record.createdAt), record.project.name, ...(record.workItemRemarks ?? []),
          `#${record.id.slice(0, 8)}`,
        ].filter(Boolean).join(" · "), historyId)).join("");
      }
      select.disabled = date.disabled = !records.length;
      if (!records.length) {
        $("#fp-meta").textContent = "请先在“劳动力测算”生成一份方案，再回来刷新记录并上传照片。";
        return;
      }
      const record = records.find(row => row.id === select.value);
      $("#fp-meta").textContent = `${record.project.startDate} 至 ${record.project.endDate} · ${record.workItemNames.length} 项工序 · ${record.workItemNames.slice(0, 4).join("、")}${record.workItemNames.length > 4 ? " 等" : ""}`;
      date.max = today();
      if (!date.value || date.value > date.max) throw new Error("请选择今天或更早的施工日期。");
      show(await api.call("read", { historyId: record.id, date: date.value }));
    }

    async function checkDraft() {
      const prior = current;
      const generation = epoch;
      const latest = await api.call("read", keyOf(prior));
      if (generation !== epoch || current !== prior || !sameScope(latest, prior)) return;
      if (photoIds(latest) !== photoIds(prior) || latest.readOnly || latest.status !== prior.status) {
        attempt = 20;
        throw new Error("另一面板已变更本日记录。请保留手填值并刷新记录后重新核对。");
      }
      if (latest.revision !== prior.revision || latest.analysisPending !== prior.analysisPending) {
        current = latest;
        observations();
        if (!latest.analysisPending) $("#fp-fallback").hidden = true;
      }
      if (latest.analysisPending) return "识别请求仍在处理中，请查看 ChatGPT 对话。";
      return latest.items.some(item => item.observation) ? "识别草稿已返回，请逐项核对后确认。" : "暂无识别结果，可重新发起识别。";
    }

    function schedulePoll() {
      clearTimeout(pollTimer);
      if (!current?.analysisPending || busy || !root.classList.contains("is-active")) return;
      if (attempt >= 20) {
        $("#fp-analysis").textContent = "自动检查已暂停，请查看 ChatGPT 对话，再点击“刷新识别结果”。";
        return;
      }
      pollTimer = setTimeout(async () => {
        if (!root.classList.contains("is-active") || busy) return;
        attempt++;
        const prior = current;
        try {
          const feedback = await checkDraft();
          if (!current?.analysisPending && feedback) message(feedback);
        } catch (error) {
          if (current === prior) $("#fp-analysis").textContent = error.message + " 可稍后手动刷新。";
        }
        if (!busy) schedulePoll();
      }, [5000, 10000, 15000][attempt] ?? 30000);
    }

    async function upload() {
      const files = [...$("#fp-files").files];
      const location = $("#fp-location").value.trim();
      const itemId = $("#fp-item").value;
      if (!location || !files.length) throw new Error("请先填写拍摄部位并选择照片。");
      if (files.length + current.photos.length > 6) throw new Error(`本日还可上传 ${6 - current.photos.length} 张照片。`);
      if ((current.analysisPending || current.items.some(item => item.observation))
        && !(await dialog("补充照片", "添加照片会使之前的识别草稿失效。请在所有照片上传后重新发起识别。"))) return;
      let sent = 0;
      try {
        for (const file of files) {
          message(`正在压缩并上传第 ${sent + 1} / ${files.length} 张照片…`);
          const compressed = await compressPhoto(file);
          const updated = await api.call("upload", { ...request(current), itemId, location, ...compressed });
          show(updated, true);
          sent++;
        }
      } catch (error) {
        throw new Error((sent ? `已上传 ${sent} 张。` : "") + error.message + " 请核对缩略图，只重试未上传的照片。");
      }
      return `已上传 ${sent} 张照片，可继续添加其他工序的照片或发起识别。`;
    }

    async function operate(action, index) {
      if (action === "reload") return load(true);
      if (!current) return;
      if (action === "earlier") {
        date.value = current.dates.find(row => row.date < current.date && row.status === "draft").date;
        return load();
      }
      const photo = current.photos[index];
      if (action === "upload") return upload();
      if (action === "preview") {
        const result = await api.call("preview", { ...keyOf(current), photoId: photo.id });
        if (!jpeg(result.image)) throw new Error("预览不可用。");
        await dialog("现场照片", `${current.date} · ${rowAt(current, photo.itemId)?.name} · ${photo.location}`, result.image);
      } else if (action === "remove") {
        if (!await dialog("移除照片", "此照片将从本日草稿移除，本日识别结果也将清空。")) return;
        show(await api.call("remove", { ...request(current), photoId: photo.id }), true);
        return "照片已移除。";
      } else if (action === "submit") {
        if ($("#fp-files")?.files.length) throw new Error("请先上传已选择的照片，再发起识别。");
        if (current.analysisPending && !await dialog("重新发送识别请求", "请确认当前 ChatGPT 对话没有仍在处理的识别请求。")) return;
        message("正在准备照片识别…");
        const { ticket } = await api.call("submit", request(current));
        current.analysisPending = true;
        attempt = 0;
        observations();
        const fallback = await api.recognize({ ticket });
        $("#fp-fallback").hidden = !fallback;
        $("#fp-fallback textarea").value = fallback || "";
        return fallback ? "请将识别请求复制到当前插件对话。" : "已发送识别请求，请留意当前对话。";
      } else if (action === "check") {
        attempt = 0;
        return checkDraft();
      } else if (action === "confirm") {
        if (!$("#fp-ack")?.checked || actionButton("confirm").disabled) return;
        if (current.analysisPending && !(await dialog("按实测值确认", "识别还未返回。现在确认将只使用表内已核实的数据，并停止接收本次识别结果。"))) return;
        const payload = { ...request(current), scenarioId: $("#fp-scenario").value, items: quantities(), acknowledged: true };
        show(await api.call("confirm", payload));
        $("#fp-plan").scrollIntoView({ block: "nearest" });
        return "当日进度已确认。可按需生成 7 天计划。";
      } else if (action === "revise") {
        if (!await dialog("修正当日进度", "当日进度将恢复为草稿，原 7 天计划将清除。修正后需要重新确认。")) return;
        show(await api.call("revise", request(current)));
        return "已恢复草稿，请重新核实累计量和放行条件。";
      } else if (action === "plan" && current.status === "confirmed" && !current.readOnly) {
        show(await api.call("plan", request(current)));
        $("#fp-plan").scrollIntoView({ block: "start" });
        return "已生成 7 天劳动力计划。";
      }
    }

    form.addEventListener("input", event => {
      if (!current || busy || !$("#fp-ack")) return;
      const target = event.target;
      if (target.dataset.quantity != null) {
        const i = Number(target.dataset.quantity);
        const completed = target.valueAsNumber === current.items[i].quantity;
        $(`#fp-caption-${i}`).textContent = releaseText(completed);
        $(`#fp-release-${i}`).checked = false;
      }
      if (target.closest(".fp-rows") || target.id === "fp-scenario") {
        dirty = true;
        $("#fp-ack").checked = false;
      }
      sync();
    });
    form.addEventListener("change", event => {
      const target = event.target;
      if (busy) return;
      if (target.id === "fp-dates" && target.value) date.value = target.value;
      if (target === date || target === select || (target.id === "fp-dates" && target.value)) {
        return run(() => load());
      }
      if (target.id === "fp-item") resetLocation();
      sync();
    });
    form.addEventListener("click", event => {
      const button = event.target.closest("[data-action]");
      if (!button || button.disabled || busy) return;
      const { action, index } = button.dataset;
      if (action === "day") {
        const detail = $(`#fp-day-${index}`);
        detail.open = true;
        detail.scrollIntoView({ block: "nearest" });
      } else if (action === "select") {
        $("#fp-fallback textarea").select();
      } else return run(() => operate(action, Number(index)));
    });
    return { open() {
      if (!current) return run(() => load(true));
      if (current.analysisPending) schedulePoll();
    } };
  };
})();
