# Runs on ANOTHER computer (Windows 10 or 11): downloads today's encrypted full copy and keeps the latest ones.
# Settings are read from %USERPROFILE%\.movilcity-backup.env, one NAME=value per line:
#   APP_URL=http://umbrel.local:4747        address of the app as this computer reaches it
#   BACKUP_TOKEN=...                        from Ajustes -> Datos y copias
#   BACKUP_DIR=%USERPROFILE%\OneDrive\Copias Movil City   optional; a cloud-synced folder keeps a copy off-site
#   KEEP=30                                 optional; how many copies to keep
# See docs/COPIAS.md.
$ErrorActionPreference = 'Stop'

$configFile = Join-Path $env:USERPROFILE '.movilcity-backup.env'
$config = @{}
foreach ($line in Get-Content $configFile) {
    if ($line -match '^\s*([A-Z_]+)\s*=\s*(.*?)\s*$') {
        $config[$Matches[1]] = [Environment]::ExpandEnvironmentVariables($Matches[2].Trim('"'))
    }
}

$backupDir = if ($config.BACKUP_DIR) { $config.BACKUP_DIR } else { Join-Path $env:USERPROFILE 'Copias Movil City' }
$keep = if ($config.KEEP) { [int]$config.KEEP } else { 30 }
$log = Join-Path $backupDir 'movilcity-backup.log'

New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
function Write-Log($message) { Add-Content -Path $log -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $message" }

$target = Join-Path $backupDir "movilcity-$(Get-Date -Format 'yyyy-MM-dd').mcbackup"
try {
    # curl.exe ships with Windows 10 (1803) and later; unlike Invoke-WebRequest it handles large files quickly.
    & curl.exe -fsS --max-time 1800 -H "Authorization: Bearer $($config.BACKUP_TOKEN)" "$($config.APP_URL)/api/backup/full" -o "$target.part"
    if ($LASTEXITCODE -ne 0) { throw "curl terminó con el código $LASTEXITCODE (¿está encendido el servidor y es correcta la dirección?)" }
    Move-Item -Force "$target.part" $target

    Get-ChildItem $backupDir -Filter 'movilcity-*.mcbackup' | Sort-Object LastWriteTime -Descending |
        Select-Object -Skip $keep | Remove-Item -Force

    $size = '{0:N1} MB' -f ((Get-Item $target).Length / 1MB)
    Write-Log "copia guardada: $target ($size)"
} catch {
    Remove-Item -Force -ErrorAction SilentlyContinue "$target.part"
    Write-Log "ERROR: $($_.Exception.Message)"
    exit 1
}
