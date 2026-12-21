const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
// Exercise the runner without creating or changing the user's daily log during self-check.
const logger = require.resolve("../src/logger");
require.cache[logger] = { id: logger, filename: logger, loaded: true, exports: { log: () => {} } };
const { dedicatedModeDirectory, isFeishuTime, millisecondsUntilNextFeishuCheck, runDedicatedMode, stillUsesDedicatedMode } = require("../src/mode-runner");
const { readPendingFeishu, removePendingFeishu, savePendingFeishu } = require("../src/pending-feishu");
const { writeModeSettingsToFile } = require("../src/run-mode");

const FEISHU = { runMode: "feishu", feishuSourceUrl: "https://test.feishu.cn/sheets/source" };
const RANKING = { runMode: "paid-ranking", paidTopCount: 2 };
const CURRENT_DAY = "2026-12-05";
const YESTERDAY = "2026-12-04";
const EARLY = "2026-12-05T02:29:59.999Z";
const ON_TIME = "2026-12-05T02:30:00Z";
const OPENED = { context: { close: async () => {} }, page: {}, origin: "https://isolated.invalid" };
const row = (id, listedAt = CURRENT_DAY) => ({ id, listedAt });
const rank = (id, position) => ({ id, rank: position });
const progress = (root, mode) => JSON.parse(fs.readFileSync(path.join(dedicatedModeDirectory(mode, root), "progress.json"), "utf8"));
const day = (root, mode, date = CURRENT_DAY) => path.join(dedicatedModeDirectory(mode, root), "days", date);

