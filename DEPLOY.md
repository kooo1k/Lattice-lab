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

Fly terminates TLS before forwarding requests to Uvicorn. The Fly process enables proxy headers and accepts them from the proxy's IPv4 range. After sharing a study, check both the decoded Blink target and its action response over the public host.

```powershell
$studyId = Read-Host 'Saved study ID from Share as Blink'
$action = "https://$flyApp.fly.dev/actions/study/$studyId"
(Invoke-RestMethod $action).icon
(Invoke-RestMethod $action -Method Post -ContentType 'application/json' -Body '{}').externalLink
```

Both URLs should start with `https://` and use the public API hostname.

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

## Deploying the web app

The web app is a Next.js 15 app in `apps/web`. It is a single pnpm package with its own `pnpm-lock.yaml`. It also reads two things from outside its folder, the shared types in `contracts/ts` and one recorded result in `contracts/fixtures`, so the build needs the whole repository, not only `apps/web`.

### Environment variables

The web app reads exactly these. Nothing else (no key, no secret) is read by the browser or the server.

| Variable | Where | Value |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | Vercel, Production and Preview | The API's public HTTPS origin, no trailing slash, e.g. `https://<fly-app>.fly.dev`. Required. It is inlined into the JavaScript at build time, so after changing it, redeploy. |
| `NEXT_DIST_DIR` | local only, optional | Build folder; set to `.next-build` to run a test build beside `pnpm dev`. Leave unset on Vercel. |

`apps/web/.env.development` sets `NEXT_PUBLIC_API_URL=http://localhost:8000` and is read only by `next dev`; `next build` ignores it. If the variable is not set at build time, every page says the deployment has no API address, and the landing page shows its recorded example.

### What must point at the public addresses

- **API calls**: every request goes to `NEXT_PUBLIC_API_URL`; nothing in the web app names localhost.
- **Browser origin on the API**: set the API's `CORS_ORIGINS` (Fly secret, see above) to the Vercel production origin, e.g. `https://<project>.vercel.app`, comma-separated if you add a custom domain. Without it the browser blocks every call.
- **Share as Blink / Solana Action links**: the API builds them from the address the request reached, so they carry the API's public host. Check after deploying (below) that the link inside starts with `https://`, not `http://` or `localhost`.
- **Copy as Python**: the scripts name the upstream providers (CoinGecko, FRED) directly, never the Lattice API or a local address.
- **Lab share link and wallet sign-in**: built from the page's own address (`window.location`), so they follow whichever domain serves the app.
- **Open Graph images**: the app sets a title and description only, no `og:image`, so there is no image address to configure.

### Vercel dashboard settings

New Project → import the GitHub repository, then:

| Setting | Value |
|---|---|
| Root Directory | `apps/web` |
| Include files outside the root directory in the Build Step | Enabled (the default; needed for `contracts/`) |
| Framework Preset | Next.js |
| Install Command | `pnpm install --frozen-lockfile` |
| Build Command | `pnpm build` |
| Output Directory | default (leave empty) |
| Node.js Version | 22.x |
| Environment Variables | `NEXT_PUBLIC_API_URL` = `https://<fly-app>.fly.dev` (Production and Preview) |

No `vercel.json` is needed: the redirects live in `next.config.ts`, and every page except `/app/[ws]` is static. The landing page re-reads its example from the API at most once an hour and falls back to the recorded example if the API does not answer.

### Check the deployment

```powershell
$web = Read-Host 'Vercel production origin, e.g. https://lattice.vercel.app'
Invoke-WebRequest "$web/" -UseBasicParsing | Select-Object StatusCode
Invoke-RestMethod "https://$flyApp.fly.dev/health"
```

Then open the site: the status bar shows the data mode (Snapshot or live), the Weekend gap model fits, and Share as Blink returns a `https://dial.to/?action=solana-action%3Ahttps%3A%2F%2F…` link. The demo path runs end to end against the deployment, writing only to the `qa` research ledger:

```powershell
cd apps/web
$env:E2E_BASE_URL = $web
pnpm e2e e2e/demo-path.spec.ts
Remove-Item Env:E2E_BASE_URL
```
