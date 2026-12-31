# Run only with the real signed predecessor and a disposable Windows profile.
$ErrorActionPreference='Stop'
if($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows'){throw 'A disposable GitHub Windows runner is required'}
$base=Join-Path $env:LOCALAPPDATA BingWallpaperLib
if(Test-Path -LiteralPath $base){throw 'An empty user profile is required'}
$source = $env:PREVIOUS_VERSION
$target = $env:TARGET_VERSION
if ($source -notmatch '^\d+\.\d+\.\d+$' -or $target -notmatch '^\d+\.\d+\.\d+$' -or
    [version]$source -ge [version]$target) {throw 'Expected increasing stable versions'}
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
$stage=Join-Path $base "updates/$env:SITE/$target"
$payload=Join-Path $stage 'BingWallpaperLib.exe'
$manifest=Join-Path $stage signed-release.json
New-Item -ItemType Directory -Path $base | Out-Null
Set-Content -LiteralPath (Join-Path $base update-region) -Value $region -Encoding ascii -NoNewline
Write-Output "$env:SITE downloading the signed $source predecessor"
curl.exe --fail --show-error -sL --proto '=https' --proto-redir '=https' --connect-timeout 20 --max-time 210 --retry 3 --retry-all-errors "$repo/releases/download/v$source/BingWallpaperLib.exe" -o $exe
if($LASTEXITCODE){throw "Could not download $source"}
$oldHash=$env:PREVIOUS_WINDOWS_SHA
Assert-FileHash $exe $oldHash
if((Get-Item -LiteralPath $exe).VersionInfo.FileVersion -ne "$source.$env:PREVIOUS_BUILD"){throw 'Unexpected source executable'}
$oldSig=Get-AuthenticodeSignature -LiteralPath $exe
if($oldSig.Status -ne 'Valid' -or !$oldSig.TimeStamperCertificate){throw 'Old Windows signature invalid'}
if(Test-Path -LiteralPath $stage){throw 'Unexpected update files'}
$old=Start-Process -FilePath $exe -PassThru -WindowStyle Hidden
try {
    $deadline=[datetime]::UtcNow.AddMinutes(7)
    while(!(Test-Path -LiteralPath $payload)){
        if($old.HasExited -or [datetime]::UtcNow -ge $deadline){
            Get-ChildItem -LiteralPath $base -Recurse -File -Filter diagnostics.log | ForEach-Object {Get-Content -LiteralPath $_.FullName -Tail 8}
            throw "The unmodified $source client did not stage $target"
        }
        Start-Sleep -Seconds 2
    }
    Assert-FileHash $manifest $env:MANIFEST_SHA
    # The desktop app has selected the fixed name since 0.3.6.
    if(Test-Path -LiteralPath (Join-Path $stage "BingWallpaperLib-v$target-windows-x64.exe")){throw 'Unexpected compatibility attachment'}
    Assert-FileHash $payload $env:WINDOWS_SHA
    $sig=Get-AuthenticodeSignature -LiteralPath $payload
    if($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate){throw "Authenticode $($sig.Status)"}
    if($sig.SignerCertificate.Thumbprint -ne $oldSig.SignerCertificate.Thumbprint){throw 'Publisher mismatch'}
    $other=if($env:SITE -eq 'GitHub'){'GitCode'}else{'GitHub'}
    if(Test-Path -LiteralPath (Join-Path $base "updates/$other")){throw 'Unexpected cross-region staging'}
    Write-Output "$env:SITE $source automatically staged and authenticated the expected signed $target executable"
} finally {
    if(!$old.HasExited){$old.Kill();$old.WaitForExit()}
}
$info=[Diagnostics.ProcessStartInfo]::new($exe,"--install-wallpaper-update $target")
$info.UseShellExecute=$false
$info.RedirectStandardInput=$true
$info.RedirectStandardOutput=$true
# Cancel only after the real installer has verified its private copy.
$trial=[Diagnostics.Process]::Start($info)
$probe=$trial.StandardOutput.ReadLineAsync()
if(!$probe.Wait(180000) -or $probe.Result -ne 'BING-WALLPAPER-STAGED'){throw 'Cancel trial staging failed'}
$trial.StandardInput.Write('0')
$trial.StandardInput.Close()
if(!$trial.WaitForExit(30000) -or $trial.ExitCode -eq 0){throw 'Cancellation was ignored'}
Assert-FileHash $exe $oldHash
Assert-FileHash $payload $env:WINDOWS_SHA
Write-Output "$env:SITE cancellation kept the old program and verified download intact"
$installer=[Diagnostics.Process]::Start($info)
$line=$installer.StandardOutput.ReadLineAsync()
if(!$line.Wait(180000) -or $line.Result -ne 'BING-WALLPAPER-STAGED'){throw "Staging handshake failed"}
$installer.StandardInput.Write('1')
$installer.StandardInput.Close()
if(!$installer.WaitForExit(160000) -or $installer.ExitCode -ne 0){throw 'Replacement failed or rolled back'}
Assert-FileHash $exe $env:WINDOWS_SHA
if((Get-Item -LiteralPath $exe).VersionInfo.FileVersion -ne "$target.$env:TARGET_BUILD"){throw 'Installed Windows version mismatch'}
$deadline=[datetime]::UtcNow.AddSeconds(45)
do {
    Start-Sleep -Seconds 2
    $current=Get-Process -Name BingWallpaperLib -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $exe -and $_.MainWindowHandle -ne 0} | Select-Object -First 1
    if($current -and $current.Responding){break}
} while([datetime]::UtcNow -lt $deadline)
if(!$current -or !$current.Responding){throw 'Replacement has no responsive window'}
if((Get-Content -LiteralPath (Join-Path $base update-region) -Raw).Trim() -ne $region){throw 'Update region changed'}
if(Test-Path -LiteralPath (Join-Path $base 'last-update-error')){throw 'Upgrade error record exists'}
Start-Sleep -Seconds 5
$current.Refresh()
if($current.HasExited -or !$current.Responding -or $current.MainWindowHandle -eq 0){throw 'New process did not remain responsive'}
Assert-FileHash $exe $env:WINDOWS_SHA
$cleanupDeadline = [datetime]::UtcNow.AddSeconds(15)
while (Get-ChildItem -LiteralPath $folder.FullName -Force -Filter '.bing-wallpaper-upgrade-*') {
    if ([datetime]::UtcNow -ge $cleanupDeadline) {throw 'Update staging directory was not reclaimed'}
    Start-Sleep -Milliseconds 500
}
Write-Output "$env:SITE installed $target.$env:TARGET_BUILD and opened the replacement window (HWND $($current.MainWindowHandle))"
