[CmdletBinding()]
param([Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string]$OutputDir,
      [ValidateSet('notches','precision')][string]$InputMode = 'notches',
      [ValidateRange(5,180)][int]$Seconds = 12, [ValidateRange(0.1,180)][double]$ReverseEverySeconds = 2, [ValidateRange(0,120)][int]$WarmupSeconds = 4,
      [ValidateRange(1,60)][int]$NotchesPerSecond = 24, [switch]$RepeatedReversals,
      [ValidateRange(30,1000)][int]$PrecisionEventsPerSecond = 150, [switch]$NoFrameMonitor, [switch]$PresentOnly, [string]$PresentMon, [switch]$TrackByName, [switch]$Maximized, [switch]$CaptureGallery,
      [switch]$TraceTimeline, [switch]$PairedPrecision, [switch]$Spotlight)
$ErrorActionPreference = 'Stop'
function Measure-DisplayedFrames([string]$Csv, [int]$Duration) {
    if (!(Test-Path -LiteralPath $Csv)) { throw "PresentMon did not write $Csv" }
    $trace = @(Import-Csv -LiteralPath $Csv)
    if (!$trace.Count) { throw "PresentMon wrote an empty trace to $Csv" }
    $clockColumn = 'TimeInSeconds'
    $toMs = 1000.0
    if ($trace[0].PSObject.Properties['TimeInMs']) {
        $clockColumn = 'TimeInMs'
        $toMs = 1.0
    } elseif (!$trace[0].PSObject.Properties[$clockColumn]) {
        throw 'PresentMon trace has no recognized timestamp'
    }
    $samples = @($trace | Where-Object {
        $_.Dropped -ne '1' -and $_.MsUntilDisplayed -and $_.MsUntilDisplayed -ne 'NA' -and $_.MsBetweenDisplayChange -ne 'NA'
    } | ForEach-Object {
        $shown = [double]$_.$clockColumn * $toMs + [double]$_.MsUntilDisplayed
        if ($shown -ge 1000 -and $shown -lt 1000*($Duration-1) -and [double]$_.MsBetweenDisplayChange -gt 0) {
            [pscustomobject]@{
                Second = [int][Math]::Floor($shown/1000)-1; Ms = [double]$_.MsBetweenDisplayChange
                GpuMs = if ($_.MsGPUActive -and $_.MsGPUActive -ne 'NA') { [double]$_.MsGPUActive }
                SubmitIntervalMs = if ($_.MsBetweenPresents -and $_.MsBetweenPresents -ne 'NA') { [double]$_.MsBetweenPresents }
            }
        }
    })
    if (!$samples.Count) { throw "No displayed frames in the requested PresentMon interval" }
    $times = @($samples.Ms | Sort-Object)
    $median = $times[[int][Math]::Ceiling($times.Count/2)-1]
    $seconds = [int[]]::new($Duration-2)
    $missed = 0
    $lateFrames = @($samples | Where-Object { $_.Ms -gt 1.5 * $median })
    foreach ($sample in $samples) {
        $seconds[$sample.Second]++
        # On a fixed-refresh display, 2x (or 3x) the median spans extra vblanks.
        $missed += [Math]::Max(0, [int][Math]::Round($sample.Ms/$median)-1)
    }
    $coversWindow = [double]$trace[0].$clockColumn * $toMs -le 1000 -and [double]$trace[-1].$clockColumn * $toMs -ge 1000*($Duration-1)
    [pscustomobject]@{
        traceCoversWindow = $coversWindow
        frames = $samples.Count; seconds = $Duration-2; averageFps = if ($coversWindow) { $samples.Count/($Duration-2) }
        perSecond = $seconds; medianMs = $median
        p95Ms = $times[[int][Math]::Ceiling($times.Count*0.95)-1]
        p99Ms = $times[[int][Math]::Ceiling($times.Count*0.99)-1]
        maxMs = $times[-1]; missedRefreshes = $missed; longIntervals = $lateFrames.Count
        longIntervalsWithGpuOverBudget = @($lateFrames | Where-Object { $_.GpuMs -gt $median }).Count
        longIntervalsWithLateSubmit = @($lateFrames | Where-Object { $_.SubmitIntervalMs -gt 1.5 * $median }).Count
    }
}

