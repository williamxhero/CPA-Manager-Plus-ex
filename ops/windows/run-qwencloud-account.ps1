#requires -Version 5.1
param(
    [Parameter(Mandatory = $true)][string]$Node,
    [Parameter(Mandatory = $true)][string]$Launcher,
    [Parameter(Mandatory = $true)][string]$CliPath,
    [Parameter(Mandatory = $true)][string]$CachePath,
    [Parameter(Mandatory = $true)][ValidateSet('manual', 'silent')][string]$Mode
)

$ErrorActionPreference = 'Stop'

function Enter-RefreshMutex([Threading.Mutex]$Mutex, [int]$Timeout) {
    try { return $Mutex.WaitOne($Timeout) }
    catch [Threading.AbandonedMutexException] { return $true }
}

$sha = [Security.Cryptography.SHA256]::Create()
try {
    $path = [IO.Path]::GetFullPath($CachePath).ToUpperInvariant()
    $key = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($path))).Replace('/', '_')
} finally {
    $sha.Dispose()
}
$manual = [Threading.Mutex]::new($false, "Global\CPA-QwenCloud-Manual-$key")
$writer = [Threading.Mutex]::new($false, "Global\CPA-QwenCloud-Writer-$key")
$ownsManual = $false
$ownsWriter = $false
$child = $null
try {
    # Hold the manual gate while requesting and running a manual refresh. A
    # scheduled run skips the held gate or yields it before starting its query.
    $wait = if ($Mode -eq 'manual') { 15000 } else { 0 }
    $ownsManual = Enter-RefreshMutex $manual $wait
    if (-not $ownsManual) { exit 0 }
    $ownsWriter = Enter-RefreshMutex $writer $wait
    if (-not $ownsWriter) {
        if ($Mode -eq 'manual') { exit 1 }
        exit 0
    }
    if ($Mode -eq 'manual') {
        & $Node $Launcher $CliPath $CachePath $Mode
        exit $LASTEXITCODE
    }
    $manual.ReleaseMutex()
    $ownsManual = $false

    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $Node
    $start.Arguments = '"{0}" "{1}" "{2}" silent' -f $Launcher, $CliPath, $CachePath
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $child = [Diagnostics.Process]::Start($start)
    while (-not $child.WaitForExit(250)) {
        $ownsManual = Enter-RefreshMutex $manual 0
        if (-not $ownsManual) {
            # Closing stdin cancels the silent CLI command before yielding the writer.
            $child.StandardInput.Close()
            $child.WaitForExit()
            break
        }
        $manual.ReleaseMutex()
        $ownsManual = $false
    }
    exit $child.ExitCode
} finally {
    if ($child) {
        $child.StandardInput.Close()
        $child.WaitForExit()
        $child.Dispose()
    }
    if ($ownsWriter) { $writer.ReleaseMutex() }
    if ($ownsManual) { $manual.ReleaseMutex() }
    $writer.Dispose()
    $manual.Dispose()
}
