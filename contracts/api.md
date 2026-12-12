# API

Base URL: `NEXT_PUBLIC_API_URL`. JSON, camelCase. Types in `contracts/ts/index.ts` and `contracts/python/lattice_contracts/models.py`. Changes need an exception from the lead.
Domain errors use `{ error: { code, message } }`. Insufficient data returns 422; invalid parameters and collinearity refusals return 400. FastAPI request validation uses its standard 422 response. Public Solana Actions use `{ message }` for missing results.

| Method | Path | Purpose | Status |
| --- | --- | --- | --- |
| GET | `/health` | Health and mode | Built |
| GET | `/instruments` | Instruments | Built |
| GET | `/series` | Series with provenance (`ids, field, freq, from, to`) | Built |
| GET | `/studies` | Full study catalogue | Built |
| GET | `/demo/studies` | Request bodies for the four demo studies warmed at startup | Built |
| POST | `/studies/run` | Run one study (`studyId, params, range`) | Built |
| POST | `/studies/run-batch` | Run several | Built |
| POST | `/studies/share` | Save the submitted `StudyResult`; returns `id` and `blinkUrl` | Built |
| GET | `/studies/shared/{id}` | Public JSON for a saved study snapshot | Built |
| POST | `/studies/rerun` | Return the archived result for `reproducibilityKey`, with its original numbers | Built |
| GET | `/ledger` | Workspace research ledger (`workspaceId`, `limit`, `before`) | Built |
| POST | `/hypothesis/parse` | Claim to editable spec | Built |
| POST | `/hypothesis/run` | Run the test battery | Built |
| GET | `/hypothesis/{id}` | Saved hypothesis result | Built |
| GET | `/portfolio/{wallet}` | Holdings priced via CoinGecko onchain | Built |
| GET | `/onchain/screen` | Pool screen | Built |
| GET | `/sources` | Checked-in source-status fixture in live and fixture modes; snapshot age and capture time in snapshot mode | Built |
| GET | `/sources/calls` | Recent CoinGecko and FRED requests and their consumers, optionally filtered by `screen`; snapshot replay is labelled | Built |
| POST | `/auth/solana` | Verify an ed25519-signed message; session token | Built |
| GET, POST | `/actions/hypothesis/{id}`, `/actions/study/{id}` | GET returns the Blink metadata; POST returns an `external-link` to the saved result page | Built |
| GET | `/actions/icon.svg` | Blink icon | Built |
| GET | `/actions.json` | Solana Actions rules file | Built |
| GET | `/results/{id}`, `/study-results/{id}` | Public read-only HTML pages for a saved hypothesis and study, respectively | Built |

Study ids: the catalogue from `GET /studies` is the source of truth.

`/studies/run` and `/studies/run-batch` accept a top-level `workspaceId`.
New study results carry `params.workspaceQ`, `params.workspaceTestCount`,
and `params.reproducibilityKey`. The workspace correction uses the primary
p-value from each distinct computed test. Results retain their own p and q values.
