# Starts NMITD Smart Class locally: SQL Server LocalDB, the LiveKit video server (calls), the API (https://localhost:7180)
# and the website (http://localhost:5173).
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File D:\NMITD_PROJECT\start-smartclass.ps1
# Each server opens in its own window; close those windows to stop them.

$root   = Split-Path -Parent $MyInvocation.MyCommand.Path
$dotnet = Join-Path $env:USERPROFILE '.dotnet\dotnet.exe'
$api    = Join-Path $root 'backend\src\NMITD.SmartClass.Api'
$dll    = Join-Path $api 'bin\Release\net10.0\NMITD.SmartClass.Api.dll'

sqllocaldb start MSSQLLocalDB | Out-Null

if (-not (Test-Path $dll)) {
    Write-Host 'Building the API (first run)...'
    & $dotnet build (Join-Path $api 'NMITD.SmartClass.Api.csproj') -c Release
}

# LiveKit (free, open-source video server) for audio and video calls; loopback only.
Start-Process powershell -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', @"
`$host.UI.RawUI.WindowTitle = 'NMITD Smart Class - Video server'
& '$root\video-server\start-dev.ps1'
"@

Start-Process powershell -ArgumentList '-NoExit', '-Command', @"
`$host.UI.RawUI.WindowTitle = 'NMITD Smart Class - API'
Set-Location '$api'
`$env:ASPNETCORE_ENVIRONMENT = 'Development'
`$env:ASPNETCORE_URLS = 'https://localhost:7180'
& '$dotnet' '$dll'
"@

Start-Process powershell -ArgumentList '-NoExit', '-Command', @"
`$host.UI.RawUI.WindowTitle = 'NMITD Smart Class - Website'
Set-Location '$root\frontend'
npm run dev:api
"@

Write-Host 'Starting... open http://localhost:5173 in a few seconds.'
