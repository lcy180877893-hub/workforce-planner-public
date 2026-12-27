// The rank is an estimating preference, never an instruction to release a workface.
// Only the local chains below add technical finish-to-start requirements. They do
// not create missing activities, assign durations, or authorize concurrent work.
const rules = [
  // rank, key, stage, exact work name family, reasoning
  [10, "grade", "场地准备", /^(?:场地平整|场地清理)$/, "先清理、平整作业面并复核控制点。"],
  [12, "setout", "测量定位", /^(?:测量放线|放线|定位放线)$/, "先复核轴线、控制线与标高，再展开对应部位施工。"],
  [14, "monitor", "基坑监测", /^监测$/, "监测应结合专项方案贯穿相关作业，单列为准备工作提示。"],
  [16, "support", "基坑支护", /^(?:支护施工|支护)$/, "按分层开挖与支护方案逐层移交，避免推定整项完成后才开挖。"],
  [18, "dewater", "水位控制", /^(?:井点降水|降排水|降水与排水|排水系统维护|排水)$/, "按施工水位和现场条件安排启动、维护及停泵。"],
  [20, "excavate", "基础土方", /^(?:(?:基础|基坑|基槽|土方)开挖|开挖)$/, "开挖至设计要求，复核基底标高与土质。"],
  [21, "trim", "基底清理", /^(?:清槽|基槽清理)$/, "清理槽底并验槽，避免覆盖未验收的基底。"],
  [22, "embankment", "堤岸填筑", /^堤心石回填$/, "按堤段组织填筑与观测，单独核实堤岸工作面。"],
  [23, "slope", "边坡修整", /^(?:修坡、压实|边坡修整)$/, "先完成坡面修整和压实，复核坡度与基面。"],
  [24, "slopeFinish", "坡面处理", /^斜坡面抹灰$/, "在已修整、验收的同一坡面施工。"],
  [26, "soil", "地基处理", /^地基处理$/, "核定地基处理的方法、范围及验收要求。"],
  [27, "soilCheck", "地基检测", /^检测验收$/, "地基处理完成后核验检测结果。"],
  [28, "pile", "桩基施工", /^桩基施工$/, "查明桩型及整桩工效是否包含钢筋和混凝土。"],
  [30, "stone", "基槽处理", /^基槽碎石铺设$/, "基底复核后分层铺设、压实，形成垫层作业面。"],
  [32, "blinding", "基础垫层", /^(?:基础)?(?:混凝土)?垫层(?:混凝土)?(?:浇筑)?$/, "在合格基底上完成垫层并复核标高。"],
  [34, "foundationForm", "基础模板", /^(?:基础|筏板)?模板(?:制作)?安装$/, "浇筑前完成基础模板安装、加固及检查。"],
  [35, "foundationBar", "基础钢筋", /^(?:基础|筏板)钢筋(?:绑扎|安装|绑扎\/安装)?$/, "基础钢筋和插筋在对应混凝土施工前验收。"],
  [36, "foundationEmbed", "基础预埋", /^(?:基础|筏板)(?:水电|管线|套管)?(?:预留)?预埋$/, "浇筑前核实基础内预留、预埋与隐蔽验收。"],
  [38, "foundationCast", "基础浇筑", /^(?:基础|筏板)(?:混凝土|砼)?(?:浇筑|浇注)$/, "基础的钢筋、模板与预埋检查合格后浇筑。"],
  [39, "foundationCure", "基础养护", /^(?:基础|筏板)(?:混凝土|砼)?养护$/, "对应浇筑后及时组织养护，按录入工程量和工效估算。"],
  [40, "sideSeal", "筏板防水", /^筏板侧模(?:修补)?防水$/, "按项目约定，筏板养护完成后安排侧模修补防水。"],
  [41, "foundationCheck", "基础交接", /^基础验收$/, "确认基础验收及后续工序的移交条件。"],
  [42, "sealPrep", "地下防水", /^基层处理$/, "基层处理合格后开展相应防水层施工。"],
  [43, "seal", "地下防水", /^防水层施工$/, "施工后按设计核验防水层与细部质量。"],
  [44, "leak", "渗漏检查", /^闭水\/渗漏检查$/, "按适用的防水做法核实检查节点。"],
  [45, "protection", "防水保护", /^保护层$/, "在防水层合格并满足覆盖条件后施工。"],
  [46, "backfill", "土方回填", /^(?:土方)?回填$/, "核实地下构造与隐蔽部位的验收、保护。"],
  [47, "compact", "土方压实", /^压实$/, "按层衔接回填和压实，分层检测。"],
  [50, "access", "作业架", /^(?:构件|屋面叠合板|作业)?脚手架搭设$/, "需用作业架的工序应先核实验收与使用范围，承重支撑另核。"],
  [51, "formPrep", "模板准备", /^模板预制$/, "按实际构件尺寸先加工并检查模板。"],
  [52, "form", "模板安装", /^(?:楼板洞口模板安装|支模|模板|楼板模板安装)$/, "核实模板、洞口预留和支撑条件后进入浇筑。"],
  [53, "bar", "钢筋绑扎", /^(?:楼板|屋面|梁板)?(?:钢筋(?:绑扎\/安装|绑扎|安装)?|绑扎钢筋)$/, "按对应构件核对钢筋绑扎及隐蔽验收，先于浇筑。"],
  [54, "embed", "结构预埋", /^(?:(?:楼板|屋面)(?:水电|管线|套管)?|水电)(?:预留)?预埋$/, "混凝土覆盖前复核管线、套管和预留位置。"],
  [54, "conduit", "线管预埋", /^线管预埋$/, "核对线管位置与施工范围，封闭前验收。"],
  [55, "hidden", "隐蔽验收", /^隐蔽验收$/, "覆盖前核验钢筋、预埋和相关隐蔽记录。"],
  [56, "cast", "主体浇筑", /^(?:楼板\/屋面|楼板|屋面|梁板|现浇)?(?:混凝土|砼)?(?:浇筑|浇注)$|^混凝土$/, "对应构件钢筋、模板、预埋及隐蔽验收合格后浇筑。"],
  [57, "cure", "主体养护", /^(?:楼板|屋面顶板|屋面|梁板|现浇)?(?:混凝土|砼)?养护$/, "紧接相应浇筑组织养护，工期按实际工效计算。"],
  [58, "strip", "拆模", /^拆模$/, "强度与拆模许可需另行确认，不能以养护结束代替。"],
  [60, "arrival", "构件验收", /^构件进场$/, "进场检查和验收合格后安排吊装。"],
  [61, "lift", "构件安装", /^(?:构件安装|吊装|型钢\/钢管安装)$/, "核对安装基础、构件状态与吊装条件。"],
  [62, "align", "校正定位", /^校正$/, "就位后检查轴线、标高及垂直度。"],
  [63, "joint", "构件连接", /^(?:焊接\/螺栓连接|连接固定)$/, "按方案完成节点连接和检查。"],
  [64, "coat", "构件保护", /^(?:涂装|防腐防火处理)$/, "结合加工、连接与现场补涂范围核对保护工序。"],
  [65, "tie", "砌体准备", /^植筋\/拉结筋$/, "按墙体位置和连接构造核对拉结条件。"],
  [66, "wall", "砌体施工", /^(?:砌筑含抹灰|砌筑|砌体砌筑|砌墙)$/, "工作面交接后组织砌筑，检查洞口和管线配合。"],
  [67, "pillar", "构造柱", /^构造柱施工$/, "结合墙体留槎与拉结做法核对构造柱施工节点。"],
  [68, "check", "分项验收", /^验收$/, "检查对应分项的验收和移交条件。"],
  [70, "indoorPipe", "室内给排水", /^(?:给排水施工|室内给排水管道安装|室内管道安装)$/, "相应隐蔽区封闭前完成管道安装、试验和封堵。"],
  [71, "repair", "内墙修补", /^内墙修补打磨$/, "基层修整和清洁合格后再做对应墙面饰层。"],
  [71, "facade", "外墙修补", /^外墙修补打磨$/, "按外立面部位先修整分隔缝及基面。"],
  [72, "wetSeal", "室内防水", /^(?:室内|湿区)?防水涂层$/, "确认管根细部处理和防水试验，避免覆盖后返工。"],
  [73, "ceiling", "吊顶封板", /^(?:石膏板吊顶|吊顶|吊顶封板)$/, "核实吊顶内管线隐蔽验收，优先完成高处作业。"],
  [74, "putty", "腻子找平", /^腻子找平$/, "修补后找平、打磨并清理浮尘。"],
  [75, "primer", "底漆", /^底漆$/, "按涂装体系先完成基层检查和底涂。"],
  [76, "wetTile", "湿区铺贴", /^湿区(?:小规格)?(?:(?:地砖、墙砖|地砖|墙砖|瓷砖)铺贴|贴砖)(?:\(\d+[×x*]\d+\))?$/, "湿区防水试验合格后安排铺贴。"],
  [77, "tile", "地面铺贴", /^地砖铺贴(?:\(\d+[×x*]\d+\))?$/, "优先完成上部易污染作业，复核地面基层并做好成品保护。"],
  [78, "floorCoat", "地坪批刮", /^地坪漆(?:\(批刮\)|批刮)$/, "核实地坪基层、底涂与批刮的配套做法。"],
  [79, "paint", "涂饰", /^(?:界面剂、乳胶漆、面漆、地坪漆涂刷|面漆|面漆涂刷|乳胶漆涂刷)$/, "核实涂层类型和基面后安排对应涂刷，避免污染成品。"],
  [80, "trench", "沟槽开挖", /^沟槽开挖$/, "先复核管线定位、标高和沟槽作业条件。"],
  [81, "bed", "管底基础", /^(?:管底基础|管道基础|管底垫层)$/, "验槽后完成管底基础，检查高程和坡度。"],
  [82, "pipe", "管道安装", /^(?:室外)?(?:管道安装|管网安装)$/, "核实管底基础后安装管道并检查接头。"],
  [83, "trial", "管道试验", /^(?:闭水试验\/水压试验|闭水试验|水压试验|管道试验|管道试压)$/, "管道安装完成后进行相应试验并核验合格记录。"],
  [84, "encase", "管道包封", /^管道包封$/, "按项目约定，管道试验合格后才能包封。"],
  [85, "protectFill", "管道保护回填", /^管道(?:保护)?回填$/, "隐蔽验收合格后完成管周保护范围的回填。"],
  [86, "trenchFill", "沟槽回填", /^沟槽(?:剩余)?回填$/, "按设计标高分层回填压实，与管周保护回填核清计量界面。"],
  [90, "subbase", "道路底基层", /^(?:道路)?底基层$/, "核实地下管线交接、路床标高与压实条件。"],
  [91, "base", "道路基层", /^碎石基层$/, "底基层合格后摊铺、整平并压实碎石。"],
  [92, "curb", "道路附属", /^路缘石(?:铺装|安装)?$/, "结合边线和标高复核路缘石与邻接铺装的收边关系。"],
  [93, "primeCoat", "道路透层", /^透层(?:洒布)?$/, "在对应基层验收及清理后洒布透层。"],
  [94, "asphalt", "沥青基层", /^沥青基层$/, "下承层与透层满足要求后组织摊铺碾压。"],
  [95, "wear", "磨耗层", /^沥青磨耗层$/, "核验下层和层间处理后完成磨耗层。"],
  [96, "paver", "联锁块铺装", /^联锁块铺装$/, "复核垫层、边线和收边约束后铺装。"],
];


