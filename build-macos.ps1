param(
    [string]$OutputPath = (Join-Path $PSScriptRoot 'dist/LingoSave-macOS-arm64-preview.zip'),
    [switch]$ReuseNative020,
    [string]$DotNetPath = $(if ($env:LINGOSAVE_DOTNET) { $env:LINGOSAVE_DOTNET } else { 'dotnet' }),
    [string]$CodeSignPath = $env:LINGOSAVE_RCODESIGN
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$root = $PSScriptRoot
$output = [IO.Path]::GetFullPath($OutputPath)
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($output))
$temporary = $output + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
$stage = Join-Path ([IO.Path]::GetTempPath()) ('lingosave-native-' + [guid]::NewGuid().ToString('N'))
$stream = $null
try {
    $app = Join-Path $stage 'LingoSave.app'
    $macos = Join-Path $app 'Contents/MacOS'
    $resource = Join-Path $app 'Contents/Resources/app'
    [void][IO.Directory]::CreateDirectory($resource)
    if ($ReuseNative020) {
        # Resource-only update. Use only the known arm64 executable and re-sign the complete bundle.
        $base = Join-Path $root 'downloads/LingoSave-macOS-arm64-0.2.0.zip'
        if ((Get-FileHash $base).Hash -ne '533418FD5F73E4DB8AD4717DE9F3A19451A2D38DD47620C4083A2D83FD9F4946') {
            throw 'Unexpected native package checksum.'
        }
        [void][IO.Directory]::CreateDirectory($macos)
        $prior = [IO.Compression.ZipFile]::OpenRead($base)
        try {
            $client = $prior.GetEntry('LingoSave.app/Contents/MacOS/LingoSave')
            [IO.Compression.ZipFileExtensions]::ExtractToFile($client, (Join-Path $macos 'LingoSave'))
        } finally { $prior.Dispose() }
    } else {
        & $DotNetPath publish (Join-Path $root 'macos/LingoSave.Client') -c Release -r osx-arm64 --self-contained true -o $macos
        if ($LASTEXITCODE -ne 0) { throw 'Native client publish failed.' }
    }
    $files = @(
        'run.ps1','server.ps1','state-io.ps1','site-catalog.ps1','sites.json','credential-store.ps1',
        'playlist-folders.ps1','history-store.ps1','archive-store.ps1','subscription-store.ps1',
        'transfer-slots.ps1','resource-coordinator.ps1','resource-worker.ps1','resource-pipeline.ps1',
        'resource-planner.ps1','download-worker.ps1','preview-worker.ps1','inspection-worker.ps1',
        'media-cache.ps1','media-normalization.ps1','media-inspection.ps1','subtitle-document.ps1',
        'index.html','app.js','styles.css','batch.js','library.js',
        'assets/icons/lingosave-exe-256-preview.png'
    )
    foreach ($file in $files) {
        $target = Join-Path $resource $file
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
        [IO.File]::Copy((Join-Path $root $file), $target)
    }
    $plugins = 'tools/yt-dlp-plugins/lingosave/yt_dlp_plugins/extractor'
    [void][IO.Directory]::CreateDirectory((Join-Path $resource $plugins))
    foreach ($file in Get-ChildItem -LiteralPath (Join-Path $root $plugins) -Filter '*.py' -File) {
        [IO.File]::Copy($file.FullName, (Join-Path (Join-Path $resource $plugins) $file.Name))
    }
    [IO.File]::Copy((Join-Path $root 'macos/Info.plist'), (Join-Path $app 'Contents/Info.plist'))
    [IO.File]::Copy((Join-Path $root 'macos/安装说明.txt'), (Join-Path $stage '安装说明.txt'))
    $encoding = [Text.UTF8Encoding]::new($false)
    function ConvertTo-BigEndian([int]$Value) {
        $bytes = [BitConverter]::GetBytes($Value)
        if ([BitConverter]::IsLittleEndian) { [Array]::Reverse($bytes) }
        return $bytes
    }
    $icon = [IO.File]::ReadAllBytes((Join-Path $root 'assets/icons/lingosave-exe-256-preview.png'))
    $ascii = [Text.Encoding]::ASCII
    $icns = [byte[]]($ascii.GetBytes('icns') + (ConvertTo-BigEndian ($icon.Length + 16)) + $ascii.GetBytes('ic08') + (ConvertTo-BigEndian ($icon.Length + 8)) + $icon)
    [IO.File]::WriteAllBytes((Join-Path $app 'Contents/Resources/LingoSave.icns'), $icns)
    if ([Environment]::OSVersion.Platform -eq [PlatformID]::MacOSX -or $IsMacOS) {
        & /usr/bin/codesign --force --deep --sign - $app
        if ($LASTEXITCODE -ne 0) { throw 'Code signing failed.' }
        & /usr/bin/codesign --verify --deep --strict $app
        if ($LASTEXITCODE -ne 0) { throw 'Code signature verification failed.' }
    } elseif ($CodeSignPath) {
        & $CodeSignPath sign $app
        if ($LASTEXITCODE -ne 0) { throw 'Cross-platform code signing failed.' }
    } else { throw 'Cross-platform packaging requires LINGOSAVE_RCODESIGN (apple-codesign).' }
    $stream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew)
    $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in [IO.Directory]::EnumerateFiles($stage, '*', [IO.SearchOption]::AllDirectories)) {
            $name = [IO.Path]::GetRelativePath($stage, $file).Replace([char]92,[char]47)
            $entry = $zip.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
            $executable = $name.StartsWith('LingoSave.app/Contents/MacOS/') -or $name.EndsWith('.command')
            $entry.ExternalAttributes = if ($executable) { 33261 -shl 16 } else { 33188 -shl 16 }
            $target = $entry.Open()
            try { $bytes = [IO.File]::ReadAllBytes($file); $target.Write($bytes, 0, $bytes.Length) } finally { $target.Dispose() }
        }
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
    if ($stream) { $stream.Dispose() }
    if ([IO.Directory]::Exists($stage)) { [IO.Directory]::Delete($stage, $true) }
    if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
}
Write-Output $output
