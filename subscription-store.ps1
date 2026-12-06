# Persistent subscription records and a single background preview slot.
$script:LingoSubscriptions = @()
$script:LingoSubscriptionCheck = $null
$script:LingoSubscriptionsError = $null
$script:LingoSubscriptionTick = [DateTime]::MinValue

function Save-LingoSubscriptions {
    param([object[]]$Records)
    [void](Write-LingoJson -Path $script:LingoSubscriptionPath -Value @{ version = 1; subscriptions = @($Records) } -Depth 20)
    $script:LingoSubscriptions = @($Records)
}

function Save-LingoSubscription {
    param($Record)
    $others = @($script:LingoSubscriptions | Where-Object { $_.id -cne $Record.id })
    Save-LingoSubscriptions -Records @($others + $Record)
}

function Copy-LingoSubscription {
    param($Record)
    return ConvertFrom-Json -InputObject (ConvertTo-Json -InputObject $Record -Depth 20 -Compress)
}

function Get-LingoSubscriptionView {
    return @{ subscriptions = @(foreach ($record in @($script:LingoSubscriptions | Sort-Object createdAt -Descending)) {
        @{
            id = $record.id
            url = $record.url
            title = $record.title
            status = $record.status
            error = if ($record.error) { $record.error } else { $record.downloadError }
            lastCheckedAt = $record.lastCheckedAt
            nextCheckAt = $record.nextCheckAt
            autoDownload = [bool]$record.autoDownload
            pending = @($record.pending)
            newCount = @($record.pending).Count
        }
    }) }
}

function Clear-LingoSubscriptionCheckFiles {
    param([string]$ScanId)
    if ($ScanId -cnotmatch '\A[0-9a-f]{32}\z') { return }
    Stop-RecordedProcess (Join-Path $script:LingoSubscriptionChecksRoot "$ScanId.worker.pid.json")
    Stop-RecordedProcess (Join-Path $script:LingoSubscriptionChecksRoot "$ScanId.extractor.pid.json")
    $cookieMarker = Join-Path $script:LingoSubscriptionChecksRoot "$ScanId.cookie-temp.json"
    try {
        $pointer = Read-LingoJson -Path $cookieMarker
        if ($pointer.path) { Remove-LingoTemporaryCookieFile -Path ([string]$pointer.path) -StoreRoot $script:DataRoot }
    } catch { }
    foreach ($suffix in @('worker.pid.json','extractor.pid.json','cookie-temp.json','config.json','status.json')) {
        try { [IO.File]::Delete((Join-Path $script:LingoSubscriptionChecksRoot "$ScanId.$suffix")) } catch { }
    }
}

function Initialize-LingoSubscriptions {
    $script:LingoSubscriptionPath = Join-Path $script:DataRoot 'subscriptions.json'
    $script:LingoSubscriptionChecksRoot = Join-Path $script:DataRoot 'subscription-checks'
    try {
        [void][IO.Directory]::CreateDirectory($script:LingoSubscriptionChecksRoot)
        $scans = @(Get-ChildItem -LiteralPath $script:LingoSubscriptionChecksRoot -File | ForEach-Object {
            if ($_.Name -cmatch '\A([0-9a-f]{32})\.(?:worker\.pid|extractor\.pid|cookie-temp|config|status)\.json\z') { $Matches[1] }
        } | Select-Object -Unique)
        foreach ($scanId in $scans) { Clear-LingoSubscriptionCheckFiles $scanId }
        $data = Read-LingoJson -Path $script:LingoSubscriptionPath -ThrowOnError
        if (-not $data) { return }
        if ($data.version -ne 1 -or $data.subscriptions -isnot [array]) { throw '订阅记录格式不受支持。' }
        $reset = $false
        foreach ($record in $data.subscriptions) {
            if ($record.status -eq 'checking') { $record.status = 'queued'; $reset = $true }
        }
        if ($reset) { Save-LingoSubscriptions -Records $data.subscriptions }
        else { $script:LingoSubscriptions = @($data.subscriptions) }
    } catch {
        $script:LingoSubscriptionsError = '无法读取订阅记录。'
        Write-LingoIoDiagnostic -Path $script:LingoSubscriptionPath -Operation 'subscription_init' -Message $_.Exception.Message
    }
}

