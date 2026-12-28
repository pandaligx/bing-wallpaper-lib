[CmdletBinding()]
param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_ACTIONS -ne 'true') {
    throw 'Use a disposable Windows runner. This test sets its desktop wallpaper and registers a daily task.'
}
$appPath = (Resolve-Path -LiteralPath $Exe).Path
$profileDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'BingWallpaperLib'
$task = 'BingWallpaperLibDailyWallpaper'
if ((Test-Path -LiteralPath $profileDir) -or (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue)) {
    throw 'A clean Windows user profile is required.'
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
. (Join-Path $PSScriptRoot 'windows-uia-read.ps1')
Add-Type @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("B92B56A9-8B55-4E14-9A89-0199BBB6F93B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ITestDesktopWallpaper {
    void SetWallpaper([MarshalAs(UnmanagedType.LPWStr)] string monitor, [MarshalAs(UnmanagedType.LPWStr)] string wallpaper);
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetWallpaper([MarshalAs(UnmanagedType.LPWStr)] string monitor);
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetMonitorDevicePathAt(uint index);
    uint GetMonitorDevicePathCount();
}
public static class DesktopWallpaperProbe {
    public static string[] Read() {
        var cls = Type.GetTypeFromCLSID(new Guid("C2CF3110-460E-4FC1-B9D0-8A1C0C9CC4BD"));
        var service = (ITestDesktopWallpaper)Activator.CreateInstance(cls);
        try {
            var images = new string[service.GetMonitorDevicePathCount()];
            for (uint i = 0; i < images.Length; ++i) images[i] = service.GetWallpaper(service.GetMonitorDevicePathAt(i));
            return images;
        } finally { Marshal.FinalReleaseComObject(service); }
    }
}
'@
$settingsPath = Join-Path $profileDir 'settings.json'
$files = (New-Item -ItemType Directory -Path (Join-Path $profileDir 'Wallpapers') -Force).FullName
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'fixtures/appearance/snow.jpg') -Destination (Join-Path $files 'Separate-lock.jpg')
$image = Join-Path $files '2017-07-01_DailyAcceptance.uhd.jpg'
$bitmap = [Drawing.Bitmap]::new(64, 36)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
try {
    $graphics.Clear([Drawing.Color]::FromArgb(43, 113, 187))
    $bitmap.Save($image, [Drawing.Imaging.ImageFormat]::Jpeg)
} finally { $graphics.Dispose(); $bitmap.Dispose() }
Set-Content -LiteralPath (Join-Path $profileDir 'favorites.json') -Value '["2017-07-01"]' -Encoding utf8NoBOM
Set-Content -LiteralPath (Join-Path $profileDir 'wallpapers_cache.json') -Encoding utf8NoBOM -Value '[{"date":"2017-07-01","title":"DailyAcceptance","url":"https://www.bing.com/th?id=OHR.DailyAcceptance_1920x1080.jpg"}]'
$scheduled = (Get-Date).AddMinutes(3)
$config = @{ language='english'; auto_update_enabled=$false; background_resident_enabled=$false;
    auto_wallpaper_enabled=$false; auto_wallpaper_exit_after_done=$false; auto_wallpaper_source='random_favorites';
    auto_wallpaper_hour=$scheduled.Hour; auto_wallpaper_minute=$scheduled.Minute }
