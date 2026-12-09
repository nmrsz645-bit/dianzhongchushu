const fs = require("fs");
const path = require("path");
const { openContext, isBrowserSessionError } = require("./browser");
const { log } = require("./logger");
const { modeText, normalizeFeishuColumns, readModeSettingsFromFile } = require("./run-mode");
const { listPendingFeishu } = require("./pending-feishu");
const { dataDir, ensureDir } = require("./paths");
const { isPendingOutputError, processBook } = require("./run-book");
const { MAX_FAILED_RETRIES_PER_SCAN, SCAN_INTERVAL_MS } = require("./settings");
const { buildFailedQueueState } = require("./state");
const { formatChinaTime } = require("./status-utils");

const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;
const RECOVERY_RETRY_MS = 5 * 60 * 1000;
const TERMINAL = new Set(["completed", "skipped", "failed"]);

function chinaDate(now) {
  return new Date(now.getTime() + CHINA_OFFSET_MS).toISOString().slice(0, 10);
}

function isFeishuTime(now = new Date()) {
  return now.getTime() >= Date.parse(chinaDate(now) + "T10:30:00+08:00");
}

function millisecondsUntilNextFeishuCheck(now = new Date()) {
  const today = Date.parse(chinaDate(now) + "T10:30:00+08:00");
  const next = today > now.getTime() ? today : today + 24 * 60 * 60 * 1000;
  return next - now.getTime();
}

function dedicatedModeDirectory(runMode, root = dataDir) {
  if (runMode !== "feishu" && runMode !== "paid-ranking") throw new Error("不是独立出书模式：" + runMode);
  return path.join(root, "modes", runMode);
}

function stillUsesDedicatedMode(settings, modeFile) {
  const current = readModeSettingsFromFile(modeFile);
  if (current.runMode !== settings.runMode) return false;
  if (current.runMode !== "feishu") return current.paidTopCount === settings.paidTopCount;
  const columns = normalizeFeishuColumns(settings.feishuDateColumn, settings.feishuBookIdColumn);
  return current.feishuSourceUrl === settings.feishuSourceUrl
    && current.feishuDateColumn === columns.dateColumn
    && current.feishuBookIdColumn === columns.bookIdColumn;
}

function writeAtomic(file, text) {
  ensureDir(path.dirname(file));
  const temporary = file + "." + process.pid + ".tmp";
  fs.writeFileSync(temporary, text, "utf8");
  fs.renameSync(temporary, file);
}

function emptyProgress() {
  return { books: {}, lastScanAt: "", eligibleIds: [], eligibleDate: "" };
}

function readProgress(directory) {
  const file = path.join(directory, "progress.json");
  try {
    const progress = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!progress?.books || typeof progress.books !== "object" || Array.isArray(progress.books)) {
      throw new Error("无法识别该模式的进度文件。");
    }
    return { ...emptyProgress(), ...progress, eligibleIds: Array.isArray(progress.eligibleIds) ? progress.eligibleIds : [] };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return emptyProgress();
  }
}

function saveProgress(directory, progress) {
  writeAtomic(path.join(directory, "progress.json"), JSON.stringify(progress, null, 2));
}

function sanitizeTsv(value) {
  return String(value || "").replace(/[\t\r\n]+/g, " ");
}

function statusSnapshot(settings, progress, pendingOutput, now, fields = {}) {
  const today = chinaDate(now);
  const records = Object.values(progress.books);
  const eligible = (progress.eligibleDate === today ? progress.eligibleIds : []).map((id) => progress.books[id]).filter(Boolean);
  const eligibleIds = new Set(eligible.map((entry) => entry.id));
  const recoveryIds = new Set(pendingOutput.map((item) => String(item.bookId)).filter((id) => eligibleIds.has(id)));
  const pending = new Set(eligible.filter((entry) => entry.status === "pending").map((entry) => entry.id));
  for (const id of recoveryIds) pending.add(id);
  return {
    runMode: settings.runMode,
    statsDate: today,
    todayBooks: records.filter((entry) => entry.lastSeenDate === today).length,
    todayOutputCount: records.filter((entry) => entry.status === "completed" && entry.completedDate === today).length,
    pendingCount: pending.size,
    retryQueueCount: eligible.filter((entry) => entry.status === "retry" && !recoveryIds.has(entry.id)).length,
    terminalFailureCount: eligible.filter((entry) => entry.status === "failed").length,
    pendingFeishuCount: recoveryIds.size,
    lastScanAt: progress.lastScanAt || "",
    nextScanAt: settings.runMode === "feishu" && !isFeishuTime(now)
      ? formatChinaTime(new Date(now.getTime() + millisecondsUntilNextFeishuCheck(now)))
      : progress.nextScanAt || "",
    runtimeHealth: "正常",
    lastGlobalError: "",
    ...fields,
  };
}

