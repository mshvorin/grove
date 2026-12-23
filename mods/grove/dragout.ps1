# Grove Deliverables: a small native drag handle. Herdr can only drag files onto its own terminals,
# so this window is the real Windows drag source: drag it into FileZilla, Explorer or any app.
# Closes after a drop, on Esc, or with its close button. Reads the paths only; never changes the files.
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Paths)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$Paths = @($Paths | Where-Object { $_ -and (Test-Path -LiteralPath $_) })
if (-not $Paths.Count) { exit 1 }

$form = New-Object Windows.Forms.Form
$form.Text = 'Drag out'
$form.FormBorderStyle = 'FixedToolWindow'
$form.TopMost = $true
$form.KeyPreview = $true
$form.StartPosition = 'Manual'
$at = [Windows.Forms.Cursor]::Position
$form.Location = New-Object Drawing.Point(($at.X - 170), ($at.Y - 60))
$form.ClientSize = New-Object Drawing.Size(340, 96)
$form.BackColor = [Drawing.Color]::FromArgb(27, 38, 31)

$label = New-Object Windows.Forms.Label
$label.Dock = 'Fill'
$label.TextAlign = 'MiddleCenter'
$label.ForeColor = [Drawing.Color]::White
$label.Font = New-Object Drawing.Font('Segoe UI', 10)
$label.Cursor = [Windows.Forms.Cursors]::SizeAll
$names = ($Paths | ForEach-Object { Split-Path -Leaf $_ }) -join ', '
$label.Text = "$names`n`nPress here and drag into FileZilla or a folder"

$label.Add_MouseDown({
    $list = New-Object Collections.Specialized.StringCollection
    foreach ($p in $Paths) { [void]$list.Add($p) }
    $data = New-Object Windows.Forms.DataObject
    $data.SetFileDropList($list)
    $result = $label.DoDragDrop($data, [Windows.Forms.DragDropEffects]::Copy)
    if ($result -ne [Windows.Forms.DragDropEffects]::None) { $form.Close() }
})
$form.Add_KeyDown({ if ($_.KeyCode -eq 'Escape') { $form.Close() } })
$form.Controls.Add($label)
[void]$form.ShowDialog()
