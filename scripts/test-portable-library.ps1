# End-to-end check of the exact CI artifact in a disposable user account.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference='Stop'
$binary=(Get-Item -LiteralPath $Exe).FullName
if ([IO.Path]::GetFileName($binary) -cne 'BingWallpaperLib.exe') {throw 'Expected portable file name'}
if ($env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:GITHUB_ACTIONS -eq 'true') {
    $base=[Environment]::GetFolderPath('LocalApplicationData')
} else {
    # A release build never reads the debug profile override.
    $base=$env:BING_WALLPAPER_TEST_PROFILE
    $bytes=[Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($binary))
    if (!$base -or ![IO.Path]::IsPathFullyQualified($base) -or
        !$bytes.Contains('BING_WALLPAPER_TEST_PROFILE') -or !$bytes.Contains('cn.lgxng.wallpaper.rehearsal.')) {
        throw 'Use an isolated rehearsal or a fresh disposable runner'
    }
    $bytes=$null
}
$data=Join-Path $base 'BingWallpaperLib'
if ((Test-Path -LiteralPath $data) -or (Get-Process 'BingWallpaperLib*' -ErrorAction SilentlyContinue)) {
    throw 'This check requires an empty profile and no running instance'
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
. (Join-Path $PSScriptRoot 'windows-uia-read.ps1')
$folder=(New-Item -ItemType Directory -Path (Join-Path $data 'Wallpapers') -Force).FullName
$settings=@{
    language='english'; auto_update_enabled=$false; background_resident_enabled=$false
    auto_wallpaper_enabled=$false; periodic_task_enabled=$false; download_resolution='one_k'
}
[IO.File]::WriteAllText((Join-Path $data 'settings.json'),($settings|ConvertTo-Json))
[IO.File]::WriteAllText((Join-Path $data 'update-region'),'international')
$history=Join-Path $data 'download-history.json'
$favorites=Join-Path $data 'favorites.json'
$report=[ordered]@{version=(Get-Item $binary).VersionInfo.FileVersion;sha256=(Get-FileHash $binary).Hash}
function Wait-Library([string]$What,[scriptblock]$Until,[int]$Seconds=35) {
    $limit=[DateTime]::UtcNow.AddSeconds($Seconds)
    do {
        if ($app.HasExited) {throw "Window exited during $What"}
        if (& $Until) {return}
        Start-Sleep -Milliseconds 160
    } while ([DateTime]::UtcNow -lt $limit)
    throw "Timeout waiting for $What"
}
function Find-Item([string]$Name,[switch]$Label) {
    $property=if($Label){[Windows.Automation.AutomationElement]::NameProperty}
              else{[Windows.Automation.AutomationElement]::AutomationIdProperty}
    $match=[Windows.Automation.PropertyCondition]::new($property,$Name)
    Read-WindowTree -App $app -Condition $match -First
}
function Press-Item([string]$Name,[switch]$Label) {
    Wait-Library $Name { $element=Find-Item $Name -Label:$Label; $element -and $element.Current.IsEnabled }
    $button=Find-Item $Name -Label:$Label
    Write-Host "Press $Name"
    $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Test-Record([string]$Path,[scriptblock]$Check) {
    if (!(Test-Path -LiteralPath $Path)) {return $false}
    $share=[IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $stream=[IO.File]::Open($Path,'Open','Read',$share)
    try {
        $reader=[IO.StreamReader]::new($stream)
        try {$value=ConvertFrom-Json -InputObject $reader.ReadToEnd()} finally {$reader.Dispose()}
    } finally {$stream.Dispose()}
    & $Check $value
}
$app=Start-Process -FilePath $binary -PassThru -WindowStyle Normal
try {
    Wait-Library 'gallery' { $app.Refresh(); $app.MainWindowHandle -and (Find-Item 'latest-photo') }
    $view=Read-WindowTree -App $app -Condition ([Windows.Automation.Condition]::TrueCondition)
    $photos=@(foreach($element in $view) {
        $id=$element.Current.AutomationId
        if($id -match '^photo-(\d{4}-\d{2}-\d{2})$'){ $Matches[1] }
    })
    if(!$photos.Count){throw 'Cannot locate a dated gallery tile'}
    $date=$photos[0]
    $report.date=$date
    Press-Item "photo-$date"
    Press-Item 'toggle-favorite'
    Wait-Library 'saved favorite' { Test-Record $favorites {param($items) $items -contains $date} }
    Press-Item 'download-photo'
    Wait-Library 'finished queue entry' {
        Test-Record $history {param($rows)
            @($rows | Where-Object {$_.date -eq $date -and $_.state -eq 'Done'}).Count -eq 1
        }
    } 135
    $files=@(Get-ChildItem -LiteralPath $folder -File -Filter '*.jpg')
    if($files.Count -ne 1){throw 'A single download must yield one picture'}
    $file=$files[0]
    $name=$file.Name
    $digest=(Get-FileHash -LiteralPath $file.FullName).Hash
    $photo=[Drawing.Image]::FromFile($file.FullName)
    try {
        if ($photo.Width -lt 1280 -or $photo.Height -lt 720){throw 'Downloaded a thumbnail'}
        $report.image=@{width=$photo.Width;height=$photo.Height;sha256=$digest}
    } finally {$photo.Dispose()}
    Press-Item 'close-preview'
    Wait-Library 'closed preview' {!(Find-Item 'close-preview')}
    Press-Item 'nav-favorites'
    Wait-Library 'favorite tile' { (Find-Item "card-favorite-$date").Current.Name -eq 'Cancel favorite' }
    Press-Item 'nav-local'
    Press-Item "Preview $name" -Label
    Press-Item 'close-local'
    Wait-Library 'closed local preview' {!(Find-Item 'close-local')}
    Press-Item "delete-local-$name"
    Press-Item 'cancel-delete'
    Wait-Library 'cancelled dialog' {!(Find-Item 'cancel-delete')}
    if((Get-FileHash -LiteralPath $file.FullName).Hash -ne $digest){throw 'Cancelled deletion changed the photo'}
    Press-Item "delete-local-$name"
    Press-Item 'confirm-delete'
    Wait-Library 'delete exactly one fully downloaded photo' {!(Test-Path -LiteralPath $file.FullName) -and !(Find-Item "delete-local-$name")}
    Press-Item 'nav-favorites'
    Press-Item "card-favorite-$date"
    Wait-Library 'removed favorite' { Test-Record $favorites {param($items) $items -notcontains $date} }
    $report.preview=$true
    $report.done=$true
    $report.favoriteRoundTrip=$true
    $report.localPreview=$true
    $report.cancelAndDelete=$true
    $report|ConvertTo-Json -Depth 4
} finally {
    if (!$app.HasExited) {
        [void]$app.CloseMainWindow()
        if(!$app.WaitForExit(2000)){$app.Kill(); $app.WaitForExit()}
    }
}
