# Runs scripts/install.ps1 unmodified against local files, for CI on Windows.
# An alias takes precedence over the installer's own Download-HttpsFile function,
# so nothing is downloaded. It edits the User PATH: use a throwaway machine.
param([Parameter(Mandatory = $true)][string]$Assets)
$ErrorActionPreference = 'Stop'
$Assets = (Resolve-Path -LiteralPath $Assets).ProviderPath
$installer = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\install.ps1'
$target = Join-Path $env:RUNNER_TEMP ('ccmd test ' + [Guid]::NewGuid().ToString('N'))

function Copy-LocalAsset {
    param([string]$Uri, [string]$OutFile)
    $leaf = $Uri.Substring($Uri.LastIndexOf('/') + 1)
    Copy-Item -LiteralPath (Join-Path $Assets $leaf) -Destination $OutFile
}
Set-Alias -Name Download-HttpsFile -Value Copy-LocalAsset

function Assert-Installed {
    foreach ($tool in 'ccmd', 'cxmd') {
        $out = & (Join-Path $target "$tool.exe") --version
        if ($LASTEXITCODE -ne 0 -or "$out" -notmatch "^$tool ") {
            throw "$tool.exe --version printed '$out' (exit $LASTEXITCODE)"
        }
    }
    if (Get-ChildItem -LiteralPath $target -Filter '*.new-*') { throw 'staged file left behind' }
}

# 1. Fresh install.
& $installer -InstallDir $target -NoModifyPath
Assert-Installed

# 2. Upgrade while the installed ccmd.exe is running (node.exe stands in for it).
Copy-Item -Force -LiteralPath (Get-Command node.exe).Source -Destination (Join-Path $target 'ccmd.exe')
$running = Start-Process -PassThru -WindowStyle Hidden -FilePath (Join-Path $target 'ccmd.exe') -ArgumentList '-e', 'setTimeout(Date,120000)'
try {
    Start-Sleep -Seconds 1
    if ($running.HasExited) { throw 'the stand-in process exited early' }
    & $installer -InstallDir $target -NoModifyPath
    Assert-Installed
} finally {
    Stop-Process -Id $running.Id -Force -ErrorAction SilentlyContinue
}

# 3. The documented `irm ... | iex` form, twice: PATH gets exactly one entry.
$env:CCMD_INSTALL_DIR = $target
foreach ($round in 1, 2) {
    Get-Content -Raw -LiteralPath $installer | Invoke-Expression
    Assert-Installed
}
$entries = @([Environment]::GetEnvironmentVariable('Path', 'User') -split ';' | Where-Object { $_ -eq $target })
if ($entries.Count -ne 1) { throw "expected 1 User PATH entry, found $($entries.Count)" }
if ((Get-Command ccmd).Source -ne (Join-Path $target 'ccmd.exe')) { throw 'ccmd is not first on the session PATH' }
if ((Get-Item HKCU:\Environment).GetValueNames() -contains 'CCMD_PATH_BROADCAST') { throw 'CCMD_PATH_BROADCAST left in the User environment' }
Write-Host "install.ps1 OK on PowerShell $($PSVersionTable.PSVersion)"
