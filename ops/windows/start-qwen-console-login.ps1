#requires -Version 5.1
param(
    [Parameter(Mandatory = $true)][string]$BlPath,
    [Parameter(Mandatory = $true)][ValidateSet('domestic', 'international')][string]$ConsoleSite
)

$ErrorActionPreference = 'Stop'
& $BlPath auth login --console --console-site $ConsoleSite
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Start-ScheduledTask -TaskName 'QwenQuotaRefresh' -TaskPath '\'
