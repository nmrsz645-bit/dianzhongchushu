const assert = require("assert");
const https = require("https");
const { EventEmitter } = require("events");
const { requestJson } = require("../src/feishu-utils");
const { readFeishuSourceBooks } = require("../src/feishu-source");
const { todayChinaDate } = require("../src/platform-utils");

const DAY = "2026-12-05";
const SOURCE = "https://workspace.feishu.cn/sheets/sourceBook";
const CONFIG = "App ID: test_app\nApp Secret: test_secret\nhttps://workspace.feishu.cn/sheets/unrelatedTarget";
const SHEETS = [
  { sheet_id: "third", index: 4, hidden: false },
  { sheet_id: "hidden", index: 0, hidden: true },
  { sheet_id: "board", index: 1, resource_type: "bitable" },
  { sheet_id: "first", index: 2, hidden: false },
];

function fixture({ values = [], valueRanges, sheets = SHEETS, code = 0 } = {}) {
  const calls = [];
  const options = {
    today: DAY,
    readConfig: () => CONFIG,
    request: async (method, url, token, body) => {
      const parsed = new URL(url);
      calls.push({ method, url: parsed, token, body });
      assert.strictEqual(parsed.hostname, "open.feishu.cn");
      if (parsed.pathname.endsWith("/tenant_access_token/internal")) {
        assert.strictEqual(method, "POST", "only token issuance may use POST");
        assert.deepStrictEqual(body, { app_id: "test_app", app_secret: "test_secret" });
        return { code: 0, tenant_access_token: "test-token" };
      }
      assert.strictEqual(method, "GET");
      assert.strictEqual(token, "test-token");
      if (parsed.pathname.endsWith("/sheets/query")) return { code: 0, data: { sheets } };
      assert.strictEqual(parsed.pathname, "/open-apis/sheets/v2/spreadsheets/sourceBook/values_batch_get");
      assert.strictEqual(parsed.searchParams.get("valueRenderOption"), "UnformattedValue");
      assert.strictEqual(body, undefined);
      const ranges = parsed.searchParams.get("ranges").split(",");
      return { code, msg: "test service message", data: {
        valueRanges: valueRanges || ranges.map((range, index) => ({
          range,
          revision: 17,
          values: values.map((row) => Array.isArray(row) ? [row[index * 4]] : null),
        })),
      } };
    },
  };
  return { options, calls };
}

async function withFakeHttps(body, verifyRequest, call) {
  const original = https.request;
  https.request = (options, receive) => {
    const request = new EventEmitter();
    const response = new EventEmitter();
    response.setEncoding = () => {};
    request.end = () => queueMicrotask(() => {
      verifyRequest(options);
      receive(response);
      response.emit("data", body);
      response.emit("end");
    });
    return request;
  };
  try {
    return await call();
  } finally {
    https.request = original;
  }
}

function row(date, bookId) {
  return [date, "", "", "", bookId];
}

async function testMixedDatesAndExactBookIds() {
  const excelDate = 46361;
  const midnight = Date.parse("2026-12-04T16:00:00.000Z");
  const longId = "001234567890123456789";
  const { options, calls } = fixture({ values: [
    row("发布日期", "书籍 ID"),
    row("2026-12-05", "  " + longId + "  "),
    row(excelDate + 0.5, "20002"),
    row(String(excelDate), "20003"),
    row(midnight, "20004"),
    row(String(midnight + 1), "20005"),
    row(midnight / 1000, "20006"),
    row("2026/12/5 9:30", "20007"),
    row("2026年12月5日 10:30:45", "20008"),
    row("2026-12-04T16:00:00Z", "20009"),
    row("2026-12-06T00:00:00+09:00", "20010"),
    row("2026.12.05", "20011"),
    row("20261205", "20012"),
    row(20261205, "20017"),
    row(DAY, Number.MAX_SAFE_INTEGER),
    row(DAY, [{ type: "text", text: "0012345" }, { type: "text", text: "6789012345678" }]),
    row(DAY, longId),
    row(DAY, 20002),
    row(DAY, Number.MAX_SAFE_INTEGER + 1),
    row(DAY, 1_234_567_890_123_456_789),
    row(DAY, "1.234567890123456789e18"),
    row(DAY, ""),
    row(DAY, "123,456"),
    row(DAY, 12.34),
    row(DAY, { value: "20013" }),
    row("2026-02-31", "20014"),
    row("2026-12-05 99:30", "20015"),
    row(midnight - 1, "20016"),
    row(excelDate - 0.01, "20019"),
    row(midnight + 86_400_000, "20020"),
    row("2026-12-06", "20021"),
    row("2026-12-05T00:00:00", "20022"),
    ["2026-12-05", "", "", "id-in-the-wrong-column"],
    null,
  ] });
  const books = await readFeishuSourceBooks(SOURCE, options);
  assert.deepStrictEqual(books, [
    longId, "20002", "20003", "20004", "20005", "20006", "20007", "20008", "20009", "20010",
    "20011", "20012", "20017", String(Number.MAX_SAFE_INTEGER), "00123456789012345678", "20022",
  ].map((id) => ({ id, listedAt: DAY })));
  assert.strictEqual(calls.length, 3);
  assert(calls[1].url.pathname.includes("/sourceBook/sheets/query"));
  assert.strictEqual(calls[2].url.searchParams.get("ranges"), "first!B1:B,first!F1:F");
}