function writeStatus(directory, settings, progress, pendingOutput, now, fields) {
  const snapshot = statusSnapshot(settings, progress, pendingOutput, now, fields);
  writeAtomic(path.join(directory, "status_snapshot.json"), JSON.stringify(snapshot, null, 2));
  const failed = progress.eligibleDate === snapshot.statsDate
    ? progress.eligibleIds.map((id) => progress.books[id]).filter((entry) => entry?.status === "failed")
    : [];
  const terminal = ["发现时间\t彻底失败时间\t书籍名称\t书籍ID\t失败原因\t尝试次数\t来源",
    ...failed.map((entry) => [entry.discoveredAt, entry.failedAt, entry.bookName, entry.id, entry.reason, entry.failCount, modeText(settings)]
      .map(sanitizeTsv).join("\t"))];
  writeAtomic(path.join(directory, "terminal_failure_details.tsv"), terminal.join("\r\n") + "\r\n");
  writeAtomic(path.join(directory, "status_panel.txt"), [
    modeText(settings),
    "上次检查时间：" + (snapshot.lastScanAt || "-"),
    "下次检查时间：" + (snapshot.nextScanAt || "-"),
    "今日发现：" + snapshot.todayBooks,
    "今日完成：" + snapshot.todayOutputCount,
    "待处理：" + snapshot.pendingCount,
    "失败重试中：" + snapshot.retryQueueCount,
    "推广后待恢复：" + snapshot.pendingFeishuCount,
    "彻底失败：" + snapshot.terminalFailureCount,
    "运行健康状态：" + snapshot.runtimeHealth,
    "最近全局错误：" + (snapshot.lastGlobalError || "-"),
  ].join("\r\n"));
  return snapshot;
}

function chooseEligible(settings, progress, rows, startedAt) {
  if (!Array.isArray(rows)) throw new Error("运行模式没有返回有效的书籍清单。");
  const today = chinaDate(startedAt);
  const unique = new Set();
  for (const row of rows) {
    const id = String(row.id || "").trim();
    if (!/^\d+$/.test(id) || unique.has(id)) continue;
    if (settings.runMode === "feishu" && !String(row.listedAt || "").startsWith(today)) continue;
    if (settings.runMode === "paid-ranking" && (!Number.isInteger(row.rank) || row.rank < 1 || row.rank > settings.paidTopCount)) continue;
    unique.add(id);
    const previous = progress.books[id];
    progress.books[id] = {
      ...(previous || { id, status: "pending", discoveredAt: startedAt.toISOString() }),
      lastSeenDate: today,
      listedAt: row.listedAt || today,
      ...(row.rank ? { rank: row.rank } : {}),
    };
  }
  progress.eligibleDate = today;
  progress.eligibleIds = [...unique];
  progress.lastScanAt = formatChinaTime(startedAt);
  return [...unique].map((id) => progress.books[id]);
}

function isDue(entry, now) {
  return entry?.status === "retry" && Date.parse(entry.nextRetryAt) <= now.getTime();
}

function recordFailure(entry, error, now, source) {
  const { id, bookName, listedAt, discoveredAt } = entry;
  const previous = { queue: entry.failCount ? { [id]: entry } : {}, terminalFailures: [] };
  const failed = buildFailedQueueState(previous, id, error?.message || error, now, { bookName, listedAt, discoveredAt, source });
  const terminal = failed.terminalFailures[0];
  return { ...entry, ...(terminal || failed.queue[id]), status: terminal ? "failed" : "retry" };
}

