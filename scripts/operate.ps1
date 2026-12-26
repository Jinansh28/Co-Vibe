# Runs one operator command with secrets that Windows encrypts for this user on this computer.
#   .\scripts\operate.ps1 -Target staging -Save        asks for the secrets and saves them
#   .\scripts\operate.ps1 -Target staging backup       runs a command of scripts/operate.ts
param(
  [Parameter(Mandatory)][string]$Target,
  [switch]$Save,
  [Parameter(Position = 0)][string]$Command,
  [string]$File,
  [string]$ProjectRef
)
$ErrorActionPreference = 'Stop'
if ($Target -notmatch '^[a-z]+$') { throw 'The target is not a name' }
$dir = Join-Path $env:USERPROFILE '.covibe'
$store = Join-Path $dir "$Target.clixml"
$prefix = $Target.ToUpperInvariant()
$names = 'DATABASE_URL', 'DATABASE_CA_FILE', 'SUPABASE_PUBLISHABLE_KEY', 'BACKUP_EMAIL', 'BACKUP_PASSWORD', 'BACKUP_PASSPHRASE', 'BACKUP_FOLDERS' |
  ForEach-Object { "${prefix}_$_" }
$names += 'CLOUDFLARE_ANALYTICS_TOKEN'
# A program cannot pass the bot check of production without a server key. Use an own key for backups,
# so that it can be revoked alone. It is as powerful as DATABASE_URL, which is saved here as well.
if ($Target -eq 'production') { $names += 'PRODUCTION_SUPABASE_SECRET_KEY' }

if ($Save) {
  $saved = @{}
  if (Test-Path -LiteralPath $store) { $saved = Import-Clixml -LiteralPath $store }
  Write-Host 'Nothing that you type is shown. Press Enter to keep a saved value.'
  foreach ($name in $names) {
    $value = Read-Host $name -AsSecureString
    if ($value.Length) { $saved[$name] = $value }
  }
  New-Item -ItemType Directory -Force $dir | Out-Null
  $saved | Export-Clixml -LiteralPath $store
  Write-Host "Saved, encrypted for this Windows user: $store"
  exit 0
}

if (-not (Test-Path -LiteralPath $store)) { throw "Nothing is saved for $Target. Run this with -Save first" }
$saved = Import-Clixml -LiteralPath $store
$needed = $names
if ($Command -like 'account:*') {
  # The server key can change every account, so it is typed each time for these commands.
  $saved["${prefix}_SUPABASE_SECRET_KEY"] = Read-Host "${prefix}_SUPABASE_SECRET_KEY" -AsSecureString
  $needed = @("${prefix}_SUPABASE_SECRET_KEY")
}
$root = Split-Path $PSScriptRoot
try {
  foreach ($name in $needed) {
    if ($saved[$name]) { [Environment]::SetEnvironmentVariable($name, [Net.NetworkCredential]::new('', $saved[$name]).Password) }
  }
  $options = @($Command, "--target=$Target")
  if ($File) { $options += "--file=$File" }
  if ($ProjectRef) { $options += "--project-ref=$ProjectRef" }
  if ($Command -eq 'backup' -and [Environment]::GetEnvironmentVariable("${prefix}_BACKUP_FOLDERS") -match 'OneDrive' -and
    -not (Get-Process OneDrive -ErrorAction SilentlyContinue)) {
    Write-Warning 'OneDrive is not running. The second copy stays on this computer until it is.'
  }
  Push-Location $root
  & node --experimental-strip-types --no-warnings scripts/operate.ts @options
  $code = $LASTEXITCODE
} finally {
  Pop-Location
  foreach ($name in $needed) { [Environment]::SetEnvironmentVariable($name, $null) }
}
exit $code
