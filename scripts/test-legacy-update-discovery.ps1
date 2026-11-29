[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OldExe,
    [ValidateSet('Before', 'Staged', 'Published')][string]$State = 'Published',
    [string]$Candidate
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'The unmodified old executable uses the real Windows profile. Run on a disposable hosted runner.'
}
$old = (Resolve-Path -LiteralPath $OldExe).Path
$legacyVersion = if ([IO.Path]::GetFileName($old) -eq 'bing-wallpaper-lib-v0.2.36-x64.exe') {'0.2.36'} else {'0.2.37'}
$oldHash = @{
    '0.2.36'='49bf2915a77d0e75e035a46f2047716a73cf29fb261c3a256f37c4a1c9dda1e8'
    '0.2.37'='3467d0d3874f05428fc03b83fe2487807950f00b5a7cfc7d576239de0d5d4ee4'
}[$legacyVersion]
if ((Get-FileHash $old).Hash -ne $oldHash) { throw "Unexpected $legacyVersion binary" }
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

function Start-StagedHandoff {
    # Generate the original batch file, including its original copy and rollback branches.
    $source = (git show "v${legacyVersion}:src/updater.rs") -join "`n"
    if ($LASTEXITCODE) { throw "Missing updater source for $legacyVersion" }
    $functions = foreach ($name in 'batch_path','build_relaunch_script') {
        $match = [regex]::Match($source, "(?ms)^fn $name\(.*?^}")
        if (!$match.Success) { throw "Missing upstream function $name" }
        $match.Value
    }
    $work = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP 'update handoff')).FullName
    $new = Join-Path $work $guideName
    $final = if ($legacyVersion -eq '0.2.36') { $old } else { $expectedGuide }
    foreach ($path in $old,$new,$final) {
        if (![IO.Path]::GetFullPath($path).StartsWith(([IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)) {
            throw "Test path outside the disposable runner directory: $path"
        }
    }
    Copy-Item -LiteralPath $Candidate -Destination $new
    $generate = 'fn main() { let a: Vec<_> = std::env::args_os().collect(); std::fs::write(&a[4], build_relaunch_script(Path::new(&a[1]), Path::new(&a[2]), Path::new(&a[3]))).unwrap(); }'
    $rs = Join-Path $work 'generate.rs'
    [IO.File]::WriteAllText($rs, (@('use std::path::Path;') + $functions + $generate -join "`n"))
    $gen = Join-Path $work 'generate.exe'
    & rustc $rs -o $gen
    if ($LASTEXITCODE) { throw 'Could not compile the original updater script generator' }
    $bat = Join-Path $work 'apply_update.bat'
    & $gen $new $old $final $bat
    if ($LASTEXITCODE) { throw 'Could not write update script' }
    Copy-Item -LiteralPath $bat -Destination $report
    Start-Process -FilePath $env:ComSpec -ArgumentList '/d /c apply_update.bat' -WorkingDirectory $work -WindowStyle Hidden
}

function Test-CompatFile([string]$File) {
    if ((Get-Item -LiteralPath $File).VersionInfo.ProductName -ne 'Bing Wallpaper Library Classic') { throw 'Wrong compatibility file' }
    if ((Get-AuthenticodeSignature -LiteralPath $File).Status -ne 'Valid') { throw 'Compatibility package signature failed' }
    if ($State -eq 'Staged') {
        if ((Get-FileHash -LiteralPath $File).Hash -ne (Get-FileHash -LiteralPath $Candidate).Hash) { throw 'Staged file was changed' }
    }
}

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
function Read-Window($Process,[string]$Name) {
    Save-Window $Process $Name
    $ocr=Join-Path $env:ProgramFiles 'Tesseract-OCR/tesseract.exe'
    $lines=& $ocr (Join-Path $report "$Name.png") stdout -l eng --psm 11 tsv 2>$null
    if($LASTEXITCODE){throw 'Cannot read classic window screenshot'}
    $words=@($lines | ConvertFrom-Csv -Delimiter "`t" | Where-Object { $_.level -eq '5' })
    $text=$words.text -join ' '
    $text | Set-Content (Join-Path $report "$Name-ocr.txt")
    $bounds=[Windows.Automation.AutomationElement]::FromHandle($Process.MainWindowHandle).Current.BoundingRectangle
    $point=$null
    # In the shipped English translation the body is literally "New version prompt".
    # The dark primary button is next to Later; page-wide OCR skips its white text.
    $later=$words | Where-Object text -eq 'Later' | Select-Object -First 1
    if ($Name -eq 'update-available' -and $later -and $text -match 'Update available' -and $text -match 'View release notes') {
        $bitmap=[Drawing.Bitmap]::new((Join-Path $report "$Name.png"))
        try {
            $height=[int]$later.height
            $line=[int]$later.top-[Math]::Max(2,[int]($height/3))
            $left=[int]$later.left+[int]$later.width
            $limit=[Math]::Min($bitmap.Width,$left+18*$height)
            $start=$left
            for($x=$left;$x -lt $limit;$x++){
                if($bitmap.GetPixel($x,$line).GetBrightness() -lt 0.25){continue}
                $width=$x-$start
                if($width -ge 5*$height -and $width -le 15*$height){
                    $point=@{X=$bounds.X+$start+$width/2;Y=$bounds.Y+[int]$later.top+$height/2}
                    break
                }
                $start=$x+1
            }
        } finally {
            $bitmap.Dispose()
        }
    }
    [pscustomobject]@{Text=$text; Point=$point}
}

$first = Start-Process -FilePath $old -PassThru -WindowStyle Normal -RedirectStandardError $errLog
try {
    $running = Wait-Until {Find-FileProcess $old} "the original $legacyVersion window"
    if ($State -eq 'Before') {
        Wait-Until { (Get-Content -LiteralPath $errLog -Raw -ErrorAction SilentlyContinue) -match 'Release v0\.3\.0 未找到 exe 附件' } 'the original updater reporting the missing asset'
        Write-Output 'Reproduced the missing executable with the shipped 0.2.37 application.'
    } else {
        if ($State -eq 'Staged') {
            $running.Kill()
            $running.WaitForExit()
            Start-StagedHandoff
        } else {
            $screen = Wait-Until {
                $capture=Read-Window $running 'update-available'
                if($capture.Point) {$capture}
            } 'the primary action in the original update dialog'
            Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class Mouse { [DllImport("user32")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,System.UIntPtr extra); }'
            $null=[Mouse]::SetCursorPos([int]$screen.Point.X,[int]$screen.Point.Y)
            [Mouse]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
            [Mouse]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
        }
        if($legacyVersion -eq '0.2.36') {
            $classic=Wait-Until {
                $p=Find-FileProcess $old
                if($p -and $p.Id -ne $running.Id -and $p.MainWindowTitle -match '0\.2\.37') {$p}
            } 'classic wallpaper library starting from the original launch path' 240
            Test-CompatFile $old
            Wait-Until { (Read-Window $classic 'classic-gallery').Text -match 'Recent wallpapers' } 'live classic gallery'
            $after=@($inputs[1..3] | ForEach-Object {(Get-FileHash -LiteralPath $_).Hash})
            if(Compare-Object $before[1..3] $after -SyncWindow 0){throw 'The classic fallback changed user files'}
            Write-Output '0.2.36 updated to a working classic gallery at its existing path. Settings, favorites and the downloaded file survived.'
            return
        }
        $guide = Wait-Until {Find-FileProcess $expectedGuide} '0.2.37 downloading and opening the guide' 240
        Test-CompatFile $expectedGuide
        if (!(Find-Text $guide 'Open GitCode') -or !(Find-Text $guide 'Open GitHub')) {throw 'Missing download choices'}
        Save-Window $guide 'migration-guide'
        $null=$guide.Handle
        if (!$guide.CloseMainWindow() -or !$guide.WaitForExit(10000) -or $guide.ExitCode -ne 1) {throw 'The guide did not signal manual migration'}
        $null = Wait-Until { $p = Find-FileProcess $old; if ($p -and $p.Id -ne $running.Id) {$p} } 'the original executable relaunching'
        $after = @($inputs | ForEach-Object { (Get-FileHash -LiteralPath $_).Hash })
        if (Compare-Object $before $after -SyncWindow 0) {throw 'The executable or user data changed'}
        Write-Output "0.2.37 reopened with its original executable, settings, favorites and photo intact ($State)."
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
