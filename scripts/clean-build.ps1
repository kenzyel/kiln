# Clean only Cargo outputs in the project that owns this script.
[CmdletBinding()]
param([switch]$Full, [switch]$Preview, [string]$FinishedTest)
$ErrorActionPreference = 'Stop'
if ($FinishedTest -and $FinishedTest -notmatch '^[a-f0-9]{16}$') {throw 'Invalid test hash'}
$project = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).ProviderPath
$crate = Join-Path $project 'src-tauri'
$target = Join-Path $crate 'target'
if (!(Test-Path -LiteralPath $target)) { return }
function Assert-BuildPath([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    if (!$full.StartsWith($project + '\',[StringComparison]::OrdinalIgnoreCase) -or
        ($full -ne $crate -and $full -ne $target -and !$full.StartsWith($target + '\',[StringComparison]::OrdinalIgnoreCase))) { throw "Outside target: $full" }
    $item = Get-Item -LiteralPath $full -Force
    if ($item.FullName -ne $full -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Unsafe build path: $full" }
}
Assert-BuildPath $crate
Assert-BuildPath $target
$manifest = Get-Content -LiteralPath (Join-Path $crate 'Cargo.toml') -Raw
if ($manifest -notmatch '(?m)^name\s*=\s*"(kiln|ai-agent-3d)"\s*$') { throw 'Unexpected crate' }
$name = $Matches[1]
if ((Get-Content -LiteralPath (Join-Path $target 'CACHEDIR.TAG') -First 1) -ne 'Signature: 8a477f597d28d172789f06886806bc55') { throw 'No Cargo cache signature' }
$script:total = 0L
$script:count = 0
function Clear-CargoUnit([IO.DirectoryInfo]$Unit) {
    Assert-BuildPath $Unit.FullName
    $relative = $Unit.FullName.Substring($target.Length + 1)
    if ($relative -notmatch '^(?:aarch64-linux-android\\)?(?:debug|release)\\(?:build\\[\w.-]+\\[a-f0-9]{16}|incremental\\[\w-]+-[a-z0-9]{10,})$') { throw "Unexpected cache unit: $relative" }
    $entries = $Unit.GetFileSystemInfos('*',[IO.SearchOption]::AllDirectories)
    $size = 0L
    foreach ($entry in $entries) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {return}
        if ($entry -is [IO.FileInfo]) {
            if ($entry.Extension -in '.gguf','.onnx','.safetensors','.ckpt','.pt','.pth','.vrm','.vrma','.glb','.tflite','.weights','.model','.sqlite','.db','.msi','.zip','.7z' -or
                ($entry.Extension -eq '.bin' -and $entry.Name -notin 'dep-graph.bin','query-cache.bin','work-products.bin','thin-lto-past-keys.bin')) { return }
            $size += $entry.Length
        }
    }
    if (!$Preview) {Remove-Item -LiteralPath $Unit.FullName -Force -Recurse}
    $script:total += $size
    $script:count++
}
foreach ($profile in 'debug','release','aarch64-linux-android\release') {
    $base = Join-Path $target $profile
    if (!(Test-Path -LiteralPath $base)) {continue}
    if ($profile.Contains('\')) {Assert-BuildPath (Join-Path $target 'aarch64-linux-android')}
    Assert-BuildPath $base
    $locks = @()
    try {
        foreach ($file in '.cargo-lock','.cargo-build-lock','.cargo-artifact-lock') {
            $lockPath = Join-Path $base $file
            if (!(Test-Path -LiteralPath $lockPath)) {continue}
            Assert-BuildPath $lockPath
            $stream = [IO.File]::Open($lockPath,'Open','ReadWrite','ReadWrite')
            $locks += $stream
            $stream.Lock(0,1)
        }
        $incremental = Join-Path $base 'incremental'
        if (Test-Path -LiteralPath $incremental) {
            Assert-BuildPath $incremental
            foreach ($unit in (Get-ChildItem -LiteralPath $incremental -Directory -Force)) {
                if ($unit.Name -match '^[\w-]+-[a-z0-9]{10,}$') {Clear-CargoUnit $unit}
            }
        }
        if ($Full -and $profile -eq 'debug' -and $name -eq 'kiln') {
            foreach ($artifact in (Get-ChildItem -LiteralPath $base -File)) {
                if ($artifact.Name -notin 'kiln_lib.lib','libkiln_lib.rlib','kiln_lib.pdb','kiln.pdb') {continue}
                Assert-BuildPath $artifact.FullName
                if (!$Preview) {Remove-Item -LiteralPath $artifact.FullName -Force}
            }
        }
        $build = Join-Path $base 'build'
        if (!(Test-Path -LiteralPath $build)) {continue}
        Assert-BuildPath $build
        foreach ($package in (Get-ChildItem -LiteralPath $build -Directory -Force)) {
            if (!$Full -and $package.Name -ne $name) {continue}
            Assert-BuildPath $package.FullName
            $units = Get-ChildItem -LiteralPath $package.FullName -Directory -Force | Sort-Object LastWriteTime -Descending
            $retained = @{}
            foreach ($unit in $units) {
                if ($unit.Name -notmatch '^[a-f0-9]{16}$') {continue}
                Assert-BuildPath $unit.FullName
                if (!$Full) {
                    $fp = Join-Path $unit.FullName 'fingerprint'
                    if (!(Test-Path -LiteralPath $fp)) {continue}
                    Assert-BuildPath $fp
                    $kind = Get-ChildItem -LiteralPath $fp -File -Filter '*.json' | Select-Object -First 1 -ExpandProperty BaseName
                    if (!$kind) {continue}
                    if ($kind -like 'test-*' -and $FinishedTest -and $unit.Name -ne $FinishedTest) {continue}
                    if ($kind -notlike 'test-*' -and !$retained.ContainsKey($kind)) {$retained[$kind]=$true;continue}
                }
                Clear-CargoUnit $unit
            }
        }
    } catch [IO.IOException] {
        Write-Warning "Skipped busy cache in $base ($($_.Exception.Message))"
    } finally {foreach ($stream in $locks) {$stream.Dispose()}}
}
if ($name -eq 'kiln') {
    foreach ($qa in (Get-ChildItem -LiteralPath $target -File -Filter 'chat-qa-*.exe')) {
        if ($qa.Name -notmatch '^chat-qa-\d+\.exe$') {continue}
        Assert-BuildPath $qa.FullName
        if (!$Preview -and !(Get-Process -Name $qa.BaseName -ErrorAction SilentlyContinue)) {
            Remove-Item -LiteralPath $qa.FullName -Force
        }
    }
}
Write-Output "$name cache units=$script:count logical bytes=$script:total preview=$Preview"
