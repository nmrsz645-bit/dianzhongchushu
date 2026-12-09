const { parseFeishuConfig, requestJson, resolveSpreadsheetToken } = require("./feishu-utils");
const { readTextFile } = require("./paths");
const { todayChinaDate } = require("./platform-utils");
const { normalizeFeishuColumns } = require("./run-mode");
const { formatChinaTime } = require("./status-utils");

const FEISHU_CONFIG = "飞书接口和链接.txt";
const FEISHU_API = "https://open.feishu.cn/open-apis";
const SPREADSHEET_EPOCH = Date.UTC(1899, 11, 30);
const DAY_MS = 24 * 60 * 60 * 1000;

function cellText(value) {
  if (Array.isArray(value) && value.every((part) => part?.type === "text" && typeof part.text === "string")) {
    return value.map((part) => part.text).join("").trim();
  }
  return typeof value === "string" ? value.trim() : "";
}

function normalizeBookId(value) {
  if (Number.isSafeInteger(value) && value >= 0) return String(value);
  const text = cellText(value);
  return /^\d+$/.test(text) ? text : "";
}

function calendarDate(year, month, day) {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() + 1 !== Number(month) || date.getUTCDate() !== Number(day)) {
    return "";
  }
  return date.toISOString().slice(0, 10);
}

function instantDate(milliseconds) {
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? "" : formatChinaTime(date).slice(0, 10);
}

function numericDate(value) {
  if (!Number.isFinite(value)) return "";
  const magnitude = Math.abs(value);
  if (magnitude >= 100_000_000_000) return instantDate(value);
  if (magnitude >= 100_000_000) return instantDate(value * 1000);
  // A spreadsheet serial is already a calendar day. Its fractional part is the time on that day.
  if (value >= 0 && value < 2_958_466) {
    return new Date(SPREADSHEET_EPOCH + Math.floor(value) * DAY_MS).toISOString().slice(0, 10);
  }
  return "";
}

function sourceDate(value) {
  const text = typeof value === "number" ? String(value) : cellText(value);
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (compact) return calendarDate(compact[1], compact[2], compact[3]);
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return numericDate(Number(text));

  const parts = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日)?(.*)$/.exec(text);
  if (!parts) return "";
  const day = calendarDate(parts[1], parts[2], parts[3]);
  if (!day || !parts[4]) return day;

  const clock = /^(?:T|\s+)(\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i.exec(parts[4]);
  if (!clock) return "";
  const [, hour, minute, second = "00", fraction = "", zone] = clock;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return "";
  if (!zone) return day;
  const instant = Date.parse(`${day}T${hour.padStart(2, "0")}:${minute}:${second}${fraction}${zone.toUpperCase()}`);
  return instantDate(instant);
}

function parseSourceLink(value) {
  let url;
  try {
    url = new URL(String(value || "").trim());
  } catch {
    throw new Error("请填写有效的飞书来源电子表格链接");
  }
  const pathname = url.pathname.replace(/\/$/, "");
  if (url.protocol !== "https:" || url.username || url.password || !/^\/(?:wiki|sheets)\/[a-zA-Z0-9_-]+$/.test(pathname)) {
    throw new Error("飞书来源链接必须是电子表格或知识库中的电子表格链接");
  }
  const sheetId = url.searchParams.get("sheet")?.trim();
  if (url.searchParams.has("sheet") && !sheetId) throw new Error("飞书来源链接没有指定有效的工作表");
  return { fileLink: url.origin + pathname, sheetId };
}

function selectSheet(sheets, sheetId) {
  if (!Array.isArray(sheets)) throw new Error("飞书来源工作表列表返回异常");
  const isSpreadsheet = (sheet) => sheet?.sheet_id && (!sheet.resource_type || sheet.resource_type === "sheet");
  if (sheetId) {
    const sheet = sheets.find((item) => item?.sheet_id === sheetId);
    if (!sheet) throw new Error("飞书来源链接指定的工作表不存在");
    if (!isSpreadsheet(sheet)) throw new Error("飞书来源指定的工作表不是普通电子表格");
    return sheet;
  }
  const visible = sheets.filter((sheet) => isSpreadsheet(sheet) && !sheet.hidden);
  visible.sort((left, right) => (left.index ?? Infinity) - (right.index ?? Infinity));
  if (!visible.length) throw new Error("飞书来源电子表格没有可见的工作表");
  return visible[0];
}

function requireSuccess(result, step) {
  if (result?.code === 0) return result;
  const code = Number.isInteger(result?.code) ? `（飞书错误码 ${result.code}）` : "（返回异常）";
  throw new Error(step + "失败" + code);
}

async function resolveWorkbook(link, token, resolveSpreadsheet, description) {
  try {
    const spreadsheet = await resolveSpreadsheet(link, token);
    if (spreadsheet) return spreadsheet;
  } catch {
    // Return a message about the link without including the remote response or link token.
  }
  throw new Error("无法识别飞书" + description + "电子表格，请检查链接和应用访问权限");
}

