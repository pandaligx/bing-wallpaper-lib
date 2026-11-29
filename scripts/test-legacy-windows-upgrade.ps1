[CmdletBinding()]
param([Parameter(Mandatory)][string]$OldExe, [Parameter(Mandatory)][string]$NewExe)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Run this test in the disposable GitHub-hosted Windows job.'
}
$old = (Resolve-Path -LiteralPath $OldExe).Path
$new = (Resolve-Path -LiteralPath $NewExe).Path
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'BingWallpaperLib'
if (Test-Path -LiteralPath $root) {throw 'The runner must start with an empty wallpaper profile.'}
$photos = Join-Path $env:RUNNER_TEMP '旧图库 & Wallpapers'
$report = (New-Item -ItemType Directory -Force target/legacy-upgrade-report).FullName
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$entry = 'BingWallpaperLib'
$periodicTask = 'BingWallpaperLibPeriodicWallpaper'
$results = [ordered]@{oldSHA256=(Get-FileHash $old).Hash; newSHA256=(Get-FileHash $new).Hash}
function Check($ok, [string]$description) {
    if (!$ok) {throw $description}
    $results[$description] = $true
    Write-Host "PASS $description"
}
function Wait-For([scriptblock]$condition, [string]$description, [int]$seconds=45) {
    $end = [DateTime]::UtcNow.AddSeconds($seconds)
    do { if (& $condition) {return}; Start-Sleep -Milliseconds 200 } while ([DateTime]::UtcNow -lt $end)
    throw "Timed out: $description"
}
function Run-Flag($exe,$flag) {
    $p = Start-Process -FilePath $exe -ArgumentList $flag -WindowStyle Hidden -PassThru
    try {
        if (!$p.WaitForExit(30000)) {throw "Timed out: $flag"}
        return $p.ExitCode
    } finally {if (!$p.HasExited) {$p.Kill();$p.WaitForExit()};$p.Dispose()}
}
function Open-App($exe) {
    $p = Start-Process -FilePath $exe -WindowStyle Normal -PassThru
    $script:running = $p
    Wait-For {
        $p.Refresh()
        if ($p.HasExited) {throw "Process exited before opening a window: $($p.ExitCode)"}
        $p.MainWindowHandle -ne 0
    } 'main window'
    return $p
}
function Close-App {
    if ($script:running) {
        if (!$script:running.HasExited) {$script:running.Kill();$script:running.WaitForExit()}
        $script:running.Dispose()
        $script:running=$null
    }
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
function Find-Control($name) {
    $tree=[Windows.Automation.AutomationElement]::FromHandle($script:running.MainWindowHandle)
    $match=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$name)
    $tree.FindFirst([Windows.Automation.TreeScope]::Descendants,$match)
}
function Press($name) {
    Wait-For {
        $tree=[Windows.Automation.AutomationElement]::FromHandle($script:running.MainWindowHandle)
        $match=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$name)
        foreach ($control in $tree.FindAll([Windows.Automation.TreeScope]::Descendants,$match)) {
            $pattern=$null
            if ($control.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) {$pattern.Invoke();return $true}
            if ($control.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern,[ref]$pattern)) {$pattern.Toggle();return $true}
        }
        return $false
    } $name
}
function Exit-NewApp {
    Check ($script:running.CloseMainWindow()) 'Windows delivered the normal close request'
    Wait-For {$script:running.HasExited -or (Find-Control 'Quit wallpaper library?')} 'exit confirmation'
    if (!$script:running.HasExited) {Press 'Exit application'}
    Wait-For {$script:running.HasExited} 'normal shutdown'
    Check ($script:running.ExitCode -eq 0) 'New version exits normally after saving preferences'
    Close-App
}
$rules = @()
try {
    Check ($results.oldSHA256 -eq '3467d0d3874f05428fc03b83fe2487807950f00b5a7cfc7d576239de0d5d4ee4') 'Original v0.2.37 release hash'
    $null=New-Item -ItemType Directory -Path $root,$photos
    $settings = Join-Path $root 'settings.json'
    $backup = Join-Path $root 'settings.pre-nsh.json'
    $favorite = Join-Path $root 'favorites.json'
    $cache = Join-Path $root 'wallpapers_cache.json'
    $name='山与湖.jpg'
    $original=Join-Path $photos $name
    $bitmap=[Drawing.Bitmap]::new(96,64)
    try {$bitmap.Save($original,[Drawing.Imaging.ImageFormat]::Jpeg)} finally {$bitmap.Dispose()}
    $part=Join-Path $photos 'partial.jpg'
    Copy-Item -LiteralPath $original -Destination $part
    [IO.File]::WriteAllText("$part.aria2",'legacy-resume-control')
    [IO.File]::WriteAllText($favorite,'["2017-07-01"]')
    [IO.File]::WriteAllText($cache,'[{"date":"2017-07-01","headline":"Archive sentinel","title":"Cache-only photo","url":"https://www.bing.com/th?id=OHR.UpgradeFixture_1920x1080.jpg"}]')
    [IO.File]::WriteAllText($settings,(@{language='english';theme_preference='dark';download_resolution='two_k';download_dir=$photos;startup_enabled=$true;background_resident_enabled=$false;periodic_task_enabled=$true;periodic_interval_minutes=137;last_periodic_latest_date='2024-02-29';wallpaper_target=@{type='monitor';monitor_id='disconnected-legacy-screen'};unrecognized_fixture='preserve'} | ConvertTo-Json))
    $settingsHash=(Get-FileHash $settings).Hash
    $favoritesHash=(Get-FileHash $favorite).Hash
    $originalHash=(Get-FileHash $original).Hash
    $partialHash=(Get-FileHash "$part.aria2").Hash
    if (!(Test-Path $runKey)) {$null=New-Item -Path $runKey}
    $null=New-ItemProperty -Path $runKey -Name $entry -Value '"C:\legacy\moved.exe" --background' -Force
    $action=New-ScheduledTaskAction -Execute 'C:\legacy\moved.exe' -Argument '--scheduled-wallpaper'
    $trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddDays(1)
    $null=Register-ScheduledTask -TaskName $periodicTask -Action $action -Trigger $trigger
    foreach ($exe in @($old,$new)) {
        $rules+=New-NetFirewallRule -DisplayName ('Wallpaper upgrade '+[guid]::NewGuid()) -Program $exe -Action Block -Direction Outbound
    }
    Check ((Run-Flag $old '--repair-update-paths') -eq 0 -and (Get-ItemPropertyValue $runKey $entry).Contains($old)) '0.2.37 repaired its registered path'
    Check ((Get-ScheduledTask $periodicTask).Actions.Execute -eq $old) '0.2.37 owns the legacy scheduled task'
    $null=Open-App $old
    Wait-For {
        try {$rows=@(Get-Content -LiteralPath $cache -Raw | ConvertFrom-Json); $rows.Count -gt 2000 -and $rows.date -contains '2017-07-01'} catch {$false}
    } '0.2.37 writes its merged cache' 120
    $results.oldCacheDates=@(Get-Content -LiteralPath $cache -Raw | ConvertFrom-Json).Count
    Check ((Run-Flag $new '--background') -ne 0) 'New GUI refuses a profile still in use by 0.2.37'
    Close-App
    $cacheHash=(Get-FileHash $cache).Hash
    for ($pass=1; $pass -le 2; $pass++) {
        $null=Open-App $new
        Press 'Favorites'
        Wait-For {Find-Control 'Preview · 2017-07-01 · Archive sentinel'} 'favorite and legacy cache'
        Press 'Downloaded wallpapers'
        Wait-For {Find-Control ("Preview "+$name)} 'custom Unicode download directory'
        Check (!(Find-Control 'Preview partial.jpg')) "Pass $pass excludes partial downloads"
        if ($pass -eq 1) {
            Wait-For {(Get-ItemPropertyValue $runKey $entry).Contains($new)} 'automatic path migration'
            $task=Get-ScheduledTask $periodicTask
            Check ($task.Actions.Execute -eq $new -and $task.Actions.Arguments -eq '--scheduled-wallpaper') 'New version repairs the periodic task alongside the login entry'
            Check ((Run-Flag $old '--background') -eq 0) '0.2.37 exits while the new version owns the profile'
            Press 'Settings'
            Press 'Smooth mouse wheel'
            Wait-For {
                (Test-Path $backup) -and (Get-Content $settings -Raw | ConvertFrom-Json).smooth_wheel -eq $false
            } 'backup and committed preferences edit'
        }
        if ($pass -eq 1) {Exit-NewApp} else {Close-App}
        $s=Get-Content $settings -Raw | ConvertFrom-Json
        Check ($s.download_dir -eq $photos -and $s.periodic_interval_minutes -eq 137 -and $s.language -eq 'english' -and $s.theme_preference -eq 'dark' -and $s.download_resolution -eq 'two_k' -and $s.last_periodic_latest_date -eq '2024-02-29' -and $s.wallpaper_target.monitor_id -eq 'disconnected-legacy-screen' -and $s.unrecognized_fixture -eq 'preserve' -and $s.smooth_wheel -eq $false) "Pass $pass retains legacy settings"
        Check ((Get-FileHash $cache).Hash -eq $cacheHash -and (Get-FileHash $favorite).Hash -eq $favoritesHash -and (Get-FileHash $backup).Hash -eq $settingsHash) "Pass $pass preserves archive, favorites and exact first backup"
        Check ((Get-FileHash $original).Hash -eq $originalHash -and (Get-FileHash $part).Hash -eq $originalHash -and (Get-FileHash "$part.aria2").Hash -eq $partialHash -and @(Get-ChildItem $photos -File).Count -eq 3) "Pass $pass preserves originals and resume data"
    }
    Check ((Run-Flag $new '--repair-update-paths') -eq 0) 'Legacy update repair command completes without opening the new GUI'
    $favoriteBytes=[IO.File]::ReadAllBytes($favorite)
    $settingsBytes=[IO.File]::ReadAllBytes($settings)
    try {
        [IO.File]::WriteAllText($favorite,'["torn')
        $tornHash=(Get-FileHash $favorite).Hash
        $null=Open-App $new
        Wait-For {
            $tree=[Windows.Automation.AutomationElement]::FromHandle($script:running.MainWindowHandle)
            $buttons=$tree.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button))
            @($buttons | Where-Object {$_.Current.Name -match '^Preview · \d{4}-\d{2}-\d{2}$'}).Count -gt 0
        } 'archive opens with a torn favorites file'
        Press 'Downloaded wallpapers'
        Wait-For {Find-Control ("Preview "+$name)} 'local gallery opens with a torn favorites file'
        Close-App
        Check ((Get-FileHash $favorite).Hash -eq $tornHash) 'A damaged favorites file survives opening the archive and local gallery'
        [IO.File]::WriteAllText($settings,'{"download_dir":')
        $tornHash=(Get-FileHash $settings).Hash
        Check ((Run-Flag $new '--repair-update-paths') -ne 0 -and (Get-FileHash $settings).Hash -eq $tornHash -and (Get-FileHash $backup).Hash -eq $settingsHash) 'A damaged settings file and its original backup survive a rejected repair'
    } finally {
        Close-App
        [IO.File]::WriteAllBytes($favorite,$favoriteBytes)
        [IO.File]::WriteAllBytes($settings,$settingsBytes)
    }
} finally {
    Close-App
    foreach ($rule in $rules) {Remove-NetFirewallRule -Name $rule.Name}
    $results | ConvertTo-Json | Set-Content (Join-Path $report 'migration.json')
    foreach ($name in 'diagnostics.log','settings.pre-nsh.json') {
        $file=Join-Path $root $name
        if (Test-Path $file){Copy-Item -LiteralPath $file -Destination $report}
    }
}
