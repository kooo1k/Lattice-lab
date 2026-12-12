# API

Base URL: `NEXT_PUBLIC_API_URL`. JSON, camelCase. Types in `contracts/ts/index.ts` and `contracts/python/lattice_contracts/models.py`. Changes need an exception from the lead.
Errors: `{ error: { code, message } }`. A study that cannot run returns 422 with a plain reason (for example `insufficient_data` with the minimum sample, or a collinearity refusal).

| Method | Path | Purpose | Status |
| --- | --- | --- | --- |
| GET | `/health` | Health and mode | Built |
| GET | `/instruments` | Instruments | Built |
| GET | `/series` | Series with provenance (`ids, field, freq, from, to`) | Built |
| GET | `/studies` | Full study catalogue | Built |
| POST | `/studies/run` | Run one study (`studyId, params, range`) | Built |
| POST | `/studies/run-batch` | Run several | Built |
| POST | `/studies/share` | Save any result; returns a Blink URL | Built |
| POST | `/studies/rerun` | Re-run from a reproducibility key | Planned |
| GET | `/ledger` | Research ledger | Planned |
| POST | `/hypothesis/parse` | Claim to editable spec | Built |
| POST | `/hypothesis/run` | Run the test battery | Built |
| GET | `/hypothesis/{id}` | Saved hypothesis result | Built |
| GET | `/portfolio/{wallet}` | Holdings priced via CoinGecko onchain | Built |
| GET | `/onchain/screen` | Pool screen | Built |
| GET | `/sources` | Source health | Built (verify) |
| GET | `/sources/calls` | Recent CoinGecko and FRED calls | Built |
| POST | `/auth/solana` | Verify an ed25519-signed message; session token | Built |
| GET, POST | Solana Actions routes (see `services/api/app/actions.py`) | Blink metadata and action | Built (verify exact paths) |
| GET | `/actions.json` | Solana Actions rules file | Built |

Study ids: the catalogue from `GET /studies` is the source of truth.
