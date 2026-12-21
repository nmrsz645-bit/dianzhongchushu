const fs = require("node:fs");
const path = require("node:path");
const { rootDir } = require("./paths");
const { log, logFileNameForDate } = require("./logger");

const HOUR = 60 * 60 * 1000;
const RETENTION = 72 * HOUR;
const DAILY_LOG = /^(?:run|watchdog)-(\d{4}-\d{2}-\d{2})\.log$/;
const ERROR_REPORT = /^\d+-(\d{13})\.txt$/;
const DATA_TEMP = /^(?:tag_cache|browser-task-queue)\.json\.([1-9]\d{0,9})\.tmp$/;
const MODE_TEMP = /^(?:status_snapshot\.json|status_panel\.txt|terminal_failure_details\.tsv)\.([1-9]\d{0,9})\.tmp$/;
const DAY_TEMP = /^tag_cache\.json\.([1-9]\d{0,9})\.tmp$/;

function isDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function ownerExited(pid) {
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

// Windows may expose a short name or a redirected parent for the installation.
// Normalize the app root only. Its data subdirectories must still be real directories.
function appDirectory() {
  const stat = fs.lstatSync(rootDir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
  return fs.realpathSync.native(rootDir);
}

// Only visit the app's known output locations, one directory at a time.
// Never follow a junction, remove a directory, or treat every .tmp as disposable.
function cleanExpired(now = Date.now()) {
  if (!Number.isFinite(now)) throw new TypeError("Invalid cleanup time");
  const cutoff = now - RETENTION;
  const result = { removed: 0, errors: 0 };

  function attempt(action, fallback) {
    try { return action(); }
    catch (error) {
      // Another worker may have just removed the same file.
      if (error.code !== "ENOENT") result.errors++;
      return fallback;
    }
  }

  function directory(parent, name) {
    if (!parent) return null;
    const dir = path.join(parent, name);
    return attempt(() => {
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      return stat?.isDirectory() && !stat.isSymbolicLink() ? dir : null;
    }, null);
  }

  function names(dir) {
    return dir ? attempt(() => fs.readdirSync(dir), []) : [];
  }

  function removeExpired(dir, name, pid) {
    if (!dir) return;
    const file = path.join(dir, name);
    attempt(() => {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.nlink !== 1 || !(stat.mtimeMs < cutoff)) return;
      if (pid && !ownerExited(pid)) return;
      if (path.relative(file, fs.realpathSync.native(file)) !== "") return;
      // A task may have just replaced its cache by atomic rename.
      const current = fs.lstatSync(file);
      if (!current.isFile() || current.nlink !== 1 || current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs) return;
      fs.unlinkSync(file);
      result.removed++;
    });
  }

  function cleanReports(dir) {
    for (const name of names(dir)) {
      const match = ERROR_REPORT.exec(name);
      if (match && Number(match[1]) < cutoff) removeExpired(dir, name);
    }
  }

  function cleanTemps(dir, pattern) {
    for (const name of names(dir)) {
      const match = pattern.exec(name);
      if (match) removeExpired(dir, name, match[1]);
    }
  }

  const root = attempt(appDirectory, null);
  const automation = directory(root, "automation");
  const logs = directory(automation, "logs");
  for (const name of names(logs)) {
    const match = DAILY_LOG.exec(name);
    if (match && isDay(match[1])) removeExpired(logs, name);
  }
  removeExpired(directory(root, "兜底"), "兜底日志.txt");
  cleanReports(directory(automation, "failed"));
  const data = directory(automation, "data");
  removeExpired(data, "tag_cache.json");
  cleanTemps(data, DATA_TEMP);
  const modes = directory(data, "modes");
  for (const mode of ["feishu", "paid-ranking"]) {
    const modeDir = directory(modes, mode);
    cleanTemps(modeDir, MODE_TEMP);
    const days = directory(modeDir, "days");
    for (const date of names(days)) {
      if (!isDay(date)) continue;
      const day = directory(days, date);
      removeExpired(day, "tag_cache.json");
      cleanTemps(day, DAY_TEMP);
      cleanReports(directory(day, "failed_logs"));
    }
  }
  return result;
}

function runCleanup() {
  try {
    const { removed, errors } = cleanExpired();
    if (!removed && !errors) return;
    const root = appDirectory();
    if (!root) return;
    const logs = path.join(root, "automation", "logs");
    if (!fs.lstatSync(logs, { throwIfNoEntry: false })?.isDirectory()) return;
    const file = path.join(logs, logFileNameForDate());
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) return;
    if (path.relative(logs, fs.realpathSync.native(logs)) === "") {
      log("自动清理：已清理超过 72 小时的文件 " + removed + " 个，访问失败 " + errors + " 项。");
    }
  } catch (error) {
    // Maintenance must never prevent a scan, a retry or a login.
    console.warn("自动清理暂时跳过", error.code || "unknown");
  }
}

let timer;
function startAutomaticCleanup() {
  if (timer) return;
  runCleanup();
  timer = setInterval(runCleanup, HOUR);
  timer.unref();
}

if (require.main === module) runCleanup();

module.exports = { cleanExpired, startAutomaticCleanup };
