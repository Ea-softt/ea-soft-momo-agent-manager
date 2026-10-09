[CmdletBinding()]
param(
    [ValidatePattern('^[A-Za-z0-9_.-]+$')]
    [string]$SshUser = 'root',
    [ValidatePattern('^[A-Za-z0-9.-]+$')]
    [string]$Server = '104.248.239.23',
    [ValidatePattern('^/[A-Za-z0-9/_-]+$')]
    [string]$ServerDirectory = '/var/www/mom-manager',
    [switch]$ApplyUpdate,
    [switch]$LegacyPaymentsResolved
)

$ErrorActionPreference = 'Stop'
foreach ($command in @('ssh', 'scp', 'tar')) {
    if (-not (Get-Command $command -ErrorAction SilentlyContinue)) { throw "Install $command first." }
}
$sourceDirectory = Split-Path -Parent $PSScriptRoot
$files = @('gateway.mjs', 'server.mjs', 'start.mjs', 'admin.mjs', 'admin.test.mjs', 'hash-admin-password.mjs', 'package.json', 'billing.test.mjs',
    'check-paystack.mjs', 'remove-legacy-storage.mjs', 'README.md', 'ADMIN.md')
foreach ($file in $files) {
    if (-not (Test-Path -LiteralPath (Join-Path $sourceDirectory $file) -PathType Leaf)) { throw "Missing $file" }
}
$updateId = [Guid]::NewGuid().ToString('N')
$localStage = Join-Path ([IO.Path]::GetTempPath()) "momo-update-$updateId"
$remoteStage = "$($ServerDirectory.TrimEnd('/'))/.update-$updateId"
$destination = "$SshUser@$Server"
New-Item -ItemType Directory -Path $localStage | Out-Null
$archive = Join-Path $localStage 'gateway.tar.gz'
& tar -czf $archive -C $sourceDirectory @files
if ($LASTEXITCODE -ne 0) { throw 'Packaging failed.' }

# Upload only source code; never upload the local .env, payment data, or receipts.
$remoteScript = @'
#!/usr/bin/env bash
set -euo pipefail
app_dir="$1"
stage="$2"
apply="$3"
legacy_resolved="$4"
test -d "$app_dir"
test -f "$app_dir/.env"
cd "$stage"
tar -xzf gateway.tar.gz
node -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major<22 || (major===22 && minor<13)) { console.error("Node 22.13 or later is required."); process.exit(1); }'
npm test
node --env-file="$app_dir/.env" check-paystack.mjs
node --env-file="$app_dir/.env" --input-type=module -e 'const price=Number(process.env.MONTHLY_PRICE_PESEWAS || 550); if(process.env.PUBLIC_URL?.replace(/\/$/, "")!=="https://104.248.239.23/premium" || !Number.isSafeInteger(price) || price<1 || price>100000000) { console.error("Check PUBLIC_URL and MONTHLY_PRICE_PESEWAS in the server .env."); process.exit(1); }'
if [ "$apply" != 'yes' ]; then
  echo 'Staging and checks passed. The running backend has not changed.'
  exit 0
fi
if [ "$legacy_resolved" != 'yes' ]; then
  node --input-type=module -e 'const r=await fetch("http://127.0.0.1:8787/health",{signal:AbortSignal.timeout(5000)}); const body=await r.json(); if(!r.ok || body.paymentProtocol!=="stateless-v1") { console.error("Resolve outstanding legacy payments before switching backends, then use -LegacyPaymentsResolved. No process changed."); process.exit(1); }'
fi
command -v pm2 >/dev/null
# Inspect only this app's process settings; never print PM2 environment variables.
pm2 jlist | node --input-type=module -e 'let input=""; for await (const chunk of process.stdin) input+=chunk; const apps=JSON.parse(input).filter(p=>p.name==="mom-manager"); const root=process.argv[1]; if(apps.length!==1 || apps[0].pm2_env.pm_cwd!==root || ![root+"/start.mjs", root+"/server.mjs"].includes(apps[0].pm2_env.pm_exec_path)) { console.error("mom-manager must run start.mjs or server.mjs from the specified app directory. No process changed."); process.exit(1); }' "$app_dir"
files=(gateway.mjs server.mjs start.mjs admin.mjs admin.test.mjs hash-admin-password.mjs package.json billing.test.mjs check-paystack.mjs remove-legacy-storage.mjs README.md ADMIN.md)
backup="$stage/previous-code"
mkdir "$backup"
for file in "${files[@]}"; do
  if [ -f "$app_dir/$file" ]; then cp -p "$app_dir/$file" "$backup/$file"; fi
done
rollback() {
  echo 'Update failed. Restoring previous code and restarting mom-manager.' >&2
  for file in "${files[@]}"; do
    if [ -f "$backup/$file" ]; then cp -p "$backup/$file" "$app_dir/$file"; fi
  done
  cd "$app_dir"
  pm2 restart mom-manager --update-env || true
}
trap rollback ERR
pm2 stop mom-manager
for file in "${files[@]}"; do cp "$stage/$file" "$app_dir/$file"; done
cd "$app_dir"
pm2 restart mom-manager --update-env
ready=no
for attempt in {1..15}; do
  if node --input-type=module -e 'const response=await fetch("http://127.0.0.1:8787/health",{signal:AbortSignal.timeout(2000)}); const body=await response.json(); if(!response.ok || body.paymentProtocol!=="stateless-v1" || body.paymentVerification!=="hosted-page-v2") process.exit(1);' 2>/dev/null; then ready=yes; break; fi
  sleep 1
done
test "$ready" = yes
node --input-type=module -e 'const response=await fetch("https://104.248.239.23/premium/health",{signal:AbortSignal.timeout(15000)}); const body=await response.json(); if(!response.ok || body.paymentProtocol!=="stateless-v1" || body.paymentVerification!=="hosted-page-v2") { console.error("Public health check failed."); process.exit(1); } console.log(JSON.stringify(body));'
trap - ERR
echo 'Backend updated. Only mom-manager was restarted. Existing .env and old storage were preserved.'
'@
$scriptFile = Join-Path $localStage 'update.sh'
[IO.File]::WriteAllText($scriptFile, $remoteScript.Replace("`r`n", "`n"), [Text.UTF8Encoding]::new($false))
& ssh $destination "test -d '$ServerDirectory' && mkdir '$remoteStage'"
if ($LASTEXITCODE -ne 0) { throw 'Could not create the staging directory.' }
& scp $archive $scriptFile "${destination}:$remoteStage/"
if ($LASTEXITCODE -ne 0) { throw 'Upload failed. The running backend has not changed.' }
$applyMode = if ($ApplyUpdate) { 'yes' } else { 'no' }
$legacyMode = if ($LegacyPaymentsResolved) { 'yes' } else { 'no' }
& ssh $destination "bash '$remoteStage/update.sh' '$ServerDirectory' '$remoteStage' '$applyMode' '$legacyMode'"
if ($LASTEXITCODE -ne 0) { throw "Server update/checks failed. Inspect $remoteStage on the server." }
Write-Host "Server staging directory: $remoteStage"
if (-not $ApplyUpdate) {
    Write-Host 'For an existing stateless backend, rerun with -ApplyUpdate. A legacy upgrade also requires -LegacyPaymentsResolved.'
}
