[CmdletBinding()]
param([ValidateSet('Production','Beta','Staging','OpenWAProduction','OpenWAStaging')][string]$Environment = 'Production')
$ErrorActionPreference = 'Stop'
$urls = @{
    Production = 'https://velisse.kyndrasoft.com/new/login'
    Beta = 'https://d3qkhrbm36g9qm.cloudfront.net/'
    Staging = 'https://d3rcpqu85e5dwp.cloudfront.net/'
    OpenWAProduction = 'https://openwa-prod-velisse.kyndrasoft.com/'
    OpenWAStaging = 'https://openwa-velisse.kyndrasoft.com/'
}
if (-not (Get-NetRoute -DestinationPrefix '10.203.194.1/32' -ErrorAction SilentlyContinue)) {
    throw 'Activate velisse-operator in WireGuard first.'
}
$status = & curl.exe --disable --silent --output NUL --connect-timeout 4 --max-time 8 --proxy 'http://10.203.194.1:3128' --noproxy invalid.example --write-out '%{http_connect}' $urls.Production
if ($status -ne '200') { throw 'The private proxy is not reachable. Check the WireGuard connection.' }
$chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
if (-not (Test-Path -LiteralPath $chrome)) { throw 'Google Chrome is required.' }
$profile = Join-Path $env:LOCALAPPDATA 'Velisse\PrivateBrowser'
$pacFile = Join-Path $PSScriptRoot 'velisse-private-access.pac'
$pac = [Convert]::ToBase64String([IO.File]::ReadAllBytes($pacFile))
$resolver = 'MAP openwa-velisse.kyndrasoft.com 10.203.194.1, MAP openwa-prod-velisse.kyndrasoft.com 10.203.194.1'
# Dedicated Chrome profile: do not set machine-wide proxy, DNS or browser policy.
Start-Process -FilePath $chrome -ArgumentList @("--user-data-dir=`"$profile`"", "--proxy-pac-url=data:application/x-ns-proxy-autoconfig;base64,$pac", "--host-resolver-rules=`"$resolver`"", '--new-window', $urls[$Environment])
