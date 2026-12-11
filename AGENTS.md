# Rules for every agent working on Lattice

Lattice turns messy long-tail market data (Bitcoin, tokenized stocks, Solana tokens, US macro and liquidity) into tested answers, without the user writing code or cleaning data. It is built for the Long Tail hackathon (CoinGecko API x Superteam, Analytics track). Submission deadline: 15 Dec 2026, 23:59 UTC.

Read these before writing code:
1. `docs/ARCHITECTURE.md`: stack, folders, data flow.
2. `contracts/`: the shared types and API. They are frozen.
3. Your own brief in `docs/briefs/`.
4. `docs/DEMO.md`: the 3-minute demo. If a task does not serve the demo, it is not urgent.

## Ownership
- Each agent owns only the folders its brief lists. Do not edit another agent's folders.
- `contracts/` belongs to the lead. To change it, stop and write the proposed change in `docs/contract-requests.md` with your agent name, the change, and why. Work around it with a local adapter until the lead merges it.

## Shared files (nobody but the lead edits these)
`Makefile`, root `requirements.txt`, `README.md`, `.env.example`, `.github/`, `contracts/`, `docs/` (except `docs/contract-requests.md`, where anyone may add a row).
- Python dependencies go in your own service's `requirements.txt` (`services/quant/requirements.txt` or `services/data/requirements.txt`).
- JavaScript dependencies go in `apps/web/package.json` only.
- Need a new environment variable? Add a row to `docs/contract-requests.md`.

## Ports
- Frontend agent: web on 3000, its own fixture API on 8000.
- Data agent: its API on 8001 while developing (`uvicorn ... --port 8001`).
- Quant agent: no server.

## Git
- One branch per agent: `agent/frontend`, `agent/quant`, `agent/data`. Never push to `main`.
- Commit message: `[TASK-ID] short description`, e.g. `[QE-04] rolling OLS with Newey-West errors`. Task IDs are in the backlog sheet.
- Small commits, often. Open a pull request when a task's acceptance criteria pass.
- At each sync, bring `main` into your branch (`git merge main`) before continuing. If a conflict appears in a file you do not own, keep the version from `main`.
- Pull request description: task IDs done, how to test, anything blocked.

## Data honesty
- Never invent market data. Development and tests use `contracts/fixtures/` (synthetic, labelled `"sample": true`) or recorded API responses saved under your own `fixtures/` folder.
- Every number shown to a user carries `Provenance` (source, endpoint, time). Never drop it.
- Show "Data by CoinGecko API" wherever CoinGecko data appears.
- Statistics must report uncertainty (intervals, p or q values) and a verdict. Never present a weak result as strong.

## Secrets
- Never commit keys. Read them from environment variables listed in `.env.example`.
- The sandbox you run in may not reach live APIs. Build against fixtures; the owner runs live tests.

## Quality
- Python: 3.11, type hints, `ruff` and `pytest`. TypeScript: strict mode, `eslint`, `vitest`.
- Every quant method has a test against a known reference result.
- Keep dependencies few and mainstream.

## When unsure
Choose the simplest option that satisfies the contract and the demo, note the choice in your pull request, and keep going. Do not stop to ask unless the contract itself is wrong.