function Stop-LingoSubscriptionCheck {
    if (-not $script:LingoSubscriptionCheck) { return }
    $check = $script:LingoSubscriptionCheck
    $script:LingoSubscriptionCheck = $null
    $process = $check.process
    try {
        if (-not $process.HasExited) {
            $taskkill = Join-Path $env:WINDIR 'System32\taskkill.exe'
            if ([IO.File]::Exists($taskkill)) { & $taskkill /PID $process.Id /T /F *> $null }
            else { $process.Kill() }
            [void]$process.WaitForExit(3000)
        }
    } catch { }
    Clear-LingoSubscriptionCheckFiles $check.scanId
    $process.Dispose()
}

function Start-LingoSubscriptionCheck {
    param($StoredRecord)
    $record = Copy-LingoSubscription $StoredRecord
    $scanId = [guid]::NewGuid().ToString('N')
    $configPath = Join-Path $script:LingoSubscriptionChecksRoot "$scanId.config.json"
    $statusPath = Join-Path $script:LingoSubscriptionChecksRoot "$scanId.status.json"
    $workerPath = Join-Path $script:Root 'preview-worker.ps1'
    $config = @{
        id = $scanId
        urls = @([string]$record.url)
        ytDlpPath = $script:YtDlp
        denoPath = $script:Deno
        storeRoot = $script:DataRoot
        previewRoot = $script:LingoSubscriptionChecksRoot
        subscriptionScan = $true
    }
    $process = $null
    try {
        [void](Write-LingoJson -Path $configPath -Value $config)
        $start = [Diagnostics.ProcessStartInfo]::new()
        $start.FileName = Join-Path $PSHOME 'powershell.exe'
        $start.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $workerPath + '" -ConfigPath "' + $configPath + '"'
        $start.WorkingDirectory = $script:Root
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $process = [Diagnostics.Process]::new()
        $process.StartInfo = $start
        if (-not $process.Start()) { throw '无法启动订阅检查。' }
        $script:LingoSubscriptionCheck = @{
            id = [string]$record.id
            scanId = $scanId
            process = $process
            statusPath = $statusPath
            deadline = [DateTime]::UtcNow.AddSeconds(45)
        }
        $pidRecord = @{ pid = $process.Id; startedAtTicks = $process.StartTime.Ticks; processName = $process.ProcessName }
        [void](Write-LingoJson -Path (Join-Path $script:LingoSubscriptionChecksRoot "$scanId.worker.pid.json") -Value $pidRecord)
        $record.status = 'checking'
        $record.error = $null
        Save-LingoSubscription $record
    } catch {
        if ($script:LingoSubscriptionCheck) { Stop-LingoSubscriptionCheck }
        elseif ($process) { $process.Dispose() }
        Clear-LingoSubscriptionCheckFiles $scanId
        throw
    }
}

