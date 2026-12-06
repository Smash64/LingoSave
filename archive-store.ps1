# Download archives retain confirmed outputs and the original download settings.
$script:LingoArchiveViewCache = @{}
function Get-LingoArchiveSnapshotPath {
    param([string]$ArchiveRoot, [string]$Id)
    if ($Id -cnotmatch '\A[0-9a-f]{32}\z') { throw '下载归档标识无效。' }
    return Join-Path $ArchiveRoot "$Id.json"
}

function Test-LingoArchiveAssetPresent {
    param($Asset)
    if ($Asset.status -ne 'completed' -or -not $Asset.path) { return $false }
    try {
        $file = [IO.FileInfo]::new([string]$Asset.path)
        return $file.Exists -and $file.Length -gt 0
    } catch {
        return $false
    }
}

function Get-LingoArchiveItemAssets {
    param($Item)
    $assets = @($Item.assets | Where-Object { $_ -and ($_.status -eq 'failed' -or ($_.status -eq 'completed' -and $_.path)) })
    if (-not $assets.Count -and $Item.status -eq 'completed' -and $Item.path) {
        $extension = [IO.Path]::GetExtension([string]$Item.path).TrimStart('.')
        $type = if ($extension -in @('mp3','m4a','aac','opus','ogg','flac','wav','mka')) { 'audio' } else { 'video' }
        $assets = @(@{ type = $type; path = $Item.path; status = 'completed' })
    }
    return $assets
}

function Save-LingoDownloadArchive {
    param([string]$ArchiveRoot, $Job, $Config, $Plan)
    if (-not $Job -or -not $Config -or $Job.status -notin @('completed','partial','failed','cancelled')) { return }
    $path = Get-LingoArchiveSnapshotPath -ArchiveRoot $ArchiveRoot -Id ([string]$Job.id)
    $old = Read-LingoJson -Path $path -ThrowOnError
    $attempt = [int]$Job.attempt
    if ($old -and [int]$old.job.attempt -ge $attempt) { return }

    $committed = @($Job.items | ForEach-Object { Get-LingoArchiveItemAssets $_ } | Where-Object { $_.status -eq 'completed' -and $_.path }).Count
    if (-not $committed -and -not $old) { return }

    if ($old -and $Config.archiveRepairTargets) {
        # Keep the original asset identities and locations when a repair fails.
        $archiveJob = $old.job
        foreach ($item in @($Job.items)) {
            if (-not $item -or -not $item.id) { continue }
            $prior = $archiveJob.items | Where-Object {
                [string]$_.id -ceq [string]$item.id -and [string]$_.url -ceq [string]$item.url -and
                (Test-LingoPlaylistScope -First $_ -Second $item)
            } | Select-Object -First 1
            if (-not $prior) { continue }
            if (-not @($prior.assets | Where-Object { $_ }).Count -and @($item.assets | Where-Object { $_ }).Count) {
                Set-LingoObjectField $prior 'assets' @($item.assets)
                Set-LingoObjectField $prior 'path' $item.path
            }
            for ($i = 0; $i -lt @($prior.assets).Count; $i++) {
                $assetKey = [string]$prior.assets[$i].key
                $recovered = $item.assets | Where-Object {
                    [string]$_.key -ceq $assetKey -and $_.status -eq 'completed' -and $_.path
                } | Select-Object -First 1
                if ($recovered) { $prior.assets[$i] = $recovered }
            }
            if ($item.status -eq 'completed') { $prior.status = 'completed' }
        }
        Set-LingoObjectField $archiveJob 'attempt' $attempt
        $Job = $archiveJob
        $Config = $old.config
        $Plan = $old.plan
    } elseif ($old -and -not $Plan) {
        $Plan = $old.plan
    }

    [void](Write-LingoJson -Path $path -Value @{
        version = 1; job = $Job; config = $Config; plan = $Plan; archivedAt = [DateTime]::UtcNow.ToString('o')
    } -Depth 65)
}

function Get-LingoArchiveRepairTargets {
    param($Snapshot)
    if (-not $Snapshot.config.parts) { return }
    foreach ($item in @($Snapshot.job.items)) {
        if (-not $item -or -not $item.id -or -not $item.url) { continue }
        $assets = @(Get-LingoArchiveItemAssets $item | Where-Object {
            $_.key -and -not (Test-LingoArchiveAssetPresent $_)
        })
        $wholeEpisode = $item.status -eq 'failed' -and -not @($item.assets | Where-Object { $_ }).Count
        if ($assets.Count -or $wholeEpisode) {
            @{
                wholeEpisode = $wholeEpisode
                id = [string]$item.id; url = [string]$item.url; sourceUrl = [string]$item.sourceUrl
                title = [string]$item.title; officialPlaylistTitle = [string]$item.officialPlaylistTitle
                outputDirectory = [string]$item.outputDirectory; groupedDirectory = [string]$item.groupedDirectory
                partialScope = [string]$item.partialScope
                assets = @($assets | ForEach-Object { @{ key = [string]$_.key; type = [string]$_.type; path = [string]$_.path } })
            }
        }
    }
}