async function testConfiguredColumnsAlignBySheetRow() {
  const aAndE = fixture({ valueRanges: [
    { range: "first!E2:E5", revision: 17, values: [["90001"], ["21001"], ["90002"], ["21002"]] },
    { range: "first!A3:A6", revision: 17, values: [[DAY], null, [DAY], [DAY]] },
  ] });
  assert.deepStrictEqual(await readFeishuSourceBooks(SOURCE, {
    ...aAndE.options, dateColumn: " a ", bookIdColumn: " e ",
  }), [{ id: "21001", listedAt: DAY }, { id: "21002", listedAt: DAY }]);
  assert.strictEqual(aAndE.calls.at(-1).url.searchParams.get("ranges"), "first!A1:A,first!E1:E");

  const reversed = fixture({ valueRanges: [
    { range: "first!A8:A9", values: [["31002"], "31003"] },
    { range: "first!ZZA7:ZZA9", values: [[DAY], [DAY], [DAY]] },
  ] });
  assert.deepStrictEqual(await readFeishuSourceBooks(SOURCE, {
    ...reversed.options, dateColumn: "zza", bookIdColumn: "A",
  }), [{ id: "31002", listedAt: DAY }]);
  assert.strictEqual(reversed.calls.at(-1).url.searchParams.get("ranges"), "first!ZZA1:ZZA,first!A1:A");

  const empty = fixture({ valueRanges: [{ range: "first!E3:E3", values: [["21001"]] }, { range: "" }] });
  assert.deepStrictEqual(await readFeishuSourceBooks(SOURCE, {
    ...empty.options, dateColumn: "A", bookIdColumn: "E",
  }), []);
}

async function testExplicitSheetAndWikiSource() {
  const { options, calls } = fixture({ values: [row(DAY, "456789")] });
  const link = "https://workspace.feishu.cn/wiki/wikiNotice";
  const books = await withFakeHttps(JSON.stringify({ code: 0, data: { node: { obj_type: "sheet", obj_token: "sourceBook" } } }),
    (requestOptions) => {
      assert.strictEqual(requestOptions.method, "GET");
      assert.strictEqual(requestOptions.path, "/open-apis/wiki/v2/spaces/get_node?token=wikiNotice");
      assert.strictEqual(requestOptions.headers.Authorization, "Bearer test-token");
    },
    () => readFeishuSourceBooks(link + "?from=source&sheet=hidden#preview", options));
  assert.deepStrictEqual(books, [{ id: "456789", listedAt: DAY }]);
  assert.strictEqual(calls.at(-1).url.searchParams.get("ranges"), "hidden!B1:B,hidden!F1:F");
}

async function testSheetErrorsAndReadFailure() {
  const missing = fixture();
  await assert.rejects(readFeishuSourceBooks(SOURCE + "?sheet=missing", missing.options), /指定的工作表不存在/);
  assert.strictEqual(missing.calls.length, 2);
  await assert.rejects(readFeishuSourceBooks(SOURCE + "?sheet=board", fixture().options), /不是普通电子表格/);
  await assert.rejects(readFeishuSourceBooks(SOURCE + "?sheet=", fixture().options), /有效的工作表/);
  await assert.rejects(readFeishuSourceBooks(SOURCE, fixture({ sheets: [{ sheet_id: "hidden", hidden: true }] }).options), /没有可见的工作表/);
  await assert.rejects(readFeishuSourceBooks(SOURCE, fixture({ code: 90202 }).options), (error) => {
    assert.match(error.message, /读取飞书来源书籍失败（飞书错误码 90202）/);
    assert(!error.message.includes("test service message"));
    return true;
  });
}

