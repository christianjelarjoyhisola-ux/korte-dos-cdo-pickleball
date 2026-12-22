$ErrorActionPreference = "Stop"

node tools/run-checks.mjs
if ($LASTEXITCODE -ne 0) {
  throw "Checks failed. The site was not deployed."
}

function Read-EnvFile($Path) {
  $envMap = @{}
  if (-not (Test-Path $Path)) { return $envMap }
  Get-Content $Path | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#")) { return }
    $idx = $line.IndexOf("=")
    if ($idx -lt 1) { return }
    $envMap[$line.Substring(0, $idx)] = $line.Substring($idx + 1)
  }
  return $envMap
}

$envMap = Read-EnvFile ".env.local"

if (-not $env:CLOUDFLARE_API_TOKEN -and $envMap["CLOUDFLARE_API_TOKEN"]) {
  $env:CLOUDFLARE_API_TOKEN = $envMap["CLOUDFLARE_API_TOKEN"]
}

if (-not $env:CLOUDFLARE_API_TOKEN) {
  Write-Host "No API token found; using Wrangler's saved OAuth login."
}

$projectName = if ($envMap["CLOUDFLARE_PAGES_PROJECT"]) { $envMap["CLOUDFLARE_PAGES_PROJECT"] } else { "korte-dos-cdo-pickleball" }
$branchName = if ($envMap["CLOUDFLARE_PAGES_BRANCH"]) { $envMap["CLOUDFLARE_PAGES_BRANCH"] } else { "main" }

$publicFiles = @(
  "_headers",
  "_worker.js",
  "manifest.webmanifest",
  "admin.webmanifest",
  "host.webmanifest",
  "pwa.js",
  "service-worker.js",
  "offline.html",
  "apple-touch-icon.png",
  "app-icon-192.png",
  "app-icon-512.png",
  "app-icon-maskable-512.png",
  "admin.html",
  "admin-notifications.js",
  "realtime-refresh.js",
  "live-board-updates.js",
  "admin-notifications.css",
  "admin.js",
  "ads.txt",
  "auth.js",
  "booking-balance.js",
  "c737b56c-ac91-406b-af7d-7d06f2ac775c.jpg",
  "CHANGELOG.md",
  "chart.min.js",
  "court-splash.jpg",
  "demand-campaign-booking.js",
  "f6b5eb3c-a6b6-49ce-981e-d9b127b67ba3.jpg",
  "host-balance-admin.js",
  "host-balance-payment.js",
  "host.html",
  "index.html",
  "korte-dos-logo.png",
  "korte-dos-logo.svg",
  "login.html",
  "open-play-live.html",
  "open-play-parity-ui.js",
  "open-play-rating.js",
  "open-play-rotation.js",
  "owner-intelligence.js",
  "play-manager.css",
  "play-manager.js",
  "player-live.css",
  "player-live.html",
  "player-live.js",
  "qrcode-LICENSE.txt",
  "qrcode.min.js",
  "script.js",
  "setup-db.js",
  "SETUP_NEW_SUPABASE.sql",
  "signature-view.html",
  "signature-view.png",
  "style.css",
  "supabase-config.js",
  "voucher-admin.js",
  "voucher-booking.js",
  "supabase.min.js"
)

New-Item -ItemType Directory -Force ".cf-pages-deploy" | Out-Null
foreach ($file in $publicFiles) {
  if (Test-Path $file) {
    Copy-Item -LiteralPath $file -Destination ".cf-pages-deploy" -Force
  }
}

npx wrangler@4.115.0 pages deploy ".cf-pages-deploy" --project-name $projectName --branch $branchName
if ($LASTEXITCODE -ne 0) {
  throw "Cloudflare Pages deploy failed with exit code $LASTEXITCODE."
}

Write-Host "Cloudflare Pages deployed."
