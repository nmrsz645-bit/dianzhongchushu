const fs = require("fs");
const path = require("path");
const { selectLabelsWithFallback } = require("./ai-tags");
const { openContext } = require("./browser");
const { buildCompletedBookIndex, buildCompleteFeishuRow, firstEmptyAtoGRow, formatFeishuLabel, hasBookNameInRows, nextManualBookName, readValues, resolveFeishu, toFeishuBookName, writeValues } = require("./feishu-utils");
const { log } = require("./logger");
const {
  createReferralLink,
  extractBookInfo,
  listChapters,
  openFirstChapterReferral,
  pickDownloadableChapters,
  readChapterText,
  searchBookAndOpenInfo,
  waitLatestReferral,
} = require("./platform-browser");
const { dataDir, failedDir, movableNovelDir, novelOriginalDir, rootDir, ensureDir, readTextFile } = require("./paths");
const { listPendingFeishu, readPendingFeishu, removePendingFeishu, savePendingFeishu } = require("./pending-feishu");
const { todayChinaDate } = require("./platform-utils");
const { ensureTodayOutput, recordTodayOutput, updateStatusFields } = require("./status-utils");
const { lockFileForBook, withLock } = require("./process-lock");
const { cleanNovelText, readForbiddenWords, safeFileName } = require("./text-utils");
const FORBIDDEN_FILE = "\u8fdd\u7981\u8bcd.txt";
const FEISHU_FILE = "\u98de\u4e66\u63a5\u53e3\u548c\u94fe\u63a5.txt";
const RESOURCE_ID_FILE = "\u9009\u62e9\u8d44\u6e90id.txt";
const DEEPSEEK_FILE = "DeepSeek\u63a5\u53e3.txt";
const TAG_COMPLIANCE_FILE = "\u5e7f\u544a\u6807\u7b7e\u5408\u89c4\u89c4\u5219.txt";

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonFile(file, value) {
  ensureDir(path.dirname(file));
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(temp, file);
}

async function labelsForBook(bookId, book, novelText, stateDirectory) {
  const cacheFile = path.join(stateDirectory || dataDir, "tag_cache.json");
  const cache = readJsonFile(cacheFile, {});
  const forbiddenWords = readForbiddenWords(path.join(rootDir, FORBIDDEN_FILE));
  const labels = await selectLabelsWithFallback({
    bookName: book.name,
    description: book.description,
    novelText,
    forbiddenWords,
    configText: readTextFile(DEEPSEEK_FILE, false),
    customRulesText: readTextFile(TAG_COMPLIANCE_FILE, false),
  });
  cache[bookId] = labels;
  writeJsonFile(cacheFile, cache);
  return labels;
}

function isPendingOutputError(error) {
  return error?.code === "PENDING_OUTPUT_RECOVERY";
}

function updatePendingStatus(stateDirectory) {
  if (!stateDirectory) updateStatusFields({ pendingFeishuCount: listPendingFeishu().length });
}

function hasOutputDuplicate(values, bookId, bookName, feishuBookName, { force, stateDirectory }) {
  return !force && (hasBookNameInRows(values, bookName)
    || hasBookNameInRows(values, feishuBookName)
    || (stateDirectory && buildCompletedBookIndex(values).ids.has(String(bookId))));
}

function novelPaths(bookName, stateDirectory) {
  const base = safeFileName(bookName);
  let number = 0;
  let bookFile;
  let movableFile;
  do {
    const fileName = base + (number ? "-" + number : "") + ".txt";
    bookFile = path.join(novelOriginalDir, fileName);
    movableFile = path.join(movableNovelDir, fileName);
    number += 1;
  } while (stateDirectory && (fs.existsSync(bookFile) || fs.existsSync(movableFile)));
  return { bookFile, movableFile };
}