const normalize = value => String(value ?? "").normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
const byKind = new Map(rules.map(rule => [rule[1], rule]));
const unknown = [100, "unknown", "待核实", null, "缺少明确工艺规则，需核对施工对象及与相邻工作的关系。"];

function describe(item) {
  const name = normalize(item.name);
  const subitem = normalize(item.subitem);
  const area = normalize(item.divisionRemark);
  const detail = normalize(item.remark);
  const scope = JSON.stringify([...new Set([area, detail].filter(Boolean))]);
  const base = /基础|筏板|承台/.test(name + subitem) && !/楼板|屋面/.test(name);
  let rule = rules.find(([, , , pattern]) => pattern.test(name)) ?? unknown;
  if (base) {
    const replacements = { form: "foundationForm", bar: "foundationBar", cast: "foundationCast", cure: "foundationCure" };
    if (replacements[rule[1]]) rule = byKind.get(replacements[rule[1]]);
  }
  if (rule[1] === "foundationForm" && !base && /主体|楼板|屋面/.test(subitem + item.division)) rule = byKind.get("form");
  if (rule[1] === "pipe" && /室内/.test(subitem)) rule = byKind.get("indoorPipe");
  if (rule[1] === "trial" && /室内防水|地下防水/.test(subitem)) rule = byKind.get("leak");
  // Give reserved library items their discipline even if names like “钢筋绑扎” overlap.
  const system = /钢管混凝土|型钢混凝土/.test(subitem) ? "composite"
    : /钢结构/.test(subitem) ? "steel"
    : /铝合金|木结构/.test(subitem) ? "timber"
    : /砌体结构/.test(subitem) ? "wall"
    : /地下防水/.test(subitem) ? "waterproof"
    : /地基—|基础—|基坑支护—/.test(subitem) ? "special"
    : "common";
  let [rank, kind, stage, , reason] = rule;
  if (kind === "setout" && system === "wall") rank = 64;
  if (kind === "setout" && /混凝土结构/.test(subitem)) rank = 49;
  const family = system !== "common" ? system
    : rank >= 80 && rank < 100 ? "external"
    : rank >= 70 && rank < 80 ? "inside"
    : rank === 100 ? "unknown"
    : "building";
  return { itemId: item.itemId, label: item.name, divisionId: item.divisionId, subitem, name,
    scope, system, family, rank, kind, stage, reason, status: item.status };
}

