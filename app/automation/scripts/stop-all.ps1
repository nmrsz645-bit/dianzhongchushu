$ErrorActionPreference = "Continue"

$AutomationDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$RootDir = (Resolve-Path (Join-Path $AutomationDir "..")).Path
$ChromeProfile = Join-Path $RootDir "ChromeProfile"
$BundledNode = Join-Path $RootDir "runtime\node\node.exe"
$QueuePath = Join-Path $AutomationDir "data\browser-task-queue.json"
$CurrentPid = $PID

function Normalize($Text) {
  return ([string]$Text).Replace('/', '\')
}

function Is-AutomationEntryCommand($CommandLine) {
  return @(
    "7x24守护运行.bat",
    "每40分钟监控.bat",
    "运行一次.bat",
    "一键基准.bat",
    "打开登录页面.bat",
    "处理单本书.bat",
    "批量处理书籍.bat",
    "watchdog.ps1",
    "scan-once.js",
    "watch-40min.js",
    "run-book.js",
    "run-books.js",
    "baseline-now.js",
    "open-login.js",
    "watch-fallback.js",
    "run-once.js"
  ) | Where-Object { $CommandLine -match ('(?:^|[\s"\\])' + [regex]::Escape($_) + '(?=[\s"]|$)') } | Select-Object -First 1
}

function Is-RootAutomationCommand($CommandLine, $Entry) {
  $absolutePath = switch ($Entry) {
    'watchdog.ps1' { Join-Path $AutomationDir 'scripts\watchdog.ps1' }
    'run-once.js' { Join-Path $RootDir '兜底\run-once.js' }
    'watch-fallback.js' { Join-Path $RootDir '兜底\watch-fallback.js' }
    default {
      if ($Entry.EndsWith('.bat')) { Join-Path $RootDir $Entry }
      else { Join-Path $AutomationDir ('src\' + $Entry) }
    }
  }
  return $CommandLine -match ('(?:^|[\s"])' + [regex]::Escape($absolutePath) + '(?=[\s"]|$)')
}

function Read-QueueOwners {
  $owners = @{}
  try {
    $queue = Get-Content -LiteralPath $QueuePath -Encoding UTF8 -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    foreach ($task in @($queue.active) + @($queue.waiting)) {
      if ($task -and $task.pid -and $task.queuedAt) {
        $owners[[int]$task.pid] = @{
          QueuedAt = [DateTimeOffset]::Parse($task.queuedAt)
          Active = ($queue.active -and $task.id -eq $queue.active.id)
        }
      }
    }
  } catch {}
  return $owners
}

$queueOwners = Read-QueueOwners
$escapedProfile = [regex]::Escape($ChromeProfile)
$profileArgument = '(?:^|\s)(?:"--user-data-dir=' + $escapedProfile + '"|--user-data-dir=(?:"' + $escapedProfile + '"|' + $escapedProfile + '))(?=\s|$)'

function Is-DirectTargetProcess($Process) {
  $name = [string]$Process.Name
  $cmd = Normalize $Process.CommandLine
  if (-not $cmd) { return $false }
  if ($Process.ProcessId -eq $CurrentPid) { return $false }

  $entry = Is-AutomationEntryCommand $cmd
  if ($name -in @("node.exe", "powershell.exe", "pwsh.exe", "cmd.exe") -and $entry) {
    if (Is-RootAutomationCommand $cmd $entry) {
      return $true
    }
    if ($name -eq "node.exe") {
      if ((Normalize $Process.ExecutablePath) -eq $BundledNode) { return $true }
      $owner = $queueOwners[[int]$Process.ProcessId]
      # The creation-time check prevents stopping a different process after a PID is reused.
      if ($owner -and $Process.CreationDate -and ([DateTimeOffset]$Process.CreationDate) -le $owner.QueuedAt) {
        return $true
      }
    }
  }
  if (($name -eq "chrome.exe") -and $cmd -match $profileArgument) {
    return $true
  }
  return $false
}

function Add-Descendants($AllProcesses, $SeedIds) {
  $targetIds = @{}
  foreach ($id in $SeedIds) { $targetIds[[int]$id] = $true }

  $changed = $true
  while ($changed) {
    $changed = $false
    foreach ($process in $AllProcesses) {
      if ($targetIds.ContainsKey([int]$process.ProcessId)) { continue }
      if ($targetIds.ContainsKey([int]$process.ParentProcessId)) {
        $parent = $AllProcesses | Where-Object { $_.ProcessId -eq $process.ParentProcessId } | Select-Object -First 1
        if ($parent.CreationDate -and $process.CreationDate -and $process.CreationDate -lt $parent.CreationDate) { continue }
        $targetIds[[int]$process.ProcessId] = $true
        $changed = $true
      }
    }
  }
  return $targetIds.Keys
}

Write-Host "Stopping Dianzhong automation processes under: $RootDir"

$all = Get-CimInstance Win32_Process
$direct = $all | Where-Object { Is-DirectTargetProcess $_ }
$targetIds = Add-Descendants $all ($direct | Select-Object -ExpandProperty ProcessId)
$targets = $all | Where-Object { $targetIds -contains [int]$_.ProcessId } | Sort-Object -Property @{
  Expression = {
    if ($_.Name -in @("powershell.exe", "pwsh.exe") -and $_.CommandLine -match "watchdog\.ps1") { return 0 }
    if ($_.Name -eq "node.exe") {
      if ($queueOwners[[int]$_.ProcessId].Active) { return 2 }
      return 1
    }
    return 3
  }
}, @{ Expression = 'ProcessId'; Descending = $true }

if (-not $targets) {
  Write-Host "No matching process found."
  exit 0
}

foreach ($target in $targets) {
  if ($target.ProcessId -eq $CurrentPid) { continue }
  Write-Host ("Stopping PID {0} {1}" -f $target.ProcessId, $target.Name)
  try {
    Stop-Process -Id $target.ProcessId -Force -ErrorAction Stop
  } catch {
    Write-Host ("Failed to stop PID {0}: {1}" -f $target.ProcessId, $_.Exception.Message)
  }
}

Write-Host "Stop command completed."
