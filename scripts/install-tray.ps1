param([switch]$Update)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$release = Join-Path $root 'dist/tray'
$source = Join-Path $release 'OpenToken.exe'
if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
    throw 'Build OpenToken first with npm run build:tray.'
}

$destination = Join-Path $env:LOCALAPPDATA 'Programs/OpenToken'
$executable = Join-Path $destination 'OpenToken.exe'
$running = Get-Process -Name 'OpenToken' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $executable }
if ($running -and -not $Update) {
    throw 'Exit the installed OpenToken from the Sources tab before updating it.'
}
foreach ($instance in $running) {
    if (-not ($instance.CloseMainWindow() -and $instance.WaitForExit(4000)) -and -not $instance.HasExited) {
        Stop-Process -InputObject $instance
        $instance.WaitForExit(4000)
    }
}

New-Item -ItemType Directory -Path $destination -Force | Out-Null
Get-ChildItem -LiteralPath $release | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $destination -Recurse -Force
}
$programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $programs 'OpenToken.lnk'))
$shortcut.TargetPath = $executable
$shortcut.WorkingDirectory = $destination
$shortcut.IconLocation = "$executable,0"
$shortcut.Arguments = ''
$shortcut.Save()

$startupKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$startupRegistration = Get-Item -LiteralPath $startupKey -ErrorAction SilentlyContinue
$startupValue = if ($startupRegistration) { $startupRegistration.GetValue('OpenToken') }
$quotedExecutable = '"' + $executable + '"'
if ($startupValue -eq $quotedExecutable -or $startupValue -eq $executable) {
    Set-ItemProperty -LiteralPath $startupKey -Name 'OpenToken' -Value "$quotedExecutable --background"
}

$product = Start-Process -FilePath $executable -WorkingDirectory $destination -PassThru
Write-Output "OpenToken installed at $executable (PID $($product.Id))."
