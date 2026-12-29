[CmdletBinding()]
param([string]$NshPath = 'nsh', [switch]$SkipCheck, [string]$OutputDirectory = 'target/nsh-release')

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    $versionOutput = & $NshPath --version
    if ($LASTEXITCODE -ne 0 -or $versionOutput -notmatch '^nsh 0\.11\.1 \(9b9260c') {
        throw "Expected NSH 0.11.1 (9b9260c), found $versionOutput"
    }
    if (!$SkipCheck) {
        & $NshPath check desktop
        if ($LASTEXITCODE -ne 0) { throw 'TSX type check failed' }
    }
    & $NshPath build desktop --release --out desktop/.nsh/out
    if ($LASTEXITCODE -ne 0) { throw 'NSH bundle build failed' }
    # Check the resolved normal dependencies. A static WebView2 loader can
    # be missing from the PE imports even when a browser is bundled.
    $runtime = & cargo tree --locked --manifest-path desktop/windows/Cargo.toml --target x86_64-pc-windows-msvc --edges normal --prefix none --format '{p}|{f}'
    if ($LASTEXITCODE -ne 0 -or !($runtime -match '^nsh-platform-windows ')) {
        throw 'Cannot verify native NSH runtime features'
    }
    if ($runtime -match '^(webview2-com(-sys)?|wry) ' -or $runtime -match '^nsh-platform-windows .*\|.*\bwebview\b') {
        throw 'The native desktop build must not include WebView2'
    }
    Write-Output 'PASS: native NSH window and video without WebView2'
    $manifest = Get-Content -Raw desktop/nsh.json | ConvertFrom-Json
    $targetDir = Join-Path $root 'target/nsh-cargo'
    & cargo build --locked --manifest-path desktop/windows/Cargo.toml --release --target-dir $targetDir --target x86_64-pc-windows-msvc
    if ($LASTEXITCODE -ne 0) { throw 'Rust host build failed' }
    $binary = Join-Path $targetDir 'x86_64-pc-windows-msvc/release/bing-wallpaper-desktop.exe'
    & (Join-Path $PSScriptRoot 'check_windows_imports.ps1') -ExePath $binary -MinimumWindows1809 -SilentVideo
    & node (Join-Path $PSScriptRoot 'check-desktop-sqlite.mjs') $binary
    if ($LASTEXITCODE -ne 0) { throw 'Unexpected SQLite build in Windows executable' }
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
    Pop-Location
}