async function testRejectsSameDestinationSheetButAllowsDifferentSheetInWorkbook() {
  const config = CONFIG.replace("/sheets/unrelatedTarget", "/sheets/sourceBook?sheet=first");
  const same = fixture();
  await assert.rejects(readFeishuSourceBooks(SOURCE + "?sheet=third", { ...same.options, readConfig: () => config }),
    /来源和出书目标不能是同一个工作表/);
  assert.strictEqual(same.calls.length, 2, "must stop before reading any source cells");

  const different = fixture({ values: [row(DAY, "456789")] });
  assert.deepStrictEqual(await readFeishuSourceBooks(SOURCE + "?sheet=first", {
    ...different.options,
    readConfig: () => config,
  }), [{ id: "456789", listedAt: DAY }]);
  assert.strictEqual(different.calls.at(-1).url.searchParams.get("ranges"), "first!B1:B,first!F1:F");

  const hidden = fixture({ sheets: [{ sheet_id: "hidden", hidden: true }] });
  await assert.rejects(readFeishuSourceBooks(SOURCE + "?sheet=hidden", { ...hidden.options, readConfig: () => config }),
    /来源和出书目标不能是同一个工作表/);
  assert.strictEqual(hidden.calls.length, 2);
}

async function testRejectsSameSheetWhenDestinationIsWikiAlias() {
  const { options, calls } = fixture({ sheets: [{ sheet_id: "first", index: 0 }] });
  const config = CONFIG.replace("/sheets/unrelatedTarget", "/wiki/destinationAlias");
  await withFakeHttps(JSON.stringify({ code: 0, data: { node: { obj_type: "sheet", obj_token: "sourceBook" } } }),
    (requestOptions) => {
      assert.strictEqual(requestOptions.path, "/open-apis/wiki/v2/spaces/get_node?token=destinationAlias");
      assert.strictEqual(requestOptions.headers.Authorization, "Bearer test-token");
    },
    () => assert.rejects(readFeishuSourceBooks(SOURCE, { ...options, readConfig: () => config }),
      /来源和出书目标不能是同一个工作表/));
  assert.strictEqual(calls.length, 2);
}

async function testCalendarDefaultsAndValidation() {
  const today = todayChinaDate();
  const { options } = fixture({ values: [row(today, "123456")] });
  delete options.today;
  assert.deepStrictEqual(await readFeishuSourceBooks(SOURCE, options), [{ id: "123456", listedAt: today }]);

  const unused = fixture();
  await assert.rejects(readFeishuSourceBooks(SOURCE, { ...unused.options, today: "2026-02-30" }), /有效的 YYYY-MM-DD/);
  await assert.rejects(readFeishuSourceBooks("https://workspace.feishu.cn/base/notSheet", unused.options), /电子表格/);
  await assert.rejects(readFeishuSourceBooks(SOURCE, { ...unused.options, dateColumn: "A1" }), /英文字母/);
  await assert.rejects(readFeishuSourceBooks(SOURCE, { ...unused.options, dateColumn: "F" }), /不能相同/);
  assert.strictEqual(unused.calls.length, 0);

  const inconsistent = fixture({ valueRanges: [
    { range: "first!B1:B", revision: 18, values: [[today]] },
    { range: "first!F1:F", revision: 19, values: [["123456"]] },
  ] });
  await assert.rejects(readFeishuSourceBooks(SOURCE, inconsistent.options), /飞书来源单元格返回异常/);
}

async function testInvalidApiResponseRejectsWithoutLeakingBody() {
  const body = "<html>test-sensitive-body</html>";
  await withFakeHttps(body, () => {}, async () => {
    await assert.rejects(requestJson("GET", "https://open.feishu.cn/open-apis/test"), (error) => {
      assert.match(error.message, /无效的 JSON 响应/);
      assert(!error.message.includes("test-sensitive-body"));
      return true;
    });
  });
}

(async () => {
  await testMixedDatesAndExactBookIds();
  await testConfiguredColumnsAlignBySheetRow();
  await testExplicitSheetAndWikiSource();
  await testSheetErrorsAndReadFailure();
  await testRejectsSameDestinationSheetButAllowsDifferentSheetInWorkbook();
  await testRejectsSameSheetWhenDestinationIsWikiAlias();
  await testCalendarDefaultsAndValidation();
  await testInvalidApiResponseRejectsWithoutLeakingBody();
  console.log("feishu-source tests passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
