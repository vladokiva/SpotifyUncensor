$ErrorActionPreference = 'Stop'
$name = 'SpotifyUncensor.js'
$source = Join-Path $PSScriptRoot $name
$expected = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'SHA256.txt') -Raw).Trim()
function Assert-AntiCensorFile([string]$FilePath) {
    if ((Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash -ne $expected) {
        throw "SHA-256 mismatch: $FilePath"
    }
}
Assert-AntiCensorFile $source
$cli = (Get-Command spicetify.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (!$cli) { $cli = Join-Path $HOME 'spicetify\spicetify.exe' }
if (!(Test-Path -LiteralPath $cli)) { throw 'Spicetify CLI not found. Check PATH.' }
function Invoke-AntiCensorCli {
    & $cli @args
    if ($LASTEXITCODE -ne 0) { throw "Spicetify failed: $args" }
}
$cfg = (& $cli -c | Select-Object -Last 1).Trim()
if (!(Test-Path -LiteralPath $cfg -PathType Leaf)) { throw "Config not found: $cfg" }
$base = Split-Path -Parent $cfg
$ini = Get-Content -LiteralPath $cfg -Raw -Encoding UTF8
if ($ini -notmatch '(?m)^\s*spotify_path\s*=[ \t]*([^\r\n]+)') { throw 'Missing spotify_path in config' }
$spotify = [Environment]::ExpandEnvironmentVariables($Matches[1].Trim().Trim('"'))
$xpui = Join-Path $spotify 'Apps\xpui\extensions'
if (!(Test-Path -LiteralPath $xpui -PathType Container)) { throw "Spicetify xpui not found: $xpui" }
$enabled = @()
if ($ini -match '(?m)^[ \t]*extensions[ \t]*=[ \t]*([^\r\n]*)') {
    $enabled = @($Matches[1].Split('|') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
$homeExt = Join-Path $base 'Extensions'
$target = Join-Path $homeExt $name
$applied = Join-Path $xpui $name
$backup = Join-Path $base ('AntiCensor-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $backup | Out-Null
Copy-Item -LiteralPath $cfg -Destination (Join-Path $backup 'config-xpui.ini')
$hadTarget = Test-Path -LiteralPath $target
if ($hadTarget) { Copy-Item -LiteralPath $target -Destination (Join-Path $backup $name) }
if (Test-Path -LiteralPath $applied) { Copy-Item -LiteralPath $applied -Destination (Join-Path $backup 'applied.js') }
Write-Host "Backup: $backup"
try {
    New-Item -ItemType Directory -Path $homeExt -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $target -Force
    Assert-AntiCensorFile $target
    foreach ($entry in $enabled) {
        if ($entry -iin @('AntiCensor.js','AntiCensor+.js')) { Invoke-AntiCensorCli config extensions ($entry + '-') }
    }
    if ($enabled -notcontains $name) { Invoke-AntiCensorCli config extensions $name }
    Invoke-AntiCensorCli apply
    Assert-AntiCensorFile $target
    Assert-AntiCensorFile $applied
    $after = Get-Content -LiteralPath $cfg -Raw -Encoding UTF8
    if ($after -notmatch '(?m)^[ \t]*extensions[ \t]*=[ \t]*([^\r\n]*)') { throw 'Extensions list missing' }
    $list = @($Matches[1].Split('|') | ForEach-Object { $_.Trim() })
    if ($list -notcontains $name -or $list -contains 'AntiCensor.js' -or $list -contains 'AntiCensor+.js') { throw 'Check enabled extensions' }
    foreach ($entry in $enabled) {
        if ($entry -inotin @('AntiCensor.js','AntiCensor+.js') -and $list -notcontains $entry) { throw "Missing extension: $entry" }
    }
    Write-Host "Installed and verified: $expected"
} catch {
    $failure = $_
    Copy-Item -LiteralPath (Join-Path $backup 'config-xpui.ini') -Destination $cfg -Force
    if ($hadTarget) { Copy-Item -LiteralPath (Join-Path $backup $name) -Destination $target -Force }
    elseif (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target }
    Write-Warning "Restored the previous configuration. Backup: $backup"
    Invoke-AntiCensorCli apply
    throw $failure
}
