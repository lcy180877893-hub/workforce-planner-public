import { z } from "zod";

const positive = z.number().int().min(1).max(1_000_000);
const devices = z.number().int().min(0).max(1_000_000);
const factor = z.number().min(0.1).max(1);
const permits = z.array(z.string().min(1)).min(2).max(100);

export const optimizationSchema = z.object({
  maxPeople: positive.optional().describe("全日各班人员总上限"),
  maxCrews: positive.optional().describe("每项每班组数上限"),
  maxMachines: devices.optional(), maxFaces: positive.optional(),
  efficiency: factor.optional().describe("新增每组的边际工效，0.1至1"),
  nightFactor: factor.optional(), allowNight: z.boolean().optional(),
  maxSegments: z.number().int().min(2).max(8).optional(),
  segmentIds: permits.optional().describe("只列本人已确认可按同一边界等分、逐段独立施工验收交接的工序实例编号"),
  parallelIds: permits.optional().describe("本人已确认两两具备独立工作面与资源的整项工序编号"),
  limits: z.array(z.object({
    itemId: z.string().min(1), maxCrews: positive.optional(),
    maxOutput: z.number().finite().positive().optional().describe("材料或运输对应的全日总产量上限"),
    machinesPerCrew: devices.optional(),
  }).strict()).max(500).optional(),
}).strict();

function reject(message) { throw Object.assign(new Error(message), { statusCode: 400 }); }
const norm = value => String(value ?? "").normalize("NFKC").replace(/\s+/gu, "").toLowerCase();

export function checkOptimization(raw, rows) {
  if (raw === undefined) return;
  const result = optimizationSchema.safeParse(raw);
  if (!result.success) reject("请检查流水施工与资源限制（" + result.error.issues[0].path.join(".") +
    "）。每类许可需选择2至100项，段数2至8，比例10%至100%，人数与组数为正整数，日产上限需大于0。");
  const settings = result.data;
  const available = new Map(rows.filter(item => item.status === "calculated").map(row => [row.itemId, row]));
  for (const ids of [settings.segmentIds, settings.parallelIds, settings.limits?.map(item => item.itemId)]) {
    if (ids && (new Set(ids).size !== ids.length || ids.some(id => !available.has(id)))) {
      reject("流水段或资源限制引用了重复、无效或缺少可用工效的工序，请重新核对。");
    }
  }
  const parts = (settings.segmentIds || []).map(id => available.get(id));
  if (new Set(parts.map(item => JSON.stringify([norm(item.divisionRemark), norm(item.remark)]))).size > 1) {
    reject("分段流水须对应同一工作范围，不同楼栋或管段请分别测算或核对整项并行条件。");
  }
  if (parts.length && parts.some(item => !item.divisionRemark && !item.remark)
      && new Set(parts.map(item => item.divisionId)).size > 1) {
    reject("跨分部流水需先用一致的分部备注标明同一施工范围。");
  }
  for (const limit of settings.limits ?? []) {
    const item = available.get(limit.itemId);
    if (limit.machinesPerCrew && (item.mode ?? item.productivity?.mode) === "equipment_hour") {
      reject(item.name + " 已按独立设备逐台计入机械，请清空每组配套机械。");
    }
  }
  return settings;
}
