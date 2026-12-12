#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$RefreshConfig = 'C:\ProgramData\cpa-qwen-quota\refresh.config.json'
)

$ErrorActionPreference = 'Stop'
$refresh = Get-ScheduledTask -TaskName 'QwenQuotaRefresh' -TaskPath '\'
$account = [Security.Principal.NTAccount]::new($refresh.Principal.UserId)
$sid = $account.Translate([Security.Principal.SecurityIdentifier])
$current = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($refresh.Principal.LogonType -ne 'Interactive' -or $sid.Value -ne $current.User.Value) {
    throw 'Run this installer from the Windows account that owns the interactive QwenQuotaRefresh task.'
}

$config = Get-Content -LiteralPath $RefreshConfig -Raw -Encoding UTF8 | ConvertFrom-Json
$blPath = (Resolve-Path -LiteralPath $config.blPath).ProviderPath
if (-not (Test-Path -LiteralPath $blPath -PathType Leaf) -or [IO.Path]::GetExtension($blPath) -ine '.cmd') {
    throw 'The Qwen refresh configuration must reference the installed bl.cmd launcher.'
}
$launcher = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'start-qwen-console-login.ps1')).ProviderPath
$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$folder = $scheduler.GetFolder('\')
$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
# The refresh user owns both tasks. LocalService can read and run them.
$descriptor = 'D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;' + $sid.Value + ')(A;;GRGX;;;LS)'

$taskNames = [ordered]@{
    domestic = 'CPA-QwenConsoleLogin-Domestic'
    international = 'CPA-QwenConsoleLogin-International'
}
foreach ($site in $taskNames.Keys) {
    $name = $taskNames[$site]
    $task = $scheduler.NewTask(0)
    $task.RegistrationInfo.Description = 'Open the official Bailian console login in the Qwen refresh user session.'
    $task.Principal.UserId = $current.Name
    $task.Principal.LogonType = 3 # TASK_LOGON_INTERACTIVE_TOKEN
    $task.Principal.RunLevel = 0 # TASK_RUNLEVEL_LUA
    $task.Settings.AllowDemandStart = $true
    $task.Settings.DisallowStartIfOnBatteries = $false
    $task.Settings.StopIfGoingOnBatteries = $false
    $task.Settings.MultipleInstances = 2 # TASK_INSTANCES_IGNORE_NEW
    $task.Settings.ExecutionTimeLimit = 'PT15M'
    $action = $task.Actions.Create(0)
    $action.Path = $powerShell
    $action.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -BlPath "{1}" -ConsoleSite {2}' -f $launcher, $blPath, $site
    $registered = $folder.RegisterTaskDefinition($name, $task, 22, $current.Name, $null, 3, $descriptor)
    if ($registered.Definition.Principal.LogonType -ne 3 -or
        $registered.Definition.Principal.RunLevel -ne 0 -or
        $registered.Definition.Actions.Item(1).Arguments -cne $action.Arguments -or
        $registered.GetSecurityDescriptor(4) -notmatch ';;;LS\)') {
        throw "Readback failed for $name"
    }
    Write-Output $registered.Path
}
