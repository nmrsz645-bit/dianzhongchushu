using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal sealed partial class MainForm
{
    private readonly Label browserQueueNotice = new Label();
    private readonly ComboBox batchPicker = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 230 };
    private readonly Label batchSummary = new Label { AutoSize = true, ForeColor = Muted };
    private readonly TextBox batchExplanation = NewInfoBox();
    private readonly DataGridView batchTable = new DataGridView
    {
        Dock = DockStyle.Fill, ReadOnly = true, AllowUserToAddRows = false, AllowUserToDeleteRows = false,
        RowHeadersVisible = false, SelectionMode = DataGridViewSelectionMode.FullRowSelect, MultiSelect = false,
        BackgroundColor = Color.White, BorderStyle = BorderStyle.FixedSingle, GridColor = Border,
    };
    private TabPage batchResultsTab;
    private bool changingBatchChoices;
    private string displayedBatch;
    private string displayedBatchContent;
    private bool displayedBatchInterrupted;

    private string BatchRoot { get { return Path.Combine(automation, "data", "manual-batches"); } }

    private TabPage CreateBatchResultsPage()
    {
        batchResultsTab = new TabPage("批量结果") { BackColor = Color.White };
        var page = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, Padding = new Padding(10), RowCount = 4 };
        page.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        page.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        page.RowStyles.Add(new RowStyle(SizeType.Absolute, 42));
        var actions = NewActionRow();
        actions.Controls.Add(new Label { Text = "批次", AutoSize = true, Margin = new Padding(0, 8, 10, 0) });
        batchPicker.Margin = new Padding(0, 5, 10, 4);
        batchPicker.AccessibleName = "选择批次";
        actions.Controls.Add(batchPicker);
        AddButton(actions, "新建批次", RunBatchBooks);
        page.Controls.Add(actions, 0, 0);

        batchSummary.Margin = new Padding(0, 5, 0, 8);
        page.Controls.Add(batchSummary, 0, 1);
        page.SizeChanged += delegate { batchSummary.MaximumSize = new Size(Math.Max(1, page.ClientSize.Width - 20), 0); };

        batchTable.AccessibleName = "逐本处理结果";
        batchTable.DefaultCellStyle.ForeColor = Ink;
        batchTable.DefaultCellStyle.SelectionBackColor = Color.FromArgb(222, 235, 252);
        batchTable.DefaultCellStyle.SelectionForeColor = Ink;
        batchTable.AlternatingRowsDefaultCellStyle.BackColor = Color.FromArgb(247, 249, 252);
        batchTable.RowTemplate.Height = 26;
        batchTable.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "书籍 ID", Width = 170, SortMode = DataGridViewColumnSortMode.NotSortable });
        batchTable.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "处理状态", Width = 105, SortMode = DataGridViewColumnSortMode.NotSortable });
        batchTable.Columns.Add(new DataGridViewTextBoxColumn
        {
            HeaderText = "原因或说明", AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill,
            MinimumWidth = 140, SortMode = DataGridViewColumnSortMode.NotSortable,
        });
        page.Controls.Add(batchTable, 0, 2);
        batchExplanation.AccessibleName = "当前书籍的详细说明";
        batchExplanation.ForeColor = Muted;
        page.Controls.Add(batchExplanation, 0, 3);
        batchResultsTab.Controls.Add(page);
        batchPicker.SelectedIndexChanged += delegate { if (!changingBatchChoices) ReadSelectedBatch(); };
        batchTable.SelectionChanged += delegate
        {
            var row = batchTable.CurrentRow;
            batchExplanation.Text = row == null || row.Cells[2].Value == null ? "" : Convert.ToString(row.Cells[2].Value);
        };
        return batchResultsTab;
    }

    private void RunBatchBooks(object sender, EventArgs e)
    {
        using (var dialog = new Form
        {
            Text = "新建批量处理", StartPosition = FormStartPosition.CenterParent, ClientSize = new Size(560, 420),
            MinimumSize = new Size(430, 340), Font = Font, ForeColor = Ink,
        })
        {
            var content = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4, Padding = new Padding(14) };
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            content.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            content.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            content.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            content.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            content.Controls.Add(new Label
            {
                Text = "每行输入一个书籍 ID。手动批量会重新出书，重复 ID 只处理一次。",
                Dock = DockStyle.Fill, Height = 28, ForeColor = Muted,
            }, 0, 0);
            var input = new TextBox
            {
                Multiline = true, WordWrap = false, ScrollBars = ScrollBars.Both, Dock = DockStyle.Fill,
                Font = new Font("Consolas", 10F), AccessibleName = "书籍 ID 列表",
            };
            content.Controls.Add(input, 0, 1);
            var validation = new Label { Dock = DockStyle.Fill, Height = 43, Margin = new Padding(3, 7, 3, 3) };
            content.Controls.Add(validation, 0, 2);
            var actions = NewActionRow();
            actions.FlowDirection = FlowDirection.RightToLeft;
            var submit = AddButton(actions, "提交批次", null);
            var cancel = AddButton(actions, "取消", delegate { dialog.Close(); });
            cancel.DialogResult = DialogResult.Cancel;
            dialog.CancelButton = cancel;
            content.Controls.Add(actions, 0, 3);
            dialog.Controls.Add(content);

            var ids = new List<string>();
            EventHandler validate = delegate
            {
                ids.Clear();
                var seen = new HashSet<string>(StringComparer.Ordinal);
                var invalidLines = new List<int>();
                var duplicates = 0;
                var lines = input.Lines;
                for (var index = 0; index < lines.Length; index++)
                {
                    var id = lines[index].Trim();
                    if (id.Length == 0) continue;
                    if (!Regex.IsMatch(id, @"\A[0-9]+\z")) invalidLines.Add(index + 1);
                    else if (seen.Add(id)) ids.Add(id);
                    else duplicates++;
                }
                validation.Text = string.Format("有效 {0} 本   重复 {1} 行   格式有误 {2} 行", ids.Count, duplicates, invalidLines.Count);
                if (invalidLines.Count > 0)
                {
                    var shown = Math.Min(invalidLines.Count, 6);
                    validation.Text += "\r\n将跳过第 " + string.Join("、", invalidLines.GetRange(0, shown))
                        + (invalidLines.Count > shown ? " 等" : "") + " 行无效输入。";
                }
                validation.ForeColor = invalidLines.Count > 0 ? ErrorInk : Muted;
                submit.Enabled = ids.Count > 0;
                submit.Text = ids.Count > 0 ? "提交 " + ids.Count + " 本" : "提交批次";
            };
            input.TextChanged += validate;
            validate(null, EventArgs.Empty);
            submit.Click += delegate
            {
                var batch = SubmitBatch(ids);
                if (batch == null) return;
                dialog.Close();
                tabs.SelectedTab = batchResultsTab;
                RefreshBatchResults(batch);
            };
            dialog.ActiveControl = input;
            dialog.ShowDialog(this);
        }
    }

    private string SubmitBatch(List<string> ids)
    {
        var now = DateTime.UtcNow;
        var name = now.ToString("yyyyMMdd-HHmmss-fff", CultureInfo.InvariantCulture) + "-" + Guid.NewGuid().ToString("N").Substring(0, 12);
        var path = Path.Combine(BatchRoot, name);
        var input = Path.Combine(path, "input.txt");
        var result = Path.Combine(path, "result.json");
        var queued = new Dictionary<string, object>
        {
            { "status", "queued" }, { "createdAt", now.ToString("o") }, { "reason", "" },
            { "items", ids.ConvertAll(id => new { bookId = id, status = "queued", reason = "" }) },
        };
        try
        {
            Directory.CreateDirectory(path);
            File.WriteAllLines(input, ids, new UTF8Encoding(false));
            File.WriteAllText(result, json.Serialize(queued), new UTF8Encoding(false));
        }
        catch (IOException error) { ShowBatchFileError(error); return null; }
        catch (UnauthorizedAccessException error) { ShowBatchFileError(error); return null; }

        using (var process = LaunchNode("src\\run-books.js", "\"" + input + "\" \"" + result + "\""))
        {
            if (process != null)
            {
                try
                {
                    var launch = json.Serialize(new { workerPid = process.Id, workerStartedAt = now.ToString("o") });
                    File.WriteAllText(Path.Combine(path, "launch.json"), launch, new UTF8Encoding(false));
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            else
            {
                queued["status"] = "failed";
                queued["reason"] = "批量脚本未能启动，请查看刚才的提示。";
                try { File.WriteAllText(result, json.Serialize(queued), new UTF8Encoding(false)); }
                catch (IOException error) { ShowBatchFileError(error); }
                catch (UnauthorizedAccessException error) { ShowBatchFileError(error); }
            }
        }
        return name;
    }

    private static void ShowBatchFileError(Exception error)
    {
        MessageBox.Show("无法保存批次文件。\r\n" + error.Message, "点重自动化", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    private sealed class BatchChoice
    {
        public string Name;
        public override string ToString()
        {
            DateTime timestamp;
            if (!DateTime.TryParseExact(Name.Substring(0, 19), "yyyyMMdd-HHmmss-fff", CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out timestamp)) return Name;
            return timestamp.ToLocalTime().ToString("MM-dd HH:mm:ss") + "  ·  " + Name.Substring(20, 4);
        }
    }

    private void RefreshBatchResults(string selected = null)
    {
        string[] directories;
        try { directories = Directory.Exists(BatchRoot) ? Directory.GetDirectories(BatchRoot) : new string[0]; }
        catch (IOException) { return; }
        catch (UnauthorizedAccessException) { return; }

        var names = new List<string>();
        foreach (var dir in directories)
        {
            var name = Path.GetFileName(dir);
            if (Regex.IsMatch(name, @"\A[0-9]{8}-[0-9]{6}-[0-9]{3}-[a-f0-9]{12}\z") &&
                File.Exists(Path.Combine(dir, "result.json"))) names.Add(name);
        }
        names.Sort(StringComparer.Ordinal);
        names.Reverse();
        var current = batchPicker.SelectedItem as BatchChoice;
        var previous = selected ?? (current == null ? null : current.Name);
        var changed = batchPicker.Items.Count != names.Count;
        for (var index = 0; !changed && index < names.Count; index++)
            changed = ((BatchChoice)batchPicker.Items[index]).Name != names[index];
        changingBatchChoices = true;
        try
        {
            if (changed)
            {
                batchPicker.BeginUpdate();
                batchPicker.Items.Clear();
                foreach (var name in names) batchPicker.Items.Add(new BatchChoice { Name = name });
                batchPicker.EndUpdate();
            }
            var requested = names.IndexOf(previous);
            batchPicker.SelectedIndex = requested >= 0 ? requested : names.Count > 0 ? 0 : -1;
        }
        finally { changingBatchChoices = false; }
        ReadSelectedBatch();
    }

    private void ReadSelectedBatch()
    {
        var choice = batchPicker.SelectedItem as BatchChoice;
        if (choice == null)
        {
            batchTable.Rows.Clear();
            displayedBatch = null;
            batchSummary.Text = "暂无批次。点「新建批次」后，可在这里查看每一本的结果。";
            return;
        }
        var directory = Path.Combine(BatchRoot, choice.Name);
        var result = ReadObject(Path.Combine(directory, "result.json"));
        if (result == null)
        {
            if (displayedBatch != choice.Name) { batchTable.Rows.Clear(); batchSummary.Text = "暂时无法读取这个批次。"; }
            return;
        }
        var state = ReadString(result, "status");
        var interrupted = (state == "queued" || state == "running") && BatchWorkerMissing(result, directory);
        var signature = json.Serialize(result);
        if (displayedBatch == choice.Name && displayedBatchContent == signature && displayedBatchInterrupted == interrupted) return;
        var previousRow = displayedBatch == choice.Name && batchTable.CurrentRow != null ? batchTable.CurrentRow.Index : -1;
        var first = displayedBatch == choice.Name ? batchTable.FirstDisplayedScrollingRowIndex : -1;
        displayedBatch = choice.Name;
        displayedBatchContent = signature;
        displayedBatchInterrupted = interrupted;
        var rows = new List<DataGridViewRow>();
        var success = 0;
        var failed = 0;
        var skipped = 0;
        foreach (var item in ObjectRows(result, "items"))
        {
            var itemStatus = ReadString(item, "status");
            var reason = ReadString(item, "reason");
            if (itemStatus == "success") success++;
            if (itemStatus == "failed") failed++;
            if (itemStatus == "skipped") skipped++;
            var row = new DataGridViewRow();
            row.CreateCells(batchTable, ReadString(item, "bookId"), BatchItemLabel(itemStatus, interrupted || state == "failed"), reason);
            if (itemStatus == "failed") row.Cells[1].Style.ForeColor = ErrorInk;
            rows.Add(row);
        }
        batchTable.SuspendLayout();
        try
        {
            batchTable.Rows.Clear();
            if (rows.Count > 0) batchTable.Rows.AddRange(rows.ToArray());
            if (previousRow >= 0 && previousRow < rows.Count) batchTable.CurrentCell = batchTable.Rows[previousRow].Cells[0];
            if (first >= 0 && first < rows.Count) batchTable.FirstDisplayedScrollingRowIndex = first;
        }
        finally { batchTable.ResumeLayout(); }
        var heading = interrupted ? "批次已中断" : state == "queued" ? "排队中" : state == "running" ? "处理中"
            : state == "completed" ? "处理结束" : state == "failed" ? "批次失败" : "等待结果";
        batchSummary.Text = string.Format("{0}   ·   共 {1} 本   ·   成功 {2}   失败 {3}   跳过 {4}", heading, rows.Count, success, failed, skipped);
        var batchError = interrupted ? "执行进程已退出，未完成的书籍没有确认结果。" : ReadString(result, "reason");
        if (batchError.Length > 0) batchSummary.Text += "\r\n" + batchError;
        batchSummary.ForeColor = interrupted || state == "failed" || failed > 0 ? ErrorInk : Muted;
    }

    private bool BatchWorkerMissing(Dictionary<string, object> result, string directory)
    {
        var pid = ReadCount(result, "workerPid");
        var started = ReadString(result, "workerStartedAt");
        if (pid.GetValueOrDefault() <= 0)
        {
            var launch = ReadObject(Path.Combine(directory, "launch.json"));
            pid = ReadCount(launch, "workerPid");
            started = ReadString(launch, "workerStartedAt");
        }
        if (pid.GetValueOrDefault() > 0) return !TaskProcessIsAlive(pid.Value, started, true);
        DateTimeOffset submitted;
        return DateTimeOffset.TryParse(ReadString(result, "createdAt"), out submitted) &&
            DateTimeOffset.UtcNow - submitted > TimeSpan.FromSeconds(45);
    }

    private static string BatchItemLabel(string status, bool interrupted)
    {
        switch (status)
        {
            case "success": return "成功";
            case "failed": return "失败";
            case "skipped": return "跳过";
            case "running": return interrupted ? "结果未确认" : "处理中";
            default: return interrupted ? "未处理" : "待处理";
        }
    }

    private static IEnumerable<Dictionary<string, object>> ObjectRows(Dictionary<string, object> data, string key)
    {
        object value;
        if (data == null || !data.TryGetValue(key, out value)) yield break;
        var items = value as IEnumerable;
        if (items == null) yield break;
        foreach (var item in items)
        {
            var row = item as Dictionary<string, object>;
            if (row != null) yield return row;
        }
    }

    private bool RefreshBrowserQueue()
    {
        var queue = ReadObject(Path.Combine(automation, "data", "browser-task-queue.json"));
        object activeValue;
        var active = queue != null && queue.TryGetValue("active", out activeValue) ? activeValue as Dictionary<string, object> : null;
        var waiting = 0;
        var autoTask = false;
        foreach (var item in ObjectRows(queue, "waiting"))
        {
            if (!QueueTaskIsAlive(item)) continue;
            waiting++;
            autoTask |= IsAutoWatchTask(ReadString(item, "kind"));
        }
        var activeLabel = "无运行任务";
        if (QueueTaskIsAlive(active))
        {
            object waitingForChrome;
            var blocked = active.TryGetValue("waitingForChrome", out waitingForChrome) && Equals(waitingForChrome, true);
            var kind = ReadString(active, "kind");
            autoTask |= IsAutoWatchTask(kind);
            activeLabel = BrowserTaskLabel(kind) + (blocked ? "正在等待旧 Chrome 窗口关闭" : "正在运行");
        }
        browserQueueNotice.Text = "Chrome 队列 · " + activeLabel + " · 等待 " + waiting + " 项";
        return autoTask;
    }

    private static bool IsAutoWatchTask(string kind)
    {
        return kind == "auto-scan" || kind == "auto-retry";
    }

    private bool QueueTaskIsAlive(Dictionary<string, object> task)
    {
        var pid = ReadCount(task, "pid").GetValueOrDefault();
        return pid > 0 && TaskProcessIsAlive(pid, ReadString(task, "queuedAt"), false);
    }

    private static bool TaskProcessIsAlive(int pid, string timestamp, bool approximateLaunch)
    {
        try
        {
            using (var process = Process.GetProcessById(pid))
            {
                if (process.HasExited) return false;
                DateTimeOffset time;
                if (!DateTimeOffset.TryParse(timestamp, out time)) return true;
                var difference = (process.StartTime.ToUniversalTime() - time.UtcDateTime).TotalSeconds;
                // The queue time can be long after the worker started. Launch records describe the worker itself.
                return approximateLaunch ? Math.Abs(difference) <= 20 : difference <= 3;
            }
        }
        catch (ArgumentException) { return false; }
        catch (InvalidOperationException) { return false; }
        catch (Win32Exception) { return true; }
    }

    private static string BrowserTaskLabel(string kind)
    {
        switch (kind)
        {
            case "auto-scan": return "自动守护";
            case "auto-retry": return "自动重试";
            case "manual-scan": return "手动扫描";
            case "manual-batch": return "手动批量";
            case "manual-book": return "手动单本";
            case "manual-login": return "Chrome 登录";
            case "baseline": return "一键基准";
            case "fallback": return "兜底";
            default: return "浏览器任务";
        }
    }
}