async function runDedicatedMode(settings, {
  root = dataDir,
  now = () => new Date(),
  retryOnly = false,
  stillSelected = () => true,
  open = openContext,
  executeBook = processBook,
  pendingOutputs = listPendingFeishu,
  readSource = (url, options) => require("./feishu-source").readFeishuSourceBooks(url, options),
  readRanking = (page, origin, count) => require("./paid-ranking").readPaidRankingBooks(page, origin, count),
} = {}) {
  const directory = dedicatedModeDirectory(settings.runMode, root);
  let progress = emptyProgress();
  const startedAt = now();
  const startedDate = chinaDate(startedAt);
  const dayDirectory = path.join(directory, "days", startedDate);
  const beforeFeishuTime = () => settings.runMode === "feishu" && !isFeishuTime(now());
  const eligibleNow = () => stillSelected() && chinaDate(now()) === startedDate && !beforeFeishuTime();
  const snapshot = (health, error = "") => writeStatus(directory, settings, progress, pendingOutputs(dayDirectory), now(),
    { runtimeHealth: health, lastGlobalError: error });
  let browser;
  const handleBook = async (entry, onlyRecovery = false) => {
    try {
      if (!onlyRecovery && !browser) browser = await open();
      const result = await executeBook(entry.id, browser || null, { stateDirectory: dayDirectory, force: false, recoverOnly: onlyRecovery });
      if (result?.lockedSkipped || result?.pendingMissing) return;
      if (!result?.duplicateSkipped && !result?.outputCompleted) throw new Error("没有收到出书完成结果。");
      progress.books[entry.id] = {
        ...entry,
        status: result.duplicateSkipped ? "skipped" : "completed",
        reason: result.duplicateSkipped ? "目标飞书已存在这本书" : "",
        bookName: result.bookName || entry.bookName,
        completedAt: now().toISOString(),
        completedDate: chinaDate(now()),
      };
    } catch (error) {
      if (isBrowserSessionError(error)) throw error;
      const reason = String(error?.message || error || "").slice(0, 1000);
      if (onlyRecovery || isPendingOutputError(error)) {
        progress.books[entry.id] = { ...entry, status: "recovering", reason, recoveryDate: startedDate,
          nextRecoveryAt: new Date(now().getTime() + RECOVERY_RETRY_MS).toISOString() };
      } else {
        progress.books[entry.id] = recordFailure(entry, reason, now(), settings.runMode);
      }
      log("独立模式书籍 " + entry.id + "：" + reason);
    } finally {
      saveProgress(directory, progress);
      snapshot("运行中");
    }
  };

  try {
    progress = readProgress(directory);
    if (beforeFeishuTime()) {
      if (!retryOnly) log("飞书表格模式将在北京时间 10:30 后开始。");
      return snapshot("等待今日 10:30");
    }
    if (!eligibleNow()) return snapshot("等待下一轮");
    const recoveries = pendingOutputs(dayDirectory).filter((task) => {
      const existing = progress.books[String(task.bookId)];
      return /^\d+$/.test(String(task.bookId)) && !TERMINAL.has(existing?.status)
        && (!existing?.nextRecoveryAt || Date.parse(existing.nextRecoveryAt) <= now().getTime());
    });
    const haveDue = progress.eligibleDate === startedDate
      && progress.eligibleIds.some((id) => isDue(progress.books[id], now()));
    const knownEligible = new Set(progress.eligibleDate === startedDate ? progress.eligibleIds : []);
    if (retryOnly && !haveDue && !recoveries.some((task) => knownEligible.has(String(task.bookId)))) return null;

    snapshot("运行中");
    let rows;
    if (settings.runMode === "feishu") {
      const columns = normalizeFeishuColumns(settings.feishuDateColumn, settings.feishuBookIdColumn);
      rows = await readSource(settings.feishuSourceUrl, { today: startedDate, ...columns });
    } else {
      browser = await open();
      rows = await readRanking(browser.page, browser.origin, settings.paidTopCount);
    }
    if (!eligibleNow()) return snapshot("等待下一轮");
    const entries = chooseEligible(settings, progress, rows, startedAt);
    if (!retryOnly) progress.nextScanAt = formatChinaTime(new Date(startedAt.getTime() + SCAN_INTERVAL_MS));
    saveProgress(directory, progress);
    const recoveryEligible = new Set(recoveries.map((task) => String(task.bookId)));
    const recoveringIds = new Set(pendingOutputs(dayDirectory).map((task) => String(task.bookId)));
    let retries = 0;
    for (const entry of entries) {
      if (!eligibleNow()) return snapshot("等待下一轮");
      if (TERMINAL.has(entry.status)) continue;
      if (recoveringIds.has(entry.id)) {
        if (recoveryEligible.has(entry.id) && retries < MAX_FAILED_RETRIES_PER_SCAN) {
          retries += 1;
          await handleBook(entry, true);
        }
        continue;
      }
      if (entry.status === "recovering" && entry.recoveryDate && entry.recoveryDate !== startedDate) continue;
      if (entry.status === "retry") {
        if (!isDue(entry, now()) || retries >= MAX_FAILED_RETRIES_PER_SCAN) continue;
        retries += 1;
      } else if (retryOnly) continue;
      await handleBook(entry);
    }
    return snapshot("正常");
  } catch (error) {
    snapshot(isBrowserSessionError(error) ? "浏览器不可用" : "本轮异常", String(error?.message || error || "").slice(0, 1000));
    throw error;
  } finally {
    if (browser) await browser.context.close().catch(() => {});
  }
}

module.exports = { dedicatedModeDirectory, isFeishuTime, millisecondsUntilNextFeishuCheck, runDedicatedMode, stillUsesDedicatedMode };
