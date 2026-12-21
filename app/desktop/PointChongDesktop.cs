using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new MainForm());
    }
}

internal sealed partial class MainForm : Form
{
    private readonly string root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    private readonly string automation;
    private readonly string node;
    private static readonly Color Ink = Color.FromArgb(24, 37, 56);
    private static readonly Color Muted = Color.FromArgb(77, 94, 115);
    private static readonly Color Border = Color.FromArgb(211, 222, 235);
    private static readonly Color Accent = Color.FromArgb(33, 82, 173);
    private static readonly Color ErrorInk = Color.FromArgb(151, 30, 46);
    private static readonly Color ErrorSurface = Color.FromArgb(255, 237, 239);
    private readonly Label state = new Label();
    private readonly Label stateDetail = new Label();
    private readonly Label summary = new Label();
    private readonly Label modeNotice = new Label();
    private readonly Label completedMetric = new Label();
    private readonly Label pendingMetric = new Label();
    private readonly Label retryMetric = new Label();
    private readonly Label failureMetric = new Label();
    private readonly CheckBox platform = new CheckBox { Text = "平台扫描出书", AutoSize = true };
    private readonly CheckBox fallback = new CheckBox { Text = "兜底链接出书", AutoSize = true };
    private readonly ComboBox runMode = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 146, AccessibleName = "运行模式" };
    private readonly TextBox feishuSource = new TextBox { Dock = DockStyle.Fill, AccessibleName = "飞书来源表链接" };
    private readonly TextBox feishuDateColumn = NewFeishuColumnBox("日期列");
    private readonly TextBox feishuBookIdColumn = NewFeishuColumnBox("书籍 ID 列");
    private readonly NumericUpDown paidTopCount = new NumericUpDown
    {
        Minimum = 1, Maximum = Int32.MaxValue, Value = 20, Width = 83, AccessibleName = "榜单名次数量",
    };
    private readonly TextBox mainLog = NewLogBox();
    private readonly TextBox watchdogLog = NewLogBox();
    private readonly TextBox fallbackLog = NewLogBox();
    private readonly TextBox statusBox = NewInfoBox();
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = Int32.MaxValue };
    private readonly ToolTip statusTip = new ToolTip();
    private readonly Timer timer = new Timer { Interval = 5000 };
    private DateTime nextCleanupUtc = DateTime.MinValue;
    private Button saveModeButton;
    private TableLayoutPanel healthPanel;
    private TabControl tabs;
    private TabPage detailsTab;
    private ContextMenuStrip toolsMenu;
    private ToolStripItem baselineMenuItem;
    private TableLayoutPanel modeOptionsHost;
    private Control normalModeOptions;
    private Control feishuModeOptions;
    private Control rankingModeOptions;
    private bool savedPlatform = true;
    private bool savedFallback = true;
    private string savedRunMode = NormalMode;
    private string savedFeishuSource = "";
    private string savedFeishuDateColumn = "B";
    private string savedFeishuBookIdColumn = "F";
    private int savedPaidTopCount = 20;
    private bool modeAvailable;
    private bool updatingMode;
    private const string NormalMode = "normal";
    private const string FeishuMode = "feishu";
    private const string PaidRankingMode = "paid-ranking";
    private const string DefaultAliyunChatEndpoint = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
    private const string DefaultAliyunModel = "deepseek-v4-flash-0731";

    public MainForm()
    {
        automation = Path.Combine(root, "automation");
        node = Path.Combine(root, "runtime", "node", "node.exe");
        RunMigration();
        EnsureFiles();

        Text = "点重自动化";
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(690, 510);
        ClientSize = new Size(930, 610);
        Font = new Font("Microsoft YaHei UI", 9F);
        ForeColor = Ink;
        BackColor = Color.FromArgb(241, 245, 250);

        var layout = new TableLayoutPanel
        {
            Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 5, Padding = new Padding(18, 13, 18, 15),
        };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        for (var row = 0; row < 4; row++) layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        Controls.Add(layout);

        var header = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 2, Margin = new Padding(0, 0, 0, 12) };
        header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        header.Controls.Add(new Label
        {
            Text = "点重自动化", AutoSize = true, Anchor = AnchorStyles.Left, Margin = Padding.Empty,
            Font = new Font("Microsoft YaHei UI", 18F, FontStyle.Bold),
        }, 0, 0);
        var headerActions = NewActionRow();
        headerActions.WrapContents = false;
        var tools = AddButton(headerActions, "工具", null);
        toolsMenu = new ContextMenuStrip();
        toolsMenu.Items.Add("一键自检", null, RunSelfCheck);
        baselineMenuItem = toolsMenu.Items.Add("一键基准", null, delegate { StartNode("src\\baseline-now.js"); });
        toolsMenu.Items.Add("开机自启", null, delegate { StartPowerShell("scripts\\enable-autostart.ps1"); });
        toolsMenu.Items.Add(new ToolStripSeparator());
        toolsMenu.Items.Add("使用说明", null, delegate { OpenConfig("使用说明-点重自动化.md"); });
        tools.Click += delegate { toolsMenu.Show(tools, new Point(0, tools.Height)); };
        AddButton(headerActions, "配置中心", OpenConfigurationCenter).Margin = Padding.Empty;
        header.Controls.Add(headerActions, 1, 0);
        layout.Controls.Add(header, 0, 0);

        var actionsPanel = new TableLayoutPanel
        {
            Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, BackColor = Color.White,
            Padding = new Padding(12, 10, 12, 7), Margin = new Padding(0, 0, 0, 10),
        };
        var actions = NewActionRow();
        var start = AddButton(actions, "启动 7×24", StartWatchdog);
        start.BackColor = Accent;
        start.ForeColor = Color.White;
        start.FlatAppearance.BorderColor = Accent;
        start.FlatAppearance.MouseOverBackColor = Color.FromArgb(26, 66, 141);
        AddButton(actions, "停止全部", StopAll).ForeColor = ErrorInk;
        AddButton(actions, "运行一次", RunOnce);
        AddButton(actions, "批量处理书籍", RunBatchBooks);
        AddButton(actions, "登录页面", delegate { StartNode("src\\open-login.js"); });
        actionsPanel.Controls.Add(actions, 0, 0);

        var modes = NewActionRow();
        modes.Controls.Add(new Label { Text = "运行模式", AutoSize = true, Margin = new Padding(0, 9, 12, 0) });
        runMode.Items.AddRange(new object[] { RunModeLabel(NormalMode), RunModeLabel(FeishuMode), RunModeLabel(PaidRankingMode) });
        runMode.Margin = new Padding(0, 5, 10, 5);
        modes.Controls.Add(runMode);
        saveModeButton = AddButton(modes, "保存模式", SaveMode);
        modeNotice.AutoSize = true;
        modeNotice.Margin = new Padding(0, 9, 0, 0);
        modes.Controls.Add(modeNotice);
        actionsPanel.Controls.Add(modes, 0, 1);
        actionsPanel.Controls.Add(CreateModeOptions(), 0, 2);
        summary.AutoSize = true;
        summary.Margin = Padding.Empty;
        summary.ForeColor = Muted;
        summary.Visible = false;
        summary.TextChanged += delegate { summary.Visible = summary.Text.Length > 0; };
        actionsPanel.Controls.Add(summary, 0, 3);
        layout.Controls.Add(actionsPanel, 0, 1);

        healthPanel = new TableLayoutPanel
        {
            Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 2, MinimumSize = new Size(0, 64),
            Padding = new Padding(12, 8, 12, 8), Margin = new Padding(0, 0, 0, 10),
        };
        healthPanel.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        healthPanel.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        state.AutoSize = true;
        state.Font = new Font("Microsoft YaHei UI", 12F, FontStyle.Bold);
        state.Margin = new Padding(0, 0, 0, 3);
        healthPanel.Controls.Add(state, 0, 0);
        var openLog = new LinkLabel
        {
            Text = "查看守护日志", AutoSize = true, LinkColor = Accent, Anchor = AnchorStyles.Right,
            Margin = new Padding(12, 0, 0, 0),
        };
        openLog.LinkClicked += delegate { tabs.SelectedIndex = 1; };
        healthPanel.Controls.Add(openLog, 1, 0);
        stateDetail.AutoEllipsis = true;
        stateDetail.Dock = DockStyle.Fill;
        stateDetail.Height = 20;
        stateDetail.Margin = Padding.Empty;
        healthPanel.Controls.Add(stateDetail, 0, 1);
        healthPanel.SetColumnSpan(stateDetail, 2);
        browserQueueNotice.AutoSize = true;
        browserQueueNotice.ForeColor = Muted;
        browserQueueNotice.Margin = new Padding(0, 2, 0, 0);
        healthPanel.Controls.Add(browserQueueNotice, 0, 2);
        healthPanel.SetColumnSpan(browserQueueNotice, 2);
        layout.Controls.Add(healthPanel, 0, 2);

        var metrics = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 4, Margin = new Padding(0, 0, 0, 10) };
        for (var column = 0; column < 4; column++) metrics.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 25));
        metrics.Controls.Add(NewMetric("今日完成", completedMetric), 0, 0);
        metrics.Controls.Add(NewMetric("待处理", pendingMetric), 1, 0);
        metrics.Controls.Add(NewMetric("重试中", retryMetric), 2, 0);
        var failures = NewMetric("彻底失败", failureMetric);
        failures.Margin = Padding.Empty;
        var failureDetails = new LinkLabel
        {
            Text = "查看失败详情", AutoSize = true, LinkColor = Accent, Margin = new Padding(0, 1, 0, 0),
        };
        failureDetails.LinkClicked += delegate { ShowTerminalFailureDetails(null, EventArgs.Empty); };
        failures.Controls.Add(failureDetails, 0, 2);
        metrics.Controls.Add(failures, 3, 0);
        layout.Controls.Add(metrics, 0, 3);

        tabs = new TabControl { Dock = DockStyle.Fill, Padding = new Point(12, 5), Margin = Padding.Empty };
        tabs.TabPages.Add(NewTab("运行日志", mainLog));
        tabs.TabPages.Add(NewTab("守护日志", watchdogLog));
        tabs.TabPages.Add(NewTab("兜底日志", fallbackLog));
        detailsTab = NewTab("运行详情", statusBox);
        tabs.TabPages.Add(detailsTab);
        tabs.TabPages.Add(CreateBatchResultsPage());
        tabs.SelectedIndexChanged += delegate
        {
            metrics.Visible = tabs.SelectedTab != batchResultsTab;
            if (tabs.SelectedTab == detailsTab) RefreshDetails();
            if (tabs.SelectedTab == batchResultsTab) RefreshBatchResults();
        };
        layout.Controls.Add(tabs, 0, 4);

        platform.CheckedChanged += delegate { if (!updatingMode) ShowModeNotice(); };
        fallback.CheckedChanged += delegate { if (!updatingMode) ShowModeNotice(); };
        runMode.SelectedIndexChanged += delegate { if (!updatingMode) ShowModeNotice(); };
        feishuSource.TextChanged += delegate { if (!updatingMode) ShowModeNotice(); };
        feishuDateColumn.TextChanged += delegate { if (!updatingMode) ShowModeNotice(); };
        feishuBookIdColumn.TextChanged += delegate { if (!updatingMode) ShowModeNotice(); };
        paidTopCount.ValueChanged += delegate { if (!updatingMode) ShowModeNotice(); };
        paidTopCount.TextChanged += delegate { if (!updatingMode) ShowModeNotice(); };
        RefreshMode();
        Shown += delegate { CheckCleanup(); };
        timer.Tick += delegate { CheckCleanup(); RefreshUi(); };
        FormClosed += delegate
        {
            timer.Dispose();
            toolsMenu.Dispose();
            statusTip.Dispose();
            foreach (var options in new[] { normalModeOptions, feishuModeOptions, rankingModeOptions })
                if (options.Parent == null) options.Dispose();
        };
        timer.Start();
        RefreshUi();
    }

    private static FlowLayoutPanel NewActionRow()
    {
        return new FlowLayoutPanel
        {
            Dock = DockStyle.Fill, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Margin = Padding.Empty,
        };
    }

    private static TextBox NewFeishuColumnBox(string label)
    {
        return new TextBox
        {
            AccessibleName = label, CharacterCasing = CharacterCasing.Upper, Width = 48,
            Margin = new Padding(0, 3, 12, 3),
        };
    }

    private Control CreateModeOptions()
    {
        modeOptionsHost = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, RowCount = 1, Margin = Padding.Empty };
        modeOptionsHost.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        modeOptionsHost.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var normal = NewActionRow();
        platform.Margin = new Padding(0, 5, 12, 5);
        fallback.Margin = new Padding(0, 5, 12, 5);
        normal.Controls.Add(platform);
        normal.Controls.Add(fallback);
        normalModeOptions = normal;

        var feishu = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 2, Margin = Padding.Empty };
        feishu.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        feishu.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        feishu.Controls.Add(new Label { Text = "飞书来源表", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 0);
        feishu.Controls.Add(feishuSource, 1, 0);
        var columns = NewActionRow();
        columns.Margin = new Padding(3, 0, 0, 0);
        columns.Controls.Add(new Label { Text = "日期列", AutoSize = true, Margin = new Padding(0, 6, 6, 2) });
        columns.Controls.Add(feishuDateColumn);
        columns.Controls.Add(new Label { Text = "书籍 ID 列", AutoSize = true, Margin = new Padding(0, 6, 6, 2) });
        columns.Controls.Add(feishuBookIdColumn);
        columns.Controls.Add(new Label
        {
            Text = "北京时间 10:30 后处理当天书籍",
            AutoSize = true, ForeColor = Muted, Margin = new Padding(0, 6, 0, 4),
        });
        feishu.Controls.Add(columns, 1, 1);
        feishuModeOptions = feishu;

        var ranking = NewActionRow();
        ranking.Controls.Add(new Label { Text = "当日实时榜单前", AutoSize = true, Margin = new Padding(0, 6, 6, 2) });
        paidTopCount.Margin = new Padding(0, 3, 7, 2);
        ranking.Controls.Add(paidTopCount);
        ranking.Controls.Add(new Label { Text = "名 · 已处理的跳过", AutoSize = true, ForeColor = Muted, Margin = new Padding(0, 6, 0, 2) });
        rankingModeOptions = ranking;
        return modeOptionsHost;
    }

    private static TableLayoutPanel NewMetric(string title, Label value)
    {
        var panel = new TableLayoutPanel
        {
            Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, BackColor = Color.White,
            Margin = new Padding(0, 0, 8, 0), Padding = new Padding(12, 8, 12, 7),
        };
        panel.Controls.Add(new Label { Text = title, AutoSize = true, ForeColor = Muted, Margin = Padding.Empty }, 0, 0);
        value.Text = "—";
        value.Font = new Font("Microsoft YaHei UI", 18F, FontStyle.Bold);
        value.AutoSize = true;
        value.Margin = Padding.Empty;
        panel.Controls.Add(value, 0, 1);
        return panel;
    }

    private static TextBox NewLogBox()
    {
        return new TextBox
        {
            Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Both, WordWrap = false,
            Dock = DockStyle.Fill, Font = new Font("Consolas", 9F), BackColor = Color.White, ForeColor = Ink,
        };
    }

    private static TextBox NewInfoBox()
    {
        return new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, WordWrap = true, Dock = DockStyle.Fill, BorderStyle = BorderStyle.None, BackColor = SystemColors.Window, Font = new Font("Microsoft YaHei UI", 9F) };
    }

    private static TabPage NewTab(string title, Control content)
    {
        var page = new TabPage(title); page.Controls.Add(content); return page;
    }

    private static Button AddButton(FlowLayoutPanel panel, string text, EventHandler action)
    {
        var button = new Button
        {
            Text = text, AutoSize = true, MinimumSize = new Size(0, 30), Padding = new Padding(8, 0, 8, 0),
            Margin = new Padding(0, 0, 8, 5), FlatStyle = FlatStyle.Flat, BackColor = Color.White, ForeColor = Ink,
        };
        button.FlatAppearance.BorderColor = Border;
        if (action != null) button.Click += action;
        panel.Controls.Add(button);
        return button;
    }

    private void EnsureFiles()
    {
        Directory.CreateDirectory(Path.Combine(root, "兜底"));
        var modePath = Path.Combine(root, "自动化模式.json");
        if (!File.Exists(modePath))
        {
            try
            {
                using (var stream = new FileStream(modePath, FileMode.CreateNew, FileAccess.Write))
                using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
                    writer.Write("{\r\n  \"platformEnabled\": true,\r\n  \"fallbackEnabled\": true\r\n}");
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        EnsureFile("网址.txt", "https://admin.wqxsw.com/");
        EnsureFile("飞书接口和链接.txt", "");
        EnsureFile("DeepSeek接口.txt", "启用：否\r\nAPI Key：\r\n模型：deepseek-chat");
        EnsureFile("网站密码.txt", "");
        EnsureFile(Path.Combine("兜底", "新建文本文档.txt"), "");
    }

    private void RunMigration()
    {
        var script = Path.Combine(root, "Migrate-PreviousUserData.ps1");
        if (!File.Exists(script)) return;
        try
        {
            using (var process = Process.Start(new ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + script + "\"") {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden
            }))
            {
                process.WaitForExit(10000);
            }
        }
        catch { }
    }

    private void EnsureFile(string relative, string content)
    {
        var file = Path.Combine(root, relative);
        var directory = Path.GetDirectoryName(file);
        if (!Directory.Exists(directory)) Directory.CreateDirectory(directory);
        if (!File.Exists(file)) File.WriteAllText(file, content, new UTF8Encoding(true));
    }

    private ProcessStartInfo NewProcess(string file, string arguments, bool capture)
    {
        var info = new ProcessStartInfo(file, arguments) {
            WorkingDirectory = root,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
            RedirectStandardOutput = capture,
            RedirectStandardError = capture
        };
        if (File.Exists(node)) info.EnvironmentVariables["DZ_NODE_PATH"] = node;
        return info;
    }

    private void StartPowerShell(string script)
    {
        var file = Path.Combine(automation, script);
        if (!File.Exists(file)) { MessageBox.Show("找不到脚本：" + file, "点重自动化", MessageBoxButtons.OK, MessageBoxIcon.Error); return; }
        Process.Start(NewProcess("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + file + "\"", false));
        RefreshUi();
    }

    private void StartNode(string script, string arguments = "")
    {
        using (var process = LaunchNode(script, arguments))
            if (process != null) RefreshUi();
    }

    private void CheckCleanup()
    {
        var now = DateTime.UtcNow;
        if (now < nextCleanupUtc) return;
        nextCleanupUtc = now.AddHours(1);
        var script = Path.Combine(automation, "src", "cleanup.js");
        if (!File.Exists(node) || !File.Exists(script)) return;
        try
        {
            using (var process = Process.Start(NewProcess(node, "\"" + script + "\"", false))) { }
        }
        catch (System.ComponentModel.Win32Exception) { }
    }

    private Process LaunchNode(string script, string arguments)
    {
        if (!File.Exists(node)) { MessageBox.Show("内置 Node 运行时缺失，请使用完整桌面版安装包。", "点重自动化", MessageBoxButtons.OK, MessageBoxIcon.Error); return null; }
        var target = Path.Combine(automation, script);
        if (!File.Exists(target)) { MessageBox.Show("找不到任务脚本：" + target, "点重自动化", MessageBoxButtons.OK, MessageBoxIcon.Error); return null; }
        try
        {
            return Process.Start(NewProcess(node, "\"" + target + "\" " + arguments, false));
        }
        catch (System.ComponentModel.Win32Exception error)
        {
            MessageBox.Show("无法启动任务。\r\n" + error.Message, "点重自动化", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return null;
        }
    }

    private void StartWatchdog(object sender, EventArgs e)
    {
        if (TrySaveMode()) StartPowerShell("scripts\\watchdog.ps1");
    }

    private void RunOnce(object sender, EventArgs e)
    {
        if (TrySaveMode()) StartNode("src\\scan-once.js");
    }

    private void StopAll(object sender, EventArgs e) { StartPowerShell("scripts\\stop-all.ps1"); }

    private void SaveMode(object sender, EventArgs e)
    {
        if (TrySaveMode()) RefreshUi();
    }

    private bool HasModeEdits()
    {
        return platform.Checked != savedPlatform || fallback.Checked != savedFallback || SelectedRunMode() != savedRunMode ||
            feishuSource.Text.Trim() != savedFeishuSource || TopCount() != savedPaidTopCount ||
            NormalizeFeishuColumn(feishuDateColumn.Text) != savedFeishuDateColumn ||
            NormalizeFeishuColumn(feishuBookIdColumn.Text) != savedFeishuBookIdColumn;
    }

    private string SelectedRunMode()
    {
        if (runMode.SelectedIndex == 1) return FeishuMode;
        if (runMode.SelectedIndex == 2) return PaidRankingMode;
        return NormalMode;
    }

    private static string RunModeLabel(string mode)
    {
        if (mode == FeishuMode) return "飞书表格模式";
        if (mode == PaidRankingMode) return "付费榜单模式";
        return "正常模式";
    }

    private int TopCount()
    {
        int count;
        return Int32.TryParse(paidTopCount.Text, out count) && count > 0 ? count : 0;
    }

    private static string NormalizeFeishuColumn(string column)
    {
        return column.Trim().ToUpperInvariant();
    }

    private static string ReadModeColumn(Dictionary<string, object> mode, string key, string defaultColumn)
    {
        object value;
        return mode.TryGetValue(key, out value) && value != null
            ? NormalizeFeishuColumn(value as string ?? "") : defaultColumn;
    }

    private void RefreshMode()
    {
        var mode = ReadObject(Path.Combine(root, "自动化模式.json"));
        modeAvailable = mode != null;
        if (modeAvailable)
        {
            // Match the automation reader: omitted keys default to enabled.
            savedPlatform = ModeEnabled(mode, "platformEnabled");
            savedFallback = ModeEnabled(mode, "fallbackEnabled");
            var storedMode = ReadString(mode, "runMode");
            savedRunMode = storedMode == FeishuMode || storedMode == PaidRankingMode ? storedMode : NormalMode;
            modeAvailable = storedMode.Length == 0 || storedMode == savedRunMode;
            savedFeishuSource = ReadString(mode, "feishuSourceUrl").Trim();
            savedFeishuDateColumn = ReadModeColumn(mode, "feishuDateColumn", "B");
            savedFeishuBookIdColumn = ReadModeColumn(mode, "feishuBookIdColumn", "F");
            var count = ReadCount(mode, "paidTopCount").GetValueOrDefault();
            savedPaidTopCount = count > 0 ? count : 20;
        }

        updatingMode = true;
        platform.Checked = savedPlatform;
        fallback.Checked = savedFallback;
        runMode.SelectedIndex = savedRunMode == FeishuMode ? 1 : savedRunMode == PaidRankingMode ? 2 : 0;
        if (feishuSource.Text != savedFeishuSource) feishuSource.Text = savedFeishuSource;
        if (feishuDateColumn.Text != savedFeishuDateColumn) feishuDateColumn.Text = savedFeishuDateColumn;
        if (feishuBookIdColumn.Text != savedFeishuBookIdColumn) feishuBookIdColumn.Text = savedFeishuBookIdColumn;
        if (paidTopCount.Value != savedPaidTopCount) paidTopCount.Value = savedPaidTopCount;
        updatingMode = false;
        ShowModeNotice();
    }

    private static bool ModeEnabled(Dictionary<string, object> mode, string name)
    {
        object value;
        return !mode.TryGetValue(name, out value) || !Equals(value, false);
    }

    private void ShowModeNotice()
    {
        var mode = SelectedRunMode();
        var options = mode == FeishuMode ? feishuModeOptions : mode == PaidRankingMode ? rankingModeOptions : normalModeOptions;
        if (options.Parent != modeOptionsHost)
        {
            modeOptionsHost.SuspendLayout();
            modeOptionsHost.Controls.Clear();
            modeOptionsHost.Controls.Add(options, 0, 0);
            modeOptionsHost.ResumeLayout(true);
        }
        var edited = HasModeEdits();
        var invalid = ModeValidation();
        modeNotice.Text = invalid ?? (edited ? "有未保存更改" : modeAvailable ? "已保存" : "模式尚未保存");
        modeNotice.ForeColor = invalid != null ? ErrorInk : edited || !modeAvailable ? Accent : Muted;
        saveModeButton.Enabled = invalid == null && (edited || !modeAvailable);
        baselineMenuItem.Enabled = savedRunMode == NormalMode && mode == NormalMode;
    }

    private string ModeValidation()
    {
        var mode = SelectedRunMode();
        if (mode == NormalMode && !platform.Checked && !fallback.Checked) return "请选择至少一种正常模式来源";
        if (mode == PaidRankingMode && TopCount() == 0) return "请输入大于 0 的榜单名次数量";
        if (mode == FeishuMode)
        {
            Uri link;
            if (!Uri.TryCreate(feishuSource.Text.Trim(), UriKind.Absolute, out link) || link.Scheme != Uri.UriSchemeHttps ||
                link.UserInfo.Length > 0 || !Regex.IsMatch(link.AbsolutePath, @"\A/(wiki|sheets)/[a-zA-Z0-9_-]+/?\z"))
                return "请填写有效的飞书来源表链接";
            var sheet = Regex.Match(link.Query, @"(?:\?|&)sheet(?:=([^&]*))?(?:&|$)");
            if (sheet.Success && String.IsNullOrWhiteSpace(Uri.UnescapeDataString(sheet.Groups[1].Value.Replace("+", " "))))
                return "飞书链接中的工作表参数为空";
            var dateColumn = NormalizeFeishuColumn(feishuDateColumn.Text);
            var bookIdColumn = NormalizeFeishuColumn(feishuBookIdColumn.Text);
            if (!Regex.IsMatch(dateColumn, @"\A[A-Z]{1,3}\z")) return "日期列请填写 A 到 ZZZ 的列字母";
            if (!Regex.IsMatch(bookIdColumn, @"\A[A-Z]{1,3}\z")) return "书籍 ID 列请填写 A 到 ZZZ 的列字母";
            if (dateColumn == bookIdColumn) return "日期列和书籍 ID 列不能相同";
        }
        return null;
    }

    private bool TrySaveMode()
    {
        var invalid = ModeValidation();
        if (invalid != null)
        {
            MessageBox.Show(this, invalid, "点重自动化", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return false;
        }

        var file = Path.Combine(root, "自动化模式.json");
        var temporary = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            var values = ReadObject(file) ?? new Dictionary<string, object>();
            values["runMode"] = SelectedRunMode();
            values["platformEnabled"] = platform.Checked;
            values["fallbackEnabled"] = fallback.Checked;
            values["feishuSourceUrl"] = feishuSource.Text.Trim();
            values["feishuDateColumn"] = NormalizeFeishuColumn(feishuDateColumn.Text);
            values["feishuBookIdColumn"] = NormalizeFeishuColumn(feishuBookIdColumn.Text);
            values["paidTopCount"] = TopCount() > 0 ? TopCount() : savedPaidTopCount;
            File.WriteAllText(temporary, json.Serialize(values), new UTF8Encoding(false));
            if (File.Exists(file)) File.Replace(temporary, file, null);
            else File.Move(temporary, file);
        }
        catch (IOException error)
        {
            ShowModeSaveError(error);
            return false;
        }
        catch (UnauthorizedAccessException error)
        {
            ShowModeSaveError(error);
            return false;
        }
        finally
        {
            try { File.Delete(temporary); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        RefreshMode();
        return true;
    }

    private static void ShowModeSaveError(Exception error)
    {
        MessageBox.Show("保存出书模式失败。请检查程序目录是否可写。\r\n" + error.Message,
            "点重自动化", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    private void OpenConfigurationCenter(object sender, EventArgs e)
    {
        const string urlFile = "\u7f51\u5740.txt";
        const string feishuFile = "\u98de\u4e66\u63a5\u53e3\u548c\u94fe\u63a5.txt";
        const string aiFile = "DeepSeek\u63a5\u53e3.txt";
        const string forbiddenFile = "\u8fdd\u7981\u8bcd.txt";
        const string resourceFile = "\u9009\u62e9\u8d44\u6e90id.txt";
        const string complianceFile = "\u5e7f\u544a\u6807\u7b7e\u5408\u89c4\u89c4\u5219.txt";
        var feishuText = ReadUserConfig(feishuFile);
        var aiText = ReadUserConfig(aiFile);

        using (var dialog = new Form { Text = "\u914d\u7f6e\u4e2d\u5fc3", StartPosition = FormStartPosition.CenterParent, Size = new Size(780, 650), MinimumSize = new Size(720, 560), Font = Font })
        {
            var tabs = new TabControl { Dock = DockStyle.Fill, Padding = new Point(12, 5) };
            var urlBox = NewConfigBox(ReadUserConfig(urlFile));
            var resourceBox = NewConfigBox(ReadUserConfig(resourceFile));
            var platformPage = NewConfigPage();
            AddConfigRow(platformPage, 0, "\u5e73\u53f0\u7f51\u5740", urlBox);
            AddConfigRow(platformPage, 1, "\u8d44\u6e90 ID", resourceBox);
            tabs.TabPages.Add(NewTab("\u5e73\u53f0", platformPage));

            var appIdBox = NewConfigBox(ReadConfigValue(feishuText, "App ID"));
            var appSecretBox = NewConfigBox(ReadConfigValue(feishuText, "App Secret"), true);
            var feishuLinkBox = NewConfigBox(ReadFirstUrl(feishuText));
            var feishuPage = NewConfigPage();
            AddConfigRow(feishuPage, 0, "App ID", appIdBox);
            AddConfigRow(feishuPage, 1, "App Secret", appSecretBox);
            AddConfigRow(feishuPage, 2, "\u51fa\u4e66\u8868\u683c\u94fe\u63a5", feishuLinkBox);
            AddSecretToggle(feishuPage, 3, appSecretBox, "\u663e\u793a App Secret");
            tabs.TabPages.Add(NewTab("\u98de\u4e66", feishuPage));

            var configuredEnabled = ReadConfigValue(aiText, "Enable");
            if (String.IsNullOrWhiteSpace(configuredEnabled)) configuredEnabled = ReadConfigValue(aiText, "Enabled");
            var aiEnabled = new CheckBox { Text = "\u542f\u7528 AI \u6807\u7b7e", AutoSize = true, Checked = IsEnabledConfig(configuredEnabled) };
            var aiKeyBox = NewConfigBox(ReadConfigValue(aiText, "API Key"), true);
            var configuredModel = ReadConfigValue(aiText, "Model");
            var aiModelBox = NewAiModelSelector(configuredModel);
            var configuredEndpoint = ReadConfigValue(aiText, "Endpoint");
            var aiEndpointBox = NewConfigBox(String.IsNullOrWhiteSpace(configuredEndpoint) ? DefaultAliyunChatEndpoint : configuredEndpoint);
            var aiPage = NewConfigPage();
            aiEnabled.Margin = new Padding(150, 8, 8, 8);
            aiPage.Controls.Add(aiEnabled, 1, 0);
            AddConfigRow(aiPage, 1, "API Key", aiKeyBox);
            AddConfigRow(aiPage, 2, "\u6a21\u578b", aiModelBox);
            AddConfigRow(aiPage, 3, "\u63a5\u53e3\u5730\u5740", aiEndpointBox);
            AddSecretToggle(aiPage, 4, aiKeyBox, "\u663e\u793a API Key");
            var thinking = new Label { Text = "\u767e\u70bc\u6df1\u5ea6\u601d\u8003\uff1a\u7a0b\u5e8f\u5df2\u5f3a\u5236\u5173\u95ed", AutoSize = true, ForeColor = Color.DimGray, Margin = new Padding(150, 8, 8, 8) };
            aiPage.Controls.Add(thinking, 1, 5);
            tabs.TabPages.Add(NewTab("AI", aiPage));

            var fallbackLinksBox = NewConfigBox(ReadUserConfig(Path.Combine("\u515c\u5e95", "\u65b0\u5efa\u6587\u672c\u6587\u6863.txt")), false, true);
            var forbiddenBox = NewConfigBox(ReadUserConfig(forbiddenFile), false, true);
            var complianceBox = NewConfigBox(ReadUserConfig(complianceFile), false, true);
            var rulesPage = NewConfigPage();
            AddConfigRow(rulesPage, 0, "\u515c\u5e95\u8868\u683c\u94fe\u63a5\uff08\u6bcf\u884c\u4e00\u4e2a\uff09", fallbackLinksBox);
            AddConfigRow(rulesPage, 1, "\u8fdd\u7981\u8bcd\uff08\u6bcf\u884c\u4e00\u4e2a\uff09", forbiddenBox);
            AddConfigRow(rulesPage, 2, "\u989d\u5916\u5408\u89c4\u5c4f\u853d\u8bcd\uff08\u6bcf\u884c\u4e00\u4e2a\uff09", complianceBox);
            tabs.TabPages.Add(NewTab("\u515c\u5e95\u4e0e\u89c4\u5219", rulesPage));

            var save = new Button { Text = "\u4fdd\u5b58\u914d\u7f6e", Dock = DockStyle.Right, Width = 105 };
            var saveCheck = new Button { Text = "\u4fdd\u5b58\u5e76\u81ea\u68c0", Dock = DockStyle.Right, Width = 110 };
            var cancel = new Button { Text = "\u53d6\u6d88", Dock = DockStyle.Right, Width = 75 };
            var actions = new Panel { Dock = DockStyle.Bottom, Height = 48, Padding = new Padding(10, 8, 10, 8) };
            actions.Controls.Add(saveCheck); actions.Controls.Add(save); actions.Controls.Add(cancel);
            dialog.Controls.Add(tabs); dialog.Controls.Add(actions);

            Action saveAll = delegate
            {
                WriteUserConfig(urlFile, urlBox.Text.Trim());
                WriteUserConfig(resourceFile, resourceBox.Text.Trim());
                WriteUserConfig(feishuFile, "App ID: " + appIdBox.Text.Trim() + "\r\nApp Secret: " + appSecretBox.Text.Trim() + "\r\n\u51fa\u4e66\u8868\u683c\u94fe\u63a5: " + feishuLinkBox.Text.Trim() + "\r\n");
                WriteUserConfig(aiFile, "Enable: " + (aiEnabled.Checked ? "yes" : "no") + "\r\nAPI Key: " + aiKeyBox.Text.Trim() + "\r\nModel: " + Convert.ToString(aiModelBox.SelectedItem ?? DefaultAliyunModel).Trim() + "\r\nEndpoint: " + aiEndpointBox.Text.Trim() + "\r\n");
                WriteUserConfig(Path.Combine("\u515c\u5e95", "\u65b0\u5efa\u6587\u672c\u6587\u6863.txt"), fallbackLinksBox.Text.Trim());
                WriteUserConfig(forbiddenFile, forbiddenBox.Text.Trim());
                WriteUserConfig(complianceFile, complianceBox.Text.Trim());
                RefreshUi();
            };
            save.Click += delegate { saveAll(); MessageBox.Show("\u914d\u7f6e\u5df2\u4fdd\u5b58\u3002", "\u914d\u7f6e\u4e2d\u5fc3", MessageBoxButtons.OK, MessageBoxIcon.Information); };
            saveCheck.Click += delegate { saveAll(); dialog.Close(); RunSelfCheck(null, EventArgs.Empty); };
            cancel.Click += delegate { dialog.Close(); };
            dialog.ShowDialog(this);
        }
    }

    private static TableLayoutPanel NewConfigPage()
    {
        var page = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 7, Padding = new Padding(12), AutoScroll = true };
        page.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 150));
        page.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        for (var index = 0; index < 7; index++) page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        return page;
    }

    private static TextBox NewConfigBox(string text, bool secret = false, bool multiline = false)
    {
        return new TextBox { Text = text ?? "", Dock = DockStyle.Top, Multiline = multiline, Height = multiline ? 120 : 28, ScrollBars = multiline ? ScrollBars.Vertical : ScrollBars.None, UseSystemPasswordChar = secret };
    }

    private static ComboBox NewAiModelSelector(string configuredModel)
    {
        var selected = String.IsNullOrWhiteSpace(configuredModel) ? DefaultAliyunModel : configuredModel.Trim();
        var selector = new ComboBox { Dock = DockStyle.Top, DropDownStyle = ComboBoxStyle.DropDownList, Height = 28 };
        selector.Items.Add(DefaultAliyunModel);
        selector.Items.Add("qwen3.8-flash");
        if (!String.Equals(selected, DefaultAliyunModel, StringComparison.OrdinalIgnoreCase) && !String.Equals(selected, "qwen3.8-flash", StringComparison.OrdinalIgnoreCase)) selector.Items.Add(selected);
        selector.SelectedItem = selected;
        return selector;
    }

    private static void AddConfigRow(TableLayoutPanel page, int row, string labelText, Control control)
    {
        var label = new Label { Text = labelText, AutoSize = true, TextAlign = ContentAlignment.MiddleRight, Margin = new Padding(0, 8, 8, 4), Dock = DockStyle.Top };
        control.Margin = new Padding(0, 4, 0, 4);
        page.Controls.Add(label, 0, row); page.Controls.Add(control, 1, row);
    }

    private static void AddSecretToggle(TableLayoutPanel page, int row, TextBox textBox, string label)
    {
        var toggle = new CheckBox { Text = label, AutoSize = true, Margin = new Padding(0, 4, 0, 4) };
        toggle.CheckedChanged += delegate { textBox.UseSystemPasswordChar = !toggle.Checked; };
        page.Controls.Add(toggle, 1, row);
    }

    private string ReadUserConfig(string relative)
    {
        try { return File.Exists(Path.Combine(root, relative)) ? File.ReadAllText(Path.Combine(root, relative), Encoding.UTF8) : ""; }
        catch { return ""; }
    }

    private void WriteUserConfig(string relative, string content)
    {
        var file = Path.Combine(root, relative);
        var directory = Path.GetDirectoryName(file);
        if (!Directory.Exists(directory)) Directory.CreateDirectory(directory);
        File.WriteAllText(file, content ?? "", new UTF8Encoding(true));
    }

    private static string ReadConfigValue(string text, string key)
    {
        var match = Regex.Match(text ?? "", "^\\s*" + Regex.Escape(key) + "\\s*[:\uff1a]\\s*(?<value>.*)$", RegexOptions.Multiline | RegexOptions.IgnoreCase);
        return match.Success ? match.Groups["value"].Value.Trim() : "";
    }

    private static string ReadFirstUrl(string text)
    {
        var match = Regex.Match(text ?? "", "https?://\\S+", RegexOptions.IgnoreCase);
        return match.Success ? match.Value.Trim() : "";
    }

    private static bool IsEnabledConfig(string value)
    {
        var text = String.IsNullOrWhiteSpace(value) ? "" : value.Trim().ToLowerInvariant();
        return text != "no" && text != "off" && text != "false" && text != "0" && text != "\u5173\u95ed";
    }

    private void OpenConfig(string relative)
    {
        EnsureFile(relative, "");
        Process.Start(new ProcessStartInfo("notepad.exe", "\"" + Path.Combine(root, relative) + "\"") { UseShellExecute = true });
    }

    private bool IsRunning()
    {
        var lockFile = Path.Combine(automation, "data", "watchdog-ps.lock");
        var processId = ReadCount(ReadObject(lockFile), "pid").GetValueOrDefault();
        if (processId <= 0) return false;
        try
        {
            var expected = Path.Combine(automation, "scripts", "watchdog.ps1").Replace('/', '\\');
            using (var searcher = new ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE ProcessId = " + processId))
            {
                foreach (ManagementObject process in searcher.Get())
                {
                    var commandLine = Convert.ToString(process["CommandLine"]) ?? "";
                    return commandLine.Replace('/', '\\').IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0;
                }
            }
        }
        catch { }
        return false;
    }

    private void RefreshUi()
    {
        if (!HasModeEdits()) RefreshMode();
        var snapshot = ReadObject(Path.Combine(ModeStatusDirectory(), "status_snapshot.json"));
        var today = ReadString(snapshot, "statsDate") == BeijingNow().Substring(0, 10);
        if (savedRunMode != NormalMode && !today) snapshot = null;
        var autoTaskInQueue = RefreshBrowserQueue();
        RefreshHealth(IsRunning() || autoTaskInQueue, snapshot);
        if (tabs.SelectedTab == batchResultsTab) RefreshBatchResults();

        completedMetric.Text = FormatCount(today ? ReadCount(snapshot, "todayOutputCount") : null);
        pendingMetric.Text = FormatCount(ReadCount(snapshot, "pendingCount"));
        retryMetric.Text = FormatCount(ReadCount(snapshot, "retryQueueCount"));
        var failures = ReadCount(snapshot, "terminalFailureCount");
        failureMetric.Text = FormatCount(failures);
        failureMetric.ForeColor = failures.GetValueOrDefault() > 0 ? ErrorInk : Ink;
        if (tabs.SelectedTab == detailsTab) RefreshDetails();

        var date = DateTime.Now.ToString("yyyy-MM-dd");
        UpdateLog(mainLog, Tail(Path.Combine(automation, "logs", "run-" + date + ".log")));
        UpdateLog(watchdogLog, Tail(Path.Combine(automation, "logs", "watchdog-" + date + ".log")));
        UpdateLog(fallbackLog, Tail(Path.Combine(root, "兜底", "兜底日志.txt")));
    }

    private void RefreshHealth(bool watchdogRunning, Dictionary<string, object> snapshot)
    {
        var health = ReadString(snapshot, "runtimeHealth");
        var reason = ReadString(snapshot, "lastGlobalError");
        var abnormal = health == "浏览器不可用" || health == "本轮异常" || !String.IsNullOrWhiteSpace(reason);
        var label = watchdogRunning ? "守护已启动" : "守护未启动";
        var detail = watchdogRunning ? "等待运行回报。" : "可启动 7×24 守护，或手动运行一次。";
        if (abnormal)
        {
            label += " · " + (health == "浏览器不可用" ? "上次回报：浏览器不可用" : "上次回报：运行异常");
            var firstLine = reason.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
            detail = firstLine.Length > 0 ? firstLine[0].Trim() : "请查看守护日志了解原因。";
        }
        else if (savedRunMode == FeishuMode && String.CompareOrdinal(BeijingNow().Substring(11, 5), "10:30") < 0)
        {
            detail = "飞书表格模式将在北京时间 10:30 后处理当天书籍。";
        }
        else if (watchdogRunning && health == "运行中")
        {
            label += " · 最近回报：正在处理";
            detail = "当前选择：" + RunModeLabel(savedRunMode) + "。";
        }
        else if (watchdogRunning && health == "正常")
        {
            label += " · 最近一轮已完成";
            detail = "守护已报告上一轮完成。";
        }

        healthPanel.BackColor = abnormal ? ErrorSurface : Color.FromArgb(229, 238, 251);
        state.ForeColor = abnormal ? ErrorInk : Ink;
        stateDetail.ForeColor = abnormal ? ErrorInk : Muted;
        state.Text = label;
        stateDetail.Text = detail;
        statusTip.SetToolTip(stateDetail, detail);
    }

    private void RefreshDetails()
    {
        var mode = RunModeLabel(savedRunMode);
        if (savedRunMode == NormalMode)
            mode += "（" + (savedPlatform && savedFallback ? "平台＋兜底" : savedPlatform ? "仅平台" : savedFallback ? "仅兜底" : "未选择") + "）";
        var text = "当前北京时间：" + BeijingNow() + Environment.NewLine
            + "已保存的运行模式：" + (modeAvailable ? mode : "暂无") + Environment.NewLine + Environment.NewLine
            + ReadStatus();
        if (savedRunMode == NormalMode)
            text += Environment.NewLine + Environment.NewLine + ReadFallbackSummary() + Environment.NewLine + ReadFallbackTodayCounts();
        UpdateLog(statusBox, text);
    }

    private string ModeStatusDirectory()
    {
        var data = Path.Combine(automation, "data");
        return savedRunMode == NormalMode ? data : Path.Combine(data, "modes", savedRunMode);
    }

    private Dictionary<string, object> ReadObject(string path)
    {
        try
        {
            if (!File.Exists(path)) return null;
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var reader = new StreamReader(stream, Encoding.UTF8))
            {
                return json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
            }
        }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
    }

    private static string ReadString(Dictionary<string, object> data, string key)
    {
        object value;
        return data != null && data.TryGetValue(key, out value) ? value as string ?? "" : "";
    }

    private static int? ReadCount(Dictionary<string, object> data, string key)
    {
        object value;
        int count;
        return data != null && data.TryGetValue(key, out value) && int.TryParse(Convert.ToString(value), out count) && count >= 0
            ? (int?)count : null;
    }

    private static string FormatCount(int? count)
    {
        return count.HasValue ? count.Value.ToString() : "—";
    }

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);

    private static void UpdateLog(TextBox box, string text)
    {
        if (box.Text == text) return;
        if (!box.IsHandleCreated)
        {
            box.Text = text;
            return;
        }

        const int firstVisibleLine = 0x00CE;
        const int lineScroll = 0x00B6;
        var first = SendMessage(box.Handle, firstVisibleLine, IntPtr.Zero, IntPtr.Zero).ToInt32();
        var start = box.SelectionStart;
        var length = box.SelectionLength;
        box.Text = text;
        start = Math.Min(start, text.Length);
        box.Select(start, Math.Min(length, text.Length - start));
        var current = SendMessage(box.Handle, firstVisibleLine, IntPtr.Zero, IntPtr.Zero).ToInt32();
        SendMessage(box.Handle, lineScroll, IntPtr.Zero, new IntPtr(first - current));
    }

    private string ReadStatus()
    {
        var file = savedRunMode == NormalMode ? Path.Combine(root, "状态面板.txt") : Path.Combine(ModeStatusDirectory(), "status_panel.txt");
        if (savedRunMode != NormalMode &&
            ReadString(ReadObject(Path.Combine(ModeStatusDirectory(), "status_snapshot.json")), "statsDate") != BeijingNow().Substring(0, 10))
            return "本模式今天暂无运行记录。";
        if (!File.Exists(file)) return "状态面板：暂无数据";
        try
        {
            var text = File.ReadAllText(file, Encoding.UTF8).Trim();
            return string.IsNullOrEmpty(text) ? "状态面板：暂无数据" : text;
        }
        catch (Exception error) { return "状态面板读取失败：" + error.Message; }
    }

    private void ShowTerminalFailureDetails(object sender, EventArgs e)
    {
        var file = Path.Combine(ModeStatusDirectory(), "terminal_failure_details.tsv");
        var datedSnapshot = savedRunMode == NormalMode ||
            ReadString(ReadObject(Path.Combine(ModeStatusDirectory(), "status_snapshot.json")), "statsDate") == BeijingNow().Substring(0, 10);
        if (!File.Exists(file) || !datedSnapshot)
        {
            MessageBox.Show(this, "\u6682\u65e0\u5f7b\u5e95\u5931\u8d25\u8be6\u60c5\u3002", "\u5f7b\u5e95\u5931\u8d25\u961f\u5217", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        var lines = File.ReadAllLines(file, Encoding.UTF8);
        var window = new Form { Text = "\u5f7b\u5e95\u5931\u8d25\u961f\u5217\u8be6\u60c5", StartPosition = FormStartPosition.CenterParent, Size = new Size(1100, 620), MinimumSize = new Size(820, 420), Font = Font };
        var grid = new DataGridView {
            Dock = DockStyle.Fill,
            ReadOnly = true,
            AllowUserToAddRows = false,
            AllowUserToDeleteRows = false,
            AutoSizeRowsMode = DataGridViewAutoSizeRowsMode.AllCells,
            RowHeadersVisible = false,
            SelectionMode = DataGridViewSelectionMode.FullRowSelect,
            MultiSelect = false,
        };
        var headers = new[] { "\u53d1\u73b0\u65f6\u95f4", "\u5f7b\u5e95\u5931\u8d25\u65f6\u95f4", "\u4e66\u7c4d\u540d\u79f0", "\u4e66\u7c4d ID", "\u5931\u8d25\u539f\u56e0", "\u5c1d\u8bd5\u6b21\u6570", "\u6765\u6e90" };
        foreach (var header in headers) grid.Columns.Add(header, header);
        grid.Columns[0].Width = 145;
        grid.Columns[1].Width = 145;
        grid.Columns[2].Width = 220;
        grid.Columns[3].Width = 115;
        grid.Columns[4].AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill;
        grid.Columns[5].Width = 80;
        grid.Columns[6].Width = 80;
        for (var index = 1; index < lines.Length; index++)
        {
            if (String.IsNullOrWhiteSpace(lines[index])) continue;
            var values = lines[index].Split(new[] { '\t' }, 7);
            Array.Resize(ref values, 7);
            values[0] = FormatDetailTime(values[0]);
            values[1] = FormatDetailTime(values[1]);
            values[6] = values[6] == "platform" ? "\u5e73\u53f0" : (values[6] == "fallback" ? "\u515c\u5e95" : values[6]);
            grid.Rows.Add(values);
        }
        window.Controls.Add(grid);
        window.ShowDialog(this);
    }

    private static string FormatDetailTime(string value)
    {
        DateTimeOffset parsed;
        if (!DateTimeOffset.TryParse(value, out parsed)) return value ?? "";
        try { return TimeZoneInfo.ConvertTime(parsed, TimeZoneInfo.FindSystemTimeZoneById("China Standard Time")).ToString("yyyy-MM-dd HH:mm:ss"); }
        catch { return parsed.ToString("yyyy-MM-dd HH:mm:ss"); }
    }

    private string ReadFallbackTodayCounts()
    {
        const string shortList = "\u203c\ufe0f\u52a0\u6025\u8d85\u77ed\u4e66\u5355";
        const string mediumList = "\u203c\ufe0f\u52a0\u6025\u4e2d\u77ed\u4e66\u5355";
        var sourceById = new Dictionary<string, string>();
        var markedToday = new Dictionary<string, HashSet<string>> {
            { shortList, new HashSet<string>() }, { mediumList, new HashSet<string>() }
        };
        var actualToday = new Dictionary<string, HashSet<string>> {
            { shortList, new HashSet<string>() }, { mediumList, new HashSet<string>() }
        };

        try
        {
            var stateFile = Path.Combine(root, "\u515c\u5e95", "\u515c\u5e95\u72b6\u6001.json");
            if (File.Exists(stateFile))
            {
                var json = File.ReadAllText(stateFile, Encoding.UTF8);
                foreach (Match item in Regex.Matches(json, "\\\"(?<id>\\d+)\\\"\\s*:\\s*\\{(?<body>[^{}]*)\\}"))
                {
                    var id = item.Groups["id"].Value;
                    var body = item.Groups["body"].Value;
                    var source = ReadJsonString(body, "source");
                    var listName = FallbackListName(source, shortList, mediumList);
                    if (listName == null) continue;
                    sourceById[id] = listName;
                    if (IsChinaToday(ReadJsonString(body, "successAt"))) markedToday[listName].Add(id);
                }
            }

            var logFile = Path.Combine(root, "\u515c\u5e95", "\u515c\u5e95\u65e5\u5fd7.txt");
            if (File.Exists(logFile))
            {
                foreach (var line in File.ReadAllLines(logFile, Encoding.UTF8))
                {
                    var match = Regex.Match(line, "^\\[(?<at>[^\\]]+)\\].*\\u515c\\u5e95\\u51fa\\u4e66\\u6210\\u529f\uff1a(?<id>\\d+)");
                    if (!match.Success || !IsChinaLogDate(match.Groups["at"].Value)) continue;
                    string listName;
                    if (sourceById.TryGetValue(match.Groups["id"].Value, out listName)) actualToday[listName].Add(match.Groups["id"].Value);
                }
            }
        }
        catch { }

        return shortList + "\u6210\u529f\u515c\u5e95\uff1a" + actualToday[shortList].Count + Environment.NewLine
            + mediumList + "\u6210\u529f\u515c\u5e95\uff1a" + actualToday[mediumList].Count + Environment.NewLine
            + "\u4eca\u65e5\u5df2\u6807\u8bb0\u5b8c\u6210" + Environment.NewLine
            + shortList + "\uff1a" + markedToday[shortList].Count + Environment.NewLine
            + mediumList + "\uff1a" + markedToday[mediumList].Count;
    }

    private static string FallbackListName(string source, string shortList, string mediumList)
    {
        if (String.IsNullOrEmpty(source)) return null;
        if (source.IndexOf("\u52a0\u6025\u8d85\u77ed\u4e66\u5355", StringComparison.Ordinal) >= 0) return shortList;
        if (source.IndexOf("\u52a0\u6025\u4e2d\u77ed\u4e66\u5355", StringComparison.Ordinal) >= 0) return mediumList;
        return null;
    }

    private static string ReadJsonString(string json, string property)
    {
        var match = Regex.Match(json ?? "", "\\\"" + Regex.Escape(property) + "\\\"\\s*:\\s*\\\"(?<value>(?:\\\\.|[^\\\"])*)\\\"");
        return match.Success ? Regex.Unescape(match.Groups["value"].Value) : "";
    }

    private static bool IsChinaToday(string value)
    {
        DateTimeOffset parsed;
        if (!DateTimeOffset.TryParse(value, out parsed)) return false;
        try { return TimeZoneInfo.ConvertTimeBySystemTimeZoneId(parsed.UtcDateTime, "China Standard Time").ToString("yyyy-MM-dd") == BeijingNow().Substring(0, 10); }
        catch { return parsed.LocalDateTime.Date == DateTime.Now.Date; }
    }

    private static bool IsChinaLogDate(string value)
    {
        DateTime parsed;
        return DateTime.TryParse(value, out parsed) && parsed.ToString("yyyy-MM-dd") == BeijingNow().Substring(0, 10);
    }

    private static string BeijingNow()
    {
        try { return TimeZoneInfo.ConvertTimeBySystemTimeZoneId(DateTime.UtcNow, "China Standard Time").ToString("yyyy-MM-dd HH:mm:ss"); }
        catch { return DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"); }
    }

    private string ReadFallbackSummary()
    {
        var file = Path.Combine(root, "兜底", "兜底状态.json");
        if (!File.Exists(file)) return "兜底状态：暂无数据";
        try
        {
            var json = File.ReadAllText(file, Encoding.UTF8);
            var records = Regex.Matches(json, "\\\"bookId\\\"\\s*:").Count;
            var completed = Regex.Matches(json, "\\\"successAt\\\"\\s*:").Count;
            var failures = Regex.Matches(json, "\\\"nextRetryAt\\\"\\s*:").Count;
            var maxFail = 0;
            foreach (Match match in Regex.Matches(json, "\\\"failCount\\\"\\s*:\\s*(\\d+)")) maxFail = Math.Max(maxFail, int.Parse(match.Groups[1].Value));
            return string.Format("记录 {0} 本，已完成 {1} 本，失败重试中 {2} 本，最高失败 {3} 次", records, completed, failures, maxFail);
        }
        catch (Exception error) { return "兜底状态读取失败：" + error.Message; }
    }

    private static string Tail(string file)
    {
        try
        {
            if (!File.Exists(file)) return "暂无日志";
            const int maxBytes = 96 * 1024;
            byte[] bytes;
            using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                var startOffset = Math.Max(0, stream.Length - maxBytes);
                stream.Seek(startOffset, SeekOrigin.Begin);
                var length = (int)(stream.Length - startOffset);
                bytes = new byte[length];
                stream.Read(bytes, 0, bytes.Length);
            }
            var lines = Encoding.UTF8.GetString(bytes).Split(new[] { "\r\n", "\n" }, StringSplitOptions.None);
            var start = Math.Max(0, lines.Length - 180);
            return string.Join(Environment.NewLine, lines, start, lines.Length - start);
        }
        catch (Exception error) { return "日志读取失败：" + error.Message; }
    }

    private void RunSelfCheck(object sender, EventArgs e)
    {
        summary.Text = "正在执行自检...";
        Task.Run(delegate
        {
            var script = Path.Combine(automation, "scripts", "self-check.ps1");
            var check = RunCapture("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\"", root);
            var output = string.IsNullOrWhiteSpace(check.Item2) ? "自检没有返回内容" : check.Item2;
            BeginInvoke((Action)delegate { mainLog.Text = output; summary.Text = check.Item1 == 0 ? "完整自检通过" : "自检发现问题"; MessageBox.Show(output, "点重自动化自检", MessageBoxButtons.OK, check.Item1 == 0 ? MessageBoxIcon.Information : MessageBoxIcon.Warning); });
        });
    }

    private static Tuple<int, string> RunCapture(string file, string args, string workingDirectory)
    {
        var info = new ProcessStartInfo(file, args) { WorkingDirectory = workingDirectory, UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        using (var process = Process.Start(info))
        {
            var output = process.StandardOutput.ReadToEnd() + process.StandardError.ReadToEnd();
            process.WaitForExit();
            return Tuple.Create(process.ExitCode, output);
        }
    }
}
