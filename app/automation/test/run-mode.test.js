const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  modeText,
  normalizeModeSettings,
  readModeSettingsFromFile,
  writeModeSettingsToFile,
} = require("../src/run-mode");

function testNormalizeDefaultsToBothEnabled() {
  assert.deepStrictEqual(normalizeModeSettings({}), {
    runMode: "normal",
    platformEnabled: true,
    fallbackEnabled: true,
    feishuSourceUrl: "",
    feishuDateColumn: "B",
    feishuBookIdColumn: "F",
    paidTopCount: 20,
  });
}

function testNormalizeRequiresAtLeastOneEnabled() {
  assert.throws(
    () => normalizeModeSettings({ platformEnabled: false, fallbackEnabled: false }),
    /至少选择一个/
  );
}

function testModeText() {
  assert.strictEqual(modeText({ platformEnabled: true, fallbackEnabled: true }), "平台+兜底");
  assert.strictEqual(modeText({ platformEnabled: true, fallbackEnabled: false }), "仅平台");
  assert.strictEqual(modeText({ platformEnabled: false, fallbackEnabled: true }), "仅兜底");
  assert.strictEqual(modeText({ runMode: "feishu", feishuSourceUrl: "https://test.feishu.cn/sheets/test" }), "飞书表格出书");
  assert.strictEqual(modeText({ runMode: "paid-ranking" }), "付费排名出书");
}

function testDedicatedModesDoNotDependOnOrdinarySwitches() {
  assert.strictEqual(normalizeModeSettings({ runMode: "feishu", feishuSourceUrl: "https://test.feishu.cn/sheets/test", platformEnabled: false, fallbackEnabled: false }).runMode, "feishu");
  assert.strictEqual(normalizeModeSettings({ runMode: "paid-ranking", paidTopCount: 2147483647, platformEnabled: false, fallbackEnabled: false }).paidTopCount, 2147483647);
  assert.strictEqual(normalizeModeSettings({ runMode: "paid-ranking" }).paidTopCount, 20);
  for (const invalid of [0, -1, 0.5, 2147483648, "20"]) {
    assert.throws(() => normalizeModeSettings({ runMode: "paid-ranking", paidTopCount: invalid }), /正的 32 位整数/);
  }
  assert.throws(() => normalizeModeSettings({ runMode: "unknown" }), /无法识别/);
  assert.throws(() => normalizeModeSettings({ runMode: "feishu" }), /来源表链接/);
}

function testFeishuColumns() {
  const feishu = { runMode: "feishu", feishuSourceUrl: "https://test.feishu.cn/sheets/test" };
  const columns = (settings) => {
    const { feishuDateColumn, feishuBookIdColumn } = normalizeModeSettings(settings);
    return [feishuDateColumn, feishuBookIdColumn];
  };
  assert.deepStrictEqual(columns(feishu), ["B", "F"]);
  assert.deepStrictEqual(columns({ ...feishu, feishuDateColumn: null, feishuBookIdColumn: null }), ["B", "F"]);
  assert.deepStrictEqual(columns({ ...feishu, feishuDateColumn: " a ", feishuBookIdColumn: " e " }), ["A", "E"]);
  assert.deepStrictEqual(columns({ ...feishu, feishuDateColumn: "zza", feishuBookIdColumn: "AA" }), ["ZZA", "AA"]);
  assert.throws(() => columns({ ...feishu, feishuDateColumn: " e ", feishuBookIdColumn: "E" }), /不能相同/);
  for (const invalid of ["", "A1", "AAAA", "１", "Ａ", 1]) {
    assert.throws(() => columns({ ...feishu, feishuDateColumn: invalid }), /英文字母/);
    assert.throws(() => columns({ ...feishu, feishuBookIdColumn: invalid }), /英文字母/);
  }
  for (const runMode of ["normal", "paid-ranking"]) {
    assert.deepStrictEqual(columns({ runMode, feishuDateColumn: "A1", feishuBookIdColumn: " e " }), ["B", "E"]);
  }
}

function testReadWriteModeSettings() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dz-mode-"));
  const file = path.join(dir, "mode.json");
  try {
    assert.deepStrictEqual(readModeSettingsFromFile(file), normalizeModeSettings({ platformEnabled: true, fallbackEnabled: true }));
    writeModeSettingsToFile(file, { platformEnabled: false, fallbackEnabled: true });
    assert.deepStrictEqual(readModeSettingsFromFile(file), normalizeModeSettings({ platformEnabled: false, fallbackEnabled: true }));

    const legacyDesktopMode = { platformEnabled: true, fallbackEnabled: false };
    fs.writeFileSync(file, `\uFEFF${JSON.stringify(legacyDesktopMode)}`, "utf8");
    assert.deepStrictEqual(readModeSettingsFromFile(file), normalizeModeSettings(legacyDesktopMode));
    const legacyFeishuMode = { runMode: "feishu", feishuSourceUrl: "https://test.feishu.cn/sheets/test" };
    fs.writeFileSync(file, JSON.stringify(legacyFeishuMode), "utf8");
    let settings = readModeSettingsFromFile(file);
    assert.deepStrictEqual([settings.feishuDateColumn, settings.feishuBookIdColumn], ["B", "F"]);
    writeModeSettingsToFile(file, { ...legacyFeishuMode, feishuDateColumn: " a ", feishuBookIdColumn: " e " });
    settings = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepStrictEqual([settings.feishuDateColumn, settings.feishuBookIdColumn], ["A", "E"]);
    fs.writeFileSync(file, "{\"runMode\":", "utf8");
    assert.throws(() => readModeSettingsFromFile(file), /无法读取已保存/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

testNormalizeDefaultsToBothEnabled();
testNormalizeRequiresAtLeastOneEnabled();
testModeText();
testDedicatedModesDoNotDependOnOrdinarySwitches();
testFeishuColumns();
testReadWriteModeSettings();
console.log("run-mode tests passed");
