const RANKING_PATH = "/admin/bookshort/rank/index";
const NEXT_PAGE_SELECTOR = ".bootstrap-table:has(#table) .fixed-table-pagination li.page-next a";

function readLoadedRanking(previous) {
  const tab = document.querySelector(".nav-rank-tabs li.active a");
  const table = document.querySelector("#table");
  if (tab?.textContent.trim() !== "当日实时榜单" || !table) return false;

  const headers = [...table.querySelectorAll("thead th")];
  const rankColumn = headers.findIndex((cell) => cell.dataset.field === "weight");
  const bookColumn = headers.findIndex((cell) => cell.dataset.field === "book_info_text");
  if (rankColumn < 0 || bookColumn < 0) return false;

  const container = table.closest(".bootstrap-table");
  const loading = container?.querySelector(".fixed-table-loading");
  if (loading && getComputedStyle(loading).display !== "none") return false;
  const records = [...table.querySelectorAll("tbody tr[data-index]")];
  if (!records.length && !table.querySelector("tbody .no-records-found")) return false;

  const rows = records.flatMap((record) => {
    const rankCell = record.cells[rankColumn];
    const rankText = (rankCell?.querySelector(".rank-num")?.textContent || rankCell?.textContent || "").trim();
    if (!/^\d+$/.test(rankText)) return [];
    const rank = Number(rankText);
    if (!Number.isSafeInteger(rank) || rank < 1) return [];

    const bookCell = record.cells[bookColumn];
    const idText = bookCell?.querySelector(".book-id")?.textContent || bookCell?.innerText || "";
    const id = idText.match(/^\s*ID\s*[:：]\s*(\d+)\s*$/im)?.[1] || null;
    return [{ id, rank }];
  });

  const pagination = container?.querySelector(".fixed-table-pagination");
  const currentPage = Number(pagination?.querySelector("li.page-number.active")?.textContent.trim()) || 1;
  const signature = JSON.stringify(rows);
  if (previous && (currentPage <= previous.currentPage || signature === previous.signature)) return false;

  const next = pagination?.querySelector("li.page-next");
  const nextLink = next?.querySelector("a");
  // The platform's next control can wrap at the end and still looks enabled on the last page.
  const hasLaterPage = [...(pagination?.querySelectorAll("li.page-number") || [])]
    .some((item) => Number(item.textContent.trim()) > currentPage);
  const canAdvance = Boolean(hasLaterPage && nextLink && !next.classList.contains("disabled")
    && next.getAttribute("aria-disabled") !== "true" && nextLink.getAttribute("aria-disabled") !== "true");

  return { rows, currentPage, signature, canAdvance, hasRecords: records.length > 0 };
}

async function waitForRanking(page, previous) {
  const waitError = previous ? "付费书籍榜单翻页后没有读到新的排名。" : "未能确认付费书籍榜单的当日实时榜单和排名列。";
  try {
    const handle = await page.waitForFunction(readLoadedRanking, previous, { timeout: 30000 });
    try {
      return await handle.jsonValue();
    } finally {
      await handle.dispose();
    }
  } catch (error) {
    if (error.name === "TimeoutError") throw new Error(waitError);
    throw error;
  }
}

async function readPaidRankingBooks(page, origin, topCount) {
  if (!Number.isSafeInteger(topCount) || topCount < 1) {
    throw new RangeError("榜单名次数必须是正整数。");
  }
  await page.goto(new URL(RANKING_PATH, origin).href, { waitUntil: "commit", timeout: 30000 });
  if (/\/(?:login|signin)(?:\/|$)/i.test(new URL(page.url()).pathname)) {
    throw new Error("点重后台登录失效，请重新登录后读取付费书籍榜单。");
  }

  const byId = new Map();
  let snapshot = await waitForRanking(page);
  while (true) {
    if (snapshot.hasRecords && !snapshot.rows.length) throw new Error("付费书籍榜单没有可识别的有效排名。");
    for (const { id, rank } of snapshot.rows) {
      if (!id || rank > topCount) continue;
      const existing = byId.get(id);
      if (!existing || rank < existing.rank) byId.set(id, { id, rank });
    }
    if (!snapshot.canAdvance || snapshot.rows.some(({ rank }) => rank >= topCount)) break;
    await page.locator(NEXT_PAGE_SELECTOR).click({ timeout: 12000 });
    snapshot = await waitForRanking(page, { currentPage: snapshot.currentPage, signature: snapshot.signature });
  }

  return [...byId.values()].sort((a, b) => a.rank - b.rank);
}

module.exports = { readPaidRankingBooks };
