$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Join-Path $PSScriptRoot '..')

$secureKey = Read-Host 'Velisse TEST API key (sk_test_ or rk_test_)' -AsSecureString
$secureWebhook = Read-Host 'Velisse TEST webhook secret (whsec_; Stripe CLI listen --print-secret)' -AsSecureString
try {
    $env:VELISSE_SETUP_KEY = [System.Net.NetworkCredential]::new('', $secureKey).Password
    $env:VELISSE_SETUP_WEBHOOK = [System.Net.NetworkCredential]::new('', $secureWebhook).Password
    node scripts/connectVelisseTest.js
    if ($LASTEXITCODE -ne 0) { throw 'Velisse setup failed; .env was not changed unless setup reported success.' }
} finally {
    Remove-Item Env:VELISSE_SETUP_KEY -ErrorAction SilentlyContinue
    Remove-Item Env:VELISSE_SETUP_WEBHOOK -ErrorAction SilentlyContinue
    $secureKey.Dispose()
    $secureWebhook.Dispose()
}
