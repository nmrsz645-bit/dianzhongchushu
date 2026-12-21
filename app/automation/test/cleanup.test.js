const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const hour = 3600000;
const now = Date.parse("2026-12-09T15:00:00Z");
const cutoff = now - 72 * hour;
const old = cutoff - 1000;
const logs = "automation/logs/";
const data = "automation/data/";
const feishu = data + "modes/feishu/";
const ranking = data + "modes/paid-ranking/";
const day = "days/2026-12-05/";
const deadPid = 2147483647;

async function fixture(run) {
  // Every module under test, including paths.js, points at the disposable installation.
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "dz-cleanup-"));
  const app = path.join(sandbox, "app");
  const src = path.join(app, "automation", "src");
  const file = (relative) => path.join(app, relative);
  function put(relative, time = old) {
    const target = file(relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "保留原样", "utf8");
    fs.utimesSync(target, time / 1000, time / 1000);
    return target;
  }
  try {
    fs.mkdirSync(src, { recursive: true });
    for (const name of ["paths.js", "logger.js", "cleanup.js", "browser-task-queue.js"]) {
      fs.copyFileSync(path.join(__dirname, "../src", name), path.join(src, name));
    }
    const { cleanExpired } = require(path.join(src, "cleanup"));
    await run({ cleanExpired, put, file, src });
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
}

async function testScope() {
  await fixture(({ cleanExpired, put, file }) => {
    const expired = [
      logs + "run-2026-12-06.log", logs + "watchdog-2026-12-05.log", "兜底/兜底日志.txt",
      "automation/failed/123-" + old + ".txt", data + "tag_cache.json",
      data + "browser-task-queue.json." + deadPid + ".tmp", data + "tag_cache.json." + deadPid + ".tmp",
      feishu + "status_panel.txt." + deadPid + ".tmp", ranking + "status_snapshot.json." + deadPid + ".tmp",
      ...[feishu, ranking].flatMap((mode) => [
        mode + day + "tag_cache.json", mode + day + "tag_cache.json." + deadPid + ".tmp",
        mode + day + "failed_logs/321-" + old + ".txt",
      ]),
    ];
    const protectedFiles = [
      "小说原文/小说.txt", "可改小说/小说.txt", "飞书接口和链接.txt", "自动化模式.json",
      "自动化模式.json.abcdef.tmp", "兜底/兜底状态.json", "兜底/新建文本文档.txt",
      "ChromeProfile/Default/Cookies", "ChromeProfile/Default/Cache/tag_cache.json",
      "../app.previous/" + logs + "run-2026-12-01.log", logs + "run-2026-02-30.log",
      logs + "手工记录.log", logs + "other.tmp", "automation/failed/我的书.txt",
      "automation/failed/123-" + now + ".txt", data + "browser-task-queue.json." + process.pid + ".tmp",
      data + "watchdog.lock", data + "locks/book-123.lock", data + "browser-task-queue.sqlite",
      data + "queue.json", data + "queue.json." + deadPid + ".tmp", data + "failed_queue.json",
      data + "seen_books.json", data + "output_history.jsonl", data + "pending_feishu/123.json",
      data + "manual-batches/job/result.json", feishu + "progress.json", feishu + "status_snapshot.json",
      feishu + "progress.json." + deadPid + ".tmp", feishu + day + "pending_feishu/123.json." + deadPid + ".tmp",
      ranking + "days/2026-13-01/tag_cache.json", data + "modes/other/" + day + "tag_cache.json",
    ];
    expired.concat(protectedFiles).forEach((name) => put(name));
    put(logs + "run-2026-12-01.log", cutoff);
    put(logs + "run-2026-12-02.log", cutoff + 1000);
    put(logs + "watchdog-2026-12-01.log", now + hour);
    fs.mkdirSync(file(logs + "run-2026-12-03.log"));
    assert.throws(() => cleanExpired(NaN));
    assert.deepEqual(cleanExpired(now), { removed: expired.length, errors: 0 });
    for (const name of expired) assert(!fs.existsSync(file(name)), name);
    for (const name of protectedFiles) assert.equal(fs.readFileSync(file(name), "utf8"), "保留原样", name);
    assert(fs.statSync(file(logs + "run-2026-12-03.log")).isDirectory());
    assert.deepEqual(cleanExpired(now), { removed: 0, errors: 0 });
    assert.equal(cleanExpired(now + 1).removed, 1);
    assert(!fs.existsSync(file(logs + "run-2026-12-01.log")));
    assert(fs.existsSync(file(logs + "run-2026-12-02.log")));
  });
}

