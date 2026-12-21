const fs = require("fs");
const path = require("path");
const { AsyncLocalStorage } = require("async_hooks");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { setTimeout: delay } = require("timers/promises");
const { chromeProfileDir, dataDir, ensureDir } = require("./paths");
const { startAutomaticCleanup } = require("./cleanup");

const currentTask = new AsyncLocalStorage();
const runFile = promisify(execFile);
const POLL_INTERVAL_MS = 500;
const PROFILE_POLL_MS = 2000;
const PID_CHECK_INTERVAL_MS = 10000;
const QUEUE_FILE = "browser-task-queue.json";
const DATABASE_FILE = "browser-task-queue.sqlite";
const READ_TASKS = "SELECT id, pid, kind, queuedAt, startedAt, waitingForChrome FROM browser_tasks ORDER BY id";

function isTaskProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // An access denial does not prove the process is gone.
    return error.code !== "ESRCH";
  }
}

function exportQueue(directory, db) {
  const tasks = db.prepare(READ_TASKS).all();
  const active = tasks.find((task) => task.startedAt !== null);
  const snapshot = { active: active ? { ...active, waitingForChrome: active.waitingForChrome === 1 } : null };
  snapshot.waiting = tasks.filter((task) => task.startedAt === null)
    .map(({ id, pid, kind, queuedAt }) => ({ id, pid, kind, queuedAt }));
  const file = path.join(directory, QUEUE_FILE);
  const temporary = path.join(directory, QUEUE_FILE + "." + process.pid + ".tmp");
  try {
    fs.writeFileSync(temporary, JSON.stringify(snapshot), "utf8");
    fs.renameSync(temporary, file);
  } catch {
    // The desktop mirror is optional. An antivirus or locked mirror must not change ownership.
    try { fs.rmSync(temporary, { force: true }); } catch {}
  }
}

function transact(db, directory, update) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const { value, changed } = update();
    // Publish in transaction order so an older process cannot overwrite a later snapshot.
    if (changed) exportQueue(directory, db);
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function removeDeadTasks(db) {
  const tasks = db.prepare("SELECT id, pid FROM browser_tasks").all();
  const remove = db.prepare("DELETE FROM browser_tasks WHERE id = ?");
  let changed = false;
  for (const task of tasks) {
    if (!isTaskProcessAlive(task.pid)) {
      remove.run(task.id);
      changed = true;
    }
  }
  return changed;
}

function openQueue(directory) {
  ensureDir(directory);
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(directory, DATABASE_FILE));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("CREATE TABLE IF NOT EXISTS browser_tasks ("
      + "id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, kind TEXT NOT NULL, "
      + "queuedAt TEXT NOT NULL, startedAt TEXT, waitingForChrome INTEGER NOT NULL DEFAULT 0)");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function chromeUsesProfile(commandLine, directory) {
  const match = /(?:^|\s)(?:"--user-data-dir=([^"]+)"|--user-data-dir(?:=|\s+)(?:"([^"]+)"|([^\s"]+)))(?=\s|$)/i.exec(commandLine);
  if (!match) return false;
  const commandPath = localProfilePath(match[1] || match[2] || match[3]);
  return commandPath === localProfilePath(directory);
}

function localProfilePath(directory) {
  let localPath = path.win32.resolve(directory).replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
  if (process.platform === "win32" && /^[A-Za-z]:\\/.test(localPath)) {
    // The running browser may have been started with a drive-letter alias or an 8.3 name.
    try { localPath = fs.realpathSync.native(localPath); } catch {}
  }
  return localPath.replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "").toLowerCase();
}

async function queryWindows(query) {
  const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + query;
  const { stdout } = await runFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 10000 });
  return JSON.parse(stdout.trim());
}

