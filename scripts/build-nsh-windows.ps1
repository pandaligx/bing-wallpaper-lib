[CmdletBinding()]
param([string]$NshPath = 'nsh', [switch]$SkipCheck, [string]$OutputDirectory = 'target/nsh-release')

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$requireGlass = $env:BING_WALLPAPER_REQUIRE_GLASS
Push-Location $root
try {
    $versionOutput = & $NshPath --version
    if ($LASTEXITCODE -ne 0 -or $versionOutput -notmatch '^nsh 0\.11\.1 \(9b9260c') {
        throw "Expected NSH 0.11.1 (9b9260c), found $versionOutput"
    }
    & pnpm -C glass install --frozen-lockfile --ignore-scripts
    if ($LASTEXITCODE -ne 0) { throw 'Pinned desktop UI dependencies unavailable' }
    & pnpm -C glass run build
    if ($LASTEXITCODE -ne 0) { throw 'Desktop UI build failed' }
    $env:BING_WALLPAPER_REQUIRE_GLASS = '1'
    if (!$SkipCheck) {
        & $NshPath check desktop
        if ($LASTEXITCODE -ne 0) { throw 'TSX type check failed' }
    }
    & $NshPath build desktop --release --out desktop/.nsh/out
    if ($LASTEXITCODE -ne 0) { throw 'NSH bundle build failed' }
    $manifest = Get-Content -Raw desktop/nsh.json | ConvertFrom-Json
    $targetDir = Join-Path $root 'target/nsh-cargo'
    & cargo build --locked --manifest-path desktop/windows/Cargo.toml --release --target-dir $targetDir --target x86_64-pc-windows-msvc
    if ($LASTEXITCODE -ne 0) { throw 'Rust host build failed' }
    $binary = Join-Path $targetDir 'x86_64-pc-windows-msvc/release/bing-wallpaper-desktop.exe'
    & (Join-Path $PSScriptRoot 'check_windows_imports.ps1') -ExePath $binary -MinimumWindows1809 -SilentVideo
    $out = New-Item -ItemType Directory -Force -Path $OutputDirectory
    $artifact = Join-Path $out 'BingWallpaperLib.exe'
    $info = (Get-Item -LiteralPath $binary).VersionInfo
    if ($info.OriginalFilename -cne 'BingWallpaperLib.exe' -or
        $info.FileVersion -ne "$($manifest.version).$($manifest.build)") {
        throw 'Unexpected Windows version resource or original filename'
    }
    if ((Test-Path -LiteralPath $artifact) -and
        (Get-AuthenticodeSignature -LiteralPath $artifact).SignerCertificate) {
        throw 'Refusing to replace a signed executable. Use a separate output directory.'
    }
    Copy-Item -LiteralPath $binary -Destination $artifact
    Get-FileHash $artifact -Algorithm SHA256
} finally {
    $env:BING_WALLPAPER_REQUIRE_GLASS = $requireGlass
    Pop-Location
}
