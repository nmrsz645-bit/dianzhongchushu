const fs = require("fs");
const path = require("path");
const { ensureDir, logDir } = require("./paths");

function chinaDateParts(date = new Date()) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date).reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {});
}

function nowChinaText(date = new Date()) {
  const parts = chinaDateParts(date);
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function logFileNameForDate(date = new Date()) {
  const parts = chinaDateParts(date);
  return `run-${parts.year}-${parts.month}-${parts.day}.log`;
}

function log(message) {
  ensureDir(logDir);
  const now = new Date();
  const line = `[${nowChinaText(now)}] ${message}`;
  console.log(line);
  fs.appendFileSync(path.join(logDir, logFileNameForDate(now)), `${line}\n`, "utf8");
}

module.exports = { log, logFileNameForDate, nowChinaText };
