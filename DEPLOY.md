# Deploy the API on Fly.io from Windows

Run these PowerShell commands from the repository root. Use one Fly Machine in the same region as `lattice_data`. The snapshot, shared results, and research ledger live on that Machine’s `/data` volume. [Fly Volumes](https://fly.io/volumes/)

## Create the app and volume

```powershell
Invoke-RestMethod https://fly.io/install.ps1 | Invoke-Expression
$env:Path = "$HOME\.fly\bin;$env:Path"
fly auth login
$flyApp = Read-Host 'Globally unique Fly app name'
$flyRegion = 'sin'
fly launch --no-deploy --copy-config --name $flyApp --region $flyRegion
fly volumes list --app $flyApp
```

If the list has no `lattice_data` volume in the selected region, create it. Fly Launch can provision the volume itself when it reads the mount configuration. [Fly Launch reference](https://docs.fly.io/flyctl/cmd/fly_launch)

```powershell
fly volumes create lattice_data --app $flyApp --region $flyRegion --size 1
```

## Set secrets and start the Machine

Enter the two upstream credentials at the masked prompts. Set the public frontend origin to enable browser calls. Keep credentials in Fly secrets. [Fly secrets reference](https://docs.fly.io/flyctl/cmd/fly_secrets_set)

```powershell
$cg = Read-Host 'CoinGecko API key' -AsSecureString
fly secrets set --stage --app $flyApp "COINGECKO_API_KEY=$([Net.NetworkCredential]::new('', $cg).Password)"
$fred = Read-Host 'FRED API key' -AsSecureString
fly secrets set --stage --app $flyApp "FRED_API_KEY=$([Net.NetworkCredential]::new('', $fred).Password)"
Remove-Variable cg,fred
$webOrigin = Read-Host 'Frontend HTTPS origin, without a trailing slash'
fly secrets set --stage --app $flyApp "CORS_ORIGINS=$webOrigin"
fly deploy --app $flyApp --ha=false
```

## Upload the snapshot and check the API

The first deploy starts the Machine so SFTP has a destination. To package the repo’s recorded snapshot, run the capture command below. Omit `--recorded` to capture live data with credentials already loaded into your local environment. [Fly SFTP upload reference](https://flyio-landing.fly.dev/docs/flyctl/ssh-sftp-put/)

```powershell
$env:PYTHONPATH = 'contracts/python;services/quant;services/data;services/api'
.venv/Scripts/python.exe services/api/capture_demo_snapshot.py --recorded
$snapshot = (Resolve-Path '.\data\demo-snapshot.json.gz').Path
fly ssh sftp put $snapshot /data/demo-snapshot.json.gz --app $flyApp
fly ssh sftp put "$snapshot.regimes.json" /data/demo-snapshot.json.gz.regimes.json --app $flyApp
fly deploy --app $flyApp --ha=false
Invoke-RestMethod "https://$flyApp.fly.dev/health"
```

Expect `ok` to be true and `fixtures` to be false. Use the same app and volume for subsequent deploys.

## Keep the judging Machine warm

Deploy with `--ha=false` and use `fly machine list --app $flyApp` to verify
that exactly one Machine is running in the volume's region.

`fly.toml` sets `auto_stop_machines = "off"` and `min_machines_running = 1`.
Disabling auto-stop keeps the Machine running between visits. Fly applies the
minimum only when auto-stop or suspension is enabled. After deploying or
switching modes, open the demo pages once before judging so the startup cache
has time to warm. [Fly app configuration](https://docs.fly.io/reference/configuration/#the-http-service-section)

## Study capacity on one Machine

`fly.toml` allocates two shared CPUs and 2 GB RAM to one Uvicorn worker. That
process admits two active study jobs and six waiting jobs. Fly Proxy uses HTTP
request concurrency with a soft limit of 16 and a hard limit of 32, leaving
ingress capacity for `/health` and other lightweight routes during bursts.
[Fly app configuration](https://docs.fly.io/reference/configuration/)

Study requests can return `503 study_queue_full` with `Retry-After: 5` or
`504 study_timeout` with `Retry-After: 10` after 45 seconds, including queue
time. An ongoing computation keeps its slot until it finishes. A queued job
whose client timed out skips computation when a worker reaches it. Startup
precompute and scheduled refresh share the bounded study pool. The health
check can respond while the cache warms.

## Switch to snapshot mode during judging

Setting the mode restarts the Machine. The API reads `/data/demo-snapshot.json.gz` and reports `dataMode: snapshot` and `snapshotAt` on `/health`.

```powershell
fly secrets set --app $flyApp LATTICE_SNAPSHOT=1
Invoke-RestMethod "https://$flyApp.fly.dev/health"
```

Return to live mode after upstream service recovers.

```powershell
fly secrets unset --app $flyApp LATTICE_SNAPSHOT
Invoke-RestMethod "https://$flyApp.fly.dev/health"
```
