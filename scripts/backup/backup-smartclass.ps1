<#
.SYNOPSIS
    NMITD Smart Class backup: full SQL Server database backup + a zip of the uploaded files (chat, academic, recordings).

.DESCRIPTION
    Free, built-in tools only (SQL Server BACKUP DATABASE, PowerShell Compress-Archive). Creates
        <Destination>\<yyyyMMdd-HHmmss>\NMITDVideoMeetingDB.bak
        <Destination>\<yyyyMMdd-HHmmss>\files-<name>.zip         (one per existing folder in -FileRoots)
        <Destination>\<yyyyMMdd-HHmmss>\manifest.json            (sizes and SHA-256 of every file)
    and deletes backup folders older than -KeepDays. The .bak is checked with RESTORE VERIFYONLY.

    Schedule it with Windows Task Scheduler (daily), for example:
      schtasks /Create /SC DAILY /ST 02:00 /TN "NMITD SmartClass backup" /TR "powershell -NoProfile -ExecutionPolicy Bypass -File D:\NMITD_PROJECT\scripts\backup\backup-smartclass.ps1"

    Copy the destination folder to a second disk or machine: a backup on the same disk does not survive a disk failure.
    Restore steps: documentation\SMARTCLASS_BACKUP_AND_RESTORE.md

.EXAMPLE
    .\backup-smartclass.ps1
    .\backup-smartclass.ps1 -Server "SQLHOST\INSTANCE" -Destination "E:\Backups\SmartClass" -KeepDays 30
#>
param(
    # Default: the local LocalDB instance (its named pipe is looked up automatically).
    [string] $Server = '',
    [string] $Database = 'NMITDVideoMeetingDB',
    [string] $Destination = '',
    [string[]] $FileRoots = @(),
    [int] $KeepDays = 14
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)   # ...\scripts -> project root below
$project = Split-Path -Parent $root
if (-not $Destination) { $Destination = Join-Path $project 'backups' }
if ($FileRoots.Count -eq 0) {
    $api = Join-Path $project 'backend\src\NMITD.SmartClass.Api\bin\Release'
    $FileRoots = @((Join-Path $api 'data\chat'), (Join-Path $api 'data\academic'), (Join-Path $project 'recording\library'))
}
if (-not $Server) {
    $info = & sqllocaldb info MSSQLLocalDB 2>$null
    if (-not ($info -match 'Running')) { & sqllocaldb start MSSQLLocalDB | Out-Null; $info = & sqllocaldb info MSSQLLocalDB }
    $pipe = ($info | Where-Object { $_ -match 'pipe name' }) -replace '^.*?:\s*', ''
    if (-not $pipe) { throw 'Could not find the LocalDB named pipe. Pass -Server.' }
    $Server = $pipe.Trim()
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$target = Join-Path $Destination $stamp
New-Item -ItemType Directory -Force -Path $target | Out-Null
$bak = Join-Path $target "$Database.bak"

Write-Host "Backing up database $Database on $Server ..."
$cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Server;Database=master;Integrated Security=True;Connect Timeout=30"
$cn.Open()
try {
    $cmd = $cn.CreateCommand()
    $cmd.CommandTimeout = 3600
    # Database name and path are bracket/quote-escaped; no user input reaches the server otherwise.
    $db = $Database.Replace(']', ']]')
    $path = $bak.Replace("'", "''")
    $cmd.CommandText = "BACKUP DATABASE [$db] TO DISK = N'$path' WITH INIT, CHECKSUM, NAME = N'NMITD SmartClass full backup $stamp'"
    [void]$cmd.ExecuteNonQuery()
    $cmd.CommandText = "RESTORE VERIFYONLY FROM DISK = N'$path' WITH CHECKSUM"
    [void]$cmd.ExecuteNonQuery()
} finally { $cn.Close() }
Write-Host "  OK  $bak (verified)"

foreach ($dir in $FileRoots) {
    if (-not (Test-Path $dir)) { Write-Host "  skip $dir (not found)"; continue }
    $items = Get-ChildItem -Path $dir -Force
    if (-not $items) { Write-Host "  skip $dir (empty)"; continue }
    $name = (Split-Path -Leaf $dir)
    $zip = Join-Path $target "files-$name.zip"
    Compress-Archive -Path (Join-Path $dir '*') -DestinationPath $zip -CompressionLevel Optimal
    Write-Host "  OK  $zip"
}

$manifest = [ordered]@{
    createdLocal = (Get-Date).ToString('s'); server = $Server; database = $Database
    sources = $FileRoots
    files = @(Get-ChildItem $target -File | ForEach-Object { [ordered]@{ name = $_.Name; bytes = $_.Length; sha256 = (Get-FileHash $_.FullName -Algorithm SHA256).Hash } })
}
$manifest | ConvertTo-Json -Depth 4 | Out-File -Encoding utf8 (Join-Path $target 'manifest.json')

# Retention: remove older timestamped folders only (never anything else in the destination).
Get-ChildItem $Destination -Directory | Where-Object { $_.Name -match '^\d{8}-\d{6}$' -and $_.CreationTime -lt (Get-Date).AddDays(-$KeepDays) } |
    ForEach-Object { Remove-Item $_.FullName -Recurse -Force; Write-Host "  removed old backup $($_.Name)" }

Write-Host "Backup complete: $target"
