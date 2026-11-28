# PaddleOCR Bench launcher for Windows (Docker Desktop, WSL 2 backend).
#
#   .\run.ps1 up [-Public] [-Port 8000] [-Label "Azure D4s v5"] [-Cpus 4] [-Memory 8g]
#   .\run.ps1 down | logs | status | rebuild | token
#
# If scripts are blocked: powershell -ExecutionPolicy Bypass -File .\run.ps1 up
param(
  [Parameter(Position = 0)][ValidateSet("up", "down", "logs", "status", "rebuild", "token")][string]$Command = "up",
  [switch]$Public,
  [int]$Port = 0,
  [string]$Label = "",
  [string]$Cpus = "",
  [string]$Memory = ""
)
$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot
$EnvFile = Join-Path $PSScriptRoot ".env"
if (-not (Test-Path $EnvFile)) { New-Item -ItemType File -Path $EnvFile | Out-Null }

function Get-EnvValue([string]$Key) {
  $line = Get-Content $EnvFile | Where-Object { $_ -match "^$Key=" } | Select-Object -Last 1
  if ($line) { return $line.Substring($Key.Length + 1) } else { return "" }
}
function Set-EnvValue([string]$Key, [string]$Value) {
  $lines = @(Get-Content $EnvFile | Where-Object { $_ -notmatch "^$Key=" })
  $lines += "$Key=$Value"
  # .env must be UTF-8 without BOM for docker compose.
  [System.IO.File]::WriteAllLines($EnvFile, $lines, (New-Object System.Text.UTF8Encoding($false)))
}
function Invoke-Compose {
  docker compose version *> $null
  if ($LASTEXITCODE -eq 0) { docker compose @args } else { docker-compose @args }
  if ($LASTEXITCODE -ne 0) { throw "docker compose failed (exit $LASTEXITCODE). Is Docker Desktop running?" }
}
function Set-HostFacts {
  $os = (Get-CimInstance Win32_OperatingSystem)
  $cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1)
  $mem = [math]::Round($os.TotalVisibleMemorySize / 1MB)
  Set-EnvValue "HOST_OS" "`"$($os.Caption) $($os.Version) $env:PROCESSOR_ARCHITECTURE`""
  Set-EnvValue "HOST_CPU" "`"$($cpu.Name.Trim()), $($cpu.NumberOfLogicalProcessors) CPUs, $mem GB (host; Docker Desktop's VM may get less)`""
}
function New-Token { -join ((1..16) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) }) }

switch ($Command) {
  "up" {
    if ($Port -gt 0) { Set-EnvValue "PORT" "$Port" }
    if ($Label) { Set-EnvValue "HOST_LABEL" "`"$Label`"" }
    if ($Cpus) { Set-EnvValue "CPU_LIMIT" $Cpus }
    if ($Memory) { Set-EnvValue "MEM_LIMIT" $Memory }
    if ($Public) {
      Set-EnvValue "BIND_ADDR" "0.0.0.0"
      if (-not (Get-EnvValue "ACCESS_TOKEN")) { Set-EnvValue "ACCESS_TOKEN" (New-Token) }
    } elseif (-not (Get-EnvValue "BIND_ADDR")) {
      Set-EnvValue "BIND_ADDR" "127.0.0.1"
    }
    Set-HostFacts
    New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot "import") | Out-Null
    Invoke-Compose up -d --build
    $p = Get-EnvValue "PORT"; if (-not $p) { $p = "8000" }
    Write-Host ""
    Write-Host "PaddleOCR Bench is starting on port $p."
    if ((Get-EnvValue "BIND_ADDR") -eq "0.0.0.0") {
      Write-Host "  Reachable from other machines: http://<this-machine-ip>:$p"
      Write-Host "  Access token: $(Get-EnvValue 'ACCESS_TOKEN')   (also in .env)"
    } else {
      Write-Host "  Open http://localhost:$p"
    }
    Write-Host "  Logs: .\run.ps1 logs     Stop: .\run.ps1 down"
  }
  "down" { Invoke-Compose down }
  "logs" { Invoke-Compose logs -f --tail 200 }
  "status" { Invoke-Compose ps }
  "rebuild" { Set-HostFacts; Invoke-Compose build --no-cache; Invoke-Compose up -d }
  "token" { Get-EnvValue "ACCESS_TOKEN" }
}
