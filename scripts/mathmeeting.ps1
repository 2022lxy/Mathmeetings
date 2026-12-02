$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    if ($args.Count -gt 0 -and $args[0] -eq 'start') {
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        & npm.cmd start
    } else {
        & node scripts/compose.mjs @args
    }
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
