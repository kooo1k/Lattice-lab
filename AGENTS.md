# Rules for every agent working on Lattice

Lattice turns messy long-tail market data (Bitcoin, tokenized stocks, Solana tokens, US macro and liquidity) into tested answers, without the user writing code or cleaning data. Its only opinion is statistical: every result carries its uncertainty and an honest verdict. Built for the Long Tail hackathon (CoinGecko API x Superteam, Analytics track). Submission: by midday 15 Dec 2026 (hard deadline 23:59 UTC).

Read these before writing code:
1. `docs/ARCHITECTURE.md`: stack, folders, data flow, modes.
2. `contracts/`: shared types and API. Changes need a stated exception (see below).
3. Your brief in `docs/briefs/`.
4. `docs/DEMO.md`: the 3-minute demo. If a task does not serve the demo, it is not urgent.
5. `docs/design/README.md`: the current design (v4) and the chart rules.

## Ownership
| Area | Owner |
| --- | --- |
| `apps/web/` | Frontend agent (Claude Code) |
| `services/quant/` | Quant agent (Codex) |
| In `services/api/app/`: `model_inputs.py`, `compass_inputs.py`, `actions.py`, `auth.py`, `hypotheses.py`, `source_calls.py`, `pool_inputs.py` and their tests | Quant agent (Codex) |
| `services/data/` and the rest of `services/api/` | Data agent (Gemini) |
| `contracts/`, root files, `docs/`, CI, deploy config | Lead (the owner) |

- Edit only what you own. If a file you don't own blocks you, describe the change in your report instead of editing it.
- A **one-time exception** is permission from the lead, written in your prompt, to edit one named file or folder for one task. Use it for that task only and list the files you changed in your report.
- Shared `services/api/` files (`studies.py`, `provider.py`, `main.py`): the data agent owns them; the quant agent may add only router includes or narrowly scoped hooks when its prompt says so. Both agents keep each other's changes when merging.

## Contracts
- `contracts/ts/index.ts`, `contracts/python/lattice_contracts/models.py` and `contracts/fixtures/` change only through an exception. Fixtures are regenerated, never edited by hand.
- Use a plain-language `params.label` and a separate `params.methodName` and method detail. Include provenance and report the available statistics, uncertainty, verdict, and finding. Preserve the existing wire shape when adding result metadata.

## Units and labels
- Yields and rates change in **basis points** (first differences x 100). Prices and tokenized assets in **percent log returns**. Levels such as reserves in **percent change**. A yield is never a percent change.
- Transformed study inputs carry a `unit` per series in the JSON-encoded `params.seriesMetadata`. The frontend uses units to group panes.
- No API paths, function names or model jargon in labels. Method names belong in `methodName`.

## Modes
- `LATTICE_FIXTURES=1`: answers from recorded responses and fixtures (results labelled sample).
- `LATTICE_FIXTURES=0`: live adapters (CoinGecko, FRED).
- `LATTICE_SNAPSHOT=1`: read-only replay of a captured demo snapshot, labelled with its capture time.

## Ports
- Frontend: web on 3000, fixture API on 8000.
- Data agent: its API on 8001 while developing.
- Quant agent: no server.

## Git
- One branch per agent: `agent/frontend`, `agent/quant`, `agent/data`. Never push to `main`; never use `--force` or `reset --hard`.
- Commit message: `[TASK-ID] short description`. One commit per task; push after each task.
- Start every round with `git merge main`. In a conflict in a file you don't own, keep `main`'s version.
- `/data/` (databases, Parquet, snapshots, results) is never committed.
- Commits carry no AI co-author trailer.

## Data honesty
- Never invent market data. Use recorded responses or fixtures labelled `sample: true`.
- Every number shown carries `Provenance` (source, endpoint, fetch time, cleaning). Never drop it.
- Show "Data by CoinGecko API" wherever CoinGecko data appears.
- Never present a weak result as strong. When data is unavailable, say why instead of filling the gap.

## Secrets
- Never print, log or commit keys. Keys live only in `.env` (git-ignored) locally and as Fly.io secrets in deployment.
- Read keys from the environment variables in `.env.example`.

## Quality
- Use type hints, `ruff`, and `pytest`. The API Docker image uses Python 3.12. The web app uses strict TypeScript, ESLint, and Vitest.
- Every quant method has a test against a reference (statsmodels, scipy or arch).
- While iterating, run the tests for the module you change; run the full suite once before pushing.
- Few, mainstream dependencies.

## When unsure
Pick the simplest option that satisfies the contract and the demo, note it in your report, and keep going.
