#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$Workspace,
    [string]$CachePath
)

$ErrorActionPreference = 'Stop'
if (-not $Workspace) { $Workspace = (Join-Path $PSScriptRoot '..\..\..') }
$Workspace = (Resolve-Path -LiteralPath $Workspace).ProviderPath
if (-not $CachePath) { $CachePath = Join-Path $Workspace 'runtime\CPA-Manager-Plus\data\qwencloud-account.json' }
$current = [Security.Principal.WindowsIdentity]::GetCurrent()
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$npm = (Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source
$cliDirectory = Join-Path $Workspace '.runtime\qianwen-cli'
$cli = Join-Path $cliDirectory 'node_modules\@qianwenai\qianwen-cli\dist\bin\qianwen.js'
$package = Join-Path $cliDirectory 'node_modules\@qianwenai\qianwen-cli\package.json'
$launcher = Join-Path $PSScriptRoot 'refresh-qwencloud-account.mjs'
$wrapper = Join-Path $PSScriptRoot 'run-qwencloud-account.ps1'
$hidden = Join-Path $PSScriptRoot 'run-qwencloud-account.vbs'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$CachePath = [IO.Path]::GetFullPath($CachePath)
$cacheDirectory = Split-Path -Parent $CachePath
if (-not (Test-Path -LiteralPath $cacheDirectory -PathType Container)) {
    throw 'The Manager data directory must exist before registering the QwenCloud task.'
}
$installed = if (Test-Path -LiteralPath $package -PathType Leaf) {
    (Get-Content -LiteralPath $package -Raw | ConvertFrom-Json).version
}
if ($installed -ne '1.13.0' -or -not (Test-Path -LiteralPath $cli -PathType Leaf)) {
    & $npm install --prefix $cliDirectory --no-audit --no-fund --ignore-scripts --save-exact '@qianwenai/qianwen-cli@1.13.0'
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $cli -PathType Leaf)) {
        throw 'The official QianWen CLI installation failed.'
    }
}

$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$folder = $scheduler.GetFolder('\')
$descriptor = 'D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;' + $current.User.Value + ')(A;;GRGX;;;LS)'
function Register-QwenCloudTask([string]$Name, [string]$Mode, [string]$Description) {
    $task = $scheduler.NewTask(0)
    $task.RegistrationInfo.Description = $Description
    $task.Principal.UserId = $current.Name
    $task.Principal.LogonType = 3 # TASK_LOGON_INTERACTIVE_TOKEN
    $task.Principal.RunLevel = 0 # TASK_RUNLEVEL_LUA
    $task.Settings.AllowDemandStart = $true
    $task.Settings.DisallowStartIfOnBatteries = $false
    $task.Settings.StopIfGoingOnBatteries = $false
    $task.Settings.MultipleInstances = 2 # TASK_INSTANCES_IGNORE_NEW
    $task.Settings.ExecutionTimeLimit = 'PT15M'
    $action = $task.Actions.Create(0)
    $action.Path = $wscript
    $action.Arguments = '//B //Nologo "{0}" "{1}" "{2}" "{3}" "{4}" "{5}" {6}' -f $hidden, $wrapper, $node, $launcher, $cli, $CachePath, $Mode
    $action.WorkingDirectory = $cliDirectory

    $registered = $folder.RegisterTaskDefinition($Name, $task, 22, $current.Name, $null, 3, $descriptor)
    $actual = $registered.Definition
    if ($actual.Principal.LogonType -ne 3 -or $actual.Principal.RunLevel -ne 0 -or
        $actual.Triggers.Count -ne 0 -or $actual.Actions.Count -ne 1 -or
        $actual.Actions.Item(1).Path -ine $action.Path -or
        $actual.Actions.Item(1).Arguments -cne $action.Arguments -or
        $registered.GetSecurityDescriptor(4) -notmatch '\(A;;(?:GRGX|0x1200a9);;;LS\)') {
        throw "Readback failed for $Name"
    }
    Write-Output $registered.Path
}

$names = 'CPA-QwenCloudLogin', 'CPA-QwenCloudRefresh'
if (Get-ScheduledTask -TaskPath '\' | Where-Object { $_.TaskName -in $names -and $_.State -in 'Running', 'Queued' }) {
    throw 'Wait for the active QwenCloud task to finish before registering its new definition.'
}
Register-QwenCloudTask $names[0] 'manual' 'Refresh QwenCloud Token Plan quota and open official sign-in when needed.'
Register-QwenCloudTask $names[1] 'silent' 'Refresh QwenCloud Token Plan quota when requested by the Manager scheduler.'