function sourceColumns(valueRanges, sheetId, columns) {
  const invalid = () => new Error("飞书来源单元格返回异常");
  if (!Array.isArray(valueRanges) || valueRanges.length !== columns.length) throw invalid();
  const result = new Map();
  let revision;
  for (const valueRange of valueRanges) {
    if (valueRange?.range === "") continue; // An empty range has no values to match.
    const range = typeof valueRange?.range === "string" ? valueRange.range.split("!") : [];
    const match = /^([A-Z]{1,3})([1-9]\d*)?(?::([A-Z]{1,3})(?:[1-9]\d*)?)?$/.exec(range[1] || "");
    const values = valueRange?.values ?? [];
    if (range.length !== 2 || range[0] !== sheetId || !match || !Array.isArray(values)) throw invalid();
    const [, column, row, endColumn = column] = match;
    const startRow = row ? Number(row) : 1;
    if (!columns.includes(column) || column !== endColumn || result.has(column) || !Number.isSafeInteger(startRow + values.length)) {
      throw invalid();
    }
    if (Number.isInteger(valueRange.revision)) {
      if (revision !== undefined && revision !== valueRange.revision) throw invalid();
      revision = valueRange.revision;
    }
    result.set(column, { startRow, values });
  }
  return columns.map((column) => result.get(column) || { startRow: 1, values: [] });
}

async function readFeishuSourceBooks(sourceUrl, {
  today = todayChinaDate(),
  dateColumn,
  bookIdColumn,
  readConfig = () => readTextFile(FEISHU_CONFIG),
  request = requestJson,
  resolveSpreadsheet = resolveSpreadsheetToken,
} = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || sourceDate(today) !== today) {
    throw new Error("飞书来源日期必须是有效的 YYYY-MM-DD 北京日期");
  }
  const columns = normalizeFeishuColumns(dateColumn, bookIdColumn);
  const { fileLink, sheetId } = parseSourceLink(sourceUrl);
  const { appId, appSecret, link: targetLink } = parseFeishuConfig(readConfig());
  const credentials = requireSuccess(await request("POST", FEISHU_API + "/auth/v3/tenant_access_token/internal", null, {
    app_id: appId,
    app_secret: appSecret,
  }), "获取飞书来源访问凭据");
  if (!credentials.tenant_access_token) throw new Error("飞书来源访问凭据返回异常");
  const token = credentials.tenant_access_token;
  const [spreadsheetToken, targetSpreadsheet] = await Promise.all([
    resolveWorkbook(fileLink, token, resolveSpreadsheet, "来源"),
    resolveWorkbook(targetLink, token, resolveSpreadsheet, "出书目标"),
  ]);
  const encodedToken = encodeURIComponent(spreadsheetToken);
  const discovery = requireSuccess(await request("GET", `${FEISHU_API}/sheets/v3/spreadsheets/${encodedToken}/sheets/query`, token),
    "读取飞书来源工作表");
  const sheets = discovery.data?.sheets;
  const sheet = selectSheet(sheets, sheetId);
  if (targetSpreadsheet === spreadsheetToken) {
    // The existing writer picks the first visible sheet in API order, or the first sheet if all are hidden.
    const targetSheet = sheets.find((item) => !item.hidden) || sheets[0];
    if (!targetSheet?.sheet_id) throw new Error("无法识别飞书出书目标的工作表");
    if (targetSheet.sheet_id === sheet.sheet_id) throw new Error("飞书来源和出书目标不能是同一个工作表");
  }
  const requestedColumns = [columns.dateColumn, columns.bookIdColumn];
  // One request keeps the two cells on the same sheet revision without fetching any intervening columns.
  const ranges = requestedColumns.map((column) => `${sheet.sheet_id}!${column}1:${column}`).join(",");
  const result = requireSuccess(await request("GET",
    `${FEISHU_API}/sheets/v2/spreadsheets/${encodedToken}/values_batch_get?ranges=${encodeURIComponent(ranges)}&valueRenderOption=UnformattedValue`,
    token), "读取飞书来源书籍");
  const [dates, ids] = sourceColumns(result.data?.valueRanges, sheet.sheet_id, requestedColumns);

  const books = [];
  const seen = new Set();
  const firstRow = Math.max(dates.startRow, ids.startRow);
  const endRow = Math.min(dates.startRow + dates.values.length, ids.startRow + ids.values.length);
  for (let row = firstRow; row < endRow; row += 1) {
    const dateCells = dates.values[row - dates.startRow];
    const idCells = ids.values[row - ids.startRow];
    if (!Array.isArray(dateCells) || !Array.isArray(idCells) || sourceDate(dateCells[0]) !== today) continue;
    const id = normalizeBookId(idCells[0]);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    books.push({ id, listedAt: today });
  }
  return books;
}

module.exports = { readFeishuSourceBooks };
