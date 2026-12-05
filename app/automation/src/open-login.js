const { openContext } = require("./browser");
const { withBrowserTask } = require("./browser-task-queue");
const { log } = require("./logger");
const { readTextFile } = require("./paths");

async function main() {
  const { context, page } = await openContext();
  const closed = new Promise((resolve) => context.once("close", resolve));
  await page.goto(readTextFile("网址.txt"), { waitUntil: "domcontentloaded", timeout: 60000 });
  log("登录页面已打开。请在 Chrome 中确认登录状态，完成后关闭窗口，队列才会继续。");
  await closed;
}

withBrowserTask("manual-login", main).catch((error) => {
  log(`打开登录页面失败：${error.stack || error.message}`);
  process.exitCode = 1;
});