if ($PairedPrecision -and ($InputMode -ne 'precision' -or $RepeatedReversals)) {
    throw '-PairedPrecision requires precision input and cannot be combined with -RepeatedReversals'
}
if ($PresentOnly -and $TraceTimeline) { throw '-TraceTimeline requires the desktop pixel sampler' }
if ($PresentOnly -and !$PresentMon) { throw '-PresentOnly requires PresentMon' }
$binary = (Resolve-Path -LiteralPath $Exe).Path
$out = (New-Item -ItemType Directory -Force $OutputDir).FullName
if (!$PresentOnly) {
    $sampler = Join-Path $out 'visible-frames.exe'
    $source = Join-Path $PSScriptRoot 'windows-visible-frames.cpp'
    if (!(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
        $finder = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
        $vs = & $finder -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if (!$vs) { throw 'The pixel sampler needs the Visual C++ desktop tools.' }
        Import-Module (Join-Path $vs 'Common7/Tools/Microsoft.VisualStudio.DevShell.dll')
        Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64' | Out-Null
    }
    & cl.exe /nologo /EHsc /std:c++17 /O2 /MT "/Fo$out/visible-frames.obj" "/Fe$sampler" $source d3d11.lib dxgi.lib user32.lib
    if ($LASTEXITCODE) { throw 'Cannot build the pixel sampler' }
}
$settingsPath = Join-Path $env:LOCALAPPDATA 'BingWallpaperLib/settings.json'
$settings = if (Test-Path $settingsPath) { Get-Content -Raw $settingsPath | ConvertFrom-Json }
$startup = [Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run','BingWallpaperLib',$null)
if ($startup -or $settings.startup_enabled -or $settings.auto_wallpaper_enabled -or $settings.periodic_task_enabled) {
    throw 'Run the portable benchmark with a test user that has no active wallpaper schedules.'
}
Add-Type @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class WallpaperScrollInput {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x,y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left,top,right,bottom; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct MonitorInfo {
        public int size;
        public Rect monitor, work;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string device;
    }
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr h, ref MonitorInfo info);
    [DllImport("gdi32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateDC(string driver, string device, string output, IntPtr init);
    [DllImport("gdi32.dll")] static extern int GetDeviceCaps(IntPtr dc, int index);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    // A nominal monitor setting, independent of host paints and observed pixel changes.
    public static int NominalRate(IntPtr window) {
        var info = new MonitorInfo { size=Marshal.SizeOf(typeof(MonitorInfo)) };
        if (!GetMonitorInfo(MonitorFromWindow(window,2), ref info)) return 0;
        var dc=CreateDC("DISPLAY",info.device,null,IntPtr.Zero);
        if (dc == IntPtr.Zero) return 0;
        try { return GetDeviceCaps(dc,116); } finally { DeleteDC(dc); }
    }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref Point pt);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point pt);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateWaitableTimerEx(IntPtr security, string name, uint flags, uint access);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetWaitableTimer(IntPtr timer, ref long due, int period, IntPtr callback, IntPtr arg, bool resume);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    public static int[] ClientArea(IntPtr window) {
        if (GetForegroundWindow() != window) throw new Exception("The benchmark window lost focus");
        Point origin = new Point(); Rect bounds;
        if (!ClientToScreen(window, ref origin) || !GetClientRect(window, out bounds)) throw new Exception("Window missing");
        return new int[] {origin.x, origin.y, bounds.right, bounds.bottom};
    }
    static Point WheelPoint(IntPtr window) {
        Rect bounds;
        if (!GetClientRect(window,out bounds)) throw new Exception("Window missing");
        // Keep the pointer and any action tooltip away from the sampled image strip at 55%.
        Point at = new Point {x=bounds.right*82/100, y=bounds.bottom*53/100};
        if (!ClientToScreen(window,ref at)) throw new Exception("Window missing");
        return at;
    }
    public static int[] PlaceWheel(IntPtr window) {
        Point original, at = WheelPoint(window);
        if (!GetCursorPos(out original) || !SetCursorPos(at.x,at.y))
            throw new Exception("Cannot position the wheel inside the gallery");
        return new int[] {original.x,original.y};
    }
    public static bool Focus(IntPtr window) {
        IntPtr foreground = GetForegroundWindow();
        if (foreground == window) return true;
        uint process;
        uint owner = GetWindowThreadProcessId(foreground, out process);
        uint caller = GetCurrentThreadId();
        bool joined = owner != 0 && owner != caller && AttachThreadInput(caller, owner, true);
        try {
            BringWindowToTop(window);
            SetForegroundWindow(window);
            return GetForegroundWindow() == window;
        } finally {
            if (joined) AttachThreadInput(caller, owner, false);
        }
    }
    public static long[] Posted;
    public static int[] Deltas;
    public static void Run(IntPtr hwnd, bool precision, int rate, int seconds, double reverseEverySeconds, bool reverseStress=false, bool leadIn=false, bool trace=false, bool paired=false) {
        Point pt = WheelPoint(hwnd);
        var location = new IntPtr((pt.y << 16) | (pt.x & 65535));
        // A default Windows Sleep(1) can bunch 150 nominal events into just 64 bursts/s.
        IntPtr timer = CreateWaitableTimerEx(IntPtr.Zero, null, 2, 0x00100002);
        if (timer == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        try {
            Posted = trace ? new long[seconds*rate] : null;
            Deltas = trace ? new int[seconds*rate] : null;
            var clock = Stopwatch.StartNew();
            int eventsPerDirection = Math.Max(1, (int)Math.Round(reverseEverySeconds * rate));
            int[] strokes = {9,9,18,18,6,6,15,15};
            int leg = 0, sent = 0;
            for (int i=0;i<seconds*rate;i++) {
                int delta = (i / eventsPerDirection % 2 == 0 ? -1 : 1) * (precision ? 12 : 120);
                if (leadIn) delta = -480;
                else if (reverseStress) {
                    delta = leg % 2 == 0 ? 480 : -480;
                    if (++sent == strokes[leg]) { sent = 0; leg = (leg+1) % strokes.Length; }
                }
                if (trace) {
                    Posted[i] = Stopwatch.GetTimestamp();
                    Deltas[i] = delta;
                }
                if (!PostMessage(hwnd,0x020a,new IntPtr(delta << 16),location)) throw new Exception("Wheel delivery failed");
                // Reproduce a touchpad and a display slipping in phase. Same
                // count, directions and travel, two packets in one time slot.
                if (paired && (i & 1)==0 && i+1 < seconds*rate) continue;
                long remaining = (long)((i+1)*10000000.0/rate) - clock.Elapsed.Ticks;
                if (remaining > 0) {
                    long due = -remaining;
                    if (!SetWaitableTimer(timer, ref due, 0, IntPtr.Zero, IntPtr.Zero, false) ||
                        WaitForSingleObject(timer, 1000) != 0) throw new Exception("Wheel pacing timer failed");
                }
            }
        } finally { CloseHandle(timer); }
    }
}
'@
function Save-Gallery([string]$Name) {
    if (!$CaptureGallery) { return }
    Add-Type -AssemblyName System.Drawing
    $x,$y,$width,$height=[WallpaperScrollInput]::ClientArea($window.MainWindowHandle)
    $bitmap=[Drawing.Bitmap]::new($width,$height)
    try {
        $graphics=[Drawing.Graphics]::FromImage($bitmap)
        try { $graphics.CopyFromScreen($x,$y,0,0,$bitmap.Size) } finally { $graphics.Dispose() }
        $bitmap.Save((Join-Path $out "$Name.png"),[Drawing.Imaging.ImageFormat]::Png)
    } finally { $bitmap.Dispose() }
}
$log = Join-Path $out 'frames.log'
$launch = @{ FilePath = $binary; WindowStyle = 'Normal'; RedirectStandardError = $log; PassThru = $true }
if (!$NoFrameMonitor) { $launch.ArgumentList = '--fps' }
$window = Start-Process @launch
try {
    $limit = [DateTime]::UtcNow.AddSeconds(45)
    do {
        Start-Sleep -Milliseconds 250
        $window.Refresh()
        if ($window.HasExited) { throw 'Test window exited. Close existing wallpaper windows before measuring.' }
    } until (($window.MainWindowHandle -ne 0 -and ($NoFrameMonitor -or (Get-Content $log -ErrorAction SilentlyContinue | Select-String '^fps '))) -or [DateTime]::UtcNow -ge $limit)
    if ($window.MainWindowHandle -eq 0) { throw 'Native window was unavailable' }
    if ($Maximized) {
        [void][WallpaperScrollInput]::ShowWindow($window.MainWindowHandle, 3)
        if (![WallpaperScrollInput]::IsZoomed($window.MainWindowHandle)) { throw 'Benchmark window did not maximize' }
    }
    if ($Spotlight) {
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
        . (Join-Path $PSScriptRoot 'windows-uia-read.ps1')
        $tab = [Windows.Automation.PropertyCondition]::new(
            [Windows.Automation.AutomationElement]::AutomationIdProperty, 'collection-spotlight')
        $limit = [datetime]::UtcNow.AddSeconds(12)
        do {
            $control = Read-WindowTree -App $window -Condition $tab -First
            if ($control -and $control.Current.IsEnabled -and !$control.Current.IsOffscreen) { break }
            if ([datetime]::UtcNow -ge $limit) { throw 'Spotlight selector unavailable' }
            Start-Sleep -Milliseconds 140
        } while ($true)
        $control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        # Do not measure the default Bing gallery if the invocation failed.
        $limit = [datetime]::UtcNow.AddSeconds(12)
        do {
            Start-Sleep -Milliseconds 160
            $rows = Read-WindowTree -App $window -Condition ([Windows.Automation.Condition]::TrueCondition)
            if ($rows | Where-Object { $_.Current.AutomationId -like 'hero-apply-spotlight-*' }) { break }
            if ([datetime]::UtcNow -ge $limit) { throw 'No Spotlight gallery after switching' }
        } while ($true)
    }
    Start-Sleep -Seconds $WarmupSeconds
    $window.Refresh()
    if (![WallpaperScrollInput]::Focus($window.MainWindowHandle)) {
        $shell = New-Object -ComObject WScript.Shell
        [void]$shell.AppActivate($window.Id)
        Start-Sleep -Milliseconds 250
        if (![WallpaperScrollInput]::Focus($window.MainWindowHandle)) { throw 'Cannot foreground the benchmark window' }
    }
    $nominalHz=[WallpaperScrollInput]::NominalRate($window.MainWindowHandle)
    $savedPointer=[WallpaperScrollInput]::PlaceWheel($window.MainWindowHandle)
    if ($RepeatedReversals) {
        Save-Gallery 'before-lead-in'
        [WallpaperScrollInput]::Run($window.MainWindowHandle, $false, 15, 2, 4, $false, $true)
        Start-Sleep -Seconds 1
        Save-Gallery 'before-sampling'
    }
    if (!$PresentOnly) {
        $samplerInfo = [Diagnostics.ProcessStartInfo]::new($sampler, ("$($window.MainWindowHandle.ToInt64()) $Seconds"))
        if ($TraceTimeline) { $samplerInfo.Arguments += " --timeline" }
        $samplerInfo.UseShellExecute = $false
        $samplerInfo.CreateNoWindow = $true
        $samplerInfo.RedirectStandardOutput = $true
        $observer = [Diagnostics.Process]::Start($samplerInfo)
        if ($observer.StandardOutput.ReadLine() -ne 'ready') { throw 'Cannot observe the benchmark window' }
    }
    $initial = @(Get-Content $log).Count
    $inputRate = if ($RepeatedReversals) { 15 } elseif ($InputMode -eq 'precision') { $PrecisionEventsPerSecond } else { $NotchesPerSecond }
    if ($PresentMon) {
        $targetArgs = if ($TrackByName) { @("--process_name", [IO.Path]::GetFileName($binary)) } else { @("--process_id", $window.Id) }
        $targetArgs += @("--session_name", "WallpaperScroll-$($window.Id)")
        $capture = Start-Process -FilePath (Resolve-Path $PresentMon) -ArgumentList ($targetArgs + @("--v1_metrics", "--timed", ($Seconds + 1), "--terminate_after_timed", "--output_file", ('"'+(Join-Path $out "presents.csv")+'"'))) -WindowStyle Hidden -RedirectStandardError (Join-Path $out "presentmon.log") -RedirectStandardOutput (Join-Path $out "presentmon.stdout") -PassThru
    }
    [WallpaperScrollInput]::Run($window.MainWindowHandle, $InputMode -eq 'precision', $inputRate, $Seconds, $ReverseEverySeconds, [bool]$RepeatedReversals, $false, [bool]$TraceTimeline, [bool]$PairedPrecision)
    if (!$PresentOnly) {
        $raw = $observer.StandardOutput.ReadToEnd()
        if ($TraceTimeline) {
            $parts = $raw -split 'timeline ',2
            if ($parts.Count -ne 2) { throw 'Missing desktop frame timeline' }
            $raw = $parts[0]
            $clock,$data = $parts[1] -split '\r?\n',2
            $begin,$hz = [long[]]($clock -split ' ')
            if ($hz -ne [Diagnostics.Stopwatch]::Frequency) { throw 'Sampler and wheel clocks differ' }
            [IO.File]::WriteAllText((Join-Path $out 'observations.csv'), $data)
            $posted = [WallpaperScrollInput]::Posted
            $delta = [WallpaperScrollInput]::Deltas
            $events = [Text.StringBuilder]::new("qpc,delta`n")
            for ($i=0; $i -lt $posted.Length; $i++) {
                [void]$events.Append($posted[$i]).Append(',').AppendLine([string]$delta[$i])
            }
            [IO.File]::WriteAllText((Join-Path $out 'wheel.csv'), $events.ToString())
        }
        $samples = @($raw.Trim() -split '\s+')
        $visible = @($samples | Select-Object -First $Seconds | ForEach-Object { [int]$_ })
        $lost = @($samples | Select-Object -Skip $Seconds -First $Seconds | ForEach-Object { [int]$_ })
        $intervals = @($samples | Select-Object -Skip (2 * $Seconds) | ForEach-Object { [double]::Parse($_, [CultureInfo]::InvariantCulture) } | Sort-Object)
        $observer.WaitForExit()
    }
    if ($capture) { $capture.WaitForExit(20000) | Out-Null; if ($capture.ExitCode -ne 0) { throw "PresentMon capture failed" } }
    Save-Gallery 'after-sampling'
    if (!$PresentOnly -and ($observer.ExitCode -ne 0 -or $visible.Count -ne $Seconds)) { throw 'Incomplete visible-frame measurement' }
    $frames = @(Get-Content $log | Select-Object -Skip ($initial + 1) | Where-Object { $_ -match '^fps ' })
    if (!$NoFrameMonitor -and $frames.Count -lt [Math]::Min(8,$Seconds-2)) { throw "Too few native frame samples. See $log" }
    $rates = @($frames | ForEach-Object { if ($_ -match '^fps (\d+)/(\d+)') { [int]$Matches[1] } } | Sort-Object)
    $result = [pscustomobject]@{ exe = $binary; inputMode = $InputMode; frameMonitor = !$NoFrameMonitor; displayHz = $null; medianFps = $null; sampleFps = $rates; samples = $frames }
    if ($nominalHz -gt 1) {
        $result | Add-Member NoteProperty nominalRefreshHz $nominalHz
        $result.displayHz = $nominalHz
    }
    if (!$NoFrameMonitor) {
        $result.displayHz = [int]($frames[0].Split(' ')[1].Split('/')[1])
        $result.medianFps = $rates[[int][Math]::Floor($rates.Count/2)]
    }
    if ($intervals.Count) {
        foreach ($p in 50,95,99) { $result | Add-Member NoteProperty ("visibleFrameTimeP"+$p+"Ms") $intervals[[int][Math]::Ceiling($p*$intervals.Count/100)-1] }
        $result | Add-Member NoteProperty visibleFrameIntervals $intervals.Count
        $result | Add-Member NoteProperty longestVisibleIntervalMs $intervals[-1]
        # If the app is regularly missing every other refresh, P50 is already two
        # refreshes. Use the monitor's cadence when available so those gaps count.
        $period = if ($nominalHz -gt 1) { 1000.0 / $nominalHz } else { $result.visibleFrameTimeP50Ms }
        $result | Add-Member NoteProperty longVisibleIntervals @($intervals | Where-Object { $_ -gt 1.5 * $period }).Count
    }
    if (!$PresentOnly) {
        $result | Add-Member NoteProperty visibleFps $visible
        $result | Add-Member NoteProperty firstVisibleFps $visible[0]
        $result | Add-Member NoteProperty minimumIncludingStartAndEnd ([int](($visible | Measure-Object -Minimum).Minimum))
        $result | Add-Member NoteProperty observerSkippedFrames $lost
    }
    if ($TraceTimeline) {
        $result | Add-Member NoteProperty observerStartQpc $begin
        $result | Add-Member NoteProperty qpcFrequency $hz
        $result | Add-Member NoteProperty beforeInputMs (($posted[0] - $begin) * 1000.0 / $hz)
    }
    $result | Add-Member NoteProperty collection $(if ($Spotlight) { 'spotlight' } else { 'bing' })
    $result | Add-Member NoteProperty seconds $Seconds
    $result | Add-Member NoteProperty reverseEverySeconds $ReverseEverySeconds
    $result | Add-Member NoteProperty maximized ([bool]$Maximized)
    $result | Add-Member NoteProperty inputEventsPerSecond $inputRate
    $result | Add-Member NoteProperty pairedPrecision ([bool]$PairedPrecision)
    $result | Add-Member NoteProperty repeatedReversals ([bool]$RepeatedReversals)
    if (!$PresentOnly) {
        # The observer starts before the wheel generator. Store all raw seconds
        # above, and compare complete steady-state seconds for every executable.
        [int[]]$steady = $visible[1..($Seconds-2)]
        $minimum = ($steady | Measure-Object -Minimum).Minimum
        $lowestSecond = 1 + [array]::IndexOf($steady, [int]$minimum)
        $result | Add-Member NoteProperty minimumVisibleFps ([int]$minimum)
        $result | Add-Member NoteProperty minimumVisibleSecond $lowestSecond
        $result | Add-Member NoteProperty observerSkippedAtMinimum $lost[$lowestSecond]
        $result | Add-Member NoteProperty averageVisibleFps (($steady | Measure-Object -Average).Average)
        $middle = @($steady | Sort-Object)
        $low = [int][Math]::Floor(($middle.Count-1)/2)
        $high = [int][Math]::Floor($middle.Count/2)
        $result | Add-Member NoteProperty medianVisibleFps (($middle[$low]+$middle[$high])/2)
    }
    if ($PresentMon) {
        $result | Add-Member NoteProperty displayed (Measure-DisplayedFrames (Join-Path $out "presents.csv") $Seconds)
    }
    $result | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $out 'scroll.json') -Encoding utf8
    if($PresentOnly){ $result.displayed | Select-Object frames,averageFps,p99Ms,maxMs,missedRefreshes }
    else { $result | Select-Object displayHz,firstVisibleFps,medianVisibleFps,minimumVisibleFps,minimumIncludingStartAndEnd,averageVisibleFps,observerSkippedAtMinimum }
} finally {
    if ($savedPointer) { [void][WallpaperScrollInput]::SetCursorPos($savedPointer[0],$savedPointer[1]) }
    if ($observer) { if (!$observer.HasExited) { $observer.Kill(); $observer.WaitForExit() }; $observer.Dispose() }
    if (!$window.HasExited) { $window.Kill(); $window.WaitForExit() }
    $window.Dispose()
    if ($capture) { $capture.WaitForExit(); $capture.Dispose() }
}
