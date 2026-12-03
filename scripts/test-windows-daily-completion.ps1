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
function Read-Settings { Get-Content -Raw -LiteralPath $settingsPath | ConvertFrom-Json }
Write-Settings $config
$env:BING_WALLPAPER_CONFIRM_WINDOW='1'
$report = [ordered]@{ sha256=(Get-FileHash -LiteralPath $appPath).Hash; version=(Get-Item $appPath).VersionInfo.FileVersion }
$process = $null
function Await([scriptblock]$condition, [string]$label, [int]$timeout=40) {
    $until = [datetime]::UtcNow.AddSeconds($timeout)
    do { if (& $condition) { return }; Start-Sleep -Milliseconds 200 } while ([datetime]::UtcNow -lt $until)
    throw "Timeout: $label"
}
function Find-Element($id) {
    $process.Refresh()
    if ($process.HasExited) {throw "Application exited while looking for $id ($($process.ExitCode))"}
    $windowHandle = $process.MainWindowHandle
    if ($windowHandle -eq [IntPtr]::Zero) {return}
    $window = [Windows.Automation.AutomationElement]::FromHandle($windowHandle)
    $match = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,$id)
    $window.FindFirst([Windows.Automation.TreeScope]::Descendants,$match)
}
function Activate($id, [switch]$Toggle) {
    Write-Host "Activate $id"
    Await { Find-Element $id } $id
    $node = Find-Element $id
    if ($Toggle) { $node.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Toggle() }
    else { $node.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
}
function Find-Label($text) {
    $window = [Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
    $match = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$text)
    $window.FindFirst([Windows.Automation.TreeScope]::Descendants,$match)
}
function Launch {
    $script:process = Start-Process -FilePath $appPath -PassThru -WindowStyle Normal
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
    Activate 'save-time'
    Activate 'exit-after-daily' -Toggle
    Await { (Read-Settings).auto_wallpaper_exit_after_done } 'persist exit preference'
    Activate 'daily-enabled' -Toggle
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
    $wallpaper = Get-ItemPropertyValue 'HKCU:\Control Panel\Desktop' -Name WallPaper
    if ($wallpaper -ne $image) {
        $applied = [Drawing.Bitmap]::new($wallpaper)
        try {
            $color = $applied.GetPixel([int]($applied.Width / 2), [int]($applied.Height / 2))
            if ([Math]::Abs($color.R - 43) + [Math]::Abs($color.G - 113) + [Math]::Abs($color.B - 187) -gt 15) {
                throw 'Windows did not apply the expected image'
            }
        } finally { $applied.Dispose() }
    }
    $report.appliedWallpaper = $wallpaper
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
    $desktopBefore = Get-ItemPropertyValue 'HKCU:\Control Panel\Desktop' -Name WallPaper
    Activate 'lock-local-Separate-lock.jpg'
    Await { Find-Label 'Lock screen updated' } 'Windows accepted the lock screen image'
    if ((Get-ItemPropertyValue 'HKCU:\Control Panel\Desktop' -Name WallPaper) -ne $desktopBefore) {
        throw 'Lock screen action also changed the desktop'
    }
    $report.independentLockScreen = $true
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