function Update-LingoSubscriptionEpisodes {
    param($Record, $Status)
    if ($Status.status -ne 'completed' -or @($Status.result.items).Count -ne 1) {
        if ($Status.error) { throw ([string]$Status.error) }
        throw '未能完整检查订阅。'
    }
    $listing = @($Status.result.items)[0]
    if ($listing.error) { throw ([string]$listing.error) }
    if ($listing.kind -ne 'playlist') { throw '该链接是单集。订阅需要节目、播放列表或官方 RSS。' }
    if ($null -eq $listing.entries -or [int]$listing.count -ne @($listing.entries).Count) { throw '节目列表不完整，稍后重新检查。' }

    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $pending = [Collections.Generic.List[object]]::new()
    $pendingById = [Collections.Generic.Dictionary[string,int]]::new([StringComparer]::Ordinal)
    foreach ($key in @($Record.seen)) { [void]$seen.Add([string]$key) }
    foreach ($item in @($Record.pending)) {
        $pendingById[[string]$item.id] = $pending.Count
        $pending.Add($item)
    }
    $found = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($entry in @($listing.entries)) {
        if (-not $entry.url) { throw '部分节目没有可识别的链接，稍后重新检查。' }
        $url = [string]$entry.url
        $site = (Get-LingoSiteForUrl -Url $url).id
        $key = if ($entry.id) { "$($site):$($entry.id)" } else { ([Uri]$url).GetLeftPart([UriPartial]::Query) }
        if (-not $found.Add($key)) { continue }
        $isNew = $seen.Add($key)
        $episode = @{ id = $key; url = $url; title = [string]$entry.title }
        $index = 0
        if ($pendingById.TryGetValue($key, [ref]$index)) { $pending[$index] = $episode }
        elseif ($isNew -and $Record.initialized) { $pending.Add($episode) }
    }
    $Record.pending = @($pending.ToArray())
    $Record.seen = @($seen)
    $Record.initialized = $true
    if ($listing.title) { $Record.title = [string]$listing.title }
    $Record.status = 'idle'
    $Record.error = $null
}

function Complete-LingoSubscriptionCheck {
    param([switch]$TimedOut)
    $check = $script:LingoSubscriptionCheck
    try {
        $status = if (-not $TimedOut) { Read-LingoJson -Path $check.statusPath }
    } finally { Stop-LingoSubscriptionCheck }
    $stored = $script:LingoSubscriptions | Where-Object { $_.id -ceq $check.id } | Select-Object -First 1
    if (-not $stored) { return }
    $record = Copy-LingoSubscription $stored
    try {
        if ($TimedOut) { throw '订阅检查超时。' }
        Update-LingoSubscriptionEpisodes -Record $record -Status $status
    } catch {
        $record.status = 'error'
        $record.error = $_.Exception.Message
    }
    $record.lastCheckedAt = [DateTime]::UtcNow.ToString('o')
    $record.nextCheckAt = [DateTime]::UtcNow.AddHours(1).ToString('o')
    Save-LingoSubscription $record
}

function New-LingoSubscriptionJobBody {
    param($Options, [string[]]$Urls)
    $body = @{ urls = @($Urls); path = [string]$Options.path }
    foreach ($field in @('parts','quality','container','audioOutputFormats','audioLanguages','subtitleLanguages','subtitleFormat','subtitleFormats')) {
        $value = if ($Options -is [Collections.IDictionary]) { ,$Options[$field] } elseif ($Options) { ,$Options.PSObject.Properties[$field].Value }
        if ($null -ne $value) { $body[$field] = $value }
    }
    if (-not $body.path.Trim()) { $body.path = $script:DefaultDownloadPath }
    if (-not $body.parts) { $body.parts = [pscustomobject]$script:DefaultDownloadParts }
    return [pscustomobject]$body
}

function Add-LingoSubscription {
    param($Body)
    if ($Body.url -isnot [string] -or ($null -ne $Body.autoDownload -and $Body.autoDownload -isnot [bool])) {
        throw '请输入节目链接，并选择是否自动下载。'
    }
    $url = $Body.url.Trim()
    [void](Get-LingoSiteForUrl -Url $url)
    $url = ([Uri]$url).GetLeftPart([UriPartial]::Query)
    if (@($script:LingoSubscriptions | Where-Object { $_.url -ceq $url }).Count) { throw '此节目已经订阅。' }
    if ($null -ne $Body.options -and $Body.options -isnot [pscustomobject]) { throw '下载设置格式无效。' }
    $validation = New-LingoSubscriptionJobBody -Options $Body.options -Urls @($url)
    $options = Submit-LingoDownloadJob -Body $validation -ValidateOnly
    $record = [pscustomobject]@{
        id = [guid]::NewGuid().ToString('N')
        url = $url
        title = $url
        status = 'queued'
        error = $null
        downloadError = $null
        initialized = $false
        autoDownload = [bool]$Body.autoDownload
        createdAt = [DateTime]::UtcNow.ToString('o')
        lastCheckedAt = $null
        nextCheckAt = $null
        nextDownloadAt = $null
        options = [pscustomobject]@{
            path = $options.path
            parts = $options.parts
            quality = $options.quality
            container = $options.container
            audioOutputFormats = @($options.audioOutputFormats)
            audioLanguages = @($options.audioLanguages)
            subtitleLanguages = @($options.subtitleLanguages)
            subtitleFormats = @($options.subtitleFormats)
        }
        seen = @()
        pending = @()
        submission = $null
    }
    Save-LingoSubscription $record
}

