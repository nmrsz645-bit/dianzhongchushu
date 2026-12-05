const fs = require("fs");
const path = require("path");
const { rootDir, ensureDir } = require("./paths");

const MODE_FILE = path.join(rootDir, "自动化模式.json");
const RUN_MODES = ["normal", "feishu", "paid-ranking"];
const DEFAULT_PAID_TOP_COUNT = 20;
const MAX_PAID_TOP_COUNT = 2147483647;

function normalizeModeSettings(settings = {}) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("运行模式配置必须是 JSON 对象。");
  }
  const runMode = settings.runMode ?? "normal";
  if (!RUN_MODES.includes(runMode)) throw new Error("无法识别已保存的运行模式，请重新选择并保存。");
  const platformEnabled = settings.platformEnabled !== false;
  const fallbackEnabled = settings.fallbackEnabled !== false;
  if (runMode === "normal" && !platformEnabled && !fallbackEnabled) {
    throw new Error("至少选择一个出书模式");
  }
  const feishuSourceUrl = typeof settings.feishuSourceUrl === "string" ? settings.feishuSourceUrl.trim() : "";
  if (runMode === "feishu" && !/^https:\/\/\S+$/i.test(feishuSourceUrl)) {
    throw new Error("飞书表格模式需要填写独立的 HTTPS 来源表链接。");
  }
  const paidTopCount = settings.paidTopCount ?? DEFAULT_PAID_TOP_COUNT;
  const validTopCount = Number.isInteger(paidTopCount) && paidTopCount > 0 && paidTopCount <= MAX_PAID_TOP_COUNT;
  if (runMode === "paid-ranking" && !validTopCount) throw new Error("排行榜数量必须是正的 32 位整数。");
  return { runMode, platformEnabled, fallbackEnabled, feishuSourceUrl, paidTopCount: validTopCount ? paidTopCount : DEFAULT_PAID_TOP_COUNT };
}

function readModeSettingsFromFile(file = MODE_FILE) {
  try {
    const text = fs.readFileSync(file, "utf8");
    return normalizeModeSettings(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch (error) {
    if (error.code === "ENOENT") return normalizeModeSettings();
    if (error instanceof SyntaxError) throw new Error("无法读取已保存的运行模式，请重新保存配置。", { cause: error });
    throw error;
  }
}

function writeModeSettingsToFile(file = MODE_FILE, settings) {
  const normalized = normalizeModeSettings(settings);
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(normalized, null, 2), "utf8");
  return normalized;
}

function modeText(settings) {
  const mode = normalizeModeSettings(settings);
  if (mode.runMode === "feishu") return "飞书表格出书";
  if (mode.runMode === "paid-ranking") return "付费排名出书";
  if (mode.platformEnabled && mode.fallbackEnabled) return "平台+兜底";
  if (mode.platformEnabled) return "仅平台";
  return "仅兜底";
}

module.exports = {
  MODE_FILE,
  modeText,
  normalizeModeSettings,
  readModeSettingsFromFile,
  writeModeSettingsToFile,
};
