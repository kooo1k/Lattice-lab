"""Default requests for the recorded weekend and macro workspaces."""
from datetime import UTC, datetime, timedelta
import logging
from typing import Any

from app.provider import ApiError, DataProvider
from app.source_calls import source_feed
from app.studies import StudyEvaluator, catalogue_definitions
from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START
from lattice_data.solana_fees import DEMO_EXECUTION_POOLS

logger = logging.getLogger(__name__)


def demo_requests(provider: DataProvider) -> dict[str, dict[str, Any]]:
    end = provider.as_of().astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)

    def request(
        study_id: str,
        params: dict[str, Any],
        days: int = 365,
        *,
        start: datetime | None = None,
    ) -> dict[str, Any]:
        start_dt = start if start is not None else (end - timedelta(days=days))
        return {"studyId": study_id, "params": params,
                "range": {"from": start_dt.isoformat(), "to": end.isoformat()}}

    macro_terms = [{"id": key, "label": provider.resolve_instrument(key)[0].name}
                   for key in ("us10y_real", "reserves")]
    return {
        "weekendGap": request("weekend_gap", {"asset": "nvdax"}, start=XSTOCKS_LAUNCH_START),
        "weekendModel": request("model_fit", {"y": "nvdax_monday_gap", "estimator": "HAC", "hacLags": 3,
                                              "terms": [{"id": "weekend", "source": "nvdax_weekend_move",
                                                         "label": "NVDAx weekend move"}]},
                                start=XSTOCKS_LAUNCH_START),
        "compass": request("compass", {"driver": "us10y_real", "window": 60}, days=730),
        "macroModel": request("model_fit", {"y": "btc", "terms": macro_terms, "estimator": "HAC",
                                            "hacLags": 5, "rollingWindow": 60}),
    }


def warm_demo(provider: DataProvider, evaluator: StudyEvaluator) -> None:
    requests = demo_requests(provider)
    compass = requests["compass"]
    # The browser loads all displayed windows in one request, initially showing the 60-day result.
    requests["compassAllWindows"] = {**compass, "params": {"driver": "us10y_real"}}
    if not provider.fixture_mode and not provider.snapshot_at:
        weekend = requests["weekendModel"]
        terms = weekend["params"]["terms"] + [{"id": "stress_weekend", "role": "interaction",
                                              "inputs": ["regime:stressed", "weekend"], "label": "Stress × weekend"}]
        requests["weekendStressModel"] = {**weekend, "params": {**weekend["params"], "terms": terms}}
    started = datetime.now(UTC)

    def warm(group: dict[str, dict[str, Any]]) -> None:
        for name, item in group.items():
            try:
                with source_feed("workstation", f"Startup warmup: {name}"):
                    evaluator.run(provider, study_id=item["studyId"], raw_params=item["params"], raw_range=item["range"],
                                  use_fixture_cache=provider.fixture_mode)
            except ApiError as exc:
                logger.warning("Demo warmup %s unavailable (%s): %s", name, exc.code, exc.message)

    warm(requests)
    if provider.snapshot_at or provider.fixture_mode:
        warm(regime_page_requests(provider, compass["range"]))
        warm(recorded_page_requests(provider, requests))

    # Warm daily price series for the Compass universe so Last and 1D columns serve from memory
    compass_assets = [
        inst.id
        for inst in provider.instruments()
        if inst.asset_class in {"crypto", "solana_token", "tokenized_stock", "tokenized_commodity"}
    ]
    if compass_assets:
        as_of = provider.as_of().astimezone(UTC)
        price_start = (as_of - timedelta(days=30)).replace(hour=0, minute=0, second=0, microsecond=0)
        price_end = as_of.replace(hour=23, minute=59, second=59, microsecond=0)
        try:
            with source_feed("workstation", "Startup warmup: compassPrices"):
                provider.get_series(
                    ids_raw=",".join(compass_assets),
                    field_raw="price",
                    freq_raw="1d",
                    from_raw=price_start.isoformat(),
                    to_raw=price_end.isoformat(),
                )
        except ApiError as exc:
            logger.warning("Demo warmup compassPrices unavailable (%s): %s", exc.code, exc.message)

    try:
        with source_feed("workstation", "Startup warmup: derivativesSnapshot"):
            provider.get_derivatives_snapshot()
    except ApiError as exc:
        logger.warning("Demo warmup derivativesSnapshot unavailable (%s): %s", exc.code, exc.message)

    logger.info("Demo warmup finished in %.2fs", (datetime.now(UTC) - started).total_seconds())


