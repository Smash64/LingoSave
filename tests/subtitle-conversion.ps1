$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'subtitle-document.ps1')

function Assert-Subtitle {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "Subtitle acceptance failed: $Message" }
    Write-Output "PASS $Message"
}

$directory = Join-Path ([IO.Path]::GetTempPath()) ('lingosave-subtitles-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($directory)
try {
    $vtt = Join-Path $directory 'source.vtt'
    $srt = Join-Path $directory 'converted.srt'
    $roundtrip = Join-Path $directory 'converted.vtt'
    $docx = Join-Path $directory 'converted.docx'
    $source = @'
WEBVTT

NOTE metadata must not become dialogue
00:00.000 --> 00:00.999

STYLE
::cue { color: red }

REGION
id:bottom

first-cue
00:01.250 --> 00:03.750 align:start
<v Narrator><i>Bonjour</i> &amp; bienvenue.</v>

02:00:04.000 --> 02:00:06.375
<c.red.bold>Deuxième</c> phrase.
'@
    [IO.File]::WriteAllText($vtt, $source, [Text.UTF8Encoding]::new($true))
    $cues = @(Get-LingoTimedSubtitleCues -SourcePath $vtt)
    Assert-Subtitle ($cues.Count -eq 2) 'VTT metadata ignored, optional hours and cue identifiers supported'
    Convert-LingoTimedSubtitle -SourcePath $vtt -DestinationPath $srt -Format srt
    $srtText = [IO.File]::ReadAllText($srt)
    Assert-Subtitle ($srtText -match '00:00:01,250 --> 00:00:03,750' -and $srtText -match '02:00:04,000 --> 02:00:06,375') 'VTT to SRT keeps exact cue boundaries'
    Assert-Subtitle ($srtText -match '<i>Bonjour</i> &amp; bienvenue\.' -and $srtText -notmatch 'NOTE|STYLE|REGION|<v |<c\.|align:start') 'basic markup and text retained; VTT-specific settings removed'
    Convert-LingoTimedSubtitle -SourcePath $srt -DestinationPath $roundtrip -Format vtt
    $vttText = [IO.File]::ReadAllText($roundtrip)
    Assert-Subtitle ($vttText -match '^WEBVTT' -and $vttText -match '00:00:01\.250 --> 00:00:03\.750' -and $vttText -match '02:00:04\.000 --> 02:00:06\.375') 'SRT to VTT produces header and exact dot-separated times'
    $sentences = @(Get-LingoSubtitleSentences -SourcePath $vtt)
    $convertedSentences = @(Get-LingoSubtitleSentences -SourcePath $srt)
    Assert-Subtitle ($sentences.Count -eq 2 -and $sentences[0] -eq 'Bonjour & bienvenue.' -and $sentences[1] -eq 'Deuxième phrase.' -and ($sentences -join '|') -eq ($convertedSentences -join '|')) 'pure text export retains dialogue, accents, punctuation, and decodes entities'
    Convert-LingoSubtitleToWord -SourcePath $vtt -DestinationPath $docx
    Assert-LingoSubtitleWordDocument -Path $docx
    Assert-Subtitle ([IO.File]::Exists($docx)) 'short-timestamp VTT exports a valid Word document'
    $invalid = Join-Path $directory 'invalid.vtt'
    [IO.File]::WriteAllText($invalid, "WEBVTT`n`nNOTE only metadata`n")
    $failed = $false
    try { Convert-LingoTimedSubtitle -SourcePath $invalid -DestinationPath (Join-Path $directory 'invalid.srt') -Format srt } catch { $failed = $true }
    Assert-Subtitle $failed 'empty or metadata-only input is rejected'
} finally {
    Remove-Item -LiteralPath $directory -Recurse -Force
}
