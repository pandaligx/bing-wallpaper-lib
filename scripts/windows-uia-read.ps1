# A newly created HWND can outlive its first accessibility tree. Reacquire the
# root on a transient UIA failure. Never replay an Invoke/Toggle operation, and
# never turn an unreadable tree into an empty successful assertion.
function Read-WindowTree {
    param(
        [Parameter(Mandatory)][System.Diagnostics.Process]$App,
        [Parameter(Mandatory)][Windows.Automation.Condition]$Condition,
        [switch]$First,
        [switch]$Names
    )
    $scope = [Windows.Automation.TreeScope]::Descendants
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        $App.Refresh()
        if ($App.HasExited) { throw "Process exited during UI Automation read ($($App.ExitCode))" }
        try {
            if ($App.MainWindowHandle -ne 0) {
                $tree = [Windows.Automation.AutomationElement]::FromHandle($App.MainWindowHandle)
                if ($First) { return $tree.FindFirst($scope, $Condition) }
                $controls = $tree.FindAll($scope, $Condition)
                # Materialize before returning so a torn snapshot cannot emit partial results.
                if ($Names) { return @(foreach ($control in $controls) { $control.Current.Name }) }
                return $controls
            }
            if ($attempt -eq 5) { throw 'Application lost its main window' }
        } catch [System.Management.Automation.MethodInvocationException],
                [Windows.Automation.ElementNotAvailableException],
                [System.Runtime.InteropServices.COMException] {
            if ($attempt -eq 5 -or $App.HasExited) { throw }
            Write-Verbose "UI Automation read $attempt failed: $($_.Exception.GetBaseException().Message)"
        }
        Start-Sleep -Milliseconds 150
    }
}

# A visual WebView can expose just its container to Windows UI Automation.
# This action is enabled only after the actual document has painted. A reader
# can then operate the existing native widgets without restarting the app.
function Enter-WallpaperReaderMode {
    param([Parameter(Mandatory)][System.Diagnostics.Process]$App)
    $id = [Windows.Automation.AutomationElement]::AutomationIdProperty
    $match = [Windows.Automation.PropertyCondition]::new($id, 'glass-brand-drag')
    $brand = Read-WindowTree -App $App -Condition $match -First
    if (!$brand -or !$brand.Current.IsEnabled) {return $false}
    $action = $null
    if (!$brand.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$action)) {
        throw 'The screen reader action is unavailable'
    }
    $action.Invoke()
    return $true
}
