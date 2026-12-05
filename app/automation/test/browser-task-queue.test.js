const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { chromeUsesProfile, registerBrowserContext, withBrowserTask } = require("../src/browser-task-queue");

function marker(directory, name) {
  return path.join(directory, name);
}

function events(directory) {
  const file = marker(directory, "events.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((row) => JSON.parse(row));
}

function record(directory, kind, state) {
  fs.appendFileSync(marker(directory, "events.jsonl"), JSON.stringify({ kind, state }) + "\n", "utf8");
}

function queue(directory) {
  const file = marker(directory, "browser-task-queue.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

async function until(test, label) {
  const end = Date.now() + 12000;
  while (!test()) {
    assert(Date.now() < end, label);
    await delay(25);
  }
}

async function worker(directory, kind) {
  await withBrowserTask(kind, async () => {
    const occupancy = fs.openSync(marker(directory, "fake-chrome-open"), "wx");
    fs.closeSync(occupancy);
    const context = new EventEmitter();
    context.close = async () => {
      await delay(60);
      fs.rmSync(marker(directory, "fake-chrome-open"));
      record(directory, kind, "closed");
      context.emit("close");
    };
    registerBrowserContext(context);
    record(directory, kind, "started");
    await withBrowserTask("nested", () => until(() => fs.existsSync(marker(directory, "release-" + kind)), "worker release " + kind));
  }, { directory, chromeBusy: () => fs.existsSync(marker(directory, "fake-chrome-open")) });
}

function startWorker(directory, kind, children) {
  const child = spawn(process.execPath, [__filename, "--worker", directory, kind], { stdio: "ignore", windowsHide: true });
  const result = once(child, "exit");
  children.push({ child, result });
  return { child, result };
}

async function withFixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "dianzhong-browser-queue-"));
  const children = [];
  try {
    await run(directory, children);
  } finally {
    for (const { child, result } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await result;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function testFifoAndClose() {
  await withFixture(async (directory, children) => {
    const lead = startWorker(directory, "auto-scan", children);
    await until(() => events(directory).some(({ kind }) => kind === "auto-scan"), "automatic round starts");
    const batch = startWorker(directory, "manual-batch", children);
    await until(() => queue(directory).waiting.length === 1, "batch visible while waiting");
    const login = startWorker(directory, "manual-login", children);
    await until(() => queue(directory).waiting.length === 2, "login visible while waiting");
    assert.deepEqual(queue(directory).waiting.map(({ kind }) => kind), ["manual-batch", "manual-login"]);

    fs.writeFileSync(marker(directory, "release-auto-scan"), "");
    await until(() => queue(directory).active?.kind === "manual-batch", "batch becomes active");
    fs.writeFileSync(marker(directory, "release-manual-batch"), "");
    await until(() => queue(directory).active?.kind === "manual-login", "login becomes active");
    fs.writeFileSync(marker(directory, "release-manual-login"), "");
    assert.deepEqual(await Promise.all([lead.result, batch.result, login.result]), [[0, null], [0, null], [0, null]]);
    assert.deepEqual(events(directory).map(({ kind, state }) => kind + ":" + state), [
      "auto-scan:started", "auto-scan:closed", "manual-batch:started", "manual-batch:closed", "manual-login:started", "manual-login:closed",
    ]);
    assert.deepEqual(queue(directory), { active: null, waiting: [] });
  });
}

async function testDeadOwnerWithOpenChrome() {
  await withFixture(async (directory, children) => {
    const stopped = startWorker(directory, "manual-scan", children);
    await until(() => events(directory).some(({ kind }) => kind === "manual-scan"), "first worker starts");
    const next = startWorker(directory, "auto-retry", children);
    await until(() => queue(directory).waiting.length === 1, "retry waits for active worker");
    stopped.child.kill();
    await stopped.result;
    await until(() => queue(directory).active?.kind === "auto-retry" && queue(directory).active.waitingForChrome, "retry waits for orphaned Chrome");
    assert(!events(directory).some(({ kind }) => kind === "auto-retry"));
    fs.rmSync(marker(directory, "fake-chrome-open"));
    fs.writeFileSync(marker(directory, "release-auto-retry"), "");
    assert.deepEqual(await next.result, [0, null]);
    assert.deepEqual(events(directory).slice(1).map(({ state }) => state), ["started", "closed"]);
    assert.deepEqual(queue(directory), { active: null, waiting: [] });
  });
}

async function testFailureReleases() {
  await withFixture(async (directory) => {
    await assert.rejects(withBrowserTask("failed-task", async () => {
      throw new Error("simulated failure");
    }, { directory, chromeBusy: () => false }), /simulated failure/);
    assert.equal(await withBrowserTask("next-task", () => 42, { directory, chromeBusy: () => false }), 42);
    assert.deepEqual(queue(directory), { active: null, waiting: [] });
  });
}

async function testRecycledWindowsPid() {
  if (process.platform !== "win32") return;
  await withFixture(async (directory, children) => {
    await withBrowserTask("setup", () => {}, { directory, chromeBusy: () => false });
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(marker(directory, "browser-task-queue.sqlite"));
    try {
      db.prepare("INSERT INTO browser_tasks (pid, kind, queuedAt, startedAt) VALUES (?, ?, ?, ?)")
        .run(process.pid, "previous-owner", "2000-01-01T00:00:00Z", "2000-01-01T00:00:01Z");
    } finally {
      db.close();
    }
    fs.writeFileSync(marker(directory, "release-manual-book"), "");
    const book = startWorker(directory, "manual-book", children);
    await until(() => events(directory).some(({ kind }) => kind === "manual-book"), "recycled PID must not retain the queue");
    assert.deepEqual(await book.result, [0, null]);
    assert.deepEqual(queue(directory), { active: null, waiting: [] });
  });
}

async function testPartialContextIsClosedBeforeRetry() {
  const modulePath = require.resolve("../src/browser");
  const playwrightPath = require.resolve("playwright-core");
  const paths = require("../src/paths");
  const oldPlaywright = require.cache[playwrightPath];
  const oldReadText = paths.readTextFile;
  const oldEnsureDir = paths.ensureDir;
  const oldExists = fs.existsSync;
  const oldTimer = global.setTimeout;
  const milestones = [];
  const fakePlaywright = {
    chromium: {
      launchPersistentContext: async () => {
        const first = milestones.length === 0;
        milestones.push(first ? "first-launch" : "retry-launch");
        const context = new EventEmitter();
        context.pages = () => [];
        context.newPage = async () => {
          if (first) throw new Error("simulated browser initialization failure");
          return {};
        };
        context.close = async () => {
          milestones.push(first ? "first-close" : "retry-close");
          context.emit("close");
        };
        return context;
      },
    },
  };
  try {
    require.cache[playwrightPath] = { id: playwrightPath, filename: playwrightPath, loaded: true, exports: fakePlaywright };
    paths.readTextFile = () => "https://dianzhong-fixture.invalid";
    paths.ensureDir = () => {};
    // Only the browser executable lookup is substituted. The task uses the normal test temporary directory.
    fs.existsSync = (file) => /\\chrome\.exe$/i.test(String(file)) || oldExists(file);
    global.setTimeout = (callback, milliseconds, ...args) => oldTimer(callback, milliseconds === 1000 ? 0 : milliseconds, ...args);
    const { openContext } = require("../src/browser");
    await withFixture((directory) => withBrowserTask("simulated-browser", openContext, { directory, chromeBusy: () => false }));
    assert.deepEqual(milestones, ["first-launch", "first-close", "retry-launch", "retry-close"]);
  } finally {
    paths.readTextFile = oldReadText;
    paths.ensureDir = oldEnsureDir;
    fs.existsSync = oldExists;
    global.setTimeout = oldTimer;
    delete require.cache[modulePath];
    if (oldPlaywright) require.cache[playwrightPath] = oldPlaywright;
    else delete require.cache[playwrightPath];
  }
}

async function main() {
  const profile = "C:\\应用 台\\ChromeProfile";
  assert(chromeUsesProfile('"chrome.exe" "--user-data-dir=c:\\应用 台\\chromeprofile" --other', profile));
  assert(chromeUsesProfile('chrome.exe --user-data-dir="C:\\应用 台\\ChromeProfile"', profile));
  assert(!chromeUsesProfile('"chrome.exe" "--user-data-dir=C:\\应用 台\\ChromeProfile-copy"', profile));
  assert(!chromeUsesProfile('"chrome.exe" "--other=C:\\应用 台\\ChromeProfile"', profile));
  await testFifoAndClose();
  await testDeadOwnerWithOpenChrome();
  await testFailureReleases();
  await testRecycledWindowsPid();
  await testPartialContextIsClosedBeforeRetry();
  console.log("browser-task-queue tests passed");
}

(process.argv[2] === "--worker" ? worker(process.argv[3], process.argv[4]) : main()).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
