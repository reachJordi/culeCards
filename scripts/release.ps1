# Genera los artefactos de una versión en .\release (ARQUITECTURA §10):
#   CuleCards_<v>_x64-setup.exe               instalador por usuario (descarga WebView2 si falta)
#   CuleCards_<v>_x64-setup-sin-conexion.exe  instalador con WebView2 incluido (Windows 10 sin Internet)
#   CuleCards_<v>_x64-portable.zip            CuleCards.exe + portable.flag + LEEME.txt
# Uso:  npm run release            (todo)
#       npm run release -- -SinOffline   (sin el instalador grande)
param([switch]$SinOffline)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$version = (Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json).version
$out = Join-Path $root "release"
$nsis = Join-Path $root "src-tauri\target\release\bundle\nsis\CuleCards_${version}_x64-setup.exe"
New-Item -ItemType Directory -Force $out | Out-Null

# Que el ejecutable no incluya rutas de este equipo (llevan el nombre de usuario de Windows).
$env:CARGO_ENCODED_RUSTFLAGS = @("--remap-path-prefix=$env:USERPROFILE=~", "-Clink-arg=/PDBALTPATH:%_PDB%") -join [char]0x1f

function Build-Installer([string[]]$extra) {
  # Windows PowerShell elimina «--» al llamar a programas externos: se llama a la CLI de Tauri directamente.
  & npx tauri build @extra
  if ($LASTEXITCODE -ne 0) { throw "Falló la compilación ($LASTEXITCODE)" }
  if (-not (Test-Path $nsis)) { throw "No se encontró el instalador: $nsis" }
}

Write-Host "== Instalador estándar ==" -ForegroundColor Yellow
Build-Installer @()
Copy-Item $nsis (Join-Path $out "CuleCards_${version}_x64-setup.exe") -Force

Write-Host "== ZIP portable ==" -ForegroundColor Yellow
$stage = Join-Path $out "portable\CuleCards"
if (Test-Path (Join-Path $out "portable")) { Remove-Item -Recurse -Force (Join-Path $out "portable") }
New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Item "src-tauri\target\release\CuleCards.exe" $stage
New-Item -ItemType File (Join-Path $stage "portable.flag") | Out-Null
@"
CULÉ CARDS $version · modalidad portable
=========================================

1. Descomprime la carpeta CuleCards donde quieras (por ejemplo, en una memoria USB).
2. Abre CuleCards.exe.

Todos los datos (base de datos, fotografías, copias de seguridad y la caché del navegador
interno) se guardan en la carpeta «data» junto al ejecutable. Para llevarte la colección,
copia la carpeta CuleCards completa. Si borras el archivo portable.flag, la aplicación usará
la carpeta de datos de la versión instalada (%APPDATA%\CuleCards).

Requisito: WebView2 (incluido en Windows 11). En Windows 10 sin WebView2, instala antes
CuleCards_${version}_x64-setup-sin-conexion.exe o el runtime de WebView2 de Microsoft.

La aplicación no se conecta a Internet ni envía datos a ningún sitio.
"@ | Set-Content -Encoding utf8 (Join-Path $stage "LEEME.txt")
$zip = Join-Path $out "CuleCards_${version}_x64-portable.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path $stage -DestinationPath $zip -CompressionLevel Optimal
Remove-Item -Recurse -Force (Join-Path $out "portable")

if (-not $SinOffline) {
  Write-Host "== Instalador sin conexión (WebView2 incluido) ==" -ForegroundColor Yellow
  Build-Installer @("--config", "src-tauri/tauri.offline.conf.json")
  Copy-Item $nsis (Join-Path $out "CuleCards_${version}_x64-setup-sin-conexion.exe") -Force
  # Dejar en target el instalador estándar, el que se usa normalmente.
  Build-Installer @()
}

Write-Host "== Listo ==" -ForegroundColor Green
Get-ChildItem $out -File | Select-Object Name, @{ n = "MB"; e = { [math]::Round($_.Length / 1MB, 1) } } | Format-Table -AutoSize
