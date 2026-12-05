[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Baseline,
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][uri]$PackageUrl,
    [Parameter(Mandatory)][string]$Notes
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$baselineRoot = (Resolve-Path -LiteralPath $Baseline).Path
$agent = Join-Path $baselineRoot 'updater\UpdateAgent.exe'
$settingsFile = Join-Path $baselineRoot 'updater\updater-config.json'
$oldApp = Join-Path $baselineRoot 'app'
$builtApp = Join-Path $repo 'app'
$destinationRoot = [IO.Path]::GetFullPath($Destination)

if ($PackageUrl.Scheme -ne 'https' -or $PackageUrl.UserInfo -or $PackageUrl.Query -or $PackageUrl.Fragment) {
    throw 'The application package URL must be HTTPS and must not contain credentials, a query, or a fragment.'
}
if ($destinationRoot.StartsWith($repo + '\', [StringComparison]::OrdinalIgnoreCase) -or
    $destinationRoot.StartsWith($baselineRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or
    (Test-Path -LiteralPath $destinationRoot)) {
    throw 'Choose a new build output directory outside the repository and baseline installation.'
}
if (git -C $repo status --porcelain) { throw 'Commit the release source before building the OTA package.' }
if ($LASTEXITCODE -ne 0) { throw 'Could not verify the release source tree.' }

$expectedAgent = '9DCE233866177CADA320C9102A5E7610C1FADDBF22B7C838DAC2F52D8D96D097'
if ((Get-FileHash -LiteralPath $agent).Hash -ne $expectedAgent) {
    throw 'The baseline does not contain the verified Dianzhong updater.'
}
$settings = Get-Content -LiteralPath $settingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$assembly = [Reflection.Assembly]::LoadFile([string]$agent)
$transaction = $assembly.GetType('UpdateTransaction', $true)
$shouldPreserve = $transaction.GetMethod('ShouldPreserve', [Reflection.BindingFlags]'NonPublic,Static')
if (!$shouldPreserve) { throw 'Could not inspect the baseline updater preservation rule.' }
$checks = [object[]]@('', [string[]]$settings.preservePaths, [string[]]$settings.excludePaths)

New-Item -ItemType Directory -Path $destinationRoot | Out-Null
$sourceZip = Join-Path $destinationRoot 'app-source.zip'
$stage = Join-Path $destinationRoot 'app'
git -C $repo archive --format=zip "--output=$sourceZip" HEAD:app
if ($LASTEXITCODE -ne 0) { throw 'Could not export the committed app source.' }
Expand-Archive -LiteralPath $sourceZip -DestinationPath $stage
if (!(Test-Path -LiteralPath (Join-Path $stage 'version.json'))) { throw 'The archive must contain app files at its root.' }

$exclusionFile = Join-Path $stage '.publish-exclude.txt'
$blocked = @(Get-Content -LiteralPath $exclusionFile -Encoding UTF8 | Where-Object { $_ -and !$_.StartsWith('#') })
$fallbackDir = -join (@(0x515c,0x5e95) | ForEach-Object { [char]$_ })
$fallbackState = -join (@(0x515c,0x5e95,0x72b6,0x6001) | ForEach-Object { [char]$_ })
$fallbackLog = -join (@(0x515c,0x5e95,0x65e5,0x5fd7) | ForEach-Object { [char]$_ })
$blocked += @("$fallbackDir/$fallbackState.json", "$fallbackDir/$fallbackLog.txt", 'app.previous', 'automation/.retry.json')
foreach ($path in $blocked) {
    if (Test-Path -LiteralPath (Join-Path $stage $path)) { throw "Protected file or directory in the committed payload: $path" }
}
# The exclusion list is packaging metadata and is not needed by the installed application.
Remove-Item -LiteralPath $exclusionFile
if (Get-ChildItem -LiteralPath $stage -File -Force | Where-Object {
    $_.Extension -in @('.txt', '.json') -and $_.Name -ne 'version.json'
}) { throw 'Unexpected text or JSON settings in the application root.' }

# The 1.1.25 updater restores an old file if the payload has no entry for its path.
# Keep these two retired module names inert on that update path.
foreach ($name in @('notification-utils.js', 'wechat-utils.js')) {
    $retired = Join-Path $stage "automation\src\$name"
    if (Test-Path -LiteralPath $retired) { throw "A retired notification module is present in the source: $name" }
    Set-Content -LiteralPath $retired -Encoding ASCII -Value 'module.exports = Object.freeze({});'
}

$node = 'runtime\node\node.exe'
$desktop = 'DianzhongDesktop.exe'
foreach ($path in @($node, $desktop)) {
    $parent = Split-Path -Parent (Join-Path $stage $path)
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $builtApp $path) -Destination (Join-Path $stage $path)
}
if ((Get-FileHash -LiteralPath (Join-Path $stage $node)).Hash -ne '3602F2BB1A10F2CBAB4C36886218A33C1AB3DB87290E73B033C46C77147D0237') {
    throw 'The packaged Node runtime differs from the verified build runtime.'
}
$dependencies = Join-Path $stage 'automation\node_modules'
New-Item -ItemType Directory -Path $dependencies | Out-Null
Copy-Item -LiteralPath (Join-Path $builtApp 'automation\node_modules\playwright-core') -Destination $dependencies -Recurse
$lockFile = Join-Path $stage 'automation\package-lock.json'
$lockedVersion = & (Join-Path $stage $node) -p "require(process.argv[1]).packages['node_modules/playwright-core'].version" $lockFile
if ($LASTEXITCODE -ne 0) { throw 'Could not read the release lockfile.' }
$actual = Get-Content -LiteralPath (Join-Path $dependencies 'playwright-core\package.json') -Raw | ConvertFrom-Json
if ($actual.version -ne $lockedVersion) {
    throw 'The installed Playwright package does not match the release lockfile.'
}

$files = [ordered]@{}
$preservedFiles = [System.Collections.Generic.List[string]]::new()
foreach ($file in (Get-ChildItem -LiteralPath $stage -File -Recurse -Force | Sort-Object FullName)) {
    $relative = [string]$file.FullName.Substring($stage.Length + 1)
    $hash = (Get-FileHash -LiteralPath $file.FullName).Hash
    $checks[0] = $relative
    if ($shouldPreserve.Invoke($null, $checks)) {
        $old = Join-Path $oldApp $relative
        if ((Test-Path -LiteralPath $old -PathType Leaf) -and (Get-FileHash -LiteralPath $old).Hash -ne $hash) {
            throw "The old updater would overwrite this new program file: $relative"
        }
        $preservedFiles.Add($relative)
    } else {
        $files[$relative] = $hash
    }
}
foreach ($path in (@($settings.requiredFiles) + 'version.json')) {
    if (!$files.Contains($path)) { throw "A required file is not covered by the manifest: $path" }
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$package = Join-Path $destinationRoot 'app.zip'
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $package, [IO.Compression.CompressionLevel]::Optimal, $false)
$versionFile = Get-Content -LiteralPath (Join-Path $stage 'version.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$oldVersionFile = Get-Content -LiteralPath (Join-Path $oldApp 'version.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ([version]$versionFile.version -le [version]$oldVersionFile.version) {
    throw 'The package must upgrade the supplied baseline version.'
}
$manifest = [ordered]@{
    version = $versionFile.version
    url = $PackageUrl.AbsoluteUri
    sha256 = (Get-FileHash -LiteralPath $package).Hash
    notes = $Notes
    files = $files
}
$manifestJson = $manifest | ConvertTo-Json -Depth 6
[IO.File]::WriteAllText((Join-Path $destinationRoot 'manifest.json'), $manifestJson, [Text.UTF8Encoding]::new($false))
[pscustomobject]@{
    Version = $manifest.version
    Package = $package
    Sha256 = $manifest.sha256
    VerifiedFiles = $files.Count
    PreservedPackageFiles = $preservedFiles.ToArray()
}
