param([string]$Python = 'python3', [string]$YtDlp = 'yt-dlp')

# Real localhost thumbnail download and FFmpeg embedding, without user downloads.
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('lingosave-cover-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($testRoot)
$server = $null
$savedPath = $env:PATH
try {
    . (Join-Path $projectRoot 'state-io.ps1')
    . (Join-Path $projectRoot 'transfer-slots.ps1')
    . (Join-Path $projectRoot 'resource-pipeline.ps1')
    # Load the production subprocess runner and validator without starting a job.
    $tokens = $null; $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $projectRoot 'resource-worker.ps1'), [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw ($errors | Out-String) }
    # Exercise the worker's PATH initialization as well as the embedding call.
    $extraPaths = @((Split-Path -Parent (Get-Command ffmpeg -ErrorAction Stop).Source))
    $pathAssignment = $ast.Find({ param($n)
        $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$env:PATH'
    }, $false)
    . ([scriptblock]::Create($pathAssignment.Extent.Text))
    if (-not (Get-Command $Python -ErrorAction SilentlyContinue)) { throw 'Worker PATH lost the Python interpreter.' }
    $names = @('Quote-WindowsArgument', 'Invoke-LingoYtDlpAttempt', 'Test-AssetOutput')
    foreach ($node in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
        if ($node.Name -in $names) { . ([scriptblock]::Create($node.Extent.Text)) }
    }
    # Only UI progress callbacks are suppressed. Processing and validation are real.
    function Save-ResourceStatus { param([switch]$Force) }
    function Reset-TransferStatus { }
    function Set-TransferPhase { param($Phase) }
    function Stop-TransferRates { }
    function Get-BaseArguments { param($CookieFile); return @('--ignore-config', '--no-colors') }
    $ffmpeg = (Get-Command ffmpeg -ErrorAction Stop).Source
    $script:ffprobePath = (Get-Command ffprobe -ErrorAction Stop).Source
    $config = @{ path=$testRoot; ffmpegDirectory=(Split-Path -Parent $ffmpeg); ytDlpPath=(Get-Command $YtDlp -ErrorAction Stop).Source; singleEntry=@{} }
    $script:status = @{status='running'}
    $script:controlPath = Join-Path $testRoot 'control.json'
    $script:mediaPidPath = Join-Path $testRoot 'media.pid.json'
    $script:storeRoot = Join-Path $testRoot 'store'
    $script:nativeJobAvailable = $false
    & $ffmpeg -v error -f lavfi -i 'color=c=red:s=960x540' -frames:v 1 -threads 1 -y (Join-Path $testRoot 'series.jpg')
    if ($LASTEXITCODE) { throw 'Could not create cover fixture.' }
    $reserve = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $reserve.Start(); $port = $reserve.LocalEndpoint.Port; $reserve.Stop()
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = (Get-Command $Python -ErrorAction Stop).Source
    foreach ($arg in @('-m','http.server',"$port",'--bind','127.0.0.1','--directory',$testRoot)) { $start.ArgumentList.Add($arg) }
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true; $start.RedirectStandardError = $true
    $server = [Diagnostics.Process]::Start($start)
    $coverUrl = "http://127.0.0.1:$port/series.jpg"
    $ready = $false
    for ($i=0; $i -lt 50; $i++) {
        try { $null = Invoke-WebRequest $coverUrl -TimeoutSec 1; $ready=$true; break } catch { Start-Sleep -Milliseconds 100 }
    }
    if (-not $ready) { throw 'Fixture server did not start.' }
    foreach ($ext in @('mp3','m4a')) {
        $directory = Join-Path $testRoot $ext
        [void][IO.Directory]::CreateDirectory($directory)
        $audio = Join-Path $directory "source.$ext"
        $codec = if ($ext -eq 'mp3') { 'libmp3lame' } else { 'aac' }
        & $ffmpeg -v error -f lavfi -i 'sine=frequency=440:duration=1' -c:a $codec -y $audio
        if ($LASTEXITCODE) { throw 'Could not create audio fixture.' }
        $info = @{id='episode';title='Episode';extractor='generic';webpage_url=$coverUrl;url=$coverUrl;ext=$ext;thumbnails=@(@{url=$coverUrl})}
        $infoPath = Join-Path $directory 'source.download.json'
        [void](Write-LingoJson -Path $infoPath -Value $info -Depth 10)
        $script:resolvedInfo = $info
        $output = Add-LingoRadioCover -InfoPath $infoPath -ItemDirectory $directory -AudioPath $audio -Extension $ext
        if ($output -eq $audio -or -not (Test-Path $output)) { throw "$ext cover embedding failed." }
        $probe = (& $script:ffprobePath -v error -show_streams -of json $output | Out-String | ConvertFrom-Json)
        $pictures = @($probe.streams | Where-Object { $_.codec_type -eq 'video' -and $_.disposition.attached_pic -eq 1 })
        if ($pictures.Count -ne 1 -or $pictures[0].width -ne 960 -or $pictures[0].height -ne 540) { throw "$ext lost the original cover dimensions." }
        $before = Join-Path $directory 'before.pcm'; $after = Join-Path $directory 'after.pcm'
        # The input was consumed on success. Recreate the deterministic fixture.
        & $ffmpeg -v error -f lavfi -i 'sine=frequency=440:duration=1' -c:a $codec -y $audio
        & $ffmpeg -v error -i $audio -map '0:a:0' -f s16le -y $before
        & $ffmpeg -v error -i $output -map '0:a:0' -f s16le -y $after
        if ((Get-FileHash $before).Hash -ne (Get-FileHash $after).Hash) { throw "$ext audio changed while adding the cover." }
        Write-Host "PASS $ext downloaded cover, attached_pic, 960x540 original aspect, unchanged audio"
        # No metadata or an unreachable cover must preserve usable audio.
        $script:resolvedInfo = @{}
        if ((Add-LingoRadioCover $infoPath $directory $audio $ext) -ne $audio) { throw 'Missing cover discarded audio.' }
        Remove-Item (Join-Path $directory 'radio-cover.*')
        $script:resolvedInfo = $info
        $info.thumbnails[0].url = "http://127.0.0.1:$port/missing.jpg"
        [void](Write-LingoJson -Path $infoPath -Value $info -Depth 10)
        if ((Add-LingoRadioCover $infoPath $directory $audio $ext) -ne $audio -or -not (Test-Path $audio)) { throw 'Failed cover discarded audio.' }
        Write-Host "PASS $ext missing or failed cover preserves audio"
    }
} finally {
    $env:PATH = $savedPath
    if ($server) { if (-not $server.HasExited) { $server.Kill() }; $server.Dispose() }
    Remove-Item -LiteralPath $testRoot -Recurse -Force
}
