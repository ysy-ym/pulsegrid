$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $Root

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker was not found. Install Docker Desktop from https://www.docker.com/products/docker-desktop/"
}

docker compose version | Out-Null
Write-Host "PULSEGRID will be available at http://127.0.0.1:4173/digital-mixer/"
docker compose up --build
