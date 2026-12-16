[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$installation = Join-Path $root '.local\crawlfoundry'
if (-not (Test-Path -LiteralPath (Join-Path $installation 'instance.json'))) {
    Write-Output 'No local installation.'
    return
}
$controller = Join-Path $root 'dist\cf.mjs'
& node $controller stop --home $installation
if ($LASTEXITCODE -ne 0) { throw 'Failed to stop the local Crawl Foundry installation.' }
Write-Output 'Crawl Foundry stopped. Its data and the Docker engine are unchanged.'
