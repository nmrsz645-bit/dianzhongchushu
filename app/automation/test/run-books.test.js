const assert = require("assert");
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dz-run-books-"));
const sourceDir = path.join(__dirname, "..", "src");
const bookIds = ["1000000000000000001", "22", "33", "44", "55", "66"];
const messages = [];
let processOne;

function mockModule(name, exports) {
  const resolved = require.resolve(path.join(sourceDir, name));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

mockModule("logger.js", { log: (message) => messages.push(message) });
mockModule("paths.js", {
  dataDir: path.join(tempDir, "data"),
  ensureDir: (dir) => fs.mkdirSync(dir, { recursive: true }),
});
mockModule("run-book.js", { processBook: (...args) => processOne(...args) });

const { parseBookIds, runBooks } = require("../src/run-books");

function readResult(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function statuses(state) {
  return state.items.map((item) => item.status);
}

async function testSequentialBatchResults() {
  const file = path.join(tempDir, "batch", "first.json");
  const outcomes = [
    { outputCompleted: true },
    { lockedSkipped: true },
    { duplicateSkipped: true },
    Object.assign(new Error("推广链接已生成，后续待恢复：飞书写入失败"), { code: "PENDING_OUTPUT_RECOVERY" }),
    { outputCompleted: true },
    {},
  ];
  const expectedStatuses = ["success", "skipped", "skipped", "failed", "success", "failed"];
  let count = 0;
  processOne = async (bookId, context, options) => {
    const index = count++;
    const state = readResult(file);
    assert.strictEqual(state.status, "running");
    assert.strictEqual(state.workerPid, process.pid);
    assert(Number.isFinite(Date.parse(state.workerStartedAt)));
    assert.deepStrictEqual(statuses(state), [
      ...expectedStatuses.slice(0, index), "running", ...bookIds.slice(index + 1).map(() => "queued"),
    ]);
    assert.strictEqual(bookId, bookIds[index]);
    assert.strictEqual(context, null);
    assert.deepStrictEqual(options, { force: true });
    if (outcomes[index] instanceof Error) throw outcomes[index];
    return outcomes[index];
  };

  const state = await runBooks(bookIds, {
    resultFile: file,
    execute: async (work) => {
      const queued = readResult(file);
      assert.strictEqual(queued.status, "queued");
      assert(queued.createdAt);
      assert.strictEqual(queued.startedAt, null);
      assert.strictEqual(queued.finishedAt, null);
      assert.deepStrictEqual(statuses(queued), bookIds.map(() => "queued"));
      assert.deepStrictEqual(queued.items.map((item) => item.bookId), bookIds);
      await work();
    },
  });

  assert.strictEqual(state.status, "completed");
  assert(state.startedAt && state.finishedAt);
  assert.deepStrictEqual(statuses(state), expectedStatuses);
  assert.match(state.items[1].reason, /其他任务处理/);
  assert.match(state.items[2].reason, /飞书已有/);
  assert.match(state.items[3].reason, /飞书写入失败/);
  assert.strictEqual(state.items[4].reason, "");
  assert.match(state.items[5].reason, /没有收到完整出书结果/);
  assert(!messages.some((message) => message.includes("批量处理完成：22")));
  assert.deepStrictEqual(readResult(file), state);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ["first.json"]);
}

async function testQueueFailureBeforeWork() {
  const file = path.join(tempDir, "batch", "failed.json");
  const failure = new Error("等待浏览器资格时停止");
  await assert.rejects(
    runBooks([bookIds[0]], {
      resultFile: file,
      execute: async () => { throw failure; },
    }),
    (error) => error === failure
  );
  const state = readResult(file);
  assert.strictEqual(state.status, "failed");
  assert.strictEqual(state.startedAt, null);
  assert(state.finishedAt);
  assert.strictEqual(state.reason, failure.message);
  assert.deepStrictEqual(statuses(state), ["skipped"]);
  assert.match(state.items[0].reason, /任务未执行/);
}

async function testDefaultWritesUniqueFiles() {
  processOne = async () => ({ outputCompleted: true });
  await runBooks([bookIds[0]]);
  await runBooks([bookIds[0]]);
  const directory = path.join(tempDir, "data", "manual-batches");
  const reports = fs.readdirSync(directory);
  assert.strictEqual(reports.length, 2);
  for (const report of reports) {
    assert.match(report, /^\d{8}-\d{6}-\d{3}-[a-f0-9]{12}$/);
    assert.strictEqual(readResult(path.join(directory, report, "result.json")).status, "completed");
  }
}

function testInterruptedWorkerDoesNotClaimCompletion() {
  const inputFile = path.join(tempDir, "cli-ids.txt");
  const hooksFile = path.join(tempDir, "cli-fixtures.js");
  fs.writeFileSync(inputFile, bookIds.slice(0, 3).join("\r\n"), "utf8");
  fs.writeFileSync(hooksFile, [
    'const path = require("path");',
    `const sourceDir = ${JSON.stringify(sourceDir)};`,
    'function mock(name, exports) {',
    '  const filename = require.resolve(path.join(sourceDir, name));',
    '  require.cache[filename] = { id: filename, filename, loaded: true, exports };',
    '}',
    'mock("logger.js", { log: () => {} });',
    'mock("browser-task-queue.js", {',
    '  withBrowserTask: (type, work) => {',
    '    if (type !== "manual-batch") throw new Error("Unexpected browser task");',
    '    if (process.env.DZ_BATCH_TEST_EXIT === "queued") process.exit(23);',
    '    return work();',
    '  },',
    '});',
    'mock("run-book.js", {',
    '  processBook: async (id) => {',
    '    if (id === "22") process.exit(24);',
    '    return { outputCompleted: true };',
    '  },',
    '});',
  ].join("\n"), "utf8");

  for (const [phase, code, expected] of [
    ["queued", 23, ["queued", "queued", "queued"]],
    ["running", 24, ["success", "running", "queued"]],
  ]) {
    const resultFile = path.join(tempDir, "cli-" + phase + ".json");
    const child = spawnSync(process.execPath, ["--require", hooksFile, path.join(sourceDir, "run-books.js"), inputFile, resultFile], {
      env: { ...process.env, DZ_BATCH_TEST_EXIT: phase },
      encoding: "utf8",
    });
    assert.ifError(child.error);
    assert.strictEqual(child.status, code, child.stderr);
    const state = readResult(resultFile);
    assert.strictEqual(state.workerPid, child.pid);
    assert.strictEqual(state.status, phase);
    assert.strictEqual(state.finishedAt, null);
    assert.deepStrictEqual(statuses(state), expected);
  }
}

(async () => {
  try {
    assert.deepStrictEqual(parseBookIds("\uFEFF1000000000000000001\r\n nope\n 22 \n22"), bookIds.slice(0, 2));
    await testSequentialBatchResults();
    await testQueueFailureBeforeWork();
    await testDefaultWritesUniqueFiles();
    testInterruptedWorkerDoesNotClaimCompletion();
    console.log("run-books tests passed");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
