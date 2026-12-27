import { readFile } from "node:fs/promises";

// A versioned URI prevents ChatGPT from retaining an incompatible old bundle.
export const WORKFORCE_UI_URI = "ui://workforce/account-trial-v0.21.0.html";
export const WORKFORCE_UI_MIME = "text/html;profile=mcp-app";

export const uiResourceMetadata = Object.freeze({
  ui: {
    prefersBorder: false,
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
  },
  "openai/widgetDescription": "工程劳动力测算 · 账号试用版 v0.21.0。可在当前账号中排流水段、优化工期、查看关键线路并约束资源。现场照片需本人确认进度后再排未来七天。",
  "openai/widgetPrefersBorder": false,
  "openai/widgetCSP": { connect_domains: [], resource_domains: [], frame_domains: [] },
});

// Trial assets live outside the static web root. Only the authorized MCP
// resource handler serves this bundle. No account data is injected here.
const publicFile = (name) => readFile(new URL(`./ui/${name}`, import.meta.url), "utf8");

function inlineScript(source, label) {
  // No project data is interpolated into executable HTML. Refuse ambiguous source
  // rather than allowing an accidental closing tag to escape its script block.
  if (/<\/script\s*[>/]/i.test(source)) throw new Error(`${label}含有不安全的script结束标记`);
  return `<script>\n${source}\n</script>`;
}

export async function buildWorkforceUI() {
  const [flowView, flowStyle] = await Promise.all([publicFile("flow-view.js"), publicFile("flow-view.css")]);
  if (/<\/style\s*[>/]/i.test(flowStyle)) throw new Error("流水样式含有不安全的结束标记");
  const [index, styles, embeddedStyles, bridge, adapter, calendar, chartData, chartMarkup, app, progress, progressStyle, sequenceView, sequenceStyle] = await Promise.all([
    publicFile("index.html"), publicFile("styles.css"), publicFile("chatgpt.css"),
    publicFile("chatgpt-bridge.js"), publicFile("chatgpt-ui.js"),
    publicFile("calendar.js"), publicFile("schedule-charts.js"), publicFile("plan-visualizations.js"), publicFile("app.js"),
    publicFile("progress.js"), publicFile("progress.css"),
    publicFile("sequence-view.js"), publicFile("sequence-view.css"),
  ]);
  const stylesheet = /<link\s+rel="stylesheet"\s+href="\/styles\.css[^\"]*"\s*\/>/;
  const appTag = /<script\s+type="module"\s+src="\/app\.js[^\"]*"><\/script>/;
  const calendarImport = /^import\s+\{\s*DEFAULT_CALENDAR_RULES,\s*resolveCalendarRules\s*\}\s+from\s+"\.\/calendar\.js";\s*/;
  const chartImport = /^import\s+\{\s*renderScheduleVisualizations,\s*normalizeChartView\s*\}\s+from\s+"\.\/plan-visualizations\.js";\s*/m;
  const chartDataImport = /^import\s+\{[^\n]+\}\s+from\s+"\.\/schedule-charts\.js";\s*/m;
  if (!stylesheet.test(index) || !appTag.test(index) || !calendarImport.test(app) || !chartImport.test(app) || !chartDataImport.test(chartMarkup)) {
    throw new Error("网站入口已变化，需要更新ChatGPT界面打包器");
  }
  if (/<\/style\s*[>/]/i.test(styles + embeddedStyles + progressStyle + sequenceStyle)) throw new Error("样式含有不安全的style结束标记");
  // Keep calendar internals in their own scope, exactly as in the website's ES module.
  const calendarModule = `const { DEFAULT_CALENDAR_RULES, resolveCalendarRules } = (() => {\n${calendar.replace(/^export\s+/gm, "")}\nreturn { DEFAULT_CALENDAR_RULES, resolveCalendarRules };\n})();`;
  const chartsModule = `const { renderScheduleVisualizations, normalizeChartView } = (() => {\n${chartData.replace(/^export\s+/gm, "")}\n${chartMarkup.replace(chartDataImport, "").replace(/^export\s+/gm, "")}\nreturn { renderScheduleVisualizations, normalizeChartView };\n})();`;
  const sequenceImport = 'import { sequenceMarkup } from "./sequence-view.js";';
  const flowImport = /^import \{[^\n]+\} from "\.\/flow-view\.js";/m;
  const application = `(async () => {\n${calendarModule}\n${chartsModule}\n${app.replace(calendarImport, "").replace(chartImport, "").replace(sequenceImport, () => sequenceView.replace(/^export /gm, "")).replace(flowImport, () => flowView.replace(/^export /gm, ""))}\n})();`;
  return index
    .replace(/<link rel="stylesheet" href="\/flow-view\.css[^"]*" \/>/, () => `<style>\n${flowStyle}\n</style>`)
    .replace(/<link rel="stylesheet" href="\/sequence-view\.css[^"]*" \/>/, () => `<style>\n${sequenceStyle}\n</style>`)
    .replace(/<link rel="stylesheet" href="\/progress\.css[^"]*" \/>/, () => `<style>\n${progressStyle}\n</style>`)
    .replace(/<script src="\/progress\.js[^"]*"><\/script>/, () => inlineScript(progress, "现场进度"))
    .replace(stylesheet, `<style>\n${styles}\n${embeddedStyles}\n</style>`)
    .replace("<body>", '<body data-chatgpt-app="true">')
    .replace(appTag, () => [
      inlineScript(bridge, "ChatGPT连接层"),
      inlineScript(adapter, "ChatGPT界面适配层"),
      inlineScript(application, "劳动力测算界面"),
    ].join("\n"));
}
