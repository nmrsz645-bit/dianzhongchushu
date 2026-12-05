const { log } = require("./logger");
const { isBrowserSessionError } = require("./browser");
const { withBrowserTask } = require("./browser-task-queue");
const { modeText, readModeSettingsFromFile } = require("./mode-settings");
const { isFeishuTime, millisecondsUntilNextFeishuCheck, runDedicatedMode, stillUsesDedicatedMode } = require("./mode-runner");
const { retryDueFailures, scanOnce } = require("./scan-once");
const { SCAN_INTERVAL_MS } = require("./settings");
const { readFailedQueue } = require("./state");
const { acquireLock, releaseLock, watchdogLockFile } = require("./process-lock");
const { millisecondsUntilNextChinaMidnight, refreshDailyStatus, updateStatusFields } = require("./status-utils");
const { runFallbackOnce } = require("../../兜底/run-once");

const FALLBACK_INTERVAL_MS = 60 * 60 * 1000;
const RETRY_POLL_INTERVAL_MS = 5 * 60 * 1000;

let running = false;
let lastFallbackAt = 0;
let feishuWakePending = false;

function isNormalMode(settings) {
  return !settings.runMode || settings.runMode === "normal";
}

function continueNormalMode() {
  return isNormalMode(readModeSettingsFromFile());
}

async function runNormalCycle(mode) {
  updateStatusFields({ runtimeHealth: "运行中", lastGlobalError: "" });
  log(`当前运行模式：${modeText(mode)}`);
  const now = Date.now();
  if (mode.platformEnabled) {
    await scanOnce({ shouldContinue: continueNormalMode });
  } else {
    log("平台扫描已关闭，本轮跳过平台出书");
  }
  const latest = readModeSettingsFromFile();
  if (!isNormalMode(latest)) {
    updateStatusFields({ runtimeHealth: "等待下一轮", lastGlobalError: "" });
    return;
  }
  if (latest.fallbackEnabled && now - lastFallbackAt >= FALLBACK_INTERVAL_MS) {
    lastFallbackAt = now;
    log("开始执行1小时兜底检查");
    await runFallbackOnce();
  } else if (!latest.fallbackEnabled) {
    log("兜底链接已关闭，本轮跳过兜底出书");
  }
  updateStatusFields({ runtimeHealth: "正常", lastGlobalError: "" });
}

function drainFeishuWake() {
  if (!feishuWakePending || running) return;
  feishuWakePending = false;
  try {
    if (readModeSettingsFromFile().runMode === "feishu") run();
  } catch (error) {
    log("检查飞书定时任务配置失败：" + error.message);
  }
}

async function run() {
  if (running) {
    log("上一轮还在运行，本轮跳过");
    return;
  }
  running = true;
  let activeMode;
  try {
    await withBrowserTask("auto-scan", () => {
      const mode = readModeSettingsFromFile();
      activeMode = mode.runMode || "normal";
      if (activeMode === "feishu" && isFeishuTime()) feishuWakePending = false;
      return activeMode === "normal" ? runNormalCycle(mode)
        : runDedicatedMode(mode, { stillSelected: () => stillUsesDedicatedMode(mode) });
    });
  } catch (error) {
    const reason = String(error?.message || error || "");
    if (activeMode === "normal") {
      updateStatusFields({
        runtimeHealth: isBrowserSessionError(error) ? "浏览器不可用" : "本轮异常",
        lastGlobalError: reason.slice(0, 1000),
      });
    }
    log(`本轮失败：${error.stack || reason}`);
  } finally {
    running = false;
    drainFeishuWake();
  }
}

async function runRetryQueue() {
  if (running || typeof retryDueFailures !== "function") return;
  running = true;
  try {
    await withBrowserTask("auto-retry", () => {
      const mode = readModeSettingsFromFile();
      if (isNormalMode(mode)) return retryDueFailures(null, readFailedQueue(), new Date(), continueNormalMode);
      return runDedicatedMode(mode, { retryOnly: true, stillSelected: () => stillUsesDedicatedMode(mode) });
    });
  } catch (error) {
    const reason = String(error?.message || error || "");
    log(`失败队列后台重试异常：${error.stack || reason}`);
  } finally {
    running = false;
    drainFeishuWake();
  }
}

function startWatch() {
  const lock = acquireLock(watchdogLockFile, { kind: "watchdog" });
  if (!lock.acquired) {
    log(`已有7x24守护进程运行中，本次启动退出。PID：${lock.activePid || "unknown"}`);
    return 77;
  }

  const cleanup = () => releaseLock(lock);
  process.once("exit", cleanup);
  process.once("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.once("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });

  const scheduleMidnightRefresh = () => {
    setTimeout(() => {
      refreshSavedModeDay();
      scheduleMidnightRefresh();
    }, millisecondsUntilNextChinaMidnight());
  };

  const scheduleFeishuWake = () => {
    setTimeout(() => {
      try {
        if (readModeSettingsFromFile().runMode === "feishu") {
          feishuWakePending = true;
          drainFeishuWake();
        }
      } catch (error) {
        log("检查飞书定时任务配置失败：" + error.message);
      }
      scheduleFeishuWake();
    }, millisecondsUntilNextFeishuCheck());
  };

  function refreshSavedModeDay() {
    try {
      const { runMode } = readModeSettingsFromFile();
      if (!runMode || runMode === "normal") refreshDailyStatus();
    } catch (error) {
      log("刷新运行模式失败：" + error.message);
    }
  }

  refreshSavedModeDay();
  scheduleMidnightRefresh();
  scheduleFeishuWake();

  log("每40分钟监控启动");
  run();
  setInterval(run, SCAN_INTERVAL_MS);
  setInterval(runRetryQueue, RETRY_POLL_INTERVAL_MS);
  return 0;
}

if (require.main === module) {
  const code = startWatch();
  if (code) process.exitCode = code;
}

module.exports = { run, runRetryQueue, startWatch };
