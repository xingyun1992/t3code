param(
    [Parameter(Mandatory)][string]$BaseDirectory,
    [Parameter(Mandatory)][ValidateRange(1,65535)][int]$Port,
    [string]$ProjectId,
    [string]$WorkspaceRoot,
    [switch]$CodexHistorySync
)

# Uses the local T3 owner's CLI to issue a scoped, short-lived session.
$ErrorActionPreference = 'Stop'
$client = Join-Path $env:USERPROFILE '.t3\bin\t3.cmd'
$grant = & $client auth session issue --base-dir $BaseDirectory --scope orchestration:read --scope orchestration:operate --ttl '5m' --label 'Local session history' --json
if ($LASTEXITCODE) { throw 'T3 could not authorize the local history request.' }
$grant = $grant | ConvertFrom-Json
$socket = [Net.WebSockets.ClientWebSocket]::new()
$timeout = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(40))
$socket.Options.SetRequestHeader('Authorization', 'Bearer ' + $grant.token)

try {
    $endpoint = [uri]("ws://127.0.0.1:" + $Port + '/ws?orchestrationProtocol=2')
    [void]$socket.ConnectAsync($endpoint, $timeout.Token).GetAwaiter().GetResult()
    $method = 'agentSessions.scan'
    $payload = @{}
    if ($ProjectId) {
        if (-not $WorkspaceRoot) { throw 'Provide the workspace root with the project ID.' }
        $method = 'agentSessions.import'
        $payload = @{ projectId = $ProjectId; expectedWorkspaceRoot = $WorkspaceRoot }
        if ($CodexHistorySync) { $payload.codexHistorySync = $true }
    }
    $request = @{
        _tag = 'Request'
        id = '1'
        tag = $method
        headers = @()
        payload = $payload
    } | ConvertTo-Json -Compress
    $encoded = [Text.Encoding]::UTF8.GetBytes($request)
    [void]$socket.SendAsync(
        [ArraySegment[byte]]::new($encoded), [Net.WebSockets.WebSocketMessageType]::Text,
        $true, $timeout.Token
    ).GetAwaiter().GetResult()
    $buffer = [byte[]]::new(16384)
    while ($socket.State -eq [Net.WebSockets.WebSocketState]::Open) {
        $body = [IO.MemoryStream]::new()
        try {
            do {
                $frame = $socket.ReceiveAsync(
                    [ArraySegment[byte]]::new($buffer), $timeout.Token
                ).GetAwaiter().GetResult()
                if ($frame.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close) {
                    throw 'T3 closed the connection before responding.'
                }
                $body.Write($buffer, 0, $frame.Count)
                if ($body.Length -gt 8MB) { throw 'T3 history response exceeds the script limit.' }
            } until ($frame.EndOfMessage)
            $reply = [Text.Encoding]::UTF8.GetString($body.ToArray()) | ConvertFrom-Json
        } finally { $body.Dispose() }
        if ($reply._tag -ne 'Exit' -or $reply.requestId -ne '1') { continue }
        if ($reply.exit._tag -ne 'Success') { throw ('T3 rejected the history request: ' + $method) }
        return $reply.exit.value
    }
    throw 'T3 did not return a history response.'
} finally {
    $socket.Dispose()
    $timeout.Dispose()
    & $client auth session revoke --base-dir $BaseDirectory $grant.sessionId 2>$null | Out-Null
}