async function removeReusedPids(db, directory) {
  if (process.platform !== "win32") return;
  const tasks = db.prepare("SELECT id, pid, queuedAt FROM browser_tasks WHERE pid <> ?").all(process.pid)
    .filter(({ pid, queuedAt }) => Number.isInteger(pid) && pid > 0 && Date.now() - Date.parse(queuedAt) >= PID_CHECK_INTERVAL_MS);
  if (tasks.length === 0) return;

  // A recycled PID might be a valid process, but cannot have started after this job queued.
  const filter = [...new Set(tasks.map(({ pid }) => pid))].map((pid) => "ProcessId=" + pid).join(" OR ");
  let starts;
  try {
    starts = await queryWindows('$items=@(Get-CimInstance Win32_Process -Filter "' + filter + '" -ErrorAction Stop '
      + '| Where-Object CreationDate | ForEach-Object { @{pid=$_.ProcessId; startedAt=$_.CreationDate.ToUniversalTime().ToString("o")} }); '
      + "ConvertTo-Json -InputObject $items -Compress");
  } catch {
    // A denied probe is inconclusive; the normal orphan check will still reap dead processes.
    return;
  }
  const startByPid = new Map(starts.map(({ pid, startedAt }) => [Number(pid), Date.parse(startedAt)]));
  const stale = tasks.filter(({ pid, queuedAt }) => startByPid.get(pid) - Date.parse(queuedAt) > 2000);
  if (stale.length > 0) {
    transact(db, directory, () => {
      const remove = db.prepare("DELETE FROM browser_tasks WHERE id = ? AND pid = ?");
      for (const task of stale) remove.run(task.id, task.pid);
      return { changed: true };
    });
  }
}

async function profileInUse(directory) {
  if (process.platform !== "win32") return false;
  // Guard against a Chrome window left by a stopped worker or opened outside this version.
  const query = "$items=@(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" -ErrorAction Stop "
    + "| ForEach-Object { $_.CommandLine } | Where-Object { $_ }); "
    + "ConvertTo-Json -InputObject $items -Compress";
  return (await queryWindows(query)).some((commandLine) => chromeUsesProfile(commandLine, directory));
}

function registerBrowserContext(context) {
  const session = currentTask.getStore();
  if (!session?.holding) return;
  session.contexts.add(context);
  context.once("close", () => session.contexts.delete(context));
}

async function withBrowserTask(kind, run, { directory = dataDir, chromeBusy = profileInUse } = {}) {
  const outer = currentTask.getStore();
  if (outer?.holding) return run(outer.task);

  // All real jobs pass through here, including quiet Feishu rounds and BAT launches.
  if (directory === dataDir) startAutomaticCleanup();
  const db = openQueue(directory);
  let id;
  try {
    const queuedAt = new Date().toISOString();
    id = transact(db, directory, () => {
      removeDeadTasks(db);
      const inserted = db.prepare("INSERT INTO browser_tasks (pid, kind, queuedAt) VALUES (?, ?, ?)")
        .run(process.pid, kind, queuedAt);
      return { value: inserted.lastInsertRowid, changed: true };
    });

    let startedAt;
    let nextPidCheck = 0;
    while (!startedAt) {
      startedAt = transact(db, directory, () => {
        const changed = removeDeadTasks(db);
        const first = db.prepare("SELECT id, startedAt FROM browser_tasks ORDER BY id LIMIT 1").get();
        if (first?.id !== id || first.startedAt !== null) return { value: null, changed };
        const now = new Date().toISOString();
        db.prepare("UPDATE browser_tasks SET startedAt = ?, waitingForChrome = 1 WHERE id = ?").run(now, id);
        return { value: now, changed: true };
      });
      if (!startedAt) {
        if (Date.now() >= nextPidCheck) {
          await removeReusedPids(db, directory);
          nextPidCheck = Date.now() + PID_CHECK_INTERVAL_MS;
        }
        await delay(POLL_INTERVAL_MS);
      }
    }

    while (await chromeBusy(chromeProfileDir)) await delay(PROFILE_POLL_MS);
    transact(db, directory, () => {
      db.prepare("UPDATE browser_tasks SET waitingForChrome = 0 WHERE id = ?").run(id);
      return { changed: true };
    });

    const session = { task: { id, pid: process.pid, kind, queuedAt, startedAt }, contexts: new Set(), holding: true };
    return await currentTask.run(session, async () => {
      try {
        return await run(session.task);
      } finally {
        await Promise.allSettled([...session.contexts].map((context) => context.close()));
        session.holding = false;
      }
    });
  } finally {
    try {
      if (id !== undefined) {
        transact(db, directory, () => {
          db.prepare("DELETE FROM browser_tasks WHERE id = ?").run(id);
          return { changed: true };
        });
      }
    } finally {
      db.close();
    }
  }
}

module.exports = { chromeUsesProfile, registerBrowserContext, withBrowserTask };
