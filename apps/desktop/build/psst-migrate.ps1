# PSST (R-2701-UX): run by the per-user NSIS installer (build/installer.nsh) before it installs psst.
# Removes the installs of the old Windows packages (b38-b42) once, without a reboot:
#   1. closes every psst.exe of this user that does not run from the new install directory;
#   2. uninstalls the per-machine MSI (found by its UpgradeCode) with msiexec /x ... /qn REBOOT=ReallySuppress,
#      elevated (UAC prompt once; the MSI itself needed admin rights to be installed);
#   3. uninstalls the Squirrel install (%LOCALAPPDATA%\psst\Update.exe --uninstall -s).
# Never fails the installation: problems are logged to %TEMP%\psst-install-migrate.log and the new psst is installed
# anyway. Chats and keys (%APPDATA%\psst) are never touched.
param([string]$InstDir = "")
$ErrorActionPreference = "Continue"
$Log = Join-Path $env:TEMP "psst-install-migrate.log"
function Log([string]$m) { "$(Get-Date -Format o) $m" | Out-File -Append -Encoding utf8 -FilePath $Log }
$UpgradeCode = "{C43E4AE6-6036-5295-8D87-CC089C9A27E3}"
# wait for the started process only (not for processes it starts), at most 5 minutes
function Wait-Exit($p) {
    $null = $p.Handle
    if (-not $p.WaitForExit(300000)) { Log "WARNING: $($p.ProcessName) still running after 5 minutes"; return -1 }
    return $p.ExitCode
}
Log "psst installer: checking old installs (new install dir: $InstDir)"

function Stop-OldPsst {
    $own = if ($InstDir) { $InstDir.TrimEnd("\") + "\" } else { "\\nothing\\" }
    for ($i = 0; $i -lt 10; $i++) {
        $old = @(Get-CimInstance Win32_Process -Filter "Name = 'psst.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.ExecutablePath -and -not $_.ExecutablePath.StartsWith($own, [StringComparison]::OrdinalIgnoreCase) })
        if ($old.Count -eq 0) { return }
        foreach ($p in $old) {
            Log "closing psst.exe pid $($p.ProcessId) ($($p.ExecutablePath))"
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        }
        Start-Sleep -Milliseconds 500
    }
    Log "WARNING: an old psst.exe is still running"
}

$products = @()
try {
    $msi = New-Object -ComObject WindowsInstaller.Installer
    $products = @($msi.RelatedProducts($UpgradeCode))
} catch { Log "Windows Installer query failed: $_" }
$squirrel = Join-Path $env:LOCALAPPDATA "psst\Update.exe"
$hasSquirrel = Test-Path $squirrel
if ($products.Count -eq 0 -and -not $hasSquirrel) { Log "no old install found"; exit 0 }

Stop-OldPsst

foreach ($code in $products) {
    $msiLog = Join-Path $env:TEMP "psst-msi-uninstall.log"
    Log "uninstalling MSI $code (msiexec /x /qn REBOOT=ReallySuppress, log $msiLog)"
    try {
        $p = Start-Process -FilePath "msiexec.exe" -Verb RunAs -PassThru -ArgumentList @(
            "/x", $code, "/qn", "REBOOT=ReallySuppress", "MSIRESTARTMANAGERCONTROL=Disable", "/l*v", "`"$msiLog`"")
        $rc = Wait-Exit $p
        Log "msiexec exit code $rc"
        if ($rc -eq 3010 -or $rc -eq 1641) { Log "WARNING: the MSI asked for a reboot (suppressed)" }
    } catch { Log "MSI uninstall not done (UAC declined?): $_" }
}

if ($hasSquirrel) {
    Log "uninstalling Squirrel install ($squirrel --uninstall -s)"
    try {
        $p = Start-Process -FilePath $squirrel -ArgumentList @("--uninstall", "-s") -PassThru
        Log "Update.exe exit code $(Wait-Exit $p)"
    } catch { Log "Squirrel uninstall failed: $_" }
    Stop-OldPsst
}
Log "done"
exit 0
