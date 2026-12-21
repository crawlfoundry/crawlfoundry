[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$Offline,
    [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Parent $PSScriptRoot
$controller = Join-Path $root 'dist\cf.mjs'
$installation = Join-Path $root '.local\crawlfoundry'
$origin = 'http://127.0.0.1:3100'

function Test-CrawlEngine {
    $platform = & docker version --format '{{.Server.Os}}/{{.Server.Arch}}' 2>$null
    return $LASTEXITCODE -eq 0 -and $platform -eq 'linux/amd64'
}
if ($env:OS -ne 'Windows_NT') { throw 'Use the Linux controller on other systems.' }
foreach ($program in 'node','docker','tar') { Get-Command $program -CommandType Application -ErrorAction Stop | Out-Null }
& node -e "const [major,minor]=process.versions.node.split('.').map(Number);process.exit(major===24&&minor>=15?0:1)"
if ($LASTEXITCODE -ne 0) { throw 'Use Node 24.15 or a newer Node 24 release.' }
$endpoint = & docker context inspect --format '{{.Endpoints.docker.Host}}'
if ($LASTEXITCODE -ne 0 -or $endpoint -notlike 'npipe://*' -or ($env:DOCKER_HOST -and $env:DOCKER_HOST -notlike 'npipe://*')) {
    throw 'Select the local Docker Desktop context.'
}
$ready = Test-CrawlEngine
if (-not $ready) {
    $computer = Get-CimInstance -ClassName Win32_ComputerSystem
    $cpu = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1
    if (-not $computer.HypervisorPresent -and -not $cpu.VirtualizationFirmwareEnabled) {
        throw 'Virtualization is disabled in firmware. Docker Desktop cannot run here. Use corepack pnpm dev:local for persistent development or corepack pnpm dev for a temporary sample.'
    }
}
if ($CheckOnly) {
    if (-not $ready) { throw 'Docker Desktop is stopped or is not serving Linux amd64.' }
    Write-Output 'Local Linux Docker engine ready.'
    return
}
if (-not $ready) {
    $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (-not (Test-Path -LiteralPath $desktop -PathType Leaf)) { throw 'Install Docker Desktop first.' }
    Start-Process -FilePath $desktop -WindowStyle Hidden
    $until = [DateTime]::UtcNow.AddMinutes(3)
    while (-not (Test-CrawlEngine)) {
        if ([DateTime]::UtcNow -gt $until) { throw 'Timed out waiting for the local Linux engine.' }
        Start-Sleep -Seconds 2
    }
}
if (-not (Test-Path -LiteralPath $controller -PathType Leaf)) {
    Push-Location $root
    try {
        & corepack pnpm package
        if ($LASTEXITCODE -ne 0) { throw 'Package failed. Install the pinned dependencies first.' }
    } finally { Pop-Location }
}
if (-not (Test-Path -LiteralPath $installation) -or (Test-Path -LiteralPath (Join-Path $installation 'initializing'))) {
    $arguments = @($controller, 'install', '--home', $installation, '--origin', $origin, '--mode', 'caddy')
    if ($Offline) { $arguments += '--offline' }
    & node @arguments
} else {
    $config = Get-Content -LiteralPath (Join-Path $installation 'instance.json') -Raw | ConvertFrom-Json
    if ($config.origin -ne $origin -or $config.mode -ne 'caddy') { throw 'This is not the local desktop installation.' }
    & node $controller start --home $installation
}
if ($LASTEXITCODE -ne 0) { throw 'Local startup failed. Review the controller message above.' }
$until = [DateTime]::UtcNow.AddMinutes(2)
$healthy = $false
while (-not $healthy) {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "$origin/health" -MaximumRedirection 0 -TimeoutSec 5
        $healthy = $response.StatusCode -eq 204 -and $response.Headers['X-Crawl-Release']
    } catch { $healthy = $false }
    if ([DateTime]::UtcNow -gt $until) { throw 'The local application is not ready.' }
    if (-not $healthy) { Start-Sleep -Seconds 2 }
}
Write-Output $origin
if (-not $NoBrowser) { Start-Process -FilePath $origin }
