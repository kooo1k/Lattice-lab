"""Replay the public page inputs and identify unsupported requests in a demo snapshot."""

import argparse
from datetime import UTC, timedelta
from pathlib import Path

from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START
from lattice_data.solana_fees import DEMO_EXECUTION_POOLS
from lattice_data.storage import default_field_for_instrument

from app.demo import demo_requests, recorded_page_requests, regime_page_requests
from app.provider import ApiError, DataProvider
from app.snapshot import open_snapshot, snapshot_path
from app.studies import StudyEvaluator

WEEKEND_STOCKS = ("nvdax", "tslax", "aaplx", "spyx")
MACRO = ("us10y_real", "reserves", "usd_broad", "sofr", "reverse_repo", "standing_repo", "treasury_cash")


def page_studies(provider: DataProvider) -> dict[str, dict]:
    defaults = demo_requests(provider)
    end = provider.as_of().astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    history = {"from": (end - timedelta(days=730)).isoformat(), "to": end.isoformat()}
    requests = {**defaults, **regime_page_requests(provider, history), **recorded_page_requests(provider, defaults)}

    def add(name: str, study: str, **params) -> None:
        requests[name] = {"studyId": study, "range": history, "params": params}

    for key in ("btc", *WEEKEND_STOCKS):
        add(f"events:{key}", "event_study", asset=key)
    for key in ("btc", *MACRO, "nvdax_weekend_move", "nvdax_monday_gap"):
        for method in ("adf", "kpss"):
            for transform in ("level", "change"):
                add(f"{method}:{key}:{transform}", method, y=key, transform=transform)
    for asset in ("btc", "nvdax"):
        for window in (30, 60, 90):
            add(f"volatility:{asset}:{window}", "realized_volatility", asset=asset, window=window)
        for model in ("garch", "gjr"):
            add(f"forecast:{asset}:{model}", "garch", asset=asset, model=model, horizon=10)
        add(f"tailRisk:{asset}", "var_es", y=asset)
        add(f"stress:{asset}", "stress_replay", x="btc", y=asset)
    for pool in DEMO_EXECUTION_POOLS:
        add(f"candles:{pool}", "realized_volatility", asset="nvdax", pool=pool, window=30)
    for driver in ("btc_weekend_move", "sol_weekend_move"):
        add(f"weekendRegressor:{driver}", "model_fit", y="nvdax_monday_gap", terms=[driver])
    add("timeVaryingBeta", "kalman_beta", x="us10y_real", y="btc")
    add("impulseResponses", "var_irf", x="us10y_real", y="btc")
    add("commonFactors", "pca_factors", series="btc,sol,eth")
    add("formulaSeries", "formula_series", expression="btc_ret - 0.5 * lag(sol_ret, 1)")
    return requests


def series_gaps(provider: DataProvider) -> dict[str, str]:
    gaps = {}
    required = [(inst.id, default_field_for_instrument(inst), "1d") for inst in provider.instruments()]
    required += [(asset, "price", "1h") for asset in WEEKEND_STOCKS]
    for asset, field, freq in required:
        try:
            items = provider.get_series(ids_raw=asset, field_raw=field, freq_raw=freq,
                                        from_raw=XSTOCKS_LAUNCH_START.isoformat() if freq == "1h" else None,
                                        to_raw=None)
            if not items[0].points:
                gaps[f"{asset}:{field}:{freq}"] = "No observations"
        except ApiError as exc:
            gaps[f"{asset}:{field}:{freq}"] = f"{exc.code}: {exc.message}"
    return gaps


def check_snapshot(provider: DataProvider) -> dict[str, dict[str, str]]:
    evaluator = StudyEvaluator()
    gaps: dict[str, dict[str, str]] = {"series": series_gaps(provider), "studies": {}, "limited": {}}
    for name, item in page_studies(provider).items():
        try:
            result = evaluator.run(provider, study_id=item["studyId"], raw_params=item["params"],
                                   raw_range=item["range"])
            if result.refusal is not None:
                gaps["limited"][name] = result.refusal.reason
        except ApiError as exc:
            gaps["studies"][name] = f"{exc.code}: {exc.message}"
    return gaps


if __name__ == "__main__":
    import json

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path, nargs="?", default=snapshot_path())
    args = parser.parse_args()
    report = check_snapshot(open_snapshot(args.snapshot))
    print(json.dumps(report, indent=2, ensure_ascii=True))
    raise SystemExit(1 if report["series"] or report["studies"] else 0)
