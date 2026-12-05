const fs = require("fs");
const path = require("path");
const { randomBytes } = require("crypto");
const { log } = require("./logger");
const { dataDir, ensureDir } = require("./paths");
const { processBook } = require("./run-book");

function parseBookIds(text) {
  const seen = new Set();
  return String(text || "").split(/\r?\n/).map((line) => line.trim()).filter((id) => /^\d+$/.test(id) && !seen.has(id) && seen.add(id));
}

function writeBatchResult(file, state) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function failureReason(error) {
  return String(error?.message || error || "未知错误").trim()
    .replace(/([?&](?:key|token|access_token|app_secret)=)[^&#\s]+/gi, "$1[已隐藏]")
    .split(/\r?\n/, 1)[0].slice(0, 500) || "未知错误";
}

function defaultResultFile(now) {
  const [date, time] = now.toISOString().slice(0, -1).split("T");
  const stamp = `${date.replace(/-/g, "")}-${time.replace(/:/g, "").replace(".", "-")}`;
  const job = `${stamp}-${randomBytes(6).toString("hex")}`;
  return path.join(dataDir, "manual-batches", job, "result.json");
}

async function runBooks(bookIds, { resultFile, execute = (work) => work() } = {}) {
  const now = new Date();
  const file = resultFile ? path.resolve(resultFile) : defaultResultFile(now);
  ensureDir(path.dirname(file));
  const state = {
    status: "queued",
    createdAt: now.toISOString(),
    startedAt: null,
    finishedAt: null,
    reason: "",
    workerPid: process.pid,
    workerStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    items: bookIds.map((bookId) => ({ bookId: String(bookId), status: "queued", reason: "" })),
  };
  writeBatchResult(file, state);

  try {
    log(`批量任务结果文件：${file}`);
    await execute(async () => {
      state.status = "running";
      state.startedAt = new Date().toISOString();
      writeBatchResult(file, state);

      for (const item of state.items) {
        item.status = "running";
        writeBatchResult(file, state);
        log(`批量处理开始：${item.bookId}`);

        let detail = "";
        try {
          const result = await processBook(item.bookId, null, { force: true });
          if (result?.lockedSkipped) {
            item.status = "skipped";
            item.reason = "这本书正在被其他任务处理";
          } else if (result?.duplicateSkipped) {
            item.status = "skipped";
            item.reason = "飞书已有该书的结果";
          } else if (result?.outputCompleted) {
            item.status = "success";
          } else {
            throw new Error("没有收到完整出书结果");
          }
        } catch (error) {
          item.status = "failed";
          item.reason = failureReason(error);
          detail = error?.stack || item.reason;
        }

        writeBatchResult(file, state);
        const label = { success: "完成", failed: "失败", skipped: "跳过" }[item.status];
        const reason = detail || item.reason;
        log(`批量处理${label}：${item.bookId}${reason ? `，${reason}` : ""}`);
      }
    });
    state.status = "completed";
    state.finishedAt = new Date().toISOString();
    writeBatchResult(file, state);
  } catch (error) {
    state.status = "failed";
    state.finishedAt = new Date().toISOString();
    state.reason = failureReason(error);
    for (const item of state.items) {
      if (item.status === "queued") {
        item.status = "skipped";
        item.reason = `任务未执行：${state.reason}`;
      } else if (item.status === "running") {
        item.status = "failed";
        item.reason = `任务中断，结果未确认：${state.reason}`;
      }
    }
    try {
      writeBatchResult(file, state);
    } catch (writeError) {
      console.error(`写入批量任务结果失败：${failureReason(writeError)}`);
    }
    throw error;
  }

  return state;
}

async function runFromCommandLine() {
  const [, , inputFile, resultFile] = process.argv;
  if (!inputFile || !fs.existsSync(inputFile)) {
    throw new Error("用法：node src\\run-books.js <每行一个书籍ID的文本文件> [结果 JSON 路径]");
  }
  const inputPath = path.resolve(inputFile);
  if (resultFile && path.relative(inputPath, path.resolve(resultFile)) === "") {
    throw new Error("结果 JSON 路径必须与书籍 ID 文本文件不同。");
  }
  const bookIds = parseBookIds(fs.readFileSync(inputPath, "utf8"));
  if (!bookIds.length) throw new Error("没有读取到有效书籍ID。");

  const { withBrowserTask } = require("./browser-task-queue");
  await runBooks(bookIds, { resultFile, execute: (work) => withBrowserTask("manual-batch", work) });
}

if (require.main === module) {
  runFromCommandLine().catch((error) => {
    console.error(error?.stack || error);
    process.exitCode = 1;
  });
}

module.exports = { parseBookIds, runBooks };
