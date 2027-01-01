# Run from Windows PowerShell or pwsh. Only the offline test entry point runs.
param([switch] $Screenshots)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '..\..\.agent-work\staging\quickstart'
[void][System.IO.Directory]::CreateDirectory($root)
& node "$PSScriptRoot\prepare.ts"
if ($LASTEXITCODE) { throw 'Preview preparation failed.' }
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$src = @("$root\Preview.cs", "$PSScriptRoot\Windows.cs", "$PSScriptRoot\Setup.cs", "$PSScriptRoot\Storage.cs", "$PSScriptRoot\Installations.cs")
$opt = @('/nologo','/warnaserror+','/codepage:65001','/platform:anycpu','/optimize+',
    '/r:System.Drawing.dll','/r:System.Web.Extensions.dll','/r:System.Windows.Forms.dll')
& $csc @opt /target:exe /main:SetupTests "/out:$root\SetupTests.exe" @src "$PSScriptRoot\WindowsTests.cs"
if ($LASTEXITCODE) { throw 'Test build failed.' }
$testArgs = @()
if ($Screenshots) { $testArgs += $root }
& "$root\SetupTests.exe" @testArgs
if ($LASTEXITCODE) { throw 'Offline tests failed.' }
& $csc @opt /target:winexe "/out:$root\CrawlFoundry-Setup.exe" @src
if ($LASTEXITCODE) { throw 'Windows build failed.' }
Get-FileHash -LiteralPath "$root\CrawlFoundry-Setup.exe" -Algorithm SHA256
