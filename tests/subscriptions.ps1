$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'state-io.ps1')
. (Join-Path $root 'site-catalog.ps1')
. (Join-Path $root 'subscription-store.ps1')

function Assert-Subscription([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
    Write-Host "PASS: $Message"
}

$script:DataRoot = Join-Path ([IO.Path]::GetTempPath()) ('lingosave-subscription-test-' + [guid]::NewGuid().ToString('N'))
$script:DefaultDownloadPath = $script:DataRoot
$script:DefaultDownloadParts = @{video=$true; audio=$false; subtitles=$true}
$script:Ready = $true
$script:PreviewQueue = [Collections.Generic.Queue[string]]::new()
$script:Submitted = @{}
$script:FailSubmit = $false

function Stop-RecordedProcess { param($Path) }
function Submit-LingoDownloadJob {
    param([pscustomobject]$Body, [switch]$ValidateOnly, [switch]$Background, [string]$JobId)
    if ($Body.audioLanguages -isnot [array] -or $Body.subtitleLanguages -isnot [array] -or $Body.audioOutputFormats -isnot [array]) { throw 'Single-element options must remain arrays.' }
    if ($ValidateOnly) { return @{
        path=$Body.path; parts=$Body.parts; quality='1080p'; container='mkv'
        audioOutputFormats=@('original'); audioLanguages=@('fr'); subtitleLanguages=@('fr'); subtitleFormats=@('srt','txt')
    } }
    if (-not $script:Submitted.ContainsKey($JobId)) {
        $script:Submitted[$JobId] = @{ id=$JobId; status='queued'; body=$Body; background=[bool]$Background }
    }
    if ($script:FailSubmit) { throw 'test interrupted publication' }
    return $script:Submitted[$JobId]
}

function Apply-Listing($Record, [object[]]$Entries, [int]$Count=-1) {
    $listing = @{ kind='playlist'; count=$(if($Count -lt 0){$Entries.Count}else{$Count}); entries=$Entries; title='Test series' }
    Update-LingoSubscriptionEpisodes -Record $Record -Status @{ status='completed'; result=@{ items=@($listing) } }
}

try {
    Initialize-LingoSubscriptions
    $source='https://www.radiofrance.fr/franceculture/podcasts/selection-test'
    Add-LingoSubscription -Body ([pscustomobject]@{url=$source;options=[pscustomobject]@{audioLanguages=@('fr');subtitleLanguages=@('fr');audioOutputFormats=@('original')}})
    Assert-Subscription ($script:LingoSubscriptions.Count -eq 1 -and $script:LingoSubscriptions[0].status -eq 'queued') 'new subscription awaits baseline check'
    $old = @{id='eps-1'; title='First'; url=$source + '?lingosave_episode=eps-1'}
    $new = @{id='eps-2'; title='Second'; url=$source + '?p=2&lingosave_episode=eps-2'}
    $record = Copy-LingoSubscription $script:LingoSubscriptions[0]
    Apply-Listing $record @($old)
    Assert-Subscription ($record.initialized -and $record.pending.Count -eq 0 -and $record.seen.Count -eq 1) 'first check records episodes without enqueueing the backlog'
    $rejected=$false
    try{Apply-Listing $record @($old,$new) 3}catch{$rejected=$true}
    Assert-Subscription ($rejected -and $record.seen.Count -eq 1 -and $record.pending.Count -eq 0) 'incomplete listings leave the baseline and pending episodes intact'
    Apply-Listing $record @($new,$old,$new)
    Assert-Subscription ($record.pending.Count -eq 1 -and $record.pending[0].id -ceq 'radiofrance:eps-2') 'stable identities deduplicate new episodes'
    $new.url = $source + '?p=3&lingosave_episode=eps-2'
    Apply-Listing $record @($old,$new)
    $record.nextCheckAt=[DateTime]::UtcNow.AddHours(1).ToString('o')
    Save-LingoSubscription $record
    Assert-Subscription ($record.pending.Count -eq 1 -and $record.pending[0].url -ceq $new.url) 'pending episode follows its ID across page changes'
    $script:LingoSubscriptions = @()
    Initialize-LingoSubscriptions
    Assert-Subscription ((Get-LingoSubscriptionView).subscriptions[0].newCount -eq 1) 'pending episode persists after restart'
    $script:FailSubmit = $true
    $rejected=$false
    try{[void](Submit-LingoSubscriptionEpisodes -StoredRecord $script:LingoSubscriptions[0])}catch{$rejected=$true}
    Assert-Subscription ($rejected -and $script:LingoSubscriptions[0].submission -and $script:LingoSubscriptions[0].pending.Count -eq 1) 'interrupted enqueue preserves a durable job reservation'
    $script:LingoSubscriptions = @()
    Initialize-LingoSubscriptions
    $script:FailSubmit = $false
    $result = Submit-LingoSubscriptionEpisodes -StoredRecord $script:LingoSubscriptions[0]
    Assert-Subscription ($result.queuedCount -eq 1 -and $script:Submitted.Count -eq 1 -and $script:LingoSubscriptions[0].pending.Count -eq 0) 'enqueue resumes the same job reservation without a duplicate'
    Assert-Subscription ($result.job.body.subtitleFormats.Count -eq 2 -and $result.job.background) 'saved output settings flow into the download job'
    $third=@{id='eps-3'; title='Third'; url=$source + '?lingosave_episode=eps-3'}
    $record=Copy-LingoSubscription $script:LingoSubscriptions[0]
    Apply-Listing $record @($third,$old)
    Save-LingoSubscription $record
    Sync-LingoSubscriptions
    Assert-Subscription ($script:Submitted.Count -eq 1 -and $script:LingoSubscriptions[0].pending.Count -eq 1) 'automatic downloading is opt-in'
    $record=Copy-LingoSubscription $script:LingoSubscriptions[0]
    $record.autoDownload=$true
    Save-LingoSubscription $record
    $script:LingoSubscriptionTick=[DateTime]::MinValue
    Sync-LingoSubscriptions
    Assert-Subscription ($script:Submitted.Count -eq 2 -and $script:LingoSubscriptions[0].pending.Count -eq 0) 'automatic downloading submits the new episode once'
} finally {
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    $path = [IO.Path]::GetFullPath($script:DataRoot)
    if ($path.StartsWith($temp,[StringComparison]::OrdinalIgnoreCase) -and [IO.Path]::GetFileName($path).StartsWith('lingosave-subscription-test-') -and [IO.Directory]::Exists($path)) {
        Remove-Item -LiteralPath $path -Recurse -Force
    }
}