function Submit-LingoSubscriptionEpisodes {
    param($StoredRecord, [string[]]$Ids)
    $record = Copy-LingoSubscription $StoredRecord
    if ($record.submission) {
        if ($Ids.Count -and @($Ids | Where-Object { $_ -cnotin $record.submission.ids }).Count) {
            throw '请先处理上一次尚未提交的下载。'
        }
    } else {
        if ($Ids.Count -and @($Ids | Where-Object { $_ -cnotin @($record.pending.id) }).Count) { throw '部分所选节目已不在新增列表中。' }
        $entries = @($record.pending | Where-Object { -not $Ids.Count -or $_.id -cin $Ids } | Select-Object -First 200)
        if (-not $entries.Count) { throw '暂无待下载的新集数。' }
        $record.submission = @{
            jobId = [guid]::NewGuid().ToString('N')
            ids = @($entries | ForEach-Object { [string]$_.id })
            urls = @($entries | ForEach-Object { [string]$_.url })
        }
        Save-LingoSubscription $record
    }

    try {
        $body = New-LingoSubscriptionJobBody -Options $record.options -Urls $record.submission.urls
        $job = Submit-LingoDownloadJob -Body $body -Background -JobId $record.submission.jobId
    } catch {
        $record = Copy-LingoSubscription $record
        $record.downloadError = $_.Exception.Message
        $record.nextDownloadAt = [DateTime]::UtcNow.AddHours(1).ToString('o')
        Save-LingoSubscription $record
        throw
    }

    $record = Copy-LingoSubscription $record
    $queuedCount = @($record.submission.ids).Count
    $record.pending = @($record.pending | Where-Object { $_.id -cnotin $record.submission.ids })
    $record.submission = $null
    $record.downloadError = $null
    $record.nextDownloadAt = $null
    Save-LingoSubscription $record
    return @{ job = $job; queuedCount = $queuedCount }
}

function Sync-LingoSubscriptions {
    $now = [DateTime]::UtcNow
    if ($now -lt $script:LingoSubscriptionTick -or $script:LingoSubscriptionsError -or -not $script:LingoSubscriptions.Count) { return }
    $script:LingoSubscriptionTick = $now.AddSeconds(1)
    try {
        if ($script:LingoSubscriptionCheck) {
            if ($script:LingoSubscriptionCheck.process.HasExited) { Complete-LingoSubscriptionCheck }
            elseif ($now -ge $script:LingoSubscriptionCheck.deadline) { Complete-LingoSubscriptionCheck -TimedOut }
            return
        }
        if (-not $script:Ready) { return }
        $automatic = $script:LingoSubscriptions | Where-Object {
            $_.autoDownload -and @($_.pending).Count -and
                (-not $_.nextDownloadAt -or ([DateTimeOffset]$_.nextDownloadAt).UtcDateTime -le $now)
        } | Select-Object -First 1
        if ($automatic) { [void](Submit-LingoSubscriptionEpisodes -StoredRecord $automatic) }
        if ($script:CurrentPreviewProcess -or $script:PreviewQueue.Count) { return }
        $due = $script:LingoSubscriptions | Where-Object {
            $_.status -in @('queued','checking') -or
                (-not $_.nextCheckAt -or ([DateTimeOffset]$_.nextCheckAt).UtcDateTime -le $now)
        } | Select-Object -First 1
        if ($due) {
            try { Start-LingoSubscriptionCheck $due }
            catch {
                $record = Copy-LingoSubscription $due
                $record.status = 'error'
                $record.error = $_.Exception.Message
                $record.lastCheckedAt = $now.ToString('o')
                $record.nextCheckAt = $now.AddHours(1).ToString('o')
                Save-LingoSubscription $record
            }
        }
    } catch {
        Write-LingoIoDiagnostic -Path $script:LingoSubscriptionPath -Operation 'subscription_tick' -Message $_.Exception.Message
    }
}

