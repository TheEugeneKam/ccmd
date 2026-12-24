param(
    [string]$InstallDir = $(if ($env:CCMD_INSTALL_DIR) { $env:CCMD_INSTALL_DIR } elseif ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.local\bin' } else { '' }),
    [string]$Version = $(if ($env:CCMD_VERSION) { $env:CCMD_VERSION } else { '' }),
    [string]$Repo = $(if ($env:CCMD_REPO) { $env:CCMD_REPO } else { 'TheEugeneKam/ccmd' }),
    [switch]$NoModifyPath
)

$prevErrorAction = $ErrorActionPreference
$prevProgress = $ProgressPreference
$ErrorActionPreference = 'Stop'

function Download-HttpsFile {
    param(
        [Parameter(Mandatory = $true)][string]$Uri,
        [Parameter(Mandatory = $true)][string]$OutFile,
        [int]$MaxRedirects = 5
    )
    $current = [Uri]$Uri
    for ($hop = 0; $hop -le $MaxRedirects; $hop++) {
        if ($current.Scheme -ne 'https') {
            throw "Refusing non-HTTPS download URL: $current"
        }
        $req = [System.Net.HttpWebRequest]::Create($current)
        $req.AllowAutoRedirect = $false
        $req.UserAgent = 'ccmd-installer/1'
        $resp = $null
        try {
            $resp = [System.Net.HttpWebResponse]$req.GetResponse()
            $code = [int]$resp.StatusCode
            if ($code -in @(301, 302, 303, 307, 308)) {
                $loc = $resp.Headers['Location']
                if ([string]::IsNullOrEmpty($loc)) {
                    throw "Redirect response ($code) missing Location header for $current"
                }
                $current = [Uri]::new($current, $loc)
                continue
            }
            if ($code -lt 200 -or $code -ge 300) {
                throw "Download failed for $current (HTTP $code)"
            }
            $inStream = $resp.GetResponseStream()
            $outStream = [System.IO.File]::Open($OutFile, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
            try {
                $inStream.CopyTo($outStream)
            } finally {
                $outStream.Dispose()
                $inStream.Dispose()
            }
            return
        } finally {
            if ($null -ne $resp) {
                $resp.Close()
            }
        }
    }
    throw "Too many redirects downloading $Uri"
}

function Normalize-WinPathEntry {
    param([string]$Entry)
    if ([string]::IsNullOrEmpty($Entry)) {
        return ''
    }
    return [Environment]::ExpandEnvironmentVariables($Entry.Trim().Trim('"')).TrimEnd('\', '/')
}

try {
    if ($PSVersionTable.PSVersion.Major -lt 6) {
        try {
            $tls = [Net.SecurityProtocolType]::Tls12
            if ([Enum]::IsDefined([Net.SecurityProtocolType], 'Tls13')) {
                $tls = $tls -bor [Net.SecurityProtocolType]::Tls13
            }
            [Net.ServicePointManager]::SecurityProtocol = $tls
        } catch {
            # Best effort on older .NET runtimes
        }
    }

    if ([string]::IsNullOrWhiteSpace($InstallDir)) {
        throw "InstallDir cannot be empty (set USERPROFILE or pass -InstallDir)"
    }
    if ($InstallDir -eq '~' -or $InstallDir.StartsWith('~/') -or $InstallDir.StartsWith('~\')) {
        throw "Literal '~' is not expanded in -InstallDir; pass an absolute path such as `$env:USERPROFILE\.local\bin"
    }
    if (-not [System.IO.Path]::IsPathRooted($InstallDir)) {
        $InstallDir = [System.IO.Path]::GetFullPath((Join-Path $PWD.ProviderPath $InstallDir))
    } else {
        $InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
    }

    if ($Repo -notmatch '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$' -or $Repo.Contains('..')) {
        throw "Invalid -Repo value '$Repo' (expected owner/name)"
    }
    if ($Version -eq 'latest') { $Version = '' }
    if (-not [string]::IsNullOrEmpty($Version)) {
        if ($Version -notmatch '^v?[A-Za-z0-9._+-]+$' -or $Version.Contains('..')) {
            throw "Invalid -Version value '$Version'"
        }
        if (-not $Version.StartsWith('v')) {
            $Version = "v$Version"
        }
    }

    $arch = $env:PROCESSOR_ARCHITECTURE
    $archW = $env:PROCESSOR_ARCHITEW6432
    if ($arch -eq 'ARM64' -or $archW -eq 'ARM64') {
        Write-Host "Note: Native Windows ARM64 binary is not published yet; installing x64 build (runs under emulation). Alternatively use: npm install -g useccmd"
    } elseif ($arch -eq 'x86' -and -not $archW) {
        throw "Unsupported 32-bit x86 Windows architecture; use 'npm install -g useccmd' instead."
    }

    $asset = 'ccmd-windows-x64.exe'
    $baseUrl = if (-not [string]::IsNullOrEmpty($Version)) {
        "https://github.com/$Repo/releases/download/$Version"
    } else {
        "https://github.com/$Repo/releases/latest/download"
    }

    [void][System.IO.Directory]::CreateDirectory($InstallDir)

    Get-ChildItem -LiteralPath $InstallDir -Filter 'ccmd.exe.old-*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
    Get-ChildItem -LiteralPath $InstallDir -Filter 'cxmd.exe.old-*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

    $tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ccmd-install-" + [Guid]::NewGuid().ToString('N'))
    [void][System.IO.Directory]::CreateDirectory($tempDir)

    $destExe = Join-Path $InstallDir 'ccmd.exe'
    $destCxExe = Join-Path $InstallDir 'cxmd.exe'
    $backupId = [Guid]::NewGuid().ToString('N')
    $stagedExe = Join-Path $InstallDir "ccmd.new-$backupId.exe"
    $backupExe = "$destExe.old-$backupId"
    $backupCxExe = "$destCxExe.old-$backupId"
    $movedMain = $false
    $movedCx = $false

    try {
        $tmpExe = Join-Path $tempDir $asset
        $tmpSums = Join-Path $tempDir 'SHA256SUMS.txt'

        Write-Host "Downloading $baseUrl/$asset"
        $ProgressPreference = 'SilentlyContinue'
        Download-HttpsFile -Uri "$baseUrl/$asset" -OutFile $tmpExe
        Download-HttpsFile -Uri "$baseUrl/SHA256SUMS.txt" -OutFile $tmpSums
        $ProgressPreference = $prevProgress

        $expected = $null
        foreach ($line in Get-Content -LiteralPath $tmpSums) {
            $trimmed = $line.Trim()
            if ([string]::IsNullOrEmpty($trimmed)) { continue }
            $parts = $trimmed -split '\s+', 2
            if ($parts.Count -eq 2) {
                $name = $parts[1].TrimStart('*')
                if ($name -eq $asset) {
                    $expected = $parts[0].ToLowerInvariant()
                    break
                }
            }
        }
        if ([string]::IsNullOrEmpty($expected) -or $expected -notmatch '^[0-9a-f]{64}$') {
            throw "Valid SHA256 checksum entry for $asset not found in SHA256SUMS.txt"
        }

        $actual = (Get-FileHash -LiteralPath $tmpExe -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $expected) {
            throw "SHA256 mismatch for $asset (expected $expected, got $actual)"
        }

        # Stage inside $InstallDir and verify --version BEFORE moving existing installs aside.
        Move-Item -Force -LiteralPath $tmpExe -Destination $stagedExe
        $null = & $stagedExe --version
        if ($LASTEXITCODE -ne 0) {
            throw "downloaded binary failed --version sanity check (exit $LASTEXITCODE)"
        }

        # Rename running executables aside before replacing (Windows allows renaming running images).
        if (Test-Path -LiteralPath $destExe) {
            Move-Item -Force -LiteralPath $destExe -Destination $backupExe
            $movedMain = $true
        }
        if (Test-Path -LiteralPath $destCxExe) {
            Move-Item -Force -LiteralPath $destCxExe -Destination $backupCxExe
            $movedCx = $true
        }

        try {
            Move-Item -Force -LiteralPath $stagedExe -Destination $destExe
            try {
                New-Item -ItemType HardLink -Force -Path $destCxExe -Target $destExe | Out-Null
            } catch {
                Copy-Item -Force -LiteralPath $destExe -Destination $destCxExe
            }
        } catch {
            # On Windows PowerShell 5.1 (.NET Framework), File.Move fails if destination exists.
            if (Test-Path -LiteralPath $destExe) {
                Remove-Item -Force -LiteralPath $destExe -ErrorAction SilentlyContinue
            }
            if (Test-Path -LiteralPath $destCxExe) {
                Remove-Item -Force -LiteralPath $destCxExe -ErrorAction SilentlyContinue
            }
            if ($movedMain -and (Test-Path -LiteralPath $backupExe)) {
                Move-Item -Force -LiteralPath $backupExe -Destination $destExe -ErrorAction SilentlyContinue
            }
            if ($movedCx -and (Test-Path -LiteralPath $backupCxExe)) {
                Move-Item -Force -LiteralPath $backupCxExe -Destination $destCxExe -ErrorAction SilentlyContinue
            }
            throw
        }

        if ($movedMain) { Remove-Item -Force -LiteralPath $backupExe -ErrorAction SilentlyContinue }
        if ($movedCx) { Remove-Item -Force -LiteralPath $backupCxExe -ErrorAction SilentlyContinue }

        Write-Host "Installed verified ccmd.exe (Claude Code) and cxmd.exe (Codex CLI) binaries ($asset) to $InstallDir"
    } finally {
        $ProgressPreference = $prevProgress
        if (Test-Path -LiteralPath $stagedExe) {
            Remove-Item -Force -LiteralPath $stagedExe -ErrorAction SilentlyContinue
        }
        Remove-Item -Recurse -Force -LiteralPath $tempDir -ErrorAction SilentlyContinue
    }

    $normalizedInstallDir = Normalize-WinPathEntry $InstallDir
    $noModifyRaw = if ($env:CCMD_NO_MODIFY_PATH) { $env:CCMD_NO_MODIFY_PATH.Trim().ToLowerInvariant() } else { '' }
    $skipPath = $NoModifyPath.IsPresent -or $noModifyRaw -eq '1' -or $noModifyRaw -eq 'true' -or $noModifyRaw -eq 'yes'

    # Read existing effective PATH entries before modifying $env:Path so shadowing reflects new shells.
    $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPathBefore = [Environment]::GetEnvironmentVariable('Path', 'User')
    $shadowCheck = @()
    foreach ($cmdName in @('ccmd', 'cxmd')) {
        $expectedExe = if ($cmdName -eq 'ccmd') { $destExe } else { $destCxExe }
        $existingCmd = @(Get-Command $cmdName -All -ErrorAction SilentlyContinue)
        if ($existingCmd.Count -gt 0 -and $existingCmd[0].Source -and ($existingCmd[0].Source -ine $expectedExe)) {
            $shadowCheck += "Note: another '$cmdName' earlier on PATH currently shadows this install: $($existingCmd[0].Source)"
        }
        if (-not [string]::IsNullOrEmpty($machinePath)) {
            foreach ($mDir in ($machinePath -split ';')) {
                $cleanDir = Normalize-WinPathEntry $mDir
                if ([string]::IsNullOrEmpty($cleanDir) -or ($cleanDir -ieq $normalizedInstallDir)) { continue }
                foreach ($ext in @('.exe', '.cmd', '.bat', '.com')) {
                    $cand = Join-Path $cleanDir ($cmdName + $ext)
                    if (Test-Path -LiteralPath $cand) {
                        $msg = "Note: '$cand' on System PATH will shadow $expectedExe in new terminals."
                        if ($shadowCheck -notcontains $msg) { $shadowCheck += $msg }
                        break
                    }
                }
            }
        }
    }

    # Read and write HKCU\Environment Path directly without expanding REG_EXPAND_SZ entries.
    $regKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', (-not $skipPath))
    try {
        $rawUserPath = ''
        if ($null -ne $regKey) {
            $val = $regKey.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            if ($null -ne $val) {
                $rawUserPath = [string]$val
            }
        }
        $rawEntries = if ([string]::IsNullOrEmpty($rawUserPath)) { @() } else { $rawUserPath -split ';' }
        $onUserPath = $rawEntries | Where-Object {
            (Normalize-WinPathEntry $_) -ieq $normalizedInstallDir
        }

        $sessionEntries = if ($env:Path) { $env:Path -split ';' } else { @() }
        $onSessionPath = $sessionEntries | Where-Object {
            (Normalize-WinPathEntry $_) -ieq $normalizedInstallDir
        }

        if (-not $onUserPath) {
            if ($InstallDir.Contains(';') -or $InstallDir.Contains('%')) {
                Write-Host ""
                Write-Host "Note: skipping automatic User PATH update because '$InstallDir' contains ';' or '%'."
            } elseif (-not $skipPath -and $null -ne $regKey) {
                $nextUserPath = if ([string]::IsNullOrEmpty($rawUserPath)) {
                    $InstallDir
                } else {
                    "$InstallDir;$rawUserPath"
                }
                $regKey.SetValue('Path', $nextUserPath, [Microsoft.Win32.RegistryValueKind]::ExpandString)
                # Trigger WM_SETTINGCHANGE broadcast for new terminals without retyping Path.
                [Environment]::SetEnvironmentVariable('CCMD_PATH_BROADCAST', '1', 'User')
                # [NullString]: PowerShell passes $null as '', which .NET 9+ stores instead of deleting.
                [Environment]::SetEnvironmentVariable('CCMD_PATH_BROADCAST', [NullString]::Value, 'User')

                if (-not $onSessionPath) {
                    $env:Path = if ([string]::IsNullOrEmpty($env:Path)) { $InstallDir } else { "$InstallDir;$env:Path" }
                }
                Write-Host ""
                Write-Host "Prepended $InstallDir to your User PATH (and current session). Open a new terminal for other sessions."
            } else {
                Write-Host ""
                Write-Host "Note: $InstallDir is not currently on your User PATH."
                Write-Host "Add it permanently via System Environment Variables or re-run without -NoModifyPath."
            }
        } elseif (-not $onSessionPath) {
            $env:Path = if ([string]::IsNullOrEmpty($env:Path)) { $InstallDir } else { "$InstallDir;$env:Path" }
            Write-Host ""
            Write-Host "Note: $InstallDir is already on your User PATH; updated current session (open a new terminal if needed)."
        }
    } finally {
        if ($null -ne $regKey) {
            $regKey.Close()
        }
    }

    if ($shadowCheck.Count -gt 0) {
        Write-Host ""
        foreach ($note in $shadowCheck) {
            Write-Host $note
        }
    }

    Write-Host ""
    Write-Host "You can now run:"
    Write-Host "  ccmd          (or ``ccmd claude``)  - Claude Code via Command Code"
    Write-Host "  cxmd          (or ``ccmd codex``)   - OpenAI Codex CLI via Command Code"
    Write-Host "  ccmd auth set --open              - open Studio & store your token"
} finally {
    $ProgressPreference = $prevProgress
    $ErrorActionPreference = $prevErrorAction
}
