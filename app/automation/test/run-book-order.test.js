const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC_DIR = path.join(__dirname, "..", "src");

function mockModule(name, exports) {
  const resolved = require.resolve(path.join(SRC_DIR, name));
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports,
  };
}

function clearRunBookModules() {
  for (const name of [
    "run-book.js",
    "ai-tags.js",
    "browser.js",
    "feishu-utils.js",
    "logger.js",
    "paths.js",
    "pending-feishu.js",
    "platform-browser.js",
    "platform-utils.js",
    "process-lock.js",
    "status-utils.js",
    "text-utils.js",
  ]) {
    delete require.cache[require.resolve(path.join(SRC_DIR, name))];
  }
}

async function runProcessBook({ duplicate = false, force = false, lockBusy = false, writeFailsOnce = false,
  dedicated = false, referralFailsOnce = false, existingId = false, legacyCheckpoint = false, legacyNovelSaved = false } = {}) {
  clearRunBookModules();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dz-run-book-"));
  const events = [];
  const originalWriteFileSync = fs.writeFileSync;
  const stateDirectory = dedicated ? path.join(tempDir, "mode-state") : undefined;
  const priorNovel = path.join(tempDir, "小说原文", "测试书.txt");
  if (dedicated) {
    fs.mkdirSync(path.dirname(priorNovel), { recursive: true });
    fs.writeFileSync(priorNovel, "普通模式原小说", "utf8");
  }

  const legacy = {
    bookId: "11000000000",
    bookName: "旧恢复书",
    feishuBookName: "旧恢复书",
    writeBookName: "旧恢复书",
    startPage: "pages/index",
    startParam: "bookId=11000000000",
    bookFile: path.join(tempDir, "小说原文", "旧恢复书.txt"),
    movableFile: path.join(tempDir, "可改小说", "旧恢复书.txt"),
    novelText: "旧恢复文件原始内容",
    feishuWrittenAt: "2026-07-09T02:30:00.000Z",
    row: 2,
  };
  if (legacyNovelSaved) {
    legacy.novelSavedAt = "2026-07-09T02:31:00.000Z";
    for (const file of [legacy.bookFile, legacy.movableFile]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, legacy.novelText, "utf8");
    }
  }

  fs.writeFileSync = function patchedWriteFileSync(file, content, options) {
    const textFile = String(file);
    if (textFile.includes(`${path.sep}小说原文${path.sep}`) || textFile.includes(`${path.sep}可改小说${path.sep}`)) {
      events.push(`save:${path.basename(textFile)}`);
    }
    return originalWriteFileSync.call(this, file, content, options);
  };

  mockModule("ai-tags.js", {
    selectLabelsWithFallback: async () => ["#林晚", "#沈砚", "#误会", "#豪门", "#反转", "#追妻", "#热门小说"],
  });
  mockModule("browser.js", {});
  mockModule("logger.js", { log: (message) => events.push(`log:${message}`) });
  mockModule("paths.js", {
    dataDir: path.join(tempDir, "data"),
    failedDir: path.join(tempDir, "failed"),
    movableNovelDir: path.join(tempDir, "可改小说"),
    novelOriginalDir: path.join(tempDir, "小说原文"),
    rootDir: tempDir,
    ensureDir: (dir) => fs.mkdirSync(dir, { recursive: true }),
    readTextFile: (file) => {
      assert.doesNotMatch(file, /企业微信/, "retired configuration must not be read");
      return "fixture";
    },
  });
  mockModule("platform-utils.js", { todayChinaDate: () => "2026-07-09" });
  let pendingTask = legacyCheckpoint ? legacy : null;
  mockModule("pending-feishu.js", {
    listPendingFeishu: () => pendingTask ? [pendingTask] : [],
    readPendingFeishu: () => pendingTask,
    removePendingFeishu: () => {
      events.push("remove-completed-book-checkpoint");
      pendingTask = null;
    },
    savePendingFeishu: (task, directory) => {
      assert.equal(directory, stateDirectory);
      if (legacyCheckpoint) assert.equal(task.feishuWrittenAt, legacy.feishuWrittenAt);
      return (pendingTask = { ...task });
    },
  });
  mockModule("process-lock.js", {
    lockFileForBook: (bookId) => `book-${bookId}.lock`,
    withLock: async (file, options, fn) => (lockBusy ? { acquired: false, lock: { activePid: 12345 } } : { acquired: true, result: await fn() }),
  });
  mockModule("text-utils.js", {
    cleanNovelText: (content) => content,
    readForbiddenWords: () => [],
    safeFileName: (name) => name,
  });
  mockModule("status-utils.js", {
    ensureTodayOutput: () => events.push("ordinary-count"),
    recordTodayOutput: () => events.push("ordinary-count"),
    updateStatusFields: () => events.push("ordinary-status"),
  });
  let referralReads = 0;
  mockModule("platform-browser.js", {
    searchBookAndOpenInfo: async () => events.push("search"),
    extractBookInfo: async () => ({ name: "测试书", description: "简介" }),
    listChapters: async () => [{ title: "第1章", href: "/chapter", referralHref: "/referral" }],
    pickDownloadableChapters: (chapters) => chapters,
    readChapterText: async () => "林晚和沈砚在雨夜对质",
    openFirstChapterReferral: async () => events.push("openReferral"),
    createReferralLink: async () => events.push("createReferral"),
    waitLatestReferral: async () => {
      referralReads += 1;
      if (referralFailsOnce && referralReads === 1) throw new Error("target referral not indexed yet");
      return { startPage: "pages/index", startParam: dedicated ? "bookId=11000000000" : "bookId=1" };
    },
  });
  let writeAttempts = 0;
  const feishuRows = duplicate ? [["date", "book"], ["2026-07-09", "测试书"]] : [["date", "book"]];
  if (legacyCheckpoint) {
    feishuRows[1] = ["2026-07-09", legacy.writeBookName, "", "", "", legacy.startPage, legacy.startParam];
  }
  mockModule("feishu-utils.js", {
    buildCompletedBookIndex: () => ({ ids: new Set(existingId ? ["11000000000"] : []) }),
    buildCompleteFeishuRow: ({ bookName, startParam }) => ["2026-07-09", bookName, "", "", "", "pages/index", startParam],
    firstEmptyAtoGRow: () => 2,
    formatFeishuLabel: () => "《测试书》#林晚#沈砚#热门小说",
    hasBookNameInRows: () => duplicate,
    nextManualBookName: () => "《测试书》",
    readValues: async () => { events.push("readFeishu"); return feishuRows; },
    resolveFeishu: async () => { events.push("resolveFeishu"); return { sheetId: "sheet1" }; },
    writeValues: async (ctx, range, values) => {
      writeAttempts += 1;
      events.push(`writeFeishu:${values[0][1]}`);
      if (writeFailsOnce && writeAttempts === 1) throw new Error("temporary Feishu failure");
      feishuRows[1] = values[0];
    },
  });

  try {
    const { processBook } = require("../src/run-book");
    const context = {
      context: { close: async () => {} },
      page: {},
      origin: "https://example.test",
    };
    if (writeFailsOnce || referralFailsOnce) {
      await assert.rejects(
        () => processBook("11000000000", context, { force, stateDirectory }),
        (error) => error.code === "PENDING_OUTPUT_RECOVERY"
      );
    }
    const result = await processBook("11000000000", context, { force, stateDirectory });
    if (dedicated) assert.equal(fs.readFileSync(priorNovel, "utf8"), "普通模式原小说");
    if (legacyCheckpoint) {
      for (const file of [legacy.bookFile, legacy.movableFile]) {
        assert.equal(fs.readFileSync(file, "utf8"), legacy.novelText);
      }
    }
    return { events, result, writeAttempts };
  } finally {
    fs.writeFileSync = originalWriteFileSync;
    clearRunBookModules();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function testCompletesAfterSavingNovelAndWritingFeishu() {
  const { events, result } = await runProcessBook();
  const writeIndex = events.findIndex((event) => event.startsWith("writeFeishu:"));
  const saveIndex = events.findIndex((event) => event.startsWith("save:"));

  assert(writeIndex >= 0, "should write Feishu");
  assert(saveIndex > writeIndex, "should save novel after Feishu write");
  assert.strictEqual(events.filter((event) => event.startsWith("save:")).length, 2);
  assert.strictEqual(result.outputCompleted, true);
}

async function testDuplicateBookNameDoesNotSaveNovel() {
  const { events, result } = await runProcessBook({ duplicate: true });

  assert.strictEqual(result.duplicateSkipped, true);
  assert(!events.includes("createReferral"), "duplicate should not create referral link");
  assert(!events.some((event) => event.startsWith("writeFeishu:")), "duplicate should not write Feishu");
  assert(!events.some((event) => event.startsWith("save:")), "duplicate should not save novel files");
}

async function testForcedDuplicateWritesDecoratedName() {
  const { events, result } = await runProcessBook({ duplicate: true, force: true });
  assert.strictEqual(result.duplicateSkipped, undefined);
  assert(events.includes("createReferral"), "forced duplicate should create a new referral link");
  assert(events.includes("writeFeishu:《测试书》"), "forced duplicate should write the decorated book name");
}

async function testBusyBookLockSkipsProcessing() {
  const { events, result } = await runProcessBook({ lockBusy: true });

  assert.strictEqual(result.lockedSkipped, true);
  assert(!events.includes("search"), "locked book should not open platform search");
  assert(!events.includes("createReferral"), "locked book should not create referral link");
  assert(!events.includes("writeFeishu"), "locked book should not write Feishu");
}

async function testPendingFeishuRecoveryDoesNotCreateSecondReferral() {
  const { events, result, writeAttempts } = await runProcessBook({ writeFailsOnce: true });
  assert.strictEqual(writeAttempts, 2, "should retry only the Feishu write");
  assert.strictEqual(events.filter((event) => event === "createReferral").length, 1, "recovery must not create a second referral link");
  assert.strictEqual(result.bookId, "11000000000");
}

async function testLegacyNotificationOnlyCheckpointCompletesWithoutRepeatingWork() {
  const { events, result, writeAttempts } = await runProcessBook({ legacyCheckpoint: true, legacyNovelSaved: true });
  assert.strictEqual(result.outputCompleted, true);
  assert.strictEqual(result.recovered, true);
  assert.strictEqual(writeAttempts, 0);
  assert(!events.includes("search"));
  assert(!events.includes("createReferral"));
  assert(!events.includes("resolveFeishu"));
  assert(!events.includes("readFeishu"));
  assert(!events.some((event) => event.startsWith("save:")));
  assert(events.includes("remove-completed-book-checkpoint"));
}

async function testLegacyCheckpointWithFeishuOnlyWritesMissingNovelFiles() {
  const { events, result, writeAttempts } = await runProcessBook({ legacyCheckpoint: true, dedicated: true });
  assert.strictEqual(result.outputCompleted, true);
  assert.strictEqual(writeAttempts, 0);
  assert.strictEqual(events.filter((event) => event === "resolveFeishu").length, 1);
  assert.strictEqual(events.filter((event) => event === "readFeishu").length, 1);
  assert(!events.includes("createReferral"));
  assert.strictEqual(events.filter((event) => event.startsWith("save:")).length, 2);
  assert(events.includes("remove-completed-book-checkpoint"));
}

async function testDedicatedModeResumesLinkWithoutOverwritingPriorNovel() {
  const { events, result, writeAttempts } = await runProcessBook({ dedicated: true, referralFailsOnce: true });
  assert.strictEqual(result.outputCompleted, true);
  assert.strictEqual(events.filter((event) => event === "createReferral").length, 1);
  assert.strictEqual(writeAttempts, 1);
  assert.equal(path.basename(result.bookFile), "测试书-1.txt");
  assert(!events.includes("ordinary-count"));
  assert(!events.includes("ordinary-status"));
}

async function testDedicatedModeSkipsTargetBookIdEvenIfNameDiffers() {
  const { events, result, writeAttempts } = await runProcessBook({ dedicated: true, existingId: true });
  assert.strictEqual(result.duplicateSkipped, true);
  assert.strictEqual(writeAttempts, 0);
  assert(!events.includes("createReferral"));
}

(async () => {
  await testCompletesAfterSavingNovelAndWritingFeishu();
  await testDuplicateBookNameDoesNotSaveNovel();
  await testForcedDuplicateWritesDecoratedName();
  await testBusyBookLockSkipsProcessing();
  await testPendingFeishuRecoveryDoesNotCreateSecondReferral();
  await testLegacyNotificationOnlyCheckpointCompletesWithoutRepeatingWork();
  await testLegacyCheckpointWithFeishuOnlyWritesMissingNovelFiles();
  await testDedicatedModeResumesLinkWithoutOverwritingPriorNovel();
  await testDedicatedModeSkipsTargetBookIdEvenIfNameDiffers();
  console.log("run-book-order tests passed");
})();
