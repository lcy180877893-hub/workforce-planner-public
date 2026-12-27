import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { buildWeeklyPlan, weeklyBaseline } from "./weekly-plan.js";

const digest = value => createHash("sha256").update(value).digest("hex");
const siteClock = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Riyadh" });
const itemId = z.string().min(1).max(500);
const dayKey = { historyId: z.uuid(), date: z.iso.date() };
const writeKey = { ...dayKey, revision: z.string().min(1).max(100) };
const quantities = z.array(z.strictObject({
  itemId, completed: z.number().finite().nonnegative(), released: z.boolean(),
})).min(1).max(500);
const operations = {
  read: z.strictObject(dayKey),
  preview: z.strictObject({ ...dayKey, photoId: z.uuid() }),
  upload: z.strictObject({ ...writeKey, itemId, location: z.string().trim().min(1).max(120),
    image: z.string().max(451000), thumbnail: z.string().max(16500) }),
  remove: z.strictObject({ ...writeKey, photoId: z.uuid() }),
  submit: z.strictObject(writeKey),
  confirm: z.strictObject({ ...writeKey, scenarioId: z.string().min(1).max(200), items: quantities, acknowledged: z.literal(true) }),
  plan: z.strictObject(writeKey),
  revise: z.strictObject(writeKey),
};
export const progressActions = Object.keys(operations);
export const draftSchema = z.array(z.strictObject({ itemId, observation: z.string().trim().min(1).max(600) })).min(1).max(6);

function requireThat(ok, message, statusCode = 400) {
  if (!ok) throw Object.assign(new Error(message), { statusCode });
}

// The UI exports a fresh, baseline JPEG via canvas. Only accept this restricted
// format, with bounded dimensions, no EXIF, comments or appended payloads.
function jpeg(url, maxBytes, maxEdge) {
  const invalid = "请使用界面重新选择清晰的现场照片，图片格式或大小不符合要求。";
  const prefix = "data:image/jpeg;base64,";
  requireThat(url.startsWith(prefix), invalid);
  const encoded = url.slice(prefix.length);
  const bytes = Buffer.from(encoded, "base64");
  requireThat(bytes.length >= 60 && bytes.length <= maxBytes && encoded === bytes.toString("base64")
    && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9, invalid);
  let frame = false;
  const segments = [bytes.subarray(0, 2)];
  for (let offset = 2; offset + 4 < bytes.length; ) {
    const marker = bytes.readUInt16BE(offset);
    const size = bytes.readUInt16BE(offset + 2);
    requireThat(size >= 2 && offset + 2 + size < bytes.length - 1, invalid);
    if (marker === 0xffda) {
      requireThat(frame && size >= 6 && bytes.indexOf(Buffer.from([255, 217]), offset + size + 2) === bytes.length - 2, invalid);
      return Buffer.concat([...segments, bytes.subarray(offset)]);
    }
    // Chromium includes a generated ICC profile even for an sRGB canvas.
    // Drop it before storing and comparing photos. Never accept EXIF here.
    if (marker === 0xffe2 && size >= 16 && bytes.toString("latin1", offset + 4, offset + 16) === "ICC_PROFILE\0") {
      offset += 2 + size;
      continue;
    }
    requireThat([0xffe0, 0xffdb, 0xffc0, 0xffc4, 0xffdd].includes(marker), invalid);
    if (marker === 0xffc0) {
      requireThat(!frame && size >= 11 && [5, 7].every(i => {
        const value = bytes.readUInt16BE(offset + i);
        return value > 0 && value <= maxEdge;
      }), invalid);
      frame = true;
    }
    segments.push(bytes.subarray(offset, offset + 2 + size));
    offset += 2 + size;
  }
  requireThat(false, invalid);
}

const dataUrl = bytes => "data:image/jpeg;base64," + Buffer.from(bytes).toString("base64");
const ticketExpired = "照片识别请求已失效，请在现场进度页核对照片后重新发起。";

const reportQuota = 32 * 1024 * 1024;
const globalQuota = 64 * 1024 * 1024;

// Each request gets a new store. User identity comes only from the verified
// OAuth principal. Tickets, seen flags and optimistic revisions survive restarts.
export class ProgressStore {
  #pool;
  #owner;
  constructor(pool, verifiedUserId, { now = Date.now } = {}) {
    requireThat(pool && typeof pool.connect === "function" && typeof verifiedUserId === "string"
      && verifiedUserId.trim() && verifiedUserId.length <= 200, "需要已验证的试用账户。", 401);
    this.#pool = pool;
    this.#owner = verifiedUserId;
    this.now = now;
  }