function Write-Settings($value) { $value | ConvertTo-Json | Set-Content -LiteralPath $settingsPath -Encoding utf8NoBOM }
function Read-Settings {
    # Let the app replace the file while this snapshot is being read.
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($settingsPath, 'Open', 'Read', $share)
    try {
        $reader = [IO.StreamReader]::new($stream)
        try { $json = $reader.ReadToEnd() } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
    $json | ConvertFrom-Json
}
Write-Settings $config
$env:BING_WALLPAPER_CONFIRM_WINDOW='1'
$report = [ordered]@{ sha256=(Get-FileHash -LiteralPath $appPath).Hash; version=(Get-Item $appPath).VersionInfo.FileVersion }
$report.session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$report.explorerSessions = @(Get-Process explorer -ErrorAction SilentlyContinue | ForEach-Object SessionId)
$process = $null
function Await([scriptblock]$condition, [string]$label, [int]$timeout=40) {
    $until = [datetime]::UtcNow.AddSeconds($timeout)
    do { if (& $condition) { return }; Start-Sleep -Milliseconds 200 } while ([datetime]::UtcNow -lt $until)
    throw "Timeout: $label"
}
function Find-Element($id) {
    $match = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,$id)
    Read-WindowTree -App $process -Condition $match -First
}
function Activate($id, [switch]$Toggle) {
    Write-Host "Activate $id"
    Await { Find-Element $id } $id
    $node = Find-Element $id
    if ($Toggle) { $node.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Toggle() }
    else { $node.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
}
function Measure-DailySwitch([bool]$On) {
    $node = Find-Element 'daily-enabled'
    $pattern = $node.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
    $wanted = if ($On) { [Windows.Automation.ToggleState]::On } else { [Windows.Automation.ToggleState]::Off }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $pattern.Toggle()
    do {
        if ($pattern.Current.ToggleState -eq $wanted) { return [math]::Round($timer.Elapsed.TotalMilliseconds, 1) }
        Start-Sleep -Milliseconds 5
    } while ($timer.Elapsed.TotalSeconds -lt 5)
    throw "Daily switch failed to show $wanted"
}
function Find-Label($text) {
    $match = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$text)
    Read-WindowTree -App $process -Condition $match -First
}
function Launch {
    # This integration harness uses the original NSH control IDs.
    $script:process = Start-Process -FilePath $appPath -ArgumentList '--native-ui' -PassThru -WindowStyle Normal
    Await { $process.Refresh(); Find-Element 'nav-settings' } 'packaged window'
    Activate 'nav-settings'
    Await { Find-Element 'execution-time' } 'settings screen'
}
function Run-Worker {
    $worker = Start-Process -FilePath $appPath -ArgumentList '--daily-wallpaper' -PassThru -WindowStyle Hidden
    try {
        if (!$worker.WaitForExit(45000) -or $worker.ExitCode -ne 0) { throw 'Daily worker failed to exit normally' }
    } finally { if (!$worker.HasExited) {$worker.Kill()}; $worker.Dispose() }
}
# Hold the archive-refresh lock to keep the sample and its image fully offline.
$archiveLock = [IO.File]::Open((Join-Path $profileDir 'archive-refresh.lock'),'OpenOrCreate','ReadWrite','ReadWrite')
try {
    $archiveLock.Lock(0,1)
    Launch
    Activate 'execution-time'
    Await { Find-Element 'time-minute' } 'both time wheels open'
    $beforeTimeSave = (Get-Item -LiteralPath $settingsPath).LastWriteTimeUtc
    Activate 'save-time'
    # Invoke returns before the asynchronous schedule write. The dialog
    # closes only on success. Holding the file while waiting for the next
    # switch would block the very write needed to expose that switch.
    Await {
        (Get-Item -LiteralPath $settingsPath).LastWriteTimeUtc -gt $beforeTimeSave -and
            !(Find-Element 'save-time') -and (Find-Element 'exit-after-daily')
    } 'time saved and dialog closed'
    $savedTime = Read-Settings
    if ($savedTime.auto_wallpaper_hour -ne $scheduled.Hour -or $savedTime.auto_wallpaper_minute -ne $scheduled.Minute) {
        throw 'Saved execution time differs from the selected time'
    }
    $report.timeSavedBeforeReader = $true
    # Arm the transient reader only around one switch operation. Locating
    # controls is deliberately outside the non-shareable file's lifetime.
    $exitToggle = (Find-Element 'exit-after-daily').GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
    Write-Host 'Activate exit-after-daily with a transient settings reader'
    $hold = [IO.File]::Open($settingsPath, 'Open', 'Read', 'ReadWrite')
    try {
        $exitToggle.Toggle()
        Start-Sleep -Milliseconds 45
    } finally { $hold.Dispose() }
    Await { (Read-Settings).auto_wallpaper_exit_after_done } 'persist exit preference'
    $report.savedAcrossTransientReader = $true
    # Reproduce a busy scheduler without sleeping inside the app. Each press
    # must be visible before the first native configure operation can finish.
    $beforeEdit = (Get-Item -LiteralPath $settingsPath).LastWriteTimeUtc
    $gate = [IO.File]::Open((Join-Path $profileDir 'scheduler-config.lock'),'OpenOrCreate','ReadWrite','ReadWrite')
    try {
        $gate.Lock(0,1)
        $report.busyEnableUiMs = Measure-DailySwitch $true
        $report.busyDisableUiMs = Measure-DailySwitch $false
        if ((Read-Settings).auto_wallpaper_enabled) { throw 'Daily preference changed through the lock' }
    } finally { $gate.Dispose() }
    Await { (Get-Item -LiteralPath $settingsPath).LastWriteTimeUtc -gt $beforeEdit -and
        !(Read-Settings).auto_wallpaper_enabled } 'last click saved after scheduler unlock'
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { throw 'Reversed toggle left a daily task' }
    $report.busyLastChoiceSaved = $true
    $report.normalEnableUiMs = Measure-DailySwitch $true
    Await { (Read-Settings).auto_wallpaper_enabled } 'persist registered daily plan'
    $registered = Get-ScheduledTask -TaskName $task
    $time = ([datetime]$registered.Triggers.StartBoundary).ToString('HH:mm')
    if ($time -ne $scheduled.ToString('HH:mm') -or $registered.Actions.Execute -ne $appPath -or
        $registered.Actions.Arguments -ne '--daily-wallpaper' -or !$registered.Settings.StartWhenAvailable) {
        throw 'Registered time, executable, action or missed-run policy differs from the UI'
    }
    $report.registeredTime = $time
    Await { $process.HasExited } 'automatic success closes visible process' 255
    $receipt = (Read-Settings).last_daily_wallpaper_completion
    if (!$receipt -or $process.ExitCode -ne 0) {throw 'Missing success receipt or abnormal exit'}
    $report.successfulExit = $process.ExitCode
    # Explorer applies desktop changes asynchronously after the COM setter returns.
    $until = [datetime]::UtcNow.AddSeconds(20)
    do {
        $report.appliedWallpapers = @([DesktopWallpaperProbe]::Read())
        if ($image -in $report.appliedWallpapers) {break}
        Start-Sleep -Milliseconds 350
    } while ([datetime]::UtcNow -lt $until)
    $report.desktopRegistry = Get-ItemPropertyValue 'HKCU:\Control Panel\Desktop' -Name WallPaper
    $report.galleryFiles = @(Get-ChildItem -File -LiteralPath $files | ForEach-Object Name)
    $report.dailySource = (Read-Settings).auto_wallpaper_source
    $report.desktopVerified = ($image -in $report.appliedWallpapers)
    Run-Worker
    if ((Read-Settings).last_daily_wallpaper_completion -ne $receipt) {throw 'The worker repeated a completed day'}
    $process.Dispose()
    Launch
    Activate 'daily-enabled' -Toggle
    Await { !(Read-Settings).auto_wallpaper_enabled } 'disable daily plan after relaunch'
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {throw 'Disabled task is still installed'}
    $report.restartPreservedSettings = (Read-Settings).auto_wallpaper_exit_after_done
    if (!$report.restartPreservedSettings) {throw 'Exit preference was lost'}
    $report.duplicateSkipped = $true
    Write-Host "PASS daily task, native application, automatic exit and relaunch"
    Activate 'nav-local'
    $desktopBefore = @([DesktopWallpaperProbe]::Read())
    Activate 'lock-local-Separate-lock.jpg'
    Await { Find-Label 'Lock screen updated' } 'Windows accepted the lock screen image'
    if (Compare-Object $desktopBefore @([DesktopWallpaperProbe]::Read())) {
        throw 'Lock screen action also changed the desktop'
    }
    $report.independentLockScreen = $true
    if (!$report.desktopVerified) {
        throw "Windows desktop API did not return the requested image: $($report.appliedWallpapers -join ', ')"
    }
    $report | ConvertTo-Json
} finally {
    if (Test-Path (Join-Path $profileDir 'diagnostics.log')) {
        Get-Content (Join-Path $profileDir 'diagnostics.log') -Tail 12
    }
    $out = New-Item -ItemType Directory -Path target/daily-acceptance -Force
    $report | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $out.FullName 'result.json') -Encoding utf8NoBOM
    if ($process) { if (!$process.HasExited) {$process.Kill(); $process.WaitForExit()}; $process.Dispose() }
    $archiveLock.Dispose()
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $task -Confirm:$false }
}
