# Run this in a dedicated PowerShell window. Point HTTPS Funnel at http://127.0.0.1:8080.
# Ctrl+C stops the foreground server and the restart loop.
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../..')).Path
$runtime = 'C:\Users\Je Koh\lattice-runtime'
$python = Join-Path $repo '.venv\Scripts\python.exe'
$envFile = Join-Path $repo '.env'
foreach ($required in @($python, $envFile)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "Required file is missing: $required"
    }
}

New-Item -ItemType Directory -Path $runtime -Force | Out-Null
foreach ($name in @('demo-snapshot.json.gz', 'demo-snapshot.json.gz.regimes.json')) {
    $destination = Join-Path $runtime $name
    if (-not (Test-Path -LiteralPath $destination -PathType Leaf)) {
        Copy-Item -LiteralPath (Join-Path $repo "data\$name") -Destination $destination
    }
}

# mounted_app creates the ledger and shared-results databases under LATTICE_DATA_DIR.
$env:PYTHONPATH = (@('contracts\python', 'services\data', 'services\quant', 'services\api') |
        ForEach-Object { Join-Path $repo $_ }) -join ';'
$env:LATTICE_FIXTURES = '0'
$env:LATTICE_SNAPSHOT = '1'
$env:LATTICE_DATA_DIR = $runtime
$env:LATTICE_SNAPSHOT_PATH = Join-Path $runtime 'demo-snapshot.json.gz'
$env:LATTICE_RATE_LIMIT_ENABLED = '1'
$env:LATTICE_RATE_LIMIT_STUDIES = '240'
$env:LATTICE_RATE_LIMIT_WINDOW_SECONDS = '60'
$env:LATTICE_STUDY_WORKERS = '2'
$env:LATTICE_STUDY_MAX_QUEUE = '6'
$env:LATTICE_STUDY_TIMEOUT_SECONDS = '45'
$env:OPENBLAS_NUM_THREADS = '1'
$env:OMP_NUM_THREADS = '1'
$env:CORS_ORIGINS = 'https://latticelab.vercel.app,https://lattice-eight-sooty.vercel.app'
$env:LATTICE_ALLOWED_ORIGINS = $env:CORS_ORIGINS
$env:FORWARDED_ALLOW_IPS = '127.0.0.1'
# Uvicorn sets request.client from the loopback proxy. Disable the app's Fly header lookup.
$env:LATTICE_TRUST_PROXY = '0'
$env:PYTHONIOENCODING = 'utf-8'

$uvicornArgs = @('-m', 'uvicorn', 'app.actions:mounted_app', '--factory',
    '--env-file', $envFile, '--host', '127.0.0.1', '--port', '8080', '--workers', '1',
    '--proxy-headers', '--forwarded-allow-ips', '127.0.0.1', '--timeout-keep-alive', '5', '--no-access-log')
$log = Join-Path $runtime ('api-{0}.log' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
Write-Host "Lattice API log: $log"

$previousEncoding = [Console]::OutputEncoding
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Push-Location -LiteralPath $repo
try {
    while ($true) {
        Add-Content -LiteralPath $log -Encoding UTF8 -Value "$(Get-Date -Format o) Starting Uvicorn"
        # Windows PowerShell wraps native stderr as errors, including Uvicorn's normal startup logs.
        $ErrorActionPreference = 'Continue'
        & $python @uvicornArgs 2>&1 | ForEach-Object {
            Add-Content -LiteralPath $log -Encoding UTF8 -Value $_.ToString()
        }
        $exitCode = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        Add-Content -LiteralPath $log -Encoding UTF8 -Value "$(Get-Date -Format o) Uvicorn exited ($exitCode). Restarting in 3 seconds."
        Start-Sleep -Seconds 3
    }
} finally {
    Pop-Location
    [Console]::OutputEncoding = $previousEncoding
}