function ConvertTo-LingoArchiveViewEntry {
    param($Snapshot)
    $items = @(foreach ($item in $Snapshot.job.items) {
        if (-not $item -or -not $item.url) { continue }
        $assets = @(foreach ($asset in (Get-LingoArchiveItemAssets $item)) {
            $format = if ($asset.path) { [IO.Path]::GetExtension([string]$asset.path).TrimStart('.') }
            elseif ($asset.type -eq 'subtitle' -and $asset.key -match ':(srt|vtt|txt|docx)$') { $Matches[1] }
            elseif ($asset.type -eq 'subtitle' -and @($Snapshot.config.subtitleFormats).Count -eq 1 -and $Snapshot.config.subtitleFormats) { @($Snapshot.config.subtitleFormats)[0] }
            elseif ($asset.type -eq 'subtitle') { $Snapshot.config.subtitleFormat }
            elseif ($asset.type -eq 'video') { $Snapshot.config.container }
            else { $asset.outputFormat }
            @{
                key = [string]$asset.key
                view = @{
                    type = [string]$asset.type; format = [string]$format; language = [string]$asset.language
                    path = [string]$asset.path; status = [string]$asset.status
                }
            }
        })
        $failedEpisode = $item.status -eq 'failed' -and $item.id
        if (-not $assets.Count -and $failedEpisode) {
            $assets = @(@{ view = @{ type = 'episode'; format = ''; language = ''; path = ''; status = 'failed' } })
        }
        if (-not $assets.Count) { continue }
        $site = try { [string]((Get-LingoSiteForUrl -Url ([string]$item.url)).id) } catch { '' }
        @{
            canRepair = [bool]($Snapshot.config.parts -and $item.id)
            repairWholeEpisode = [bool]($failedEpisode -and -not @($item.assets | Where-Object { $_ }).Count)
            assets = $assets
            view = @{
                id = [string]$item.id; url = [string]$item.url; sourceUrl = [string]$item.sourceUrl
                title = [string]$item.title; site = $site
            }
        }
    })
    $title = [string](@($Snapshot.config.playlistDirectories | Where-Object title | Select-Object -First 1)[0].title)
    if (-not $title -and $items.Count) { $title = [string]$items[0].view.title }
    if (-not $title) { $title = '下载归档' }
    return @{
        id = [string]$Snapshot.job.id; title = $title; sources = @($Snapshot.job.urls)
        status = [string]$Snapshot.job.status; items = $items
    }
}

function Get-LingoDownloadArchiveView {
    param([string]$ArchiveRoot, [hashtable]$CurrentJobStatuses)
    $currentCache = @{}
    $archives = @(if ([IO.Directory]::Exists($ArchiveRoot)) {
        foreach ($file in [IO.DirectoryInfo]::new($ArchiveRoot).GetFiles('*.json') | Sort-Object LastWriteTimeUtc -Descending) {
            $path = $file.FullName
            $cached = $script:LingoArchiveViewCache[$path]
            if (-not $cached -or $cached.modified -ne $file.LastWriteTimeUtc -or $cached.length -ne $file.Length) {
                $snapshot = Read-LingoJson -Path $path
                $id = [string]$snapshot.job.id
                if ($id -cnotmatch '\A[0-9a-f]{32}\z' -or $id -cne $file.BaseName) { continue }
                $cached = @{
                    modified = $file.LastWriteTimeUtc; length = $file.Length
                    entry = ConvertTo-LingoArchiveViewEntry $snapshot
                }
            }
            $currentCache[$path] = $cached
            $entry = $cached.entry
            $repairable = $false
            $missingItems = 0
            $items = @(foreach ($item in $entry.items) {
                $missing = 0
                if ($item.canRepair -and $item.repairWholeEpisode) { $repairable = $true }
                $assets = @(foreach ($asset in $item.assets) {
                    $assetView = $asset.view.Clone()
                    $assetView.exists = Test-LingoArchiveAssetPresent $assetView
                    if (-not $assetView.exists) {
                        $missing++
                        if ($item.canRepair -and $asset.key) { $repairable = $true }
                    }
                    $assetView
                })
                if ($missing) { $missingItems++ }
                $itemView = $item.view.Clone()
                $itemView.status = if ($missing) { 'missing' } else { 'available' }
                $itemView.assets = $assets
                $itemView.missing = $missing
                $itemView
            })
            @{
                id = $entry.id; title = $entry.title; sources = $entry.sources; items = $items
                missing = $missingItems; total = $items.Count; repairable = $repairable
                status = $(if ($CurrentJobStatuses.ContainsKey($entry.id)) { $CurrentJobStatuses[$entry.id] } else { $entry.status })
            }
        }
    })
    $script:LingoArchiveViewCache = $currentCache
    return @{ archives = $archives }
}
