"""Generate synthetic fixtures (sample: true) that conform to the contracts.

Run from the repo root: python scripts/make_fixtures.py
Every fixture is validated against lattice_contracts before it is written, so the
frontend and the API agree on shapes from day one. Numbers are synthetic, not market data.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "contracts" / "python"))
from lattice_contracts.models import (HypothesisResult, HypothesisSpec, Instrument, SourceHealth,  # noqa: E402
                                      StudyDef, StudyResult)

OUT = ROOT / "contracts" / "fixtures"
OUT.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(7)
NOW = datetime(2026, 12, 11, 14, 31, tzinfo=timezone.utc)
iso = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
DAYS = [NOW - timedelta(days=364 - i) for i in range(365)]


def prov(source="derived", endpoint="lattice_quant", cleaning=None):
    return {"source": source, "endpoint": endpoint, "fetchedAt": iso(NOW), "asOf": iso(NOW),
            "cleaning": cleaning or [], "sample": True}


def write(name, model, obj, many=False):
    if many:
        data = [model.model_validate(o).model_dump(by_alias=True, mode="json") for o in obj]
    else:
        data = model.model_validate(obj).model_dump(by_alias=True, mode="json")
    (OUT / f"{name}.json").write_text(json.dumps(data, indent=1), encoding="utf-8")


def sig(i, c, w):
    return 1 / (1 + np.exp(-(i - c) / w))


inst = [
    ("btc", "BTC", "Bitcoin", "crypto", "24x7", {"coingecko": "bitcoin"}),
    ("eth", "ETH", "Ether", "crypto", "24x7", {"coingecko": "ethereum"}),
    ("sol", "SOL", "Solana", "crypto", "24x7", {"coingecko": "solana"}),
    ("nvdax", "NVDAx", "Tokenized NVIDIA", "tokenized_stock", "24x7", {"underlying": "NVDA"}),
    ("tslax", "TSLAx", "Tokenized Tesla", "tokenized_stock", "24x7", {"underlying": "TSLA"}),
    ("us10y_real", "US10Y_real", "10-year TIPS yield", "rate", "release", {"fred": "DFII10"}),
    ("reserves", "Reserves", "Bank reserves at the Fed", "liquidity", "release", {"fred": "WRESBAL"}),
]
write("instruments", Instrument, [{"id": a, "symbol": b, "name": c, "assetClass": d, "calendar": e, "ids": f}
                                  for a, b, c, d, e, f in inst], many=True)

defs = [
    ("rolling_beta", "Rolling beta with HAC errors", "time_series", "pane", "How much does Y move per unit of X right now?", "OLS · Newey-West · 95% CI"),
    ("regime_shading", "Regime shading", "overlay", "overlay", "Which market state was in force on each day?", "3-state Markov-switching"),
    ("regime_scatter", "Regime-split sensitivity", "lens", "lens", "Is the sensitivity different in stressed periods?", "OLS by regime · Chow test"),
    ("corr_surface", "Correlation term-structure surface", "lens", "lens", "How does the link differ across horizons and time?", "rho_w(t), w = 7..180D"),
    ("granger", "Granger causality", "test", "test", "Does X help forecast Y beyond Y's own past?", "VAR lag by BIC · F-test"),
    ("weekend_gap", "Weekend gap", "lens", "lens", "Does weekend tokenized trading predict Monday's open?", "OLS · walk-forward hit rate"),
]
write("studies", StudyDef, [{"id": a, "name": b, "category": c, "placement": d, "question": e, "method": f,
                             "inputs": [{"name": "x", "kind": "instrument", "default": "us10y_real"},
                                        {"name": "y", "kind": "instrument", "default": "btc"},
                                        {"name": "window", "kind": "window", "default": "60D"}]}
                            for a, b, c, d, e, f in defs], many=True)

rng_range = {"from": iso(DAYS[0]), "to": iso(DAYS[-1])}
beta = [-0.8 - 2.3 * sig(i, 320, 8) + rng.normal(0, 0.12) for i in range(365)]
pts = lambda arr: [[iso(d), round(float(v), 4)] for d, v in zip(DAYS, arr)]  # noqa: E731
method = lambda m, f=None: {"model": m, "version": "0.1.0", "formula": f, "assumptions": [  # noqa: E731
    {"name": "residuals stationary", "ok": True, "detail": "ADF p 0.01"},
    {"name": "heteroskedasticity", "ok": False, "detail": "White p 0.004, so HAC errors are used"}]}

write("study_rolling_beta", StudyResult, {
    "studyId": "rolling_beta", "params": {"x": "us10y_real", "y": "btc", "window": "60D"}, "range": rng_range,
    "verdict": "significant", "stats": [{"name": "beta_now", "value": round(beta[-1], 3), "ci": [-4.4, -1.8], "p": 0.0004, "q": 0.002}],
    "payload": {"kind": "pane", "title": "Rolling beta BTC ~ dy_real, 60D", "lines": [
        {"name": "beta", "points": pts(beta), "band": {"lo": pts([b - 0.9 for b in beta]), "hi": pts([b + 0.9 for b in beta])}}],
        "refLines": [{"value": 0, "label": "0"}]},
    "method": method("rolling_beta", "r_BTC = a + b*dy + e"), "provenance": [prov()],
    "pythonSnippet": "import statsmodels.api as sm\nres = sm.OLS(y, sm.add_constant(x)).fit(cov_type='HAC', cov_kwds={'maxlags': 5})"})

stressed_from = DAYS[318]
write("study_regime_shading", StudyResult, {
    "studyId": "regime_shading", "params": {"series": "btc,us10y_real,reserves"}, "range": rng_range, "stats": [],
    "payload": {"kind": "overlay", "shading": [
        {"from": iso(DAYS[0]), "to": iso(DAYS[140]), "state": "calm", "probability": 0.78},
        {"from": iso(DAYS[141]), "to": iso(DAYS[317]), "state": "normal", "probability": 0.64},
        {"from": iso(stressed_from), "to": iso(DAYS[-1]), "state": "stressed", "probability": 0.81}],
        "markers": [{"t": iso(DAYS[322]), "label": "break 29 Oct", "kind": "break"}]},
    "method": method("regime_shading"), "provenance": [prov()]})

xs = rng.normal(0, 5, 120)
st = np.arange(120) % 3 == 0
ys = np.where(st, -3.4, -0.9) * xs * 0.12 + rng.normal(0, 1, 120) * np.where(st, 1.6, 0.9)
write("study_regime_scatter", StudyResult, {
    "studyId": "regime_scatter", "params": {"x": "us10y_real", "y": "btc"}, "range": rng_range, "verdict": "significant",
    "stats": [{"name": "beta_stressed", "value": -0.41, "ci": [-0.55, -0.26]}, {"name": "beta_calm", "value": -0.9, "ci": [-1.7, -0.1]}],
    "payload": {"kind": "lens", "lens": "scatter", "title": "Regime-split sensitivity", "data": {
        "points": [{"x": round(float(a), 3), "y": round(float(b), 3), "group": "stressed" if s else "calm"} for a, b, s in zip(xs, ys, st)],
        "fits": [{"group": "stressed", "slope": -0.41, "intercept": 0.0, "ci": [-0.55, -0.26]},
                 {"group": "calm", "slope": -0.11, "intercept": 0.0, "ci": [-0.2, -0.01]}]}},
    "method": method("regime_scatter"), "provenance": [prov()]})

windows = [7, 14, 30, 45, 60, 90, 120, 180]
months = [iso(DAYS[i]) for i in range(0, 365, 15)]
z = [[round(float(max(0, 0.1 + sig(j, 20, 2) * (0.32 + 0.24 * k / 7) + 0.08 * (1 - k / 7) * np.sin(j * 1.7 + k))), 3)
      for j in range(len(months))] for k in range(len(windows))]
write("study_corr_surface", StudyResult, {
    "studyId": "corr_surface", "params": {"x": "us10y_real", "y": "btc"}, "range": rng_range, "verdict": "significant", "stats": [],
    "payload": {"kind": "lens", "lens": "surface3d", "title": "Correlation term-structure surface",
                "data": {"x": months, "y": windows, "z": z, "xLabel": "time", "yLabel": "window (days)", "zLabel": "|rho|"}},
    "method": method("corr_surface"), "provenance": [prov()]})

write("study_granger", StudyResult, {
    "studyId": "granger", "params": {"x": "us10y_real", "y": "btc", "lag": 2}, "range": rng_range, "verdict": "significant",
    "stats": [{"name": "F", "value": 4.1, "p": 0.017, "q": 0.031}],
    "payload": {"kind": "test", "question": "Do past yield moves improve the BTC forecast?", "statistic": {"name": "F", "value": 4.1},
                "p": 0.017, "q": 0.031, "verdict": "significant"},
    "method": method("granger"), "provenance": [prov()]})

wk = rng.normal(0, 2.2, 52)
gap = 0.71 * wk + rng.normal(0, 1.3, 52)
write("study_weekend_gap", StudyResult, {
    "studyId": "weekend_gap", "params": {"asset": "nvdax"}, "range": rng_range, "verdict": "significant",
    "stats": [{"name": "beta", "value": 0.71, "ci": [0.48, 0.94], "p": 0.0001}, {"name": "walk_forward_hit", "value": 0.66}],
    "payload": {"kind": "lens", "lens": "scatter", "title": "Weekend gap: NVDAx", "data": {
        "points": [{"x": round(float(a), 3), "y": round(float(b), 3), "group": "weekend"} for a, b in zip(wk, gap)],
        "fits": [{"group": "weekend", "slope": 0.71, "intercept": 0.0, "ci": [0.48, 0.94]}]}},
    "method": {"model": "weekend_gap", "version": "0.1.0", "assumptions": [
        {"name": "Monday open proxy", "ok": True, "detail": "10:00 ET hourly bar, 30 minutes after the NYSE open"}]},
    "provenance": [prov("coingecko", "/rwas/{id}/market_chart")]})

spec = {"claim": "Weekend trading in tokenized NVDA predicts Monday's open",
        "cause": {"instrumentId": "nvdax", "transform": "weekend_return"},
        "effect": {"instrumentId": "nvdax", "transform": "monday_gap", "horizon": "Monday 10:00 ET hourly bar"},
        "direction": "same", "sample": {"from": iso(DAYS[0]), "to": iso(DAYS[-1]), "freq": "1w"}, "alpha": 0.05}
write("hypothesis_spec", HypothesisSpec, spec)
gr = json.loads((OUT / "study_granger.json").read_text(encoding="utf-8"))
wg = json.loads((OUT / "study_weekend_gap.json").read_text(encoding="utf-8"))
write("hypothesis_result", HypothesisResult, {
    "id": "hyp_sample_001", "spec": spec, "tests": [wg, gr], "overall": "significant", "passed": 5, "total": 6,
    "wouldChange": ["Walk-forward hit rate falling below 55% over the next 12 weekends"],
    "leadLag": {"kind": "lens", "lens": "leadlag", "title": "Lead-lag", "data": {"lags": list(range(-4, 5)),
                "corr": [-0.04, 0.06, -0.08, 0.02, 0.05, 0.61, 0.27, 0.09, -0.03], "band": 0.27}}})

write("sources", SourceHealth, [
    {"source": "coingecko", "status": "live", "lastSuccess": iso(NOW), "freshnessSeconds": 4, "usagePct": 31, "feeds": ["prices", "onchain pools", "RWA", "wallets"]},
    {"source": "fred", "status": "live", "lastSuccess": iso(NOW), "freshnessSeconds": 3600, "usagePct": 2, "feeds": ["DFII10", "DGS10", "WRESBAL"]},
    {"source": "solana", "status": "live", "lastSuccess": iso(NOW), "freshnessSeconds": 1, "usagePct": None, "feeds": ["wallet sign-in", "Actions"]}], many=True)

print("fixtures written:", sorted(p.name for p in OUT.glob("*.json")))