function saveNovelText(file, text, preserve) {
  if (!preserve) {
    fs.writeFileSync(file, text, "utf8");
    return;
  }
  try {
    fs.writeFileSync(file, text, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST" || fs.readFileSync(file, "utf8") !== text) throw error;
  }
}

function exactOutputRowIndex(values, task) {
  return (values || []).findIndex((row) => (
    String((row || [])[1] || "").trim() === String(task.writeBookName || "").trim()
    && String((row || [])[5] || "").trim() === String(task.startPage || "").trim()
    && String((row || [])[6] || "").trim() === String(task.startParam || "").trim()
  ));
}

function pendingOutputError(task, error) {
  if (isPendingOutputError(error)) return error;
  const wrapped = new Error(`推广链接已生成，后续待恢复：${task.bookId}，${error?.message || error}`, { cause: error });
  wrapped.code = "PENDING_OUTPUT_RECOVERY";
  wrapped.bookId = String(task.bookId);
  return wrapped;
}

async function completePendingOutput(task, { stateDirectory } = {}) {
  let pending = readPendingFeishu(task.bookId, stateDirectory) || task;
  try {
    const recordedRow = Number(pending.row);
    // The retired final step may have left a checkpoint after both required outputs were complete.
    let row = pending.novelSavedAt && pending.feishuWrittenAt && Number.isSafeInteger(recordedRow) && recordedRow >= 2
      ? recordedRow : null;
    let recovered = Boolean(row);
    if (!row) {
      const feishu = await resolveFeishu(path.join(rootDir, FEISHU_FILE));
      const values = await readValues(feishu, `${feishu.sheetId}!A:G`);
      const exactIndex = exactOutputRowIndex(values, pending);
      if (exactIndex >= 1) {
        row = exactIndex + 1;
        recovered = true;
        if (!pending.feishuWrittenAt) {
          pending = savePendingFeishu({ ...pending, row, feishuWrittenAt: new Date().toISOString() }, stateDirectory);
          log(`检测到飞书已存在同一推广结果，继续恢复后续步骤：${pending.bookId}`);
        }
      } else {
        const duplicate = hasOutputDuplicate(values, pending.bookId, pending.bookName, pending.feishuBookName,
          { force: pending.force, stateDirectory });
        if (duplicate) {
          log(`飞书已有重复书名，推广后恢复任务标记完成并跳过：${pending.bookName} / ${pending.bookId}`);
          removePendingFeishu(pending.bookId, stateDirectory);
          updatePendingStatus(stateDirectory);
          return { bookId: pending.bookId, bookName: pending.bookName, duplicateSkipped: true, startPage: pending.startPage, startParam: pending.startParam };
        }

        row = firstEmptyAtoGRow(values);
        await writeValues(feishu, `${feishu.sheetId}!A${row}:G${row}`, [
          buildCompleteFeishuRow({
            date: pending.date,
            bookName: pending.writeBookName,
            labelText: pending.labelText,
            startPage: pending.startPage,
            startParam: pending.startParam,
          }),
        ]);
        pending = savePendingFeishu({ ...pending, row, feishuWrittenAt: new Date().toISOString() }, stateDirectory);
        log(`飞书完整信息已写入：${feishu.sheetId}!A${row}:G${row}，书名：${pending.writeBookName}`);
        if (!stateDirectory) {
          try { recordTodayOutput(pending.bookId, pending.writeBookName); } catch (error) { log(`今日出书计数更新失败：${error.message}`); }
        }
      }
    }
    if (recovered && !stateDirectory) ensureTodayOutput(pending.bookId, pending.writeBookName);

    if (!pending.novelSavedAt) {
      ensureDir(novelOriginalDir);
      ensureDir(movableNovelDir);
      saveNovelText(pending.bookFile, pending.novelText, stateDirectory);
      saveNovelText(pending.movableFile, pending.novelText, stateDirectory);
      pending = savePendingFeishu({ ...pending, novelSavedAt: new Date().toISOString() }, stateDirectory);
      log(`小说文本已保存：${pending.bookFile}`);
    }

    removePendingFeishu(pending.bookId, stateDirectory);
    updatePendingStatus(stateDirectory);
    return {
      bookId: pending.bookId,
      bookName: pending.bookName,
      row,
      bookFile: pending.bookFile,
      movableFile: pending.movableFile,
      labels: pending.labels,
      startPage: pending.startPage,
      startParam: pending.startParam,
      outputCompleted: true,
      recovered: Boolean(task.feishuWrittenAt || recovered),
    };
  } catch (error) {
    updatePendingStatus(stateDirectory);
    throw pendingOutputError(pending, error);
  }
}

async function retryPendingOutputs(options = {}) {
  const tasks = listPendingFeishu(options.stateDirectory);
  if (tasks.length) log(`发现推广后待恢复任务 ${tasks.length} 本`);
  const results = [];
  for (const task of tasks) {
    if (options.shouldContinue && !options.shouldContinue()) break;
    try {
      results.push(await processBook(task.bookId, null, options));
    } catch (error) {
      log(`推广后待恢复仍未完成：${task.bookId}，原因：${error.message}`);
    }
  }
  updatePendingStatus(options.stateDirectory);
  return results;
}

async function recoverDedicatedReferral(task, existingPageContext, options) {
  const browser = existingPageContext || await openContext();
  try {
    const latest = await waitLatestReferral(browser.page, browser.origin, task.bookName, { bookId: task.bookId });
    const id = String(latest?.startParam || "").match(/(?:^|[?&])bookId=(\d+)\b/i)?.[1];
    if (!latest?.startPage || id !== String(task.bookId)) {
      throw new Error("推广已提交，暂未读取到对应书籍的启动参数：" + task.bookId);
    }
    const complete = savePendingFeishu({ ...task, startPage: latest.startPage, startParam: latest.startParam }, options.stateDirectory);
    return await completePendingOutput(complete, options);
  } catch (error) {
    throw pendingOutputError(task, error);
  } finally {
    if (!existingPageContext) await browser.context.close().catch(() => {});
  }
}

async function processBookUnlocked(bookId, existingPageContext, options = {}) {
  const { stateDirectory } = options;
  const pending = readPendingFeishu(bookId, stateDirectory);
  if (pending) {
    log(`继续推广后待恢复任务：${bookId}`);
    if (stateDirectory && (!pending.startPage || !pending.startParam)) {
      return recoverDedicatedReferral(pending, existingPageContext, options);
    }
    return completePendingOutput(pending, options);
  }
  if (options.recoverOnly) return { bookId, pendingMissing: true };
  const ownContext = !existingPageContext;
  const { context, page, origin } = existingPageContext || (await openContext());
  try {
    log(`开始处理书籍：${bookId}`);
    await searchBookAndOpenInfo(page, origin, bookId);
    const book = await extractBookInfo(page);
    if (!book.name) throw new Error(`未读取到书名：${bookId}`);

    const feishu = await resolveFeishu(path.join(rootDir, FEISHU_FILE));
    const existingValues = await readValues(feishu, `${feishu.sheetId}!A:G`);
    const feishuBookName = typeof toFeishuBookName === "function" ? toFeishuBookName(book.name) : book.name;
    if (hasOutputDuplicate(existingValues, bookId, book.name, feishuBookName, options)) {
      log(`飞书已有重复书名，跳过写入并标记完成：${book.name} / ${bookId}`);
      return { bookId, bookName: book.name, duplicateSkipped: true };
    }

    const chapters = await listChapters(page);
    const downloadable = pickDownloadableChapters(chapters);
    if (!downloadable.length) throw new Error(`没有可下载章节：${book.name}`);

    const parts = [];
    for (const chapter of downloadable) {
      log(`读取章节：${chapter.title}`);
      parts.push(await readChapterText(page, origin, chapter.href));
    }

    const novelText = cleanNovelText(parts.join("\n"));
    const { bookFile, movableFile } = novelPaths(book.name, stateDirectory);

    const labels = await labelsForBook(bookId, book, novelText, stateDirectory);
    const labelText = formatFeishuLabel(feishuBookName, labels);

    await searchBookAndOpenInfo(page, origin, bookId);
    const refreshedChapters = await listChapters(page);
    const firstReferral = refreshedChapters.find((chapter) => chapter.referralHref)?.referralHref;
    if (!firstReferral) throw new Error(`没有找到第1章获取推广链接入口：${book.name}`);
    await openFirstChapterReferral(page, origin, firstReferral);
    await createReferralLink(page, readTextFile(RESOURCE_ID_FILE));
    log("推广链接已生成");

    const pendingTask = {
      bookId,
      bookName: book.name,
      feishuBookName,
      writeBookName: feishuBookName,
      date: todayChinaDate(),
      labelText,
      labels,
      novelText,
      bookFile,
      movableFile,
      force: Boolean(options.force),
    };
    if (stateDirectory) {
      // Save the confirmed referral before any later network read, so a retry does not submit it again.
      const saved = savePendingFeishu(pendingTask, stateDirectory);
      return await recoverDedicatedReferral(saved, { context, page, origin }, options);
    }

    const latest = await waitLatestReferral(page, origin, book.name, { bookId });
    if (!latest?.startPage || !latest?.startParam) throw new Error(`未读取到最新推广链接启动页/参数：${book.name}`);

    const values = await readValues(feishu, `${feishu.sheetId}!A:G`);
    if (hasOutputDuplicate(values, bookId, book.name, feishuBookName, options)) {
      log(`飞书已有重复书名，跳过写入并标记完成：${book.name} / ${bookId}`);
      return { bookId, bookName: book.name, duplicateSkipped: true, bookFile, movableFile, labels, startPage: latest.startPage, startParam: latest.startParam };
    }
    const writeBookName = options.force ? nextManualBookName(values, feishuBookName) : feishuBookName;
    const task = savePendingFeishu({
      ...pendingTask,
      writeBookName,
      startPage: latest.startPage,
      startParam: latest.startParam,
    }, stateDirectory);
    updatePendingStatus(stateDirectory);
    log(`推广后待恢复点已保存：${bookId}`);
    return await completePendingOutput(task, options);
  } catch (error) {
    const errorDirectory = stateDirectory ? path.join(stateDirectory, "failed_logs") : failedDir;
    ensureDir(errorDirectory);
    fs.writeFileSync(path.join(errorDirectory, `${bookId}-${Date.now()}.txt`), error.stack || error.message, "utf8");
    throw error;
  } finally {
    if (ownContext) await context.close().catch(() => {});
  }
}

async function processBook(bookId, existingPageContext, options = {}) {
  const locked = await withLock(lockFileForBook(bookId), { kind: "book", bookId }, async () => processBookUnlocked(bookId, existingPageContext, options));
  if (!locked.acquired) {
    log(`书籍正在被其他进程处理，跳过本次：${bookId}，PID：${locked.lock.activePid || "unknown"}`);
    return { bookId, lockedSkipped: true, activePid: locked.lock.activePid };
  }
  return locked.result;
}

if (require.main === module) {
  const bookId = process.argv[2];
  if (!bookId) {
    console.error("用法：node src\\run-book.js <书籍ID>");
    process.exit(1);
  }
  const { withBrowserTask } = require("./browser-task-queue");
  withBrowserTask("manual-book", () => processBook(bookId, null, { force: true })).catch((error) => {
    log(`处理失败：${error.stack || error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { completePendingOutput, isPendingOutputError, processBook, retryPendingOutputs };
