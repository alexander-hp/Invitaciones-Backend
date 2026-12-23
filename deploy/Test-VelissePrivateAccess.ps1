[CmdletBinding()]
param([ValidateSet('BeforeMigration', 'AfterMigration')][string]$Phase = 'BeforeMigration')
$ErrorActionPreference = 'Stop'
$proxy = 'http://10.203.194.1:3128'
$betaHosts = @('d3qkhrbm36g9qm.cloudfront.net', 'd3rcpqu85e5dwp.cloudfront.net')
$dashboardHosts = @('openwa-prod-velisse.kyndrasoft.com', 'openwa-velisse.kyndrasoft.com')

function Assert-Status($Check, $Actual, $Expected) {
    if ($Actual -notin $Expected) { throw "$Check`: expected $($Expected -join '/'), got $Actual" }
    Write-Output "PASS $Check ($Actual)"
}

function Get-HttpResult([string]$Url, [string[]]$Options) {
    $output = & curl.exe --disable --silent --output NUL --connect-timeout 4 --max-time 12 --write-out '%{http_connect} %{http_code}' @Options $Url
    if ($output -notmatch '^\d{3} \d{3}$') { throw "Invalid curl diagnostic for $Url" }
    return $output
}

# No client keys, tokens, cookies or response bodies are collected.
if (-not (Get-NetRoute -DestinationPrefix '10.203.194.1/32' -ErrorAction SilentlyContinue)) {
    throw 'Activate velisse-operator in WireGuard first.'
}
$privateOptions = @('--proxy', $proxy, '--noproxy', '')
$directOptions = @('--noproxy', '*')
$after = $Phase -eq 'AfterMigration'
foreach ($hostName in $betaHosts) {
    $paths = @('/', '/api/auth/social/providers?ngsw-bypass=true')
    if ($after) { $paths += '/media/_velisse_access_probe_missing_' }
    foreach ($path in $paths) {
        $result = Get-HttpResult "https://$hostName$path" $privateOptions
        $expected = if (-not $after) { @('200 403', '200 200') } elseif ($path.StartsWith('/media/')) { @('200 403', '200 404') } else { @('200 200') }
        Assert-Status "proxy $hostName$path" $result $expected
        if ($after) {
            Assert-Status "direct $hostName$path" (Get-HttpResult "https://$hostName$path" $directOptions) @('000 403')
        }
    }
}
foreach ($target in @('https://example.com/', 'https://169.254.169.254/', 'https://10.203.194.1/', "https://$($betaHosts[0]):444/")) {
    Assert-Status "proxy denied $target" (Get-HttpResult $target $privateOptions) @('403 000')
}
foreach ($hostName in $dashboardHosts) {
    $options = $directOptions + @('--resolve', "${hostName}:443:10.203.194.1")
    $expected = if ($after) { @('000 200') } else { @('000 403', '000 200') }
    Assert-Status "tunnel dashboard $hostName" (Get-HttpResult "https://$hostName/" $options) $expected
    if ($after) {
        Assert-Status "anonymous session $hostName" (Get-HttpResult "https://$hostName/api/sessions" $options) @('000 401')
        Assert-Status "direct dashboard $hostName" (Get-HttpResult "https://$hostName/" $directOptions) @('000 403')
    }
}
foreach ($port in @(22, 2785, 2786, 4000, 4001, 27017)) {
    $connection = [System.Net.Sockets.TcpClient]::new()
    try {
        $pending = $connection.ConnectAsync('10.203.194.1', $port)
        try { $null = $pending.Wait(1500) } catch [System.AggregateException] { }
        if ($connection.Connected) { throw "Unexpected access to private port $port" }
        Write-Output "PASS private port $port denied"
    } finally { $connection.Dispose() }
}
Write-Output "PASS $Phase private access checks"
