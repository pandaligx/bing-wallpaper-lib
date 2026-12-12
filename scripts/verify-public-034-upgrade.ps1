# This test runs on an empty, disposable Windows runner using the published 0.3.3 executable.
$ErrorActionPreference='Stop'
if($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows'){throw 'A disposable GitHub Windows runner is required'}
$base=Join-Path $env:LOCALAPPDATA BingWallpaperLib
if(Test-Path -LiteralPath $base){throw 'An empty user profile is required'}
switch($env:SITE) {
    'GitCode' {$repo='https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib';$region='cn'}
    'GitHub' {$repo='https://github.com/pandaligx/bing-wallpaper-lib';$region='international'}
    default {throw 'Unexpected provider'}
}
function Assert-FileHash([string]$File,[string]$Digest) {
    if((Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ine $Digest){throw "Digest mismatch for $File"}
}
$folder=New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString('N')))
$exe=Join-Path $folder.FullName 'BingWallpaperLib.exe'
$stage=Join-Path $base "updates/$env:SITE/0.3.4"
$payload=Join-Path $stage 'BingWallpaperLib-v0.3.4-windows-x64.exe'
$manifest=Join-Path $stage signed-release.json
New-Item -ItemType Directory -Path $base | Out-Null
Set-Content -LiteralPath (Join-Path $base update-region) -Value $region -Encoding ascii -NoNewline
curl.exe --fail --show-error -sL --proto '=https' --proto-redir '=https' --max-time 210 --retry 3 --retry-all-errors "$repo/releases/download/v0.3.3/BingWallpaperLib-v0.3.3-windows-x64.exe" -o $exe
if($LASTEXITCODE){throw 'Could not download 0.3.3'}
Assert-FileHash $exe '6489eed3312f5455db7a0c9a3771766b210c458c2c99ee4ad8941052f7f77df4'
if(Test-Path -LiteralPath $stage){throw 'Unexpected update files'}
$old=Start-Process -FilePath $exe -PassThru -WindowStyle Hidden
try {
    $deadline=[datetime]::UtcNow.AddMinutes(7)
    while(!(Test-Path -LiteralPath $payload)){
        if($old.HasExited -or [datetime]::UtcNow -ge $deadline){
            Get-ChildItem -LiteralPath $base -Recurse -File -Filter diagnostics.log | ForEach-Object {Get-Content -LiteralPath $_.FullName -Tail 8}
            throw 'The unmodified 0.3.3 client did not stage 0.3.4'
        }
        Start-Sleep -Seconds 2
    }
    Assert-FileHash $manifest $env:MANIFEST_SHA
    Assert-FileHash $payload $env:WINDOWS_SHA
    $sig=Get-AuthenticodeSignature -LiteralPath $payload
    if($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate){throw "Authenticode $($sig.Status)"}
    Write-Output "$env:SITE 0.3.3 automatically staged and authenticated the expected signed 0.3.4 executable"
} finally {
    if(!$old.HasExited){$old.Kill();$old.WaitForExit()}
}
$info=[Diagnostics.ProcessStartInfo]::new($exe,'--install-wallpaper-update 0.3.4')
$info.UseShellExecute=$false
$info.RedirectStandardInput=$true
$info.RedirectStandardOutput=$true
$installer=[Diagnostics.Process]::Start($info)
$line=$installer.StandardOutput.ReadLineAsync()
if(!$line.Wait(180000) -or $line.Result -ne 'BING-WALLPAPER-STAGED'){throw "Staging handshake failed"}
$installer.StandardInput.Write('1')
$installer.StandardInput.Close()
if(!$installer.WaitForExit(160000) -or $installer.ExitCode -ne 0){throw 'Replacement failed or rolled back'}
Assert-FileHash $exe $env:WINDOWS_SHA
if((Get-Item -LiteralPath $exe).VersionInfo.FileVersion -ne '0.3.4.63'){throw 'Installed Windows version mismatch'}
Start-Sleep -Seconds 5
$current=Get-Process -Name BingWallpaperLib -ErrorAction Stop | Where-Object {$_.Path -eq $exe -and $_.MainWindowHandle -ne 0} | Select-Object -First 1
if(!$current -or !$current.Responding){throw 'Replacement has no responsive window'}
Write-Output "$env:SITE installed 0.3.4.63 and opened the replacement window (HWND $($current.MainWindowHandle))"
