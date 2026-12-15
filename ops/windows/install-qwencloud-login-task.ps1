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
$launcher = Join-Path $PSScriptRoot 'refresh-qwencloud-account.mjs'
$CachePath = [IO.Path]::GetFullPath($CachePath)
$cacheDirectory = Split-Path -Parent $CachePath
if (-not (Test-Path -LiteralPath $cacheDirectory -PathType Container)) {
    throw 'The Manager data directory must exist before registering the QwenCloud task.'
}
& $npm install --prefix $cliDirectory --no-audit --no-fund --ignore-scripts --save-exact '@qianwenai/qianwen-cli@1.13.0'
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $cli -PathType Leaf)) {
    throw 'The official QianWen CLI installation failed.'
}

$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$folder = $scheduler.GetFolder('\')
$task = $scheduler.NewTask(0)
$task.RegistrationInfo.Description = 'Authorize the official QianWen CLI in the user session and refresh account-level Token Plan quota.'
$task.Principal.UserId = $current.Name
$task.Principal.LogonType = 3 # TASK_LOGON_INTERACTIVE_TOKEN
$task.Principal.RunLevel = 0 # TASK_RUNLEVEL_LUA
$task.Settings.AllowDemandStart = $true
$task.Settings.DisallowStartIfOnBatteries = $false
$task.Settings.StopIfGoingOnBatteries = $false
$task.Settings.MultipleInstances = 2 # TASK_INSTANCES_IGNORE_NEW
$task.Settings.ExecutionTimeLimit = 'PT15M'
$action = $task.Actions.Create(0)
$action.Path = $node
$action.Arguments = '"{0}" "{1}" "{2}"' -f $launcher, $cli, $CachePath
$action.WorkingDirectory = $cliDirectory

$name = 'CPA-QwenCloudLogin'
$descriptor = 'D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;' + $current.User.Value + ')(A;;GRGX;;;LS)'
$registered = $folder.RegisterTaskDefinition($name, $task, 22, $current.Name, $null, 3, $descriptor)
if ($registered.Definition.Principal.LogonType -ne 3 -or
    $registered.Definition.Principal.RunLevel -ne 0 -or
    $registered.Definition.Actions.Item(1).Arguments -cne $action.Arguments -or
    $registered.GetSecurityDescriptor(4) -notmatch '\(A;;(?:GRGX|0x1200a9);;;LS\)') {
    throw "Readback failed for $name"
}
Write-Output $registered.Path
