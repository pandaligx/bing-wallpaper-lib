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
