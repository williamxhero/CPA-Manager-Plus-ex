#requires -Version 5.1
# fork-requirement: CPAMP-20
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('rolled-back')]
    [string]$Case
)
$ErrorActionPreference = 'Stop'
# The shared fixture creates its own disposable site and uses only a fake SCM.
$result = & (Join-Path $PSScriptRoot 'deploy-cpamp.tests.ps1') -RollbackCaseOnly
if ($result.Code -ne 1 -or $result.Result.status -ne 'rolled_back') {
    throw "Expected the $Case fixture to execute and report automatic rollback."
}
Write-Output "PASS: $Case (offline fixture)"