function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const id = row[key];
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

export function inferSequence(items) {
  const rows = items.map(describe);
  const dependencies = [];
  const warnings = new Map();
  const edges = new Set();

  function warn(affected, message) {
    if (!warnings.has(message)) warnings.set(message, new Set());
    for (const row of affected) warnings.get(message).add(row.itemId);
  }
  function link(a, b) {
    if (!a || !b || a === b) return;
    const key = JSON.stringify([a.itemId, b.itemId]);
    if (edges.has(key)) return;
    edges.add(key);
    dependencies.push({ beforeItemId: a.itemId, afterItemId: b.itemId,
      reason: "同部位先完成“" + a.label + "”。" + b.reason });
  }
  function chain(...steps) {
    const present = steps.filter(Boolean);
    for (let n = 1; n < present.length; n++) link(present[n - 1], present[n]);
  }
  for (const row of rows) {
    if (row.kind === "unknown") warn([row], "工序没有可匹配的经验规则，请核实其施工部位、前置工序和交接点。");
    if (row.status && !["calculated", "confirmed"].includes(row.status)) {
      warn([row], "工效缺失、不可用或单位不匹配。请补齐后再纳入排程，不能当作已完成。");
    }
  }

  function resolve(local) {
    const byType = groupBy(local, "kind");
    const pick = key => byType.get(key)?.length === 1 ? byType.get(key)[0] : null;
    // A repeated kind cannot be used as a blanket project predecessor. Resolve
    // only pairs uniquely identified within the same numbered division instead.
    const repeated = [...byType].filter(([kind, matches]) => kind !== "unknown" && matches.length > 1 &&
      (!["access", "cure"].includes(kind) || matches.length > new Set(matches.map(m => m.name)).size));
    for (const [, matches] of repeated) {
      warn(matches, "同类工序多次出现，需核对范围、分区与重复工程量。请为对应工序填写一致的部位备注。");
    }
    if (repeated.length) {
      const divisions = groupBy(local, "divisionId");
      if (divisions.size > 1 && repeated.some(([, matches]) => groupBy(matches, "divisionId").size > 1)) {
        const ambiguous = new Set(repeated.map(([kind]) => kind));
        // Resolve the repeated chains within their own divisions. A separate
        // pass preserves unique cross-division pairs (e.g. embeds and pour).
        for (const section of divisions.values()) {
          if (section.some(row => ambiguous.has(row.kind))) resolve(section);
        }
        resolve(local.filter(row => !ambiguous.has(row.kind)));
        return;
      }
    }
    if (!local.length) return;
    const system = local[0].system;
    if (system === "special") {
      chain(pick("setout"), pick("soil"), pick("soilCheck"));
      chain(pick("support"), pick("check"));
      if (pick("pile") && pick("foundationCast")) warn(local, "桩基施工可能包含钢筋、混凝土，请确认已拆分计量和工法。");
      if (pick("pile")) link(pick("pile"), pick("foundationCheck"));
    }
    if (system === "waterproof") {
      chain(pick("sealPrep"), pick("seal"), pick("leak"), pick("protection"));
      return;
    }
    if (system === "composite") {
      chain(pick("lift"), pick("bar"), pick("cast"));
      return;
    }
    if (system === "steel" || system === "timber") {
      chain(pick("arrival"), pick("lift"), pick("align"), pick("joint"), pick("coat"));
      return;
    }
    if (system === "wall") {
      chain(pick("setout"), pick("tie"), pick("wall"), pick("pillar"), pick("check"));
      return;
    }

    const raft = pick("foundationCast"), slab = pick("cast");
    const bar = pick("bar"), embed = pick("embed"), conduit = pick("conduit");
    const mayBeRaft = bar && !/楼板|梁板|屋面/.test(bar.name);
    let raftBar = pick("foundationBar"), slabBar = bar;
    let raftConduit, slabConduit = conduit;
    if (raft && slab && (mayBeRaft || conduit)) {
      const involved = [raft, slab, mayBeRaft && bar, conduit].filter(Boolean);
      warn(involved, "筏板与主体均有浇筑，通用钢筋或线管暂按主体安排。请分清各自范围，必要时按部位拆分，避免漏算基础预埋或钢筋。");
    }
    if (raft && !byType.has("cast") && mayBeRaft && !raftBar) {
      raftBar = bar;
      slabBar = null;
      raftBar.rank = 35;
      raftBar.stage = "基础钢筋";
      raftBar.reason = "本部位仅识别到基础浇筑，按基础钢筋先绑扎并完成隐蔽验收。";
    }
    if (raft && !byType.has("cast") && conduit) {
      raftConduit = conduit;
      slabConduit = null;
      raftConduit.rank = 36;
    }

    chain(pick("slope"), pick("slopeFinish"));
    const ground = ["excavate", "trim", "stone", "blinding"].map(pick).filter(Boolean);
    chain(...ground);
    // The foundation form, bars and embeds all precede the pour. Their own
    // ordering is a sequencing preference because construction methods differ.
    const ready = [pick("foundationForm"), raftBar, pick("foundationEmbed"), raftConduit].filter(Boolean);
    const post = [raft, pick("foundationCure"), pick("sideSeal"), pick("foundationCheck")].filter(Boolean);
    for (const task of ready) chain(ground.at(-1), task, post[0]);
    if (!ready.length) link(ground.at(-1), post[0]);
    chain(...post);
    if (pick("foundationForm")?.name === "模板制作安装" && raft) warn([pick("foundationForm"), raft], "模板综合工效含拆除，顺序按安装验收节点估算。请核实拆除另按强度和批准条件执行。");
    if (pick("sideSeal") && !pick("foundationCure")) warn([pick("sideSeal")], "未列对应筏板养护，请核实养护完成后再做筏板侧模防水。");
    if (pick("foundationCure") && !raft) warn([pick("foundationCure")], "未匹配基础浇筑，请核实养护部位与实际浇筑时点。");
    if (raft && !raftBar) warn([raft], "未匹配基础钢筋，请核实钢筋、模板及预埋是否另计，浇筑前须确认隐蔽验收。");

    const form = pick("form"), hidden = pick("hidden");
    if (byType.has("access")) warn(byType.get("access"), "请核实作业架对应的施工范围及验收条件。作业架不能代替承重支撑，含拆除的综合工效需核对计量。");
    link(pick("formPrep"), form);
    for (const task of [form, slabBar, embed, slabConduit]) link(task, hidden || slab);
    link(hidden, slab);
    const cures = repeated.some(([kind]) => kind === "cure") ? [] : byType.get("cure") ?? [];
    if (cures.length > 1) warn(cures, "多项养护需分别匹配对应的楼层、屋面及浇筑批次。");
    for (const cure of cures) {
      if (slab && !((slab.name.startsWith("屋面") && cure.name.startsWith("楼板"))
        || (!slab.name.includes("屋面") && slab.name.includes("楼板") && cure.name.startsWith("屋面")))) {
        link(slab, cure);
      } else warn([cure], "未匹配对应楼板或屋面浇筑，请核实同一施工部位与养护起点。");
    }
    if (slab && !slabBar) warn([slab], "未匹配本部位钢筋绑扎，请核实是否另计，浇筑前须确认钢筋、模板、预埋及隐蔽验收。");
    const noCure = [!pick("foundationCure") && raft, !cures.length && slab].filter(Boolean);
    if (noCure.length) warn(noCure, "有浇筑未列对应养护，请确认另行安排；不附加固定养护天数。");
    if (pick("strip")) {
      link(slab, pick("strip"));
      warn([pick("strip")], "拆模需另核强度及审批条件，请勿仅按养护工期放行。");
    }

    const plumbing = pick("indoorPipe");
    link(plumbing, pick("ceiling"));
    link(plumbing, pick("wetSeal") || pick("wetTile"));
    link(pick("wetSeal"), pick("wetTile"));
    if (plumbing && (pick("ceiling") || pick("wetSeal") || pick("wetTile"))) {
      warn([plumbing], "请核实给排水是否属于相应吊顶或湿区的隐蔽范围，并检查试验及交接条件。");
    }
    if (pick("wetSeal") && pick("wetTile")) warn([pick("wetSeal"), pick("wetTile")], "湿区铺贴综合工效可能已含防水，请核实防水分项没有重复计量。");
    const wall = pick("repair") && pick("facade") ? null : pick("repair") || pick("facade");
    if (!wall && pick("repair") && pick("putty")) warn([pick("repair"), pick("facade"), pick("putty")], "请核对内外墙腻子及涂料对应的墙面范围。");
    chain(wall, pick("putty"), pick("primer"));
    if (pick("paint")?.name.includes("界面剂")) {
      warn([pick("paint")], "综合涂刷工效可用于界面剂或面漆等不同阶段，请核实实际涂层、基层及施工节点。");
    } else link(pick("primer") || pick("putty") || wall, pick("paint"));

    const pipe = pick("pipe"), trial = pick("trial"), encase = pick("encase");
    const protect = pick("protectFill"), fill = pick("trenchFill");
    chain(pick("trench"), pick("bed"), pipe, trial, encase, protect, fill);
    if (pipe && !pick("bed")) warn([pipe], "未列管底基础，请核实管基做法、标高与验收条件后再安装管道。");
    if (!pipe && (trial || encase || protect || fill)) warn([trial, encase, protect, fill].filter(Boolean), "未列对应管道安装，请核实管段、接口与验收范围。");
    if (!trial && (encase || protect || fill)) warn([encase, protect, fill].filter(Boolean), "未列对应管道试验。包封前须核实试验合格，回填前须核实隐蔽验收，未计入的工作不能推定完成。");
    if (protect && fill) warn([protect, fill], "沟槽回填通常已含管道回填。仅在沟槽工程量已扣除管周保护部分时保留两项，先保护回填，再做剩余回填；否则先调整工程量。");
    chain(pick("subbase"), pick("base"), pick("primeCoat"), pick("asphalt"), pick("wear"));
    if ((pipe || fill || protect) && (pick("subbase") || pick("base") || pick("curb") || pick("paver"))) {
      warn([pipe, fill, protect, pick("subbase"), pick("base"), pick("curb"), pick("paver")].filter(Boolean),
        "请核实管线与道路的空间关系。若道路覆盖该管段，须先完成地下管线及沟槽回填验收。");
    }
  }

  const scopes = groupBy(rows, "scope");
  if (scopes.size > 1 && scopes.has("[]")) {
    const blank = scopes.get("[]");
    const families = new Set(rows.filter(row => row.scope !== "[]").map(row => row.family));
    const partial = blank.filter(row => families.has(row.family));
    if (partial.length) warn(partial, "部分工序未标注施工部位，未跨备注强行关联。请核对同一工作面是否已填写一致的部位、楼层或管段。");
  }
  for (const area of scopes.values()) {
    const staged = groupBy(area, "kind");
    const raft = staged.get("foundationCast"), slab = staged.get("cast");
    const wall = staged.get("wall"), repair = staged.get("repair");
    if (raft?.length && slab?.length) {
      warn([...raft, ...slab], "按基础先于上部结构组织。请核实上下部位、交接段与结构放行条件，不能仅按养护时长判断可加载。");
    }
    if (wall?.length && (repair?.length || staged.has("ceiling"))) {
      warn([...wall, ...(repair ?? []), ...(staged.get("ceiling") ?? [])], "按砌体先于室内收面安排。请核对墙体交接、管线配合及封闭范围。");
    }
    for (const [system, local] of groupBy(area, "family")) {
      if (["special", "waterproof", "wall"].includes(system)) {
        for (const section of groupBy(local, "subitem").values()) resolve(section);
      } else resolve(local);
    }
  }
  return {
    items: rows.map(({ itemId, rank, stage, reason }) => ({ itemId, rank, stage, reason })),
    dependencies,
    cautions: [...warnings].map(([message, ids]) => ({ itemIds: [...ids], message })),
  };
}
