[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$Update,
    [switch]$Offline,
    [switch]$NoBrowser,
    [int]$Port
)
# Same steps as `node deploy/start.mjs`, with PowerShell parameters.
$ErrorActionPreference = 'Stop'
$options = @()
if ($CheckOnly) { $options += '--check' }
if ($Update) { $options += '--update' }
if ($Offline) { $options += '--offline' }
if ($NoBrowser) { $options += '--no-browser' }
if ($Port) { $options += '--port', $Port }
& node (Join-Path $PSScriptRoot 'start.mjs') @options
exit $LASTEXITCODE