async function withFixture(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dianzhong-mode-run-"));
  try { await run(root); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

async function testFeishuGateAndOrdinaryIsolation() {
  assert(!isFeishuTime(new Date(EARLY)));
  assert(isFeishuTime(new Date(ON_TIME)));
  assert.equal(millisecondsUntilNextFeishuCheck(new Date(EARLY)), 1);
  assert.equal(millisecondsUntilNextFeishuCheck(new Date(ON_TIME)), 24 * 3600000);

  await withFixture(async (root) => {
    const sentinel = "{\"101\":\"ordinary-history\"}";
    for (const file of ["seen_books.json", "failed_queue.json", "queue.json", "status_snapshot.json"]) {
      fs.writeFileSync(path.join(root, file), sentinel, "utf8");
    }
    let current = new Date(EARLY);
    let rows = [row("101"), row("101"), row("102", YESTERDAY)];
    const attempts = [];
    let scans = 0;
    let browserOpened = 0;
    const options = {
      root,
      now: () => current,
      open: async () => { browserOpened += 1; return OPENED; },
      readSource: async (url, { today, dateColumn, bookIdColumn }) => {
        scans += 1;
        assert.equal(url, FEISHU.feishuSourceUrl);
        assert.equal(today, CURRENT_DAY);
        assert.equal(dateColumn, "B");
        assert.equal(bookIdColumn, "F");
        return rows;
      },
      executeBook: async (id, context, { stateDirectory, force }) => {
        assert.equal(stateDirectory, day(root, FEISHU.runMode));
        assert.equal(force, false);
        assert.equal(context, OPENED);
        attempts.push(id);
        return { outputCompleted: true, bookName: "fixture " + id };
      },
    };
    const waiting = await runDedicatedMode(FEISHU, options);
    assert.equal(waiting.runtimeHealth, "等待今日 10:30");
    assert.match(waiting.nextScanAt, /10:30:00/);
    assert.equal(scans, 0);
    assert.equal(browserOpened, 0);
    assert.deepEqual(attempts, []);

    current = new Date(ON_TIME);
    const started = await runDedicatedMode(FEISHU, options);
    assert.equal(started.todayOutputCount, 1);
    assert.deepEqual(attempts, ["101"]);
    assert.equal(progress(root, FEISHU.runMode).books["101"].status, "completed");
    rows = [...rows, row("103")];
    await runDedicatedMode(FEISHU, options);
    assert.deepEqual(attempts, ["101", "103"]);
    for (const file of ["seen_books.json", "failed_queue.json", "queue.json", "status_snapshot.json"]) {
      assert.equal(fs.readFileSync(path.join(root, file), "utf8"), sentinel);
    }
  });
}

async function testFeishuColumnChangesStopCurrentScan() {
  await withFixture(async (root) => {
    const modeFile = path.join(root, "mode.json");
    writeModeSettingsToFile(modeFile, FEISHU);
    assert(stillUsesDedicatedMode(FEISHU, modeFile));

    const selected = { ...FEISHU, feishuDateColumn: "A", feishuBookIdColumn: "E" };
    writeModeSettingsToFile(modeFile, selected);
    assert(stillUsesDedicatedMode(selected, modeFile));
    writeModeSettingsToFile(modeFile, { ...selected, feishuDateColumn: "AA" });
    assert(!stillUsesDedicatedMode(selected, modeFile));
    writeModeSettingsToFile(modeFile, selected);
    const attempts = [];
    await runDedicatedMode(selected, {
      root,
      now: () => new Date(ON_TIME),
      open: async () => OPENED,
      readSource: async (url, options) => {
        assert.equal(url, FEISHU.feishuSourceUrl);
        assert.deepEqual(options, { today: CURRENT_DAY, dateColumn: "A", bookIdColumn: "E" });
        return [row("151"), row("152")];
      },
      stillSelected: () => stillUsesDedicatedMode(selected, modeFile),
      executeBook: async (id) => {
        attempts.push(id);
        writeModeSettingsToFile(modeFile, { ...selected, feishuBookIdColumn: "AF" });
        return { outputCompleted: true };
      },
    });
    assert.deepEqual(attempts, ["151"]);
    assert.equal(progress(root, FEISHU.runMode).books["152"].status, "pending");
  });
}

async function testFeishuRecoveryOnlyIfCurrentAndToday() {
  await withFixture(async (root) => {
    savePendingFeishu({ bookId: "201", bookName: "yesterday", date: YESTERDAY }, day(root, FEISHU.runMode, YESTERDAY));
    savePendingFeishu({ bookId: "202", bookName: "removed", date: CURRENT_DAY }, day(root, FEISHU.runMode));
    savePendingFeishu({ bookId: "203", bookName: "present", date: CURRENT_DAY }, day(root, FEISHU.runMode));
    const attempts = [];
    const options = {
      root, now: () => new Date(ON_TIME),
      readSource: async () => [row("201", YESTERDAY), row("203")],
      open: async () => assert.fail("recovering a complete link need not open a new browser"),
      executeBook: async (id, context, options) => {
        attempts.push([id, options.recoverOnly]);
        assert.equal(context, null);
        assert.equal(options.stateDirectory, day(root, FEISHU.runMode));
        removePendingFeishu(id, options.stateDirectory);
        return { outputCompleted: true };
      },
    };
    const result = await runDedicatedMode(FEISHU, options);
    assert.deepEqual(attempts, [["203", true]]);
    assert.equal(result.pendingFeishuCount, 0);
    assert(readPendingFeishu("201", day(root, FEISHU.runMode, YESTERDAY)));
    assert(readPendingFeishu("202", day(root, FEISHU.runMode)));
  });
}

async function testRankingCurrentLimitAndModeSwitch() {
  await withFixture(async (root) => {
    savePendingFeishu({ bookId: "302", bookName: "dropped rank", date: CURRENT_DAY }, day(root, RANKING.runMode));
    const requestedCounts = [];
    const attempts = [];
    let selected = true;
    const exactRanking = { ...RANKING, paidTopCount: 1 };
    const result = await runDedicatedMode(exactRanking, {
      root, now: () => new Date(ON_TIME), open: async () => OPENED,
      readRanking: async (page, origin, count) => {
        assert.equal(page, OPENED.page);
        assert.equal(origin, OPENED.origin);
        requestedCounts.push(count);
        return [rank("301", 1), rank("302", 2), rank("303", 4)];
      },
      stillSelected: () => selected,
      executeBook: async (id, browser, { recoverOnly }) => {
        assert.equal(browser, OPENED);
        attempts.push([id, recoverOnly]);
        selected = false;
        return { duplicateSkipped: true };
      },
    });
    assert.deepEqual(requestedCounts, [1]);
    assert.deepEqual(attempts, [["301", false]]);
    assert(readPendingFeishu("302", day(root, RANKING.runMode)));
    assert.equal(result.todayOutputCount, 0);
    assert.equal(progress(root, RANKING.runMode).books["301"].status, "skipped");
    assert(!fs.existsSync(dedicatedModeDirectory(FEISHU.runMode, root)));

    let current = new Date(ON_TIME);
    const options = {
      root, now: () => current, open: async () => OPENED,
      readRanking: async () => [rank("301", 1), rank("302", 2)],
      executeBook: async (id, context, { stateDirectory, recoverOnly }) => {
        attempts.push([id, recoverOnly]);
        removePendingFeishu(id, stateDirectory);
        return { outputCompleted: true };
      },
    };
    current = new Date(current.getTime() + 3600000);
    await runDedicatedMode(RANKING, options);
    assert.deepEqual(attempts, [["301", false], ["302", true]]);
  });
}

async function testRetryChecksFreshEligibility() {
  await withFixture(async (root) => {
    let current = new Date(ON_TIME);
    let rows = [row("401")];
    const attempts = [];
    let reads = 0;
    const options = {
      root, now: () => current, open: async () => OPENED,
      readSource: async () => { reads += 1; return rows; },
      executeBook: async (id) => { attempts.push(id); throw new Error("isolated retry fixture"); },
    };
    await runDedicatedMode(FEISHU, options);
    assert.equal(progress(root, FEISHU.runMode).books["401"].status, "retry");
    await runDedicatedMode(FEISHU, { ...options, retryOnly: true });
    assert.equal(reads, 1);
    rows = [row("402")];
    current = new Date(current.getTime() + 3600001);
    await runDedicatedMode(FEISHU, { ...options, retryOnly: true });
    assert.deepEqual(attempts, ["401"]);
    assert.equal(reads, 2);
    assert.equal(progress(root, FEISHU.runMode).books["402"].status, "pending");
  });
}

(async () => {
  await testFeishuGateAndOrdinaryIsolation();
  await testFeishuColumnChangesStopCurrentScan();
  await testFeishuRecoveryOnlyIfCurrentAndToday();
  await testRankingCurrentLimitAndModeSwitch();
  await testRetryChecksFreshEligibility();
  console.log("mode-runner tests passed");
})().catch((error) => { console.error(error); process.exitCode = 1; });
