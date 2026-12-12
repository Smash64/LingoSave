function Get-LingoMetadataPath {
    param([string]$StoreRoot, [string]$Url, [string]$CookieRevision='', [ValidateSet('single','flat','source')][string]$Mode='single')
    # Older cached entries may contain unavailable Radio France streams.
    $schema = if (([Uri]$Url).DnsSafeHost -match '(^|\.)radiofrance\.fr$') { '|rf-recovery-v5' } else { '' }
    $sha=[Security.Cryptography.SHA256]::Create()
    try { $key=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Url+'|'+$CookieRevision+'|'+$Mode+$schema)))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
    return Join-Path (Join-Path $StoreRoot 'metadata-cache') ($key+'.json')
}
function Get-LingoMetadataFreshUntil {
    param($Envelope,[string]$Url,[string]$CookieRevision='', [switch]$RequireComplete)
    if (-not $Envelope -or [int]$Envelope.version -ne 1 -or [string]$Envelope.url -cne $Url -or [string]$Envelope.cookieRevision -cne $CookieRevision -or -not $Envelope.info) { return $null }
    $timestamp=[DateTime]::MinValue
    if (-not [DateTime]::TryParse([string]$Envelope.fetchedAt,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind,[ref]$timestamp)) { return $null }
    $now = [DateTime]::UtcNow
    $timestamp = $timestamp.ToUniversalTime()
    $age = ($now - $timestamp).TotalSeconds
    if ($age -lt -30 -or $age -gt 300) { return $null }
    if ($RequireComplete -and (-not $Envelope.complete -or -not $Envelope.info.id -or $Envelope.info._type -in @('url','url_transparent','playlist','multi_video') -or $null -ne $Envelope.info.entries -or -not ($Envelope.info.formats -or ($Envelope.info.format_id -and $Envelope.info.url) -or $Envelope.info.subtitles -or $Envelope.info.automatic_captions))) { return $null }
    $urls=[Collections.Generic.List[string]]::new()
    if($Envelope.info.url){[void]$urls.Add([string]$Envelope.info.url)}
    foreach($format in @($Envelope.info.formats)) { if($format.url){[void]$urls.Add([string]$format.url)}; foreach($fragment in @($format.fragments)){if($fragment.url){[void]$urls.Add([string]$fragment.url)}} }
    foreach($source in @($Envelope.info.subtitles,$Envelope.info.automatic_captions)) {
        if (-not $source) {continue}
        $keys=if($source -is [Collections.IDictionary]){@($source.Keys)}else{@($source.PSObject.Properties | ForEach-Object Name)}
        foreach($key in $keys){$variants=if($source -is [Collections.IDictionary]){$source[$key]}else{$source.$key};foreach($variant in @($variants)){if($variant.url){[void]$urls.Add([string]$variant.url)}}}
    }
    $freshUntil = $timestamp.AddSeconds(300)
    foreach ($address in $urls) {
        if ($address -match '(?i)(?:[?&])(?:expire|expires|deadline|exp)=(\d{10})(?:&|$)') {
            $expiresAt = [DateTimeOffset]::FromUnixTimeSeconds([long]$Matches[1]).UtcDateTime.AddSeconds(-30)
            if ($expiresAt -lt $freshUntil) { $freshUntil = $expiresAt }
        }
    }
    if ($freshUntil -gt $now) { return $freshUntil }
    return $null
}

function Test-LingoMetadataFresh {
    param($Envelope, [string]$Url, [string]$CookieRevision='', [switch]$RequireComplete)
    return $null -ne (Get-LingoMetadataFreshUntil @PSBoundParameters)
}

function Read-LingoMetadataCache {
    param([string]$Path,[string]$Url,[string]$CookieRevision='', [switch]$RequireComplete, [ref]$FreshUntil)
    $saved = Read-LingoJson -Path $Path
    $validUntil = Get-LingoMetadataFreshUntil -Envelope $saved -Url $Url -CookieRevision $CookieRevision -RequireComplete:$RequireComplete
    if ($FreshUntil) { $FreshUntil.Value = $validUntil }
    if ($validUntil) { return $saved.info }
    return $null
}
function Save-LingoMetadataCache {
    param([string]$Path,[string]$Url,[string]$CookieRevision='', $Info, [switch]$Complete,[string]$FetchedAt=([DateTime]::UtcNow.ToString('o')))
    $envelope=@{version=1;url=$Url;cookieRevision=$CookieRevision;fetchedAt=$FetchedAt;complete=[bool]$Complete;info=$Info}
    [void](Write-LingoJson -Path $Path -Value $envelope -Depth 60)
    return $envelope
}

function Remove-LingoStaleMetadata {
    param([string]$StoreRoot)
    $root = [IO.DirectoryInfo]::new((Join-Path $StoreRoot 'metadata-cache'))
    if (-not $root.Exists -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
    # Cache freshness is five minutes. Keep a day of grace and bound work per sweep.
    $cutoff = [DateTime]::UtcNow.AddDays(-1)
    $remaining = 128
    try {
        foreach ($file in $root.EnumerateFiles('*.json')) {
            if ($file.Name -cnotmatch '\A[0-9a-f]{64}\.json\z' -or $file.LastWriteTimeUtc -ge $cutoff -or
                ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
            try {
                $file.Refresh()
                if ($file.Exists -and $file.LastWriteTimeUtc -lt $cutoff) { $file.Delete() }
            } catch { continue }
            if ((--$remaining) -eq 0) { break }
        }
    } catch { return }
}
