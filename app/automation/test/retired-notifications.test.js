const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const automationDir = path.join(__dirname, "..");
const sourceDir = path.join(automationDir, "src");
const fallbackDir = path.join(automationDir, "..", "兜底");

function assertNoRetiredNotificationEntrypoints() {
  const retired = /(?:notification-utils|wechat-utils|wechat-send-setting|notifyOrQueueWechat|flushWechatNotifications|sendWechat(?:File|Text)|notification_queue\.json|qyapi\.weixin\.qq\.com)/i;
  for (const directory of [sourceDir, fallbackDir]) {
    for (const name of fs.readdirSync(directory)) {
      if (!name.endsWith(".js") || /^test-/.test(name)) continue;
      const file = path.join(directory, name);
      assert.doesNotMatch(fs.readFileSync(file, "utf8"), retired, file + " references retired WeCom code");
    }
  }
}

function mockModule(file, exports) {
  const resolved = require.resolve(file);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

async function testLegacyQueueAndConfigurationRemainUnchanged() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dz-retired-notifications-"));
  const dataDir = path.join(tempRoot, "data");
  fs.mkdirSync(dataDir);
  const queueFile = path.join(dataDir, "notification_queue.json");
  const legacyFiles = new Map([
    [queueFile, '{\r\n  "items": [{ "id": "old-alert", "content": "historical opaque alert", "attempts": 2 }]\r\n}\r\n'],
    [path.join(tempRoot, "企业微信.txt"), "historical setting kept verbatim\r\n"],
    [path.join(tempRoot, "企业微信发送开关.txt"), "on\r\n"],
  ]);
  for (const [file, text] of legacyFiles) fs.writeFileSync(file, text, "utf8");

  const logs = [];
  let openFailure;
  mockModule(path.join(sourceDir, "paths.js"), {
    dataDir,
    rootDir: tempRoot,
    ensureDir: (directory) => fs.mkdirSync(directory, { recursive: true }),
    writeTextFile: (file, data) => fs.writeFileSync(file, data, "utf8"),
    readTextFile: (file) => assert.fail("unexpected production configuration read: " + file),
  });
  mockModule(path.join(sourceDir, "logger.js"), { log: (message) => logs.push(message) });
  mockModule(path.join(sourceDir, "browser.js"), {
    isBrowserSessionError: (error) => error?.code === "BROWSER_SESSION_UNAVAILABLE",
    openContext: async () => {
      if (openFailure) throw openFailure;
      return { context: { close: async () => {} }, page: {}, origin: "https://preview.invalid" };
    },
  });
  mockModule(path.join(sourceDir, "browser-task-queue.js"), { withBrowserTask: async (_kind, work) => work() });
  mockModule(path.join(sourceDir, "mode-settings.js"), {
    readModeSettingsFromFile: () => ({ runMode: "normal", platformEnabled: true, fallbackEnabled: false }),
    modeText: () => "platform fixture",
  });
  mockModule(path.join(sourceDir, "platform-browser.js"), {
    openPromotionList: async () => {},
    readCurrentPromotionRows: async () => [],
    clickNextPromotionPage: async () => false,
  });
  mockModule(path.join(sourceDir, "run-book.js"), {
    processBook: async () => { throw new Error("terminal book fixture"); },
    isPendingOutputError: () => false,
    retryPendingOutputs: async () => [],
  });
  mockModule(path.join(fallbackDir, "run-once.js"), {
    runFallbackOnce: async () => assert.fail("fallback must not run when disabled"),
  });

  try {
    const { scanOnce, processWithFailureQueue } = require("../src/scan-once");
    const { readFailedQueue } = require("../src/state");
    const { run } = require("../src/watch-40min");

    assert.equal((await scanOnce()).scanned, 0);
    assert.equal(await processWithFailureQueue("123456", null, {
      queue: { "123456": { bookId: "123456", failCount: 23 } },
      terminalFailures: [],
    }), false);
    const failures = readFailedQueue().terminalFailures;
    assert.equal(failures.length, 1);
    assert.equal(failures[0].bookId, "123456");
    assert.equal(failures[0].reason, "terminal book fixture");

    openFailure = Object.assign(new Error("browser unavailable fixture"), { code: "BROWSER_SESSION_UNAVAILABLE" });
    await run();
    const status = JSON.parse(fs.readFileSync(path.join(dataDir, "status_snapshot.json"), "utf8"));
    assert.equal(status.runtimeHealth, "浏览器不可用");
    assert.equal(status.lastGlobalError, "browser unavailable fixture");
    assert(logs.some((text) => text.includes("browser unavailable fixture")));
    for (const [file, text] of legacyFiles) assert.deepStrictEqual(fs.readFileSync(file), Buffer.from(text));
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

(async () => {
  assertNoRetiredNotificationEntrypoints();
  await testLegacyQueueAndConfigurationRemainUnchanged();
  console.log("retired-notifications tests passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
