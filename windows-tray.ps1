$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$url = $env:HW_TOOL_TRAY_URL
$parentProcess = [System.Diagnostics.Process]::GetProcessById([int]$env:HW_TOOL_TRAY_PARENT)
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('打开硬件检测')
$exit = $menu.Items.Add('退出')
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Text = '硬件检测'
$tray.Icon = [System.Drawing.SystemIcons]::Application
$tray.ContextMenuStrip = $menu

$open.Add_Click({ Start-Process -FilePath $url })
$tray.Add_DoubleClick({ Start-Process -FilePath $url })
$exit.Add_Click({ [System.Windows.Forms.Application]::ExitThread() })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$timer.Add_Tick({
    if ($parentProcess.HasExited) {
        [System.Windows.Forms.Application]::ExitThread()
    }
})

try {
    $tray.Visible = $true
    $timer.Start()
    [Console]::Out.WriteLine('ready')
    [System.Windows.Forms.Application]::Run()
} finally {
    $timer.Dispose()
    $tray.Visible = $false
    $tray.Dispose()
    $menu.Dispose()
    $parentProcess.Dispose()
}
