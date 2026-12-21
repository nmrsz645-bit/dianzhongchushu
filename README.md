# 点重出书

Windows 本地桌面自动化：按普通模式、飞书表格或平台付费书籍榜单选书，生成推广信息、写入飞书并保存小说文本。Windows 完整包见 [GitHub Releases](https://github.com/nmrsz645-bit/dianzhongchushu/releases)。

## 接手前先读

另一台电脑的 Codex 按顺序阅读：

1. [HANDOFF.md](HANDOFF.md)：程序结构、当前成果、缺项和可直接复制的接手指令。
2. [AGENTS.md](AGENTS.md)：开发和数据保护边界。
3. [docs/RELEASE-GUIDE.md](docs/RELEASE-GUIDE.md)：新电脑初始化、完整包制作、GitHub/OSS 上传、客户端更新、下载站及回滚。

`TIMEOFF.md` 仅先读顶部“当前交接快照”；下方是历史证据，不能把旧路径、旧版本或旧命令当作本轮操作要求。

## 开发环境

- Windows 10/11、Google Chrome、Node.js 24 或兼容版本。
- 在 `app/automation` 执行 `npm.cmd ci --ignore-scripts` 安装锁定依赖。
- 桌面程序可在 `app/desktop` 执行 `powershell -NoProfile -ExecutionPolicy Bypass -File build-desktop.ps1` 构建。首次构建会下载、SHA-256 校验并内置官方 Node.js 24.19.0 x64 运行时；完整桌面包无需另装 Node.js，桌面界面、守护和公开的 BAT 启动入口都会优先使用该运行时。

## GitHub Windows 完整包

从仓库的 **Releases** 下载与版本号相同的 `dianzhongchushu-<version>-windows-x64.zip`，完整解压后运行根目录 `Start.cmd`。该包包含 `app\DianzhongDesktop.exe`、`app\runtime\node\node.exe` 与 `app\automation\node_modules`；不包含任何密钥、Webhook、Chrome 登录态、小说、队列或日志。

首次使用按以下顺序完成：

1. 在程序根目录运行 `app\automation\scripts\initialize-local.ps1` 创建本机配置占位文件。
2. 由实际使用者在本机填写飞书、资源 ID 与违禁词配置。不得从聊天、Git 或其他电脑复制真实凭据。
3. 从桌面程序点击“登录页面”，在 `app\ChromeProfile` 完成后台登录。
4. 点击“一键自检”；仅全部检查通过后再由使用者决定是否运行自动化。

使用飞书表格模式时，在首页填写来源表链接、日期列和书籍 ID 列，然后点击“保存模式”。日期列默认 B，书籍 ID 列默认 F。如果表格把日期放在 A 列、ID 放在 E 列，就填 A 和 E。

### 自动清理

从 1.1.30 起，打开桌面程序或启动出书任务时会检查一次，持续运行时每小时再检查一次。程序仅清理最后修改时间超过 72 小时的运行、守护和兜底日志、单本错误报告、标签缓存以及已退出进程留下的可重建临时文件。持续写入的日志和标签缓存按整个文件判断。

所有小说原文、可改小说、配置、Chrome 登录资料、任务队列、待恢复的飞书数据和出书记录均保留。已有带更新器的安装请用原安装目录的 `Start.cmd` 检查更新。升级前先让正在处理的书完成，再关闭本程序及其使用的 Chrome 窗口。

### 常见问题

- **“内置 Node 运行时缺失”**：完整包必须保留 `app\runtime\node\node.exe`，不要只复制 EXE 或 `app` 的部分文件。若运行的是 GitHub 源码目录而不是 Release 完整包，请执行 `app\desktop\build-desktop.ps1` 后再启动。
- **自检提示缺少配置或 ChromeProfile**：这是新电脑的正常安全提示；请在本机私密补齐配置/登录，不要伪造占位值。
- **自动更新没有发生**：GitHub Release 完整包和 OSS 自动更新通道是两个分发入口。自动更新依赖安装目录内经审核的更新器与公网 `latest.json`；不要用 GitHub 源码目录替代已安装目录做升级测试。

## 验证

```powershell
Set-Location -LiteralPath '.\app\automation'
npm.cmd test
powershell.exe -NoProfile -ExecutionPolicy Bypass -File '.\scripts\self-check.ps1'
```

`self-check.ps1` 会读取本机配置，缺少配置时可能报失败；不得为了通过检查写入真实密钥或覆盖用户数据。

AI 标签可在桌面程序的“配置中心 → AI”中手动选择 `deepseek-v4-flash-0731`（默认）或 `qwen3.8-flash`。使用阿里云百炼 OpenAI 兼容地址时，程序会在每次请求中强制传入 `enable_thinking: false`；API Key 仅保存在本机的 `app\DeepSeek接口.txt`，不要提交或发送到聊天中。

## 启动

完成本机配置和登录后，通过项目根目录 `Start.cmd` 启动。首次接手只做测试或代码检查时，不要启动自动出书和 40 分钟守护。

新电脑先运行下列命令生成**仅限本机、不会覆盖已有内容**的配置占位文件，再由用户私密填写并通过自检：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File '.\app\automation\scripts\initialize-local.ps1'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File '.\app\automation\scripts\self-check.ps1'
```

## 数据与配置

所有 Chrome 登录态、API/Webhook/密码文本、兜底状态、队列、日志、输入输出和小说目录均被 `.gitignore` 排除，不会随 Git 迁移。新电脑需由用户私密配置；不要从仓库补写这些内容。

`app/.publish-exclude.txt` 和 `app/使用说明-点重自动化.md` 属于可公开交接的发布规则与使用说明，已随源码版本控制。新增用户数据目录时，必须同步检查发布排除规则，不能让数据进入下载包。

## 持续验证

推送到 `main` 或提交拉取请求时，GitHub Actions 会在 Windows 环境执行 `npm ci --ignore-scripts` 和 `npm test`。它只验证源码，不使用任何本机配置、登录态或业务数据。

## 正式发布边界

本仓库可在新电脑复现自动化测试、桌面构建和更新候选包制备。候选包由 `updater/build-app-package.ps1` 生成；上线前用已安装的更新器完成隔离升级、数据保留、回滚和公网回读验证。更新器原始源码仍缺失。

下一位维护者请先阅读 [HANDOFF.md](HANDOFF.md)、[docs/RELEASE-GUIDE.md](docs/RELEASE-GUIDE.md) 和 [TIMEOFF.md](TIMEOFF.md)。前者说明源码、完整包、测试和 GitHub 发布；发布指南明确新 Windows 电脑接手、客户端更新与下载站的边界；后者保留当前更新通道与历史验收证据。
