# Lattice API Load Test (QA-06)

Simulates **20 concurrent judge sessions for 5 minutes** opening each workspace (Weekend gap, Macro liquidity, On-chain Solana / Derivatives / Events, Backtest), switching tokenized-stock assets (`nvdax`, `tslax`, `aaplx`, `spyx`), running studies, opening the research ledger, and fetching Copy-as-Python scripts.

All study runs use `workspaceId="loadtest"` (configurable via `LATTICE_LOADTEST_WORKSPACE`) so production ledgers (`weekend`, `macro`, `default`) are never touched.

## Install Locust

```powershell
.venv\Scripts\pip.exe install locust
```

## Run (20 concurrent users, 5 minutes, headless)

PowerShell:
```powershell
$env:LATTICE_LOADTEST_URL = "https://<your-api>.fly.dev"
$env:LATTICE_LOADTEST_WORKSPACE = "loadtest"
.venv\Scripts\locust.exe -f services/api/loadtest/locustfile.py --host $env:LATTICE_LOADTEST_URL -u 20 -r 4 -t 5m --headless
```

Bash / Linux / macOS:
```bash
LATTICE_LOADTEST_URL="https://<your-api>.fly.dev" \
locust -f services/api/loadtest/locustfile.py --host "$LATTICE_LOADTEST_URL" -u 20 -r 4 -t 5m --headless
```

## Interactive Web UI (optional)

```powershell
.venv\Scripts\locust.exe -f services/api/loadtest/locustfile.py --host "http://127.0.0.1:8000"
```
Then open `http://localhost:8089`, set **20 users**, **spawn rate 4**, and **run time 5m**.
