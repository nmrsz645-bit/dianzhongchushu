const assert = require("assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC_DIR = path.join(__dirname, "..", "src");

function mockModule(name, exports) {
  const resolved = require.resolve(path.join(SRC_DIR, name));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

function clearWatchModules() {
  for (const name of ["watch-40min.js", "logger.js", "mode-settings.js", "scan-once.js", "settings.js", "process-lock.js", "browser-task-queue.js", "status-utils.js", "mode-runner.js"]) {
    delete require.cache[require.resolve(path.join(SRC_DIR, name))];
  }
  const fallback = require.resolve(path.join(__dirname, "..", "..", "兜底", "run-once.js"));
  delete require.cache[fallback];
}

function mockBrowserQueue(events) {
  mockModule("browser-task-queue.js", {
    withBrowserTask: async (kind, run) => {
      events.push("queued:" + kind);
      return run();
    },
  });
  mockModule("status-utils.js", { updateStatusFields: () => {} });
}

async function testBusyWatchdogLockExitsWithoutScanning() {
  clearWatchModules();
  const events = [];
  const intervals = [];
  const originalSetInterval = global.setInterval;
  mockBrowserQueue(events);
  global.setInterval = (fn, ms) => {
    intervals.push({ fn, ms });
    return 1;
  };

  mockModule("logger.js", { log: (message) => events.push(message) });
  mockModule("mode-settings.js", { modeText: () => "平台+兜底", readModeSettingsFromFile: () => ({ platformEnabled: true, fallbackEnabled: true }) });
  mockModule("scan-once.js", { scanOnce: async () => events.push("scan") });
  mockModule("settings.js", { SCAN_INTERVAL_MS: 1000 });
  mockModule("process-lock.js", {
    acquireLock: () => ({ acquired: false, activePid: 4567 }),
    releaseLock: () => {},
    watchdogLockFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dz-watch-")), "watchdog.lock"),
  });
  const fallbackPath = require.resolve(path.join(__dirname, "..", "..", "兜底", "run-once.js"));
  require.cache[fallbackPath] = { id: fallbackPath, filename: fallbackPath, loaded: true, exports: { runFallbackOnce: async () => {} } };

  try {
    const watcher = require("../src/watch-40min");
    const code = watcher.startWatch();
    assert.strictEqual(code, 77);
    assert(events.some((message) => message.includes("已有7x24守护进程运行中")));
    assert(!events.includes("scan"));
    assert(!events.includes("queued:auto-scan"));
    assert.strictEqual(intervals.length, 0);
  } finally {
    global.setInterval = originalSetInterval;
    clearWatchModules();
  }
}

async function testRunHonorsOnlyFallbackMode() {
  clearWatchModules();
  const events = [];
  mockBrowserQueue(events);
  mockModule("logger.js", { log: (message) => events.push(message) });
  mockModule("mode-settings.js", { modeText: () => "仅兜底", readModeSettingsFromFile: () => ({ platformEnabled: false, fallbackEnabled: true }) });
  mockModule("scan-once.js", { scanOnce: async () => events.push("scan") });
  mockModule("settings.js", { SCAN_INTERVAL_MS: 1000 });
  mockModule("process-lock.js", {
    acquireLock: () => ({ acquired: true, file: "x", pid: process.pid }),
    releaseLock: () => {},
    watchdogLockFile: "x",
  });
  const fallbackPath = require.resolve(path.join(__dirname, "..", "..", "兜底", "run-once.js"));
  require.cache[fallbackPath] = { id: fallbackPath, filename: fallbackPath, loaded: true, exports: { runFallbackOnce: async () => events.push("fallback") } };

  try {
    const watcher = require("../src/watch-40min");
    await watcher.run();
    assert(!events.includes("scan"));
    assert(events.includes("fallback"));
  } finally {
    clearWatchModules();
  }
}

async function testPlatformScanRunsBeforeFallback() {
  clearWatchModules();
  const events = [];
  mockBrowserQueue(events);
  mockModule("logger.js", { log: (message) => events.push(message) });
  mockModule("mode-settings.js", { modeText: () => "平台+兜底", readModeSettingsFromFile: () => ({ platformEnabled: true, fallbackEnabled: true }) });
  mockModule("scan-once.js", { scanOnce: async () => events.push("scan") });
  mockModule("settings.js", { SCAN_INTERVAL_MS: 1000 });
  mockModule("process-lock.js", { acquireLock: () => ({ acquired: true }), releaseLock: () => {}, watchdogLockFile: "x" });
  const fallbackPath = require.resolve(path.join(__dirname, "..", "..", "兜底", "run-once.js"));
  require.cache[fallbackPath] = { id: fallbackPath, filename: fallbackPath, loaded: true, exports: { runFallbackOnce: async () => events.push("fallback") } };

  try {
    const watcher = require("../src/watch-40min");
    await watcher.run();
    assert.deepStrictEqual(events.filter((event) => ["queued:auto-scan", "scan", "fallback"].includes(event)),
      ["queued:auto-scan", "scan", "fallback"]);
  } finally {
    clearWatchModules();
  }
}

async function testFeishuWakeIsKeptWhilePriorRoundFinishes() {
  clearWatchModules();
  const events = [];
  const timeoutCallbacks = [];
  const originalSetTimeout = global.setTimeout;
  const originalSetInterval = global.setInterval;
  const listenerNames = ["exit", "SIGINT", "SIGTERM"];
  const oldListeners = Object.fromEntries(listenerNames.map((name) => [name, process.rawListeners(name)]));
  let mode = { runMode: "normal", platformEnabled: true, fallbackEnabled: true };
  let releaseScan;
  const holdScan = new Promise((resolve) => { releaseScan = resolve; });
  global.setTimeout = (fn, milliseconds) => { timeoutCallbacks.push({ fn, milliseconds }); return 1; };
  global.setInterval = () => 1;
  mockBrowserQueue(events);
  mockModule("status-utils.js", { updateStatusFields: () => {}, refreshDailyStatus: () => {}, millisecondsUntilNextChinaMidnight: () => 10000 });
  mockModule("logger.js", { log: () => {} });
  mockModule("mode-settings.js", { modeText: () => "test mode", readModeSettingsFromFile: () => mode });
  mockModule("scan-once.js", {
    scanOnce: async ({ shouldContinue }) => {
      events.push("old-book");
      await holdScan;
      if (shouldContinue()) events.push("another-old-book");
    },
  });
  mockModule("mode-runner.js", {
    isFeishuTime: () => true,
    millisecondsUntilNextFeishuCheck: () => 20000,
    stillUsesDedicatedMode: () => true,
    runDedicatedMode: async () => { events.push("feishu"); throw new Error("dedicated fixture failure"); },
  });
  mockModule("settings.js", { SCAN_INTERVAL_MS: 1000 });
  mockModule("process-lock.js", { acquireLock: () => ({ acquired: true }), releaseLock: () => {}, watchdogLockFile: "x" });
  const fallbackPath = require.resolve(path.join(__dirname, "..", "..", "兜底", "run-once.js"));
  require.cache[fallbackPath] = { id: fallbackPath, filename: fallbackPath, loaded: true, exports: { runFallbackOnce: async () => events.push("fallback") } };

  try {
    const watcher = require("../src/watch-40min");
    assert.equal(watcher.startWatch(), 0);
    assert(events.includes("old-book"));
    mode = { runMode: "feishu", feishuSourceUrl: "https://test.feishu.cn/sheets/source" };
    timeoutCallbacks.find(({ milliseconds }) => milliseconds === 20000).fn();
    assert(!events.includes("feishu"));
    releaseScan();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(events.filter((event) => event === "feishu").length, 1);
    assert(!events.includes("another-old-book"));
    assert(!events.includes("fallback"));
  } finally {
    releaseScan();
    global.setTimeout = originalSetTimeout;
    global.setInterval = originalSetInterval;
    for (const name of listenerNames) {
      for (const listener of process.rawListeners(name)) {
        if (!oldListeners[name].includes(listener)) process.removeListener(name, listener);
      }
    }
    clearWatchModules();
  }
}

(async () => {
  await testBusyWatchdogLockExitsWithoutScanning();
  await testRunHonorsOnlyFallbackMode();
  await testPlatformScanRunsBeforeFallback();
  await testFeishuWakeIsKeptWhilePriorRoundFinishes();
  console.log("watch-lock tests passed");
})();
