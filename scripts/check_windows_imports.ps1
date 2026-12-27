param(
    [string]$ExePath = (Join-Path $PSScriptRoot '..\target\x86_64-pc-windows-msvc\release\bing-wallpaper-lib.exe'),
    [switch]$MinimumWindows1809,
    [switch]$SilentVideo
)

$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $ExePath).Path
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $installation) { throw 'Visual Studio C++ Build Tools not found.' }
$toolset = Get-ChildItem -LiteralPath (Join-Path $installation 'VC\Tools\MSVC') -Directory |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
$dumpbin = Join-Path $toolset.FullName 'bin\Hostx64\x64\dumpbin.exe'
$imports = & $dumpbin /nologo /imports $exe
if ($LASTEXITCODE -ne 0) { throw 'dumpbin could not read the executable imports.' }
$dlls = @($imports | Where-Object { $_ -match '^\s+\S+\.dll\s*$' } | ForEach-Object { $_.Trim() } | Sort-Object -Unique)
if (-not $dlls.Count) { throw 'No DLL imports found; cannot verify executable.' }
$forbidden = @($dlls | Where-Object { $_ -match '^(icu.*|vcruntime.*|msvc[pra].*|concrt.*|vcomp.*|vccorlib.*|mfc.*|atl[0-9].*|ucrtbased?|api-ms-win-crt-.*)\.dll$' })
if ($forbidden.Count) { throw "Unexpected runtime DLL dependencies: $($forbidden -join ', ')" }
if ($SilentVideo) {
    # /dependents prints immediate and delayed dependencies in separate
    # blocks. Match the DLL names, independent of the language of dumpbin.
    $report = & $dumpbin /nologo /dependents $exe
    if ($LASTEXITCODE -ne 0) { throw 'dumpbin could not read dependencies.' }
    $groups = ($report -join [Environment]::NewLine) -split '\r?\n[ \t]*\r?\n'
    $normal = @($groups | Where-Object { $_ -match '(?im)^\s*kernel32\.dll\s*$' })
    if ($normal.Count -ne 1) { throw 'Cannot locate immediate DLL dependencies.' }
    if ($normal[0] -match '(?im)^\s*mfplat\.dll\s*$' -or 'mfplat.dll' -notin $dlls) {
        throw 'The silent video host must delay-load MFPlat.'
    }
    $media = @($dlls | Where-Object { $_ -match '^(?:mf|mfreadwrite|xaudio.*|avcodec.*|avformat.*|motiondecode.*)\.dll$' })
    if ($media.Count) { throw "Unexpected media imports: $($media -join ', ')" }
    # Explorer on recent Windows 11 builds uses a raised desktop. Without a
    # Windows-aware manifest USER32 rejects WS_EX_LAYERED child surfaces.
    $kits = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots').KitsRoot10
    $mt = Get-ChildItem -Path (Join-Path $kits 'bin\10.*\x64\mt.exe') -File |
        Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
    if (-not $mt) { throw 'Windows SDK manifest tool not found.' }
    $manifest = [System.IO.Path]::GetTempFileName()
    try {
        & $mt.FullName -nologo "-inputresource:$exe;#1" "-out:$manifest"
        if ($LASTEXITCODE -ne 0) { throw 'Unable to extract the executable manifest.' }
        $xml = [xml](Get-Content -Raw -LiteralPath $manifest)
        $supported = $xml.SelectNodes("//*[local-name()='supportedOS' and namespace-uri()='urn:schemas-microsoft-com:compatibility.v1']")
        $ids = @($supported | ForEach-Object { $_.GetAttribute('Id') })
        if ('{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}' -notin $ids) {
            throw 'Missing Windows 10/11 compatibility declaration for the video desktop.'
        }
    } finally {
        Remove-Item -LiteralPath $manifest -ErrorAction SilentlyContinue
    }
    Write-Output 'PASS: Windows 10/11 layered desktop manifest'
    Write-Output 'PASS: optional MFPlat, no audio runtime or external decoder imports'
}
# These functions are resolved with GetProcAddress and must never be static imports.
$newDpiImports = @($imports | Where-Object { $_ -match '\s(GetDpiForWindow|GetSystemMetricsForDpi)\s*$' })
if (!$MinimumWindows1809 -and $newDpiImports.Count) { throw "Windows 10 1607 DPI functions are still imported directly: $newDpiImports" }
Write-Output "PASS: import table inspected in $exe"
Write-Output ($dlls -join ', ')
