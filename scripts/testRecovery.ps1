param(
    [string]$BackendPath = (Split-Path -Parent $PSScriptRoot),
    [string]$Image = 'velisse-api:recovery-test',
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$run = [guid]::NewGuid().ToString('N').Substring(0, 12)
$network = "velisse-dr-$run"
$source = "$network-source"
$target = "$network-target"
$api = "$network-api"
$restoredApi = "$network-restored-api"
$secret = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$db = 'velisse_recovery'
$restoredDb = 'velisse_restored'
$created = [System.Collections.Generic.List[string]]::new()
$networkCreated = $false
$archive = Join-Path ([System.IO.Path]::GetTempPath()) "$network.archive.gz"

function Docker-Checked {
    $result = & docker @args
    if ($LASTEXITCODE -ne 0) { throw "Docker failed ($LASTEXITCODE): $($args[0])" }
    return $result
}

function Start-Mongo($name) {
    Docker-Checked run -d --name $name --network $network mongo:7 | Out-Null
    $created.Add($name)
    for ($i = 0; $i -lt 40; $i++) {
        try {
            $null = & docker exec $name mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' 2>$null
            if ($LASTEXITCODE -eq 0) { return }
        } catch { }
        Start-Sleep -Seconds 1
    }
    throw 'MongoDB did not become ready'
}

function Start-Api($name, $mongo, $database) {
    Docker-Checked run -d --name $name --network $network -p '127.0.0.1::4000' `
        -e NODE_ENV=production -e "JWT_SECRET=$secret" `
        -e "MONGODB_URI=mongodb://${mongo}:27017/$database" `
        -e WHATSAPP_PROVIDER=disabled $Image | Out-Null
    $created.Add($name)
    $port = (Docker-Checked port $name 4000/tcp).Split(':')[-1]
    $root = "http://127.0.0.1:$port"
    Wait-Status "$root/ready" 200
    return $root
}

function Wait-Status($url, $status) {
    for ($i = 0; $i -lt 45; $i++) {
        $actual = 0
        try { $actual = [int](Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2).StatusCode }
        catch { if ($_.Exception.Response) { $actual = [int]$_.Exception.Response.StatusCode } }
        if ($actual -eq $status) { return }
        Start-Sleep -Seconds 1
    }
    throw "Expected $status from $url; last status $actual"
}

function Post-Json($url, $body) {
    Invoke-RestMethod -Uri $url -Method Post -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 10)
}

try {
    if (-not $SkipBuild) { Docker-Checked build -t $Image $BackendPath | Out-Host }
    Docker-Checked network create $network | Out-Null
    $networkCreated = $true
    Start-Mongo $source
    Start-Mongo $target
    $root = Start-Api $api $source $db
    $oldSmoke = $env:SMOKE_API_URL
    try {
        $env:SMOKE_API_URL = "$root/api"
        & node (Join-Path $BackendPath 'scripts/smokeMvpFlow.js')
        if ($LASTEXITCODE -ne 0) { throw 'MVP smoke failed' }
    } finally { $env:SMOKE_API_URL = $oldSmoke }

    Docker-Checked stop $api | Out-Null
    $inventoryQuery = 'JSON.stringify(db.getCollectionNames().sort().map(n=>({name:n,count:db.getCollection(n).countDocuments(),indexes:db.getCollection(n).getIndexes().map(i=>i.name).sort()})))'
    $before = (Docker-Checked exec $source mongosh --quiet $db --eval $inventoryQuery) -join ''
    $email = Docker-Checked exec $source mongosh --quiet $db --eval 'db.users.findOne({email:/^smoke\./}).email'
    $snapshotQuery = "JSON.stringify({guest:db.guests.findOne({name:'Smoke Guest'}),invitation:db.invitations.findOne(),rsvp:db.rsvps.findOne()})"
    $snapshot = (Docker-Checked exec $source mongosh --quiet $db --eval $snapshotQuery) -join ''
    $timer = [System.Diagnostics.Stopwatch]::StartNew()
    Docker-Checked exec $source mongodump --quiet --db $db --archive=/tmp/recovery.archive.gz --gzip | Out-Null
    Docker-Checked cp "${source}:/tmp/recovery.archive.gz" $archive | Out-Null
    Docker-Checked cp $archive "${target}:/tmp/recovery.archive.gz" | Out-Null
    Docker-Checked exec $target mongorestore --quiet --gzip --archive=/tmp/recovery.archive.gz --nsFrom "$db.*" --nsTo "$restoredDb.*" | Out-Null
    $timer.Stop()
    $after = (Docker-Checked exec $target mongosh --quiet $restoredDb --eval $inventoryQuery) -join ''
    $restored = (Docker-Checked exec $target mongosh --quiet $restoredDb --eval $snapshotQuery) -join ''
    if ($before -cne $after) {
        $left = $before | ConvertFrom-Json
        $right = $after | ConvertFrom-Json
        Compare-Object ($left | ForEach-Object { $_ | ConvertTo-Json -Compress }) ($right | ForEach-Object { $_ | ConvertTo-Json -Compress }) | Out-Host
        throw 'Restored inventory differs from source'
    }
    if ($snapshot -cne $restored) { throw 'Restored business records differ from source' }
    $data = $restored | ConvertFrom-Json
    if (-not $data.guest -or -not $data.invitation -or -not $data.rsvp) { throw 'Expected business records missing' }
    $second = Start-Api $restoredApi $target $restoredDb
    $login = Post-Json "$second/api/auth/login" @{ email=$email; password='SmokeTest123!' }
    if (-not $login.token) { throw 'Restored account cannot log in' }
    $guestAccess = Invoke-RestMethod "$second/api/invitations/public/$($data.invitation.slug)/guest-token/$($data.guest.invitationToken)"
    if (-not $guestAccess.guestSessionToken) { throw 'Restored guest access failed' }
    $public = Invoke-RestMethod "$second/api/invitations/public/$($data.invitation.slug)" -Headers @{Authorization="Bearer $($guestAccess.guestSessionToken)"}
    if ($public.invitation.slug -ne $data.invitation.slug) { throw 'Restored invitation cannot be loaded' }
    Write-Host "Recovery: records and indexes identical; restored login and invitation OK; archive/restore $($timer.Elapsed.TotalSeconds.ToString('F2')) s, $((Get-Item -LiteralPath $archive).Length) bytes"

    Docker-Checked stop $target | Out-Null
    Wait-Status "$second/ready" 503
    Wait-Status "$second/health" 200
    Docker-Checked start $target | Out-Null
    Wait-Status "$second/ready" 200
    Write-Host 'Readiness: 503 on Mongo loss, health 200, readiness 200 after recovery. PASS'
} finally {
    foreach ($name in $created) { & docker rm -f -v $name | Out-Null }
    if ($networkCreated) { & docker network rm $network | Out-Null }
    if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
}
