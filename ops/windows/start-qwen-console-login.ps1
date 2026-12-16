#requires -Version 5.1
param(
    [Parameter(Mandatory = $true)][string]$BlPath,
    [Parameter(Mandatory = $true)][ValidateSet('domestic', 'international')][string]$ConsoleSite
)

$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot '../../providers/qwen/ops/start-qwen-console-login.ps1'
$userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$loginLock = [Threading.Mutex]::new($false, "Global\CPA-BailianConsoleLogin-$userSid")
$ownsLock = $false
try {
    try { $ownsLock = $loginLock.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $ownsLock = $true }
    if (-not $ownsLock) { return }

    $result = & $launcher -BlPath $BlPath -ConsoleSite $ConsoleSite -WaitForLogin | ConvertFrom-Json
    if ($result.started) {
        if ($result.exitCode -ne 0) { exit $result.exitCode }
        Start-ScheduledTask -TaskName 'QwenQuotaRefresh' -TaskPath '\'
    } elseif ($ConsoleSite -eq 'domestic' -and $result.reason -eq 'console_configured') {
        Start-ScheduledTask -TaskName 'QwenQuotaRefresh' -TaskPath '\'
    }
} finally {
    if ($ownsLock) { $loginLock.ReleaseMutex() }
    $loginLock.Dispose()
}