def regime_page_requests(provider: DataProvider, history: dict[str, Any]) -> dict[str, dict[str, Any]]:
    end = provider.as_of().astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    year = {"from": (end - timedelta(days=365)).isoformat(), "to": end.isoformat()}
    requests = {f"timeline:{asset}": {"studyId": "regime_shading", "params": {"y": asset}, "range": year}
                for asset in ("btc", "sol")}
    return {**requests, "regimeComparison": {"studyId": "regime_comparison", "params": {
        "pairs": [{"y": "btc", "x": "us10y_real"}, {"y": "sol", "x": "btc"}], "metric": "beta",
    }, "range": history}}


def recorded_page_requests(provider: DataProvider, defaults: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    end = provider.as_of().astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    full = defaults["weekendGap"]["range"]

    def request(study: str, params: dict[str, Any], days: int | None = None) -> dict[str, Any]:
        range_ = full if days is None else {"from": (end - timedelta(days=days)).isoformat(), "to": end.isoformat()}
        return {"studyId": study, "params": params, "range": range_}

    specs = {item.id: item for item in catalogue_definitions()}

    def chart(study: str, **overrides: Any) -> dict[str, Any]:
        return request(study, {**{inp.name: inp.default for inp in specs[study].inputs if inp.default is not None},
                               **overrides}, 365)

    requests = {
        "onchain": {"studyId": "onchain_screen", "params": {"minLiquidityUsd": None, "minAgeHours": None,
                    "maxTop10Pct": None, "excludeHoneypots": True, "quoteTokenPreset": None}, "range": None},
        "macroRolling": request("rolling_beta", {"x": "us10y_real", "y": "btc", "window": "60D"}, 365),
        "macroGranger": request("granger", {"x": "us10y_real", "y": "btc", "maxlags": 5}, 365),
        "macroRegimeScatter": request("regime_scatter", {"x": "us10y_real", "y": "btc"}, 365),
        "correlationMatrix": request("corr_heatmap", {"series": "btc,us10y_real,reserves,usd_broad", "window": 60}, 365),
        "macroThreeDrivers": request("model_fit", {"y": "btc", "estimator": "HAC", "hacLags": 5, "regime": "all",
            "terms": [{"id": key} for key in ("us10y_real", "reserves", "usd_broad")], "rollingWindow": 60}, 365),
    }
    macro = requests["macroThreeDrivers"]
    labelled_terms = [{"id": term["id"], "label": provider.resolve_instrument(term["id"])[0].name}
                      for term in macro["params"]["terms"]]
    requests["macroWorkbench"] = {**macro, "params": {**macro["params"], "terms": labelled_terms}}
    for study in ("rolling_beta", "rolling_corr_multi", "structural_breaks", "regime_scatter",
                  "corr_surface", "granger", "structural_break_test", "placebo"):
        overrides = {"window": "30D,90D"} if study == "rolling_corr_multi" else {}
        if study in {"regime_scatter", "corr_surface"}:
            overrides.update(x="us10y_real", y="btc")
        requests[f"macroChart:{study}"] = chart(study, **overrides)
    requests["onchainCorrelation"] = chart("rolling_corr_multi", x="btc", y="sol", window="30D,90D")
    requests["onchainBreaks"] = chart("structural_breaks", x="btc", y="sol")
    pool = DEMO_EXECUTION_POOLS[0]
    pool_range = {"from": (end - timedelta(days=7)).date().isoformat(), "to": end.date().isoformat()}
    requests["poolDepth"] = {"studyId": "pool_depth", "params": {"pool": pool}, "range": pool_range}
    requests["exitLiquidity"] = {"studyId": "exit_liquidity",
                                 "params": {"holdings": [{"asset": "nvdax", "amount": 100, "pool": pool}],
                                            "maxImpactPct": 2}, "range": pool_range}
    for driver in ("us10y", "usd_broad"):
        requests[f"compass:{driver}"] = request("compass", {"driver": driver}, 730)
    for asset in provider.get_weekend_assets()["assets"]:
        if not asset["eligible"]:
            continue
        key, symbol = asset["asset"], asset["symbol"]
        requests[f"gap:{key}"] = request("weekend_gap", {"asset": key})
        params = {"y": f"{key}_monday_gap", "estimator": "HAC", "hacLags": 3, "regime": "all",
                  "terms": [{"id": "weekend", "source": f"{key}_weekend_move", "label": f"{symbol} weekend move"}]}
        requests[f"model:{key}"] = request("model_fit", params)
        pool = asset.get("poolAddress")
        if pool:
            requests[f"backtest:{key}"] = request("signal_backtest", {"y": f"{key}_monday_gap",
                                                    "x": f"{key}_weekend_move", "pool": pool})
    for pool in DEMO_EXECUTION_POOLS:
        params = {"pool": pool, "notionalUsd": 1000}
        requests[f"cost:{pool}"] = request("execution_cost", params, 30)
        requests[f"tradeCost:{pool}"] = request("execution_cost", params)
    return requests
