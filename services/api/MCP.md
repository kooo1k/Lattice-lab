# Lattice research connector

Run a local stdio process alongside an existing Lattice API. The connector uses the API's configured data mode and research ledger. It has no model, market credentials or trading functions. It sends your study inputs to the configured API. Your MCP client controls how it handles returned data.

## Local setup

From the repository root, use Python 3.12 and install the optional connector dependencies.

```powershell
py -3.12 -m venv .venv
.venv/Scripts/python.exe -m pip install -r services/api/requirements-mcp.txt
```

For a local fixture API, follow the [repository setup](../../README.md#setup) and use port 8000. The connector expects an API that supports recording and replay. A static website alone cannot supply these operations.

For clients using the mcpServers format, replace the two absolute paths and the example workspace below. Other stdio clients take the same command, arguments and environment separately.

```json
{
  "mcpServers": {
    "lattice": {
      "command": "C:/path/to/lattice/.venv/Scripts/python.exe",
      "args": ["C:/path/to/lattice/services/api/research_mcp.py"],
      "env": {
        "LATTICE_API_URL": "http://127.0.0.1:8000",
        "LATTICE_MCP_WORKSPACE": "research-demo"
      }
    }
  }
}
```

Use a trusted, isolated API. A workspace name groups related tests for multiple-testing correction. Anyone with API access and the same name may see that history. Keep the same workspace for related experiments. Use a separate workspace for fixtures. Avoid confidential inputs on shared demo infrastructure.

## Try a study

> Find the IDs for Bitcoin and the 10-year TIPS yield. Inspect coverage from 2025-12-11 to 2026-12-11. Estimate Bitcoin sensitivity to changes in real yields with five HAC lags. Show units, the interval, sample status and sources. Then look up the run in my history and reproduce it.

- `discover_series` and `inspect_series` show catalog metadata and coverage. Series coverage does not certify publication-time availability.
- `estimate_relationship` records a regression with one to six distinct drivers. The analyst selects the sample and lag count. Dates denote midnight UTC cutoffs.
- `measure_stability` records a beta or correlation comparison between adjacent windows. Window length counts aligned observations. Repeated exploratory comparisons deserve additional scrutiny.
- `research_history` retrieves ledger entries, with one entry per distinct variant and data hash. Each run ID belongs to the configured workspace.
- `reproduce_study` checks the current ledger entry, recomputes a supported study and increments the replay count. Inspect rerunComparison for changes in data, code and individual outputs.

The [MCP Apps](https://apps.extensions.modelcontextprotocol.io/api/documents/overview.html) evidence view renders estimates, model checks and provenance in compatible hosts. Rescaling a coefficient multiplies the estimate and confidence limits by a specified change, holding other inputs fixed. It makes no new API request. Clients without app support receive the structured evidence as well.

## Verify

Install the root requirements and the connector dependencies in the same environment. From the repository root run the following commands.

```powershell
$env:PYTHONPATH="contracts/python;services/quant;services/data;services/api"
.venv/Scripts/python.exe -m pytest -q services/api/tests/test_research_mcp.py
```
