param([string]$OutputPath = (Join-Path $PSScriptRoot 'dist/LingoSave-macOS-arm64-preview.zip'))

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$root = $PSScriptRoot
$output = [IO.Path]::GetFullPath($OutputPath)
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($output))
$temporary = $output + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
$stream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew)
try {
    $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
    try {
        function Add-PackageBytes([string]$Name, [byte[]]$Bytes, [bool]$Executable = $false) {
            $entry = $zip.CreateEntry($Name, [IO.Compression.CompressionLevel]::Optimal)
            $entry.ExternalAttributes = if ($Executable) { 33261 -shl 16 } else { 33188 -shl 16 }
            $target = $entry.Open()
            try { $target.Write($Bytes, 0, $Bytes.Length) } finally { $target.Dispose() }
        }

        $app = 'LingoSave.app/Contents'
        $resource = "$app/Resources/app"
        $files = @(
            'run.ps1','server.ps1','state-io.ps1','site-catalog.ps1','sites.json','credential-store.ps1',
            'playlist-folders.ps1','history-store.ps1','archive-store.ps1','subscription-store.ps1',
            'transfer-slots.ps1','resource-coordinator.ps1','resource-worker.ps1','resource-pipeline.ps1',
            'resource-planner.ps1','download-worker.ps1','preview-worker.ps1','inspection-worker.ps1',
            'media-cache.ps1','media-normalization.ps1','media-inspection.ps1','subtitle-document.ps1',
            'index.html','app.js','styles.css','batch.js','library.js',
            'assets/icons/lingosave-app.png','assets/icons/lingosave-app-v2.ico'
        )
        foreach ($file in $files) { Add-PackageBytes "$resource/$file" ([IO.File]::ReadAllBytes((Join-Path $root $file))) }
        $plugins = 'tools/yt-dlp-plugins/lingosave/yt_dlp_plugins/extractor'
        foreach ($file in (Get-ChildItem -LiteralPath (Join-Path $root $plugins) -Filter '*.py' -File)) {
            Add-PackageBytes "$resource/$plugins/$($file.Name)" ([IO.File]::ReadAllBytes($file.FullName))
        }
        Add-PackageBytes "$app/Info.plist" ([IO.File]::ReadAllBytes((Join-Path $root 'macos/Info.plist')))
        $encoding = [Text.UTF8Encoding]::new($false)
        $launcher = [IO.File]::ReadAllText((Join-Path $root 'macos/launch.sh')).Replace([string][char]13,'')
        $stop = [IO.File]::ReadAllText((Join-Path $root 'macos/stop.sh')).Replace([string][char]13,'')
        Add-PackageBytes "$app/MacOS/LingoSave" ($encoding.GetBytes($launcher)) $true
        Add-PackageBytes '退出 LingoSave.command' ($encoding.GetBytes($stop)) $true
        Add-PackageBytes '安装说明.txt' ([IO.File]::ReadAllBytes((Join-Path $root 'macos/安装说明.txt')))

        function ConvertTo-BigEndian([int]$Value) {
            $bytes = [BitConverter]::GetBytes($Value)
            if ([BitConverter]::IsLittleEndian) { [Array]::Reverse($bytes) }
            return $bytes
        }
        $icon = [IO.File]::ReadAllBytes((Join-Path $root 'assets/icons/lingosave-exe-256-preview.png'))
        $ascii = [Text.Encoding]::ASCII
        $icns = [byte[]]($ascii.GetBytes('icns') + (ConvertTo-BigEndian ($icon.Length + 16)) + $ascii.GetBytes('ic08') + (ConvertTo-BigEndian ($icon.Length + 8)) + $icon)
        Add-PackageBytes "$app/Resources/LingoSave.icns" $icns
    } finally { $zip.Dispose() }
    # ZipArchive uses the build host as the ZIP creator. Mark the entries as
    # Unix so macOS archive utilities apply the POSIX modes on extraction.
    $archive = [IO.File]::ReadAllBytes($temporary)
    $end = $archive.Length - 22
    if ([BitConverter]::ToUInt32($archive, $end) -ne 0x06054B50) { throw 'Unexpected ZIP directory footer.' }
    $remaining = [BitConverter]::ToUInt16($archive, $end + 10)
    $header = [int][BitConverter]::ToUInt32($archive, $end + 16)
    while ($remaining -gt 0) {
        if ([BitConverter]::ToUInt32($archive, $header) -ne 0x02014B50) { throw 'Unexpected ZIP directory entry.' }
        $archive[$header + 5] = 3
        $header += 46 + [BitConverter]::ToUInt16($archive, $header + 28) + [BitConverter]::ToUInt16($archive, $header + 30) + [BitConverter]::ToUInt16($archive, $header + 32)
        $remaining--
    }
    [IO.File]::WriteAllBytes($temporary, $archive)
    [IO.File]::Move($temporary, $output, $true)
} finally {
    $stream.Dispose()
    if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
}
Write-Output $output
