[CmdletBinding()]
param([Parameter(Mandatory)][string]$OldExe, [ValidateSet('Before', 'Published')][string]$State = 'Published')
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'The unmodified old executable uses the real Windows profile. Run on a disposable hosted runner.'
}
$old = (Resolve-Path -LiteralPath $OldExe).Path
$oldHash = '3467d0d3874f05428fc03b83fe2487807950f00b5a7cfc7d576239de0d5d4ee4'
if ((Get-FileHash $old).Hash -ne $oldHash) { throw 'Unexpected 0.2.37 binary' }
$profileDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'BingWallpaperLib'
if (Test-Path $profileDir) { throw 'A fresh Windows user profile is required' }
$report = (New-Item -ItemType Directory -Force target/legacy-discovery).FullName
$photos = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP '个人图库')).FullName
$null = New-Item -ItemType Directory $profileDir
$settings = Join-Path $profileDir 'settings.json'
$favorites = Join-Path $profileDir 'favorites.json'
$picture = Join-Path $photos 'keep.jpg'
[IO.File]::WriteAllText($settings, (@{ language='english'; download_dir=$photos; background_resident_enabled=$false } | ConvertTo-Json))
[IO.File]::WriteAllText($favorites, '["2024-02-29"]')
Add-Type -AssemblyName System.Drawing,UIAutomationClient,UIAutomationTypes
$photo = [Drawing.Bitmap]::new(32,32)
try { $photo.Save($picture,[Drawing.Imaging.ImageFormat]::Jpeg) } finally { $photo.Dispose() }
$inputs = @($old,$settings,$favorites,$picture)
$before = @($inputs | ForEach-Object { (Get-FileHash -LiteralPath $_).Hash })
$guideName = 'bing-wallpaper-lib-v0.3.0-migration-x64.exe'
$expectedGuide = Join-Path (Split-Path $old) $guideName
$errLog = Join-Path $report 'old-stderr.log'
$env:RUST_LOG = 'bing_wallpaper_lib=warn'

function Wait-Until([scriptblock]$Condition,[string]$Description,[int]$Seconds=100) {
    $end = [DateTime]::UtcNow.AddSeconds($Seconds)
    do { $result = & $Condition; if ($result) { return $result }; Start-Sleep -Milliseconds 300 } while ([DateTime]::UtcNow -lt $end)
    throw "Timed out waiting for $Description"
}
function Find-FileProcess([string]$Exe) {
    Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($Exe)) -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $Exe -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
}
function Find-Text($Process,[string]$Text) {
    $tree = [Windows.Automation.AutomationElement]::FromHandle($Process.MainWindowHandle)
    $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$Text)
    $tree.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
}
function Save-Window($Process,[string]$Name) {
    $tree = [Windows.Automation.AutomationElement]::FromHandle($Process.MainWindowHandle)
    $items = $tree.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
    @($items | ForEach-Object { $_.Current.Name } | Where-Object {$_} | Select-Object -Unique) | Set-Content (Join-Path $report "$Name.txt")
    $rect = $tree.Current.BoundingRectangle
    $bitmap = [Drawing.Bitmap]::new([int]$rect.Width,[int]$rect.Height)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $g.CopyFromScreen([int]$rect.Left,[int]$rect.Top,0,0,$bitmap.Size)
        $bitmap.Save((Join-Path $report "$Name.png"),[Drawing.Imaging.ImageFormat]::Png)
    } finally { $g.Dispose(); $bitmap.Dispose() }
}

$first = Start-Process -FilePath $old -PassThru -WindowStyle Normal -RedirectStandardError $errLog
try {
    $running = Wait-Until {Find-FileProcess $old} 'the original 0.2.37 window'
    if ($State -eq 'Before') {
        Wait-Until { (Get-Content -LiteralPath $errLog -Raw -ErrorAction SilentlyContinue) -match 'Release v0\.3\.0 未找到 exe 附件' } 'the original updater reporting the missing asset'
        Write-Output 'Reproduced the missing executable with the shipped 0.2.37 application.'
    } else {
        $button = Wait-Until {Find-Text $running 'Update now'} 'the live update prompt'
        Save-Window $running 'update-available'
        $click = $null
        if ($button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$click)) {
            $click.Invoke()
        } else {
            Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class Mouse { [DllImport("user32")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,System.UIntPtr extra); }'
            $box = $button.Current.BoundingRectangle
            if ($box.IsEmpty) { throw 'Update now has no clickable area' }
            $null=[Mouse]::SetCursorPos([int]($box.X+$box.Width/2),[int]($box.Y+$box.Height/2))
            [Mouse]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
            [Mouse]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
        }
        $guide = Wait-Until {Find-FileProcess $expectedGuide} '0.2.37 downloading and opening the guide' 240
        if ((Get-AuthenticodeSignature $expectedGuide).Status -ne 'Valid') {throw 'Guide signature failed'}
        if (!(Find-Text $guide 'Open GitCode') -or !(Find-Text $guide 'Open GitHub')) {throw 'Missing download choices'}
        Save-Window $guide 'migration-guide'
        if (!$guide.CloseMainWindow() -or !$guide.WaitForExit(10000) -or $guide.ExitCode -eq 0) {throw 'The guide authorized file replacement'}
        $null = Wait-Until { $p = Find-FileProcess $old; if ($p -and $p.Id -ne $running.Id) {$p} } 'the original executable relaunching'
        $after = @($inputs | ForEach-Object { (Get-FileHash -LiteralPath $_).Hash })
        if (Compare-Object $before $after -SyncWindow 0) {throw 'The executable or user data changed'}
        Write-Output 'The original Windows app discovered the release, downloaded the signed guide and reopened with its executable and user files intact.'
    }
} finally {
    $liveOld = Find-FileProcess $old
    if ($liveOld) {Save-Window $liveOld 'final-legacy-window'}
    foreach ($exe in @($old,$expectedGuide)) {
        $runningApp = Find-FileProcess $exe
        if ($runningApp) {$runningApp.Kill(); $runningApp.WaitForExit()}
    }
    $first.Dispose()
}
