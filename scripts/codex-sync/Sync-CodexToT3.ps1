param(
    [string]$BaseDirectory = (Join-Path $env:USERPROFILE '.t3'),
    [string]$LogPath
)

$ErrorActionPreference = 'Stop'

function Write-SyncResult($Result) {
    $entry = [ordered]@{ at = [DateTimeOffset]::Now.ToString('o') }
    foreach ($key in $Result.Keys) { $entry[$key] = $Result[$key] }
    $line = $entry | ConvertTo-Json -Compress
    if ($LogPath) { Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8 }
    $line
}

try {
    $runtimePath = Join-Path $BaseDirectory 'userdata/server-runtime.json'
    if (-not (Test-Path -LiteralPath $runtimePath)) {
        Write-SyncResult @{ status = 't3-offline' }
        return
    }
    $runtime = Get-Content -LiteralPath $runtimePath -Raw | ConvertFrom-Json
    if (-not (Get-Process -Id $runtime.pid -ErrorAction SilentlyContinue)) {
        Write-SyncResult @{ status = 't3-offline' }
        return
    }

    $rpc = Join-Path $PSScriptRoot 'Invoke-T3HistoryRpc.ps1'
    $scan = & $rpc -BaseDirectory $BaseDirectory -Port $runtime.port
    if ($scan.codexHistorySyncSupported -ne $true) {
        throw 'The running T3 server does not advertise the Codex history sync patch.'
    }

    $newProjects = @($scan.candidates | Where-Object { -not $_.projectId -and 'codex' -in $_.sources })
    $added = 0
    $failed = 0
    $client = Join-Path $env:USERPROFILE '.t3/bin/t3.cmd'
    foreach ($project in $newProjects) {
        try {
            & $client project add --base-dir $BaseDirectory -- $project.path | Out-Null
            if ($LASTEXITCODE) { throw 'T3 could not add the project.' }
            $added++
        } catch {
            $failed++
            Write-SyncResult @{ status = 'project-add-error'; path = $project.path; error = $_.Exception.Message }
        }
    }
    if ($added) {
        $scan = & $rpc -BaseDirectory $BaseDirectory -Port $runtime.port
        if ($scan.codexHistorySyncSupported -ne $true) { throw 'The active T3 server changed during sync.' }
    }
    $projects = @($scan.candidates | Where-Object { $_.projectId -and 'codex' -in $_.sources })
    $unmapped = @($scan.candidates | Where-Object { -not $_.projectId -and 'codex' -in $_.sources })
    $updated = 0
    $skipped = 0
    foreach ($project in $projects) {
        try {
            $result = & $rpc -BaseDirectory $BaseDirectory -Port $runtime.port `
                -ProjectId $project.projectId -WorkspaceRoot $project.path -CodexHistorySync
            $updated += $result.importedCount
            $skipped += $result.skippedCount
        } catch {
            $failed++
            Write-SyncResult @{ status = 'project-error'; projectId = $project.projectId; error = $_.Exception.Message }
        }
    }

    Write-SyncResult @{
        status = if ($failed) { 'partial' } else { 'ok' }
        projects = $projects.Count
        addedProjects = $added
        importedOrUpdated = $updated
        skipped = $skipped
        unmatchedProjects = $unmapped.Count
        scanTruncated = $scan.truncated -eq $true
        failedProjects = $failed
    }
    if ($failed) { exit 1 }
} catch {
    Write-SyncResult @{ status = 'error'; error = $_.Exception.Message }
    exit 1
}
