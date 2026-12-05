const assert = require("node:assert/strict");
const { runInNewContext } = require("node:vm");
const { readPaidRankingBooks } = require("../src/paid-ranking");

const origin = "https://ranking.test.invalid";

function element(text = "", { attributes = {}, classList = [], dataset = {}, one = {}, many = {} } = {}) {
  return {
    textContent: text,
    innerText: text,
    dataset,
    classList: { contains: (name) => classList.includes(name) },
    getAttribute: (name) => attributes[name] ?? null,
    querySelector: (selector) => one[selector] ?? null,
    querySelectorAll: (selector) => many[selector] ?? [],
  };
}

function makeDocument(snapshot) {
  const rows = (snapshot.rows ?? []).map(([rank, info, idClass = true]) => ({
    cells: [
      element(String(rank), { one: { ".rank-num": element(String(rank)) } }),
      element("not the novel information column"),
      element(info, { one: idClass ? { ".book-id": element(info) } : {} }),
    ],
  }));
  const next = element("下一页", {
    classList: snapshot.disabled ? ["disabled"] : [],
    one: { a: element("下一页") },
  });
  const pagination = element("", {
    one: { "li.page-number.active": element(String(snapshot.page ?? 1)), "li.page-next": next },
    many: { "li.page-number": (snapshot.pages ?? [1]).map((index) => element(String(index))) },
  });
  const container = element("", {
    one: { ".fixed-table-loading": element(), ".fixed-table-pagination": pagination },
  });
  const table = element("", {
    one: { "tbody .no-records-found": snapshot.empty ? element("没有找到匹配的记录") : null },
    many: {
      "thead th": ["weight", "bookCover", "book_info_text"].map((field) => element("", { dataset: { field } })),
      "tbody tr[data-index]": rows,
    },
  });
  table.closest = () => container;
  return element("", { one: {
    ".nav-rank-tabs li.active a": element(snapshot.tab ?? "当日实时榜单"),
    "#table": table,
  } });
}

function fakePage(snapshots, { login = false } = {}) {
  let active = 0;
  const visits = [];
  const cancelledSnapshots = [];
  return {
    visits,
    cancelledSnapshots,
    nextClicks: 0,
    async goto(url, options) {
      assert.equal(options.waitUntil, "commit");
      visits.push(url);
    },
    url() { return login ? origin + "/admin/index/login?url=ranking" : visits.at(-1); },
    locator(selector) {
      assert.equal(selector, ".bootstrap-table:has(#table) .fixed-table-pagination li.page-next a");
      return { click: async () => { active += 1; this.nextClicks += 1; } };
    },
    async waitForFunction(predicate, previous) {
      const target = snapshots[active];
      assert(target, "unexpected wrapped page");
      if (previous) {
        const stale = runInNewContext("(" + predicate + ")(previous)", {
          document: makeDocument({ ...snapshots[active - 1], page: target.page }),
          getComputedStyle: () => ({ display: "none" }),
          previous,
        });
        cancelledSnapshots.push(stale === false);
      }
      const value = runInNewContext("(" + predicate + ")(previous)", {
        document: makeDocument(target),
        getComputedStyle: () => ({ display: "none" }),
        previous,
      });
      if (!value) {
        const error = new Error("fixture wait timed out");
        error.name = "TimeoutError";
        throw error;
      }
      return {
        async jsonValue() { return JSON.parse(JSON.stringify(value)); },
        async dispose() {},
      };
    },
  };
}

async function main() {
  const limited = fakePage([{ page: 1, pages: [1, 2], rows: [
    [1, "ID: 1000000000000000123"],
    [2, "ID: bad"],
    [3, "ID: 1000000000000000123"],
    [4, "fixture title\nID：777\nanother field", false],
    [5, "ID: 888"],
  ] }]);
  assert.deepEqual(await readPaidRankingBooks(limited, origin, 4), [
    { id: "1000000000000000123", rank: 1 },
    { id: "777", rank: 4 },
  ]);
  assert.deepEqual(limited.visits, [origin + "/admin/bookshort/rank/index"]);
  assert.equal(limited.nextClicks, 0);

  const paged = fakePage([
    { page: 1, pages: [1, 2, 3], rows: [[2, "ID: 200"], [1, "ID: 100"]] },
    { page: 2, pages: [1, 2, 3], rows: [[3, "ID: 100"], [4, "ID: 400"], [6, "ID: 600"]] },
  ]);
  assert.deepEqual(await readPaidRankingBooks(paged, origin, 5), [
    { id: "100", rank: 1 }, { id: "200", rank: 2 }, { id: "400", rank: 4 },
  ]);
  assert.equal(paged.nextClicks, 1);
  assert.deepEqual(paged.cancelledSnapshots, [true]);

  // The live server repeats IDs on its second page with different displayed ranks.
  // Its last numeric page still has an apparently enabled next arrow.
  const repeated = fakePage([
    { page: 1, pages: [1, 2], rows: [[1, "ID: 100"], [2, "ID: 200"]] },
    { page: 2, pages: [1, 2], rows: [[501, "ID: 100"], [502, "ID: 200"]] },
  ]);
  assert.deepEqual(await readPaidRankingBooks(repeated, origin, 800), [
    { id: "100", rank: 1 }, { id: "200", rank: 2 },
  ]);
  assert.equal(repeated.nextClicks, 1);

  assert.deepEqual(await readPaidRankingBooks(fakePage([{ empty: true }]), origin, 10), []);
  await assert.rejects(readPaidRankingBooks(fakePage([{ tab: "昨日排行", empty: true }]), origin, 10), /当日实时榜单/);
  await assert.rejects(readPaidRankingBooks(fakePage([], { login: true }), origin, 10), /登录失效/);
  await assert.rejects(readPaidRankingBooks(fakePage([]), origin, 0), /正整数/);
  console.log("paid-ranking tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