  async #transaction(operation, checkQuota = false) {
    const db = await this.#pool.connect();
    try {
      await db.query("BEGIN");
      // Serialize write-side quota checks across histories and accounts.
      if (checkQuota) await db.query("SELECT pg_advisory_xact_lock(710083481)");
      const result = await operation(db);
      if (checkQuota) {
        const { rows: [sizes] } = await db.query(
          `SELECT SUM(size) AS total, SUM(size) FILTER (WHERE owner_id=$1) AS own FROM (
            SELECT owner_id,octet_length(report::text) AS size FROM trial_reports
            UNION ALL SELECT owner_id,octet_length(image)+octet_length(thumbnail) FROM trial_photos
          ) usage`, [this.#owner]);
        requireThat(Number(sizes.own) <= reportQuota && Number(sizes.total) <= globalQuota,
          "试用进度存储空间不足，未保存本次更改。", 413);
      }
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK").catch(() => {});
      if (error.code === "23514") requireThat(false, "进度资料超出限制。", 413);
      if (error.code === "23505") requireThat(false, "照片已上传或记录已更新，请刷新。", 409);
      throw error;
    } finally { db.release(); }
  }

  async #plan(db, historyId) {
    // Same transaction as all progress reads and writes. No unscoped fallback,
    // no second pool checkout when a history is concurrently removed.
    const { rows: [record] } = await db.query(
      "SELECT plan FROM public_plan_history WHERE user_id=$1 AND id=$2 FOR UPDATE",
      [this.#owner, historyId]);
    requireThat(record, "未找到当前账户的这条测算历史。", 404);
    return record.plan;
  }

  async #load(db, { historyId, date }, plan) {
    const baseline = weeklyBaseline(plan);
    const hash = digest(JSON.stringify(plan));
    const params = [this.#owner, historyId, date];
    const { rows: [day] } = await db.query(
      "SELECT * FROM trial_reports WHERE owner_id=$1 AND history_id=$2 AND day=$3", params);
    const { rows: [prior] } = await db.query(
      `SELECT version,baseline,report,to_char(day,'YYYY-MM-DD') AS day FROM trial_reports
       WHERE owner_id=$1 AND history_id=$2 AND day<$3 AND confirmed ORDER BY day DESC LIMIT 1`, params);
    requireThat([day, prior].every(r => !r || r.baseline === hash), "原方案已变化，请重新选择对应的测算历史。", 409);
    const previous = prior?.report ?? {};
    const report = day?.report ?? {};
    const { rows: dates } = await db.query(
      `SELECT to_char(day,'YYYY-MM-DD') AS date, CASE WHEN confirmed THEN 'confirmed' ELSE 'draft' END AS status
       FROM trial_reports WHERE owner_id=$1 AND history_id=$2 ORDER BY day DESC`, params.slice(0,2));
    const { rows } = await db.query(
      `SELECT photo_id AS id,item AS "itemId",location,thumbnail,slot FROM trial_photos
       WHERE owner_id=$1 AND history_id=$2 AND day=$3 ORDER BY slot`, params);
    const photos = rows.map(({ slot, ...p }) => ({ ...p, thumbnail:dataUrl(p.thumbnail) }));
    const revision = digest(JSON.stringify([this.#owner,historyId,date,hash,day?.version,prior?.version]));
    const readOnly = dates.some(d => d.date > date);
    const items = baseline.items.map(item => {
      const value = report.items?.find(row => row.itemId === item.itemId);
      const carried = previous.items?.find(row => row.itemId === item.itemId)?.completed ?? 0;
      return { ...item, previous: carried, completed: value?.completed ?? carried, released: value?.released ?? false,
        observation: report.observations?.find(row => row.itemId === item.itemId)?.observation ?? "" };
    });
    const scenarioId = [report.scenarioId, previous.scenarioId, plan.selectedOptionId]
      .find(id => baseline.scenarios.some(s => s.id === id)) ?? baseline.scenarios[0]?.id;
    const ticket = day?.ticket && +day.expires_ms > this.now() ? day.ticket : null;
    const state = { historyId, date, revision, readOnly, dates, items, scenarioId, scenarios: baseline.scenarios, sequence: baseline.sequence,
      status: day ? (day.confirmed ? "confirmed" : "draft") : "empty", photos, weekly: report.weekly ?? null,
      confirmedAt: report.confirmedAt, previousDate: prior?.day, analysisPending: Boolean(ticket && !readOnly) };
    return { state, report, hash, ticket, seen: day?.seen, slots: rows.map(r => r.slot) };
  }


  async #save(db, {state, report, hash}) {
    const text = JSON.stringify(report);
    requireThat(Buffer.byteLength(text) <= 1024 * 1024, "单日进度资料超出 1 MB 限制。", 413);
    await db.query(
      `INSERT INTO trial_reports(owner_id,history_id,day,version,baseline,report,confirmed)
       VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)
       ON CONFLICT(owner_id,history_id,day) DO UPDATE SET
         version=excluded.version,report=excluded.report,confirmed=excluded.confirmed,
         ticket=NULL,expires_ms=NULL,seen=0`,
      [this.#owner, state.historyId, state.date, randomUUID(), hash, text, Boolean(report.confirmedAt)]);
  }

  async #image(db, {historyId, date}, photoId) {
    const { rows: [photo] } = await db.query(
      "SELECT image FROM trial_photos WHERE owner_id=$1 AND history_id=$2 AND day=$3 AND photo_id=$4",
      [this.#owner, historyId, date, photoId]);
    requireThat(photo, "未找到当前日期的照片。", 404);
    return photo.image;
  }
  async perform(_historyStore, action, raw) {
    const parsed = Object.hasOwn(operations, action) && operations[action].safeParse(raw);
    requireThat(parsed?.success, "请检查方案、日期、工序、部位、累计量及确认选项是否填写完整。");
    const args = parsed.data;
    const { historyId, date } = args;
    requireThat(date >= "1900-01-01" && date <= siteClock.format(new Date(this.now())), "现场日期不能晚于沙特当地今天。");
    return this.#transaction(async db => {
      const plan = await this.#plan(db, historyId);
      const current = await this.#load(db, args, plan);
      const { state, report, ticket, slots } = current;
      const params = [this.#owner, historyId, date];
      if (action === "read") return state;
      if (action === "preview") {
        return { image: dataUrl(await this.#image(db, args, args.photoId)) };
      }
      requireThat(!state.readOnly, "已有更新日期的现场记录，本日只可查看。", 409);
      requireThat(state.revision === args.revision, "进度或识别结果已更新，请刷新后重新核对。", 409);
      if (action === "plan" || action === "revise") {
        requireThat(state.status === "confirmed", "请先由本人确认各工序的累计完成量和放行条件。");
        if (action === "revise") {
          delete report.confirmedAt;
          delete report.weekly;
        } else {
          if (report.weekly) return state;
          report.weekly = buildWeeklyPlan(plan, { date, scenarioId: report.scenarioId, items: report.items });
        }
        await this.#save(db, current);
      } else {
        requireThat(state.status !== "confirmed", "本日已确认，如需修改请先重新编辑。");
        if (action === "upload") {
          const earlierDraft = state.dates.find(row => row.date < date && row.status === "draft");
          requireThat(!earlierDraft, "请先核对 " + earlierDraft?.date + " 的未确认进度，或移除该草稿中的照片后再新增日期。");
          requireThat(state.items.some(row => row.itemId === args.itemId), "请选择当前项目的一道工序。");
          requireThat(state.status !== "empty" || state.dates.length < 730, "当前方案现场记录已到 730 天上限。", 413);
          requireThat(state.photos.length < 6, "每份方案每天最多上传 6 张照片。");
          const image = jpeg(args.image, 330 * 1024, 2048);
          const thumb = jpeg(args.thumbnail, 12 * 1024, 480);
          const signature = digest(image);
          const duplicate = await db.query(
            "SELECT 1 FROM trial_photos WHERE owner_id=$1 AND history_id=$2 AND signature=$3",
            [this.#owner, historyId, signature]);
          requireThat(!duplicate.rows.length, "这张照片已经上传，请勿在同一项目重复使用。");
          delete report.observations;
          await this.#save(db, current);
          const slot = [1,2,3,4,5,6].find(i => !slots.includes(i));
          await db.query(
            `INSERT INTO trial_photos(owner_id,history_id,day,photo_id,slot,item,location,image,thumbnail,signature)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [...params, randomUUID(), slot, args.itemId, args.location, image, thumb, signature]);
        } else if (action === "remove") {
          const deleted = await db.query(
            "DELETE FROM trial_photos WHERE owner_id=$1 AND history_id=$2 AND day=$3 AND photo_id=$4 RETURNING photo_id",
            [...params, args.photoId]);
          requireThat(deleted.rows.length === 1, "未找到当前草稿中的照片。");
          delete report.observations;
          if (state.photos.length > 1) await this.#save(db, current);
          else await db.query("DELETE FROM trial_reports WHERE owner_id=$1 AND history_id=$2 AND day=$3", params);
        } else {
          requireThat(state.photos.length, "请先上传现场照片。");
          if (action === "submit") {
            if (ticket) return { ticket };
            const id = randomUUID();
            await db.query(
              "UPDATE trial_reports SET ticket=$4,expires_ms=$5,seen=0 WHERE owner_id=$1 AND history_id=$2 AND day=$3",
              [...params, id, this.now()+1800000]);
            return { ticket:id };
          }
          requireThat(state.scenarios.some(s => s.id === args.scenarioId), "请先选择基准班组方案。");
          requireThat(args.items.length === state.items.length && new Set(args.items.map(i => i.itemId)).size === state.items.length,
            "请逐项确认，每道工序只填一次。");
          for (const base of state.items) {
            const row = args.items.find(i => i.itemId === base.itemId);
            requireThat(row && row.completed >= base.previous && row.completed <= base.quantity,
              base.name + "的累计完成量不得低于上次确认量或高于原工程量。");
          }
          report.items = args.items;
          report.scenarioId = args.scenarioId;
          report.confirmedAt = new Date(this.now()).toISOString();
          await this.#save(db, current);
        }
      }
      return (await this.#load(db, args, plan)).state;
    }, ["upload","confirm","plan"].includes(action));
  }


  async #withTicket(id, operation, checkQuota=false) {
    requireThat(z.uuid().safeParse(id).success, ticketExpired, 409);
    return this.#transaction(async db => {
      const { rows:[ticket] } = await db.query(
        `SELECT history_id AS "historyId", to_char(day,'YYYY-MM-DD') AS date FROM trial_reports
         WHERE owner_id=$1 AND ticket=$2 AND expires_ms>$3`,[this.#owner, id, this.now()]);
      requireThat(ticket, ticketExpired, 409);
      const plan = await this.#plan(db, ticket.historyId);
      const current = await this.#load(db, ticket, plan);
      // Recheck the current ticket after taking the row lock.
      requireThat(current.ticket === id && !current.state.readOnly && current.state.status === "draft", ticketExpired, 409);
      return operation(db, current);
    }, checkQuota);
  }

  async readPhoto(_historyStore, id, index) {
    return this.#withTicket(id, async (db, {state}) => {
      const photo = state.photos[index - 1];
      requireThat(photo && Number.isInteger(index) && index >= 1, "照片序号超出范围。");
      const row = state.items.find(item => item.itemId === photo.itemId);
      const image = await this.#image(db, state, photo.id);
      await db.query(
        "UPDATE trial_reports SET seen=seen | $3::smallint WHERE owner_id=$1 AND ticket=$2",
        [this.#owner,id,1 << (index-1)]);
      return { index, count: state.photos.length, date: state.date, itemId: row.itemId, name: row.name,
        location: photo.location, plannedLocation: row.location, unit: row.unit, previous: row.previous, image };
    });
  }

  async draft(_historyStore, id, values) {
    const observations = draftSchema.parse(values);
    return this.#withTicket(id, async (db, current) => {
      const { state, report, seen } = current;
      const expected = new Set(state.photos.map(p => p.itemId));
      requireThat(seen === (1 << state.photos.length)-1, "请先依次读取本次全部照片，不臆测未查看的内容。");
      requireThat(observations.length === expected.size && observations.every(r => expected.delete(r.itemId)),
        "请按照片所关联的工序逐项返回，每道工序一条观察。");
      report.observations = observations;
      await this.#save(db, current);
      return { date: state.date, status: "draft", observations, message: "已写入识别草稿。请本人在现场进度页核对累计量和放行条件，确认后再生成计划。" };
    }, true);
  }
}