function Invoke-LingoSubscriptionRequest {
    param($Context, [string]$Path, [string]$Method)
    if ($script:LingoSubscriptionsError) { Send-Json $Context @{ error = $script:LingoSubscriptionsError } 503; return }
    try {
        if ($Path -eq '/api/subscriptions') {
            if ($Method -eq 'GET') { Send-Json $Context (Get-LingoSubscriptionView); return }
            if ($Method -eq 'POST') {
                Add-LingoSubscription -Body (Read-JsonBody $Context)
                Send-Json $Context (Get-LingoSubscriptionView) 202
                return
            }
        } elseif ($Path -cmatch '\A/api/subscriptions/([0-9a-f]{32})(?:/(check|download|settings))?\z') {
            $id = $Matches[1]
            $action = $Matches[2]
            $stored = $script:LingoSubscriptions | Where-Object { $_.id -ceq $id } | Select-Object -First 1
            if (-not $stored) { Send-Json $Context @{ error = '订阅不存在。' } 404; return }
            if ($Method -eq 'DELETE' -and -not $action) {
                Save-LingoSubscriptions -Records @($script:LingoSubscriptions | Where-Object { $_.id -cne $id })
                if ($script:LingoSubscriptionCheck.id -ceq $id) { Stop-LingoSubscriptionCheck }
                Send-Json $Context (Get-LingoSubscriptionView)
                return
            }
            if ($Method -eq 'POST' -and $action) {
                $record = Copy-LingoSubscription $stored
                switch ($action) {
                    'check' {
                        if ($record.status -notin @('queued','checking')) {
                            $record.status = 'queued'
                            $record.error = $null
                            Save-LingoSubscription $record
                        }
                        Send-Json $Context (Get-LingoSubscriptionView) 202
                        return
                    }
                    'settings' {
                        $body = Read-JsonBody $Context
                        if ($body.autoDownload -isnot [bool]) { throw '自动下载设置必须是布尔值。' }
                        $record.autoDownload = $body.autoDownload
                        $record.nextDownloadAt = $null
                        Save-LingoSubscription $record
                        Send-Json $Context (Get-LingoSubscriptionView)
                        return
                    }
                    'download' {
                        if (-not $script:Ready) { throw $script:HealthError }
                        $body = Read-JsonBody $Context
                        if ($null -ne $body.ids -and ($body.ids -isnot [array] -or @($body.ids | Where-Object { $_ -isnot [string] -or -not $_ }).Count)) {
                            throw '所选节目无效。'
                        }
                        $ids = @(if ($null -ne $body.ids) { $body.ids })
                        $enqueued = Submit-LingoSubscriptionEpisodes -StoredRecord $stored -Ids $ids
                        $response = Get-LingoSubscriptionView
                        $response.job = $enqueued.job
                        $response.message = "已将 $($enqueued.queuedCount) 集加入下载队列。"
                        Send-Json $Context $response 202
                        return
                    }
                }
            }
        }
        Send-Json $Context @{ error = '订阅接口不存在。' } 404
    } catch { Send-Json $Context @{ error = [string]$_.Exception.Message } 400 }
}
