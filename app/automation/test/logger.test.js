const assert = require("assert");
const { logFileNameForDate, nowChinaText } = require("../src/logger");

assert.strictEqual(logFileNameForDate(new Date("2026-07-05T12:00:00+08:00")), "run-2026-07-05.log");
assert.strictEqual(logFileNameForDate(new Date("2026-07-05T16:00:00Z")), "run-2026-07-06.log");
assert.strictEqual(nowChinaText(new Date("2026-07-05T15:59:59Z")), "2026-07-05 23:59:59");
console.log("logger tests passed");