async function testLinksAndLockedFiles() {
  await fixture(({ cleanExpired, file, put }) => {
    const outside = put("../other/123-" + old + ".txt");
    fs.symlinkSync(path.dirname(outside), file("automation/failed"), "junction");
    const linked = put("../other/tag_cache.json");
    const locked = fs.realpathSync.native(put(logs + "run-2026-12-04.log"));
    put(logs + "watchdog-2026-12-04.log");
    fs.linkSync(linked, file(logs + "run-2026-12-05.log"));
    const unlink = fs.unlinkSync;
    try {
      fs.unlinkSync = (target) => {
        if (target === locked) throw Object.assign(new Error("locked"), { code: "EBUSY" });
        unlink(target);
      };
      assert.deepEqual(cleanExpired(now), { removed: 1, errors: 1 });
    } finally {
      fs.unlinkSync = unlink;
    }
    assert(fs.existsSync(locked));
    assert(fs.existsSync(outside));
    assert(fs.existsSync(file(logs + "run-2026-12-05.log")));
    assert.equal(cleanExpired(now).removed, 1);
  });
}

async function testRedirectedParent() {
  await fixture(({ src, put, file }) => {
    const parent = path.dirname(file("."));
    const alias = path.join(parent, "redirected");
    const actual = path.join(parent, "installation");
    fs.mkdirSync(actual);
    fs.symlinkSync(actual, alias, "junction");
    const paths = require(path.join(src, "paths"));
    const cleanup = require.resolve(path.join(src, "cleanup"));
    paths.rootDir = path.join(alias, "app");
    delete require.cache[cleanup];
    const oldLog = put("../installation/app/" + logs + "run-2026-12-05.log");
    const novel = put("../installation/app/小说原文/保留.txt");
    const { cleanExpired } = require(cleanup);
    assert.deepEqual(cleanExpired(now), { removed: 1, errors: 0 });
    assert(!fs.existsSync(oldLog));
    assert(fs.existsSync(novel));
  });
}

async function testAutomaticRun() {
  await fixture(async ({ put, src }) => {
    const { withBrowserTask } = require(path.join(src, "browser-task-queue"));
    const first = put(logs + "run-2025-12-05.log", Date.now() - 73 * hour);
    const original = global.setInterval;
    const originalLog = console.log;
    const intervals = [];
    const messages = [];
    try {
      console.log = (message) => messages.push(message);
      global.setInterval = (fn, ms) => {
        const entry = { fn, ms };
        intervals.push(entry);
        return { unref() { entry.unref = true; } };
      };
      for (const kind of ["auto-scan", "auto-retry"]) {
        await withBrowserTask(kind, () => assert(!fs.existsSync(first)), { chromeBusy: () => false });
      }
      assert.equal(intervals.length, 1);
      assert.equal(intervals[0].ms, hour);
      assert.equal(intervals[0].unref, true);
      const next = put(data + "tag_cache.json", Date.now() - 73 * hour);
      intervals[0].fn();
      assert(!fs.existsSync(next));
      assert.equal(messages.filter((message) => message.includes("自动清理")).length, 2);
    } finally {
      global.setInterval = original;
      console.log = originalLog;
    }
  });
}

(async () => {
  await testScope();
  await testLinksAndLockedFiles();
  await testRedirectedParent();
  await testAutomaticRun();
  console.log("cleanup tests passed");
})().catch((error) => { console.error(error); process.exitCode = 1; });
