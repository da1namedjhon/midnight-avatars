# Windows' own window for choosing a folder. Prints the one that was chosen, as UTF-8, and nothing when it was closed without one.
# It begins in the folder of MIDNIGHT_FOLDER, when that is there. ASCII only, because Windows PowerShell takes a file without a mark for ANSI.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
# The browser is in front, and Windows lets no other program take that place by itself. A window that belongs to one that is always on top is seen all the same.
$owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'; Opacity = 0; StartPosition = 'CenterScreen'; Width = 1; Height = 1 }
$dialog = New-Object Windows.Forms.FolderBrowserDialog -Property @{ Description = 'Midnight Avatars: which folder may Claude Code work in?'; ShowNewFolderButton = $true }
if ($env:MIDNIGHT_FOLDER -and [IO.Directory]::Exists($env:MIDNIGHT_FOLDER)) { $dialog.SelectedPath = $env:MIDNIGHT_FOLDER }
$owner.Show()
$owner.Activate()
if ($dialog.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($dialog.SelectedPath) }
$owner.Close()
