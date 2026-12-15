"""Default requests for the recorded weekend and macro workspaces."""
from datetime import UTC, datetime, timedelta
import logging
from time import perf_counter
from typing import Any

from app.provider import ApiError, DataProvider
from app.source_calls import source_feed
from app.studies import StudyEvaluator, catalogue_definitions
from lattice_contracts.models import LensPayload, StudyResult
from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START
from lattice_data.solana_fees import DEMO_EXECUTION_POOLS

logger = logging.getLogger("uvicorn.error").getChild(__name__)
DEFAULT_COMPASS_ASSET_CLASSES = {"crypto", "solana_token", "tokenized_stock", "tokenized_commodity"}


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
    started = perf_counter()
    requests = demo_requests(provider)
    compass = requests["compass"]
    # The browser loads all displayed windows in one request, initially showing the 60-day result.
    requests["compassAllWindows"] = {**compass, "params": {"driver": "us10y_real"}}
    if not provider.fixture_mode and not provider.snapshot_at:
        weekend = requests["weekendModel"]
        terms = weekend["params"]["terms"] + [{"id": "stress_weekend", "role": "interaction",
                                              "inputs": ["regime:stressed", "weekend"], "label": "Stress × weekend"}]
        requests["weekendStressModel"] = {**weekend, "params": {**weekend["params"], "terms": terms}}
    snapshot_keys: set[str] = set()
    cached_keys = 0

    def warm(group: dict[str, dict[str, Any]]) -> None:
        nonlocal cached_keys
        for name, item in group.items():
            if provider.snapshot_at:
                key, _ = evaluator.snapshot_request(provider, item["studyId"], item["params"], item["range"])
                if key in snapshot_keys:
                    continue
                if key is not None:
                    snapshot_keys.add(key)
            else:
                key = None
            try:
                with source_feed("workstation", f"Startup warmup: {name}"):
                    evaluator.run(provider, study_id=item["studyId"], raw_params=item["params"], raw_range=item["range"],
                                  use_fixture_cache=provider.fixture_mode)
            except ApiError as exc:
                logger.warning("Demo warmup %s unavailable (%s): %s", name, exc.code, exc.message)
                # The snapshot evaluator also retains deterministic insufficient-data responses.
                cached_keys += int(key is not None and exc.status_code == 422)
            else:
                cached_keys += int(key is not None)

    warm(requests)
    if provider.snapshot_at or provider.fixture_mode:
        regimes = regime_page_requests(provider, compass["range"])
        recorded = recorded_page_requests(provider, requests)
        if provider.snapshot_at:
            # Keep existing demo cost quotes ready before expanding the set of warmed default views.
            first_recorded = (
                "gap:nvdax", *(f"cost:{pool}" for pool in DEMO_EXECUTION_POOLS),
                "backtest:nvdax", "onchain", "poolDepth", "exitLiquidity",
            )
            warm({name: recorded[name] for name in first_recorded if name in recorded})
            warm(snapshot_first_load_requests(provider, recorded))
            compass_input = requests["compassAllWindows"]
            key, _ = evaluator.snapshot_request(provider, "compass", compass_input["params"], compass_input["range"])
            try:
                compass_result = evaluator.cached_snapshot(key) if key is not None else None
            except ApiError:
                compass_result = None
            warm(snapshot_regime_detail_requests(provider, compass_result))
        warm(regimes)
        warm(recorded)

    # Warm daily price series for the Compass universe so Last and 1D columns serve from memory
    compass_assets = [
        inst.id
        for inst in provider.instruments()
        if inst.asset_class in DEFAULT_COMPASS_ASSET_CLASSES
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

    elapsed = perf_counter() - started
    if provider.snapshot_at:
        logger.info("Snapshot warmup cached %d of %d unique study keys in %.2fs", cached_keys, len(snapshot_keys), elapsed)
    else:
        logger.info("Demo warmup finished in %.2fs", elapsed)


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


def _browser_numbers(request: dict[str, Any]) -> dict[str, Any]:
    """JSON.stringify emits integral catalogue numbers without a decimal point."""
    params = {
        key: int(value) if isinstance(value, float) and value.is_integer() else value
        for key, value in request["params"].items()
    }
    return {**request, "params": params}


def _stationarity_requests(
    page: str, series: tuple[str, ...], range_: dict[str, str],
) -> dict[str, dict[str, Any]]:
    # The frontend sends one batch per series. The executor caches each child independently.
    return {
        f"{page}:stationarity:{asset}:{study}:{transform}": {
            "studyId": study, "params": {"y": asset, "transform": transform}, "range": range_,
        }
        for asset in series for study in ("adf", "kpss") for transform in ("level", "change")
    }


def _first_correlation_window() -> int:
    surface = next(item for item in catalogue_definitions() if item.id == "corr_surface")
    windows = next(inp.default for inp in surface.inputs if inp.name == "window")
    return int(str(windows).split(",")[0].removesuffix("D"))


def snapshot_first_load_requests(
    provider: DataProvider, recorded: dict[str, dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    """Requests for fresh built-in workspaces, including fits sent before labels load."""
    macro = ("btc", "us10y_real", "reserves", "usd_broad")
    day = provider.as_of().astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    year = recorded["macroWorkbench"]["range"]
    requests: dict[str, dict[str, Any]] = {
        "workbench:btcRegime": {"studyId": "regime_shading", "params": {"y": "btc"}, "range": year},
    }
    # These requests have catalogue defaults injected by the browser, even for hidden panes.
    for name, item in recorded.items():
        if name.startswith("macroChart:") or name in {"onchainCorrelation", "onchainBreaks"}:
            requests[name] = _browser_numbers(item)
    requests["macro:correlations"] = {
        "studyId": "corr_heatmap", "params": {"series": ",".join(macro), "window": _first_correlation_window()},
        "range": year,
    }
    requests["macro:events"] = {
        "studyId": "event_study", "params": {"asset": "btc"},
        "range": {"from": (day - timedelta(days=730)).isoformat(), "to": day.isoformat()},
    }
    requests.update(_stationarity_requests("macro", macro, year))

    for page, outcome, drivers in (("macro", "btc", macro[1:]), ("onchain", "sol", ("btc",))):
        for labelled in (False, True):
            terms = [{"id": key, "label": provider.resolve_instrument(key)[0].name if labelled else key}
                     for key in drivers]
            requests[f"{page}:fit:{labelled}"] = {
                "studyId": "model_fit", "params": {
                    "y": outcome, "estimator": "HAC", "hacLags": 5, "regime": "all",
                    "rollingWindow": 60, "terms": terms,
                }, "range": year,
            }

    # The Weekend page opens on NVDAx. Other eligible assets retain the existing base prewarm.
    asset = "nvdax"
    if (item := recorded.get(f"model:{asset}")) is not None:
        params = item["params"]
        term = params["terms"][0]
        # Instruments and /weekend/assets load independently; the first fit can use the series ID as its label.
        instrument, _ = provider.resolve_instrument(asset)
        labels = dict.fromkeys((f"{asset} weekend move", f"{instrument.symbol} weekend move", term["label"]))
        for label in labels:
            for regime in ("all", "calm", "stressed"):
                requests[f"weekend:{label}:{regime}"] = {
                    **item, "params": {**params, "terms": [{**term, "label": label}], "regime": regime},
                }
        requests.update(_stationarity_requests(
            f"weekend:{asset}", (params["y"], term["source"]), item["range"],
        ))
    # /lab loads its controls and awaits user submission before running a study.
    return requests


def snapshot_regime_detail_requests(
    provider: DataProvider, compass: StudyResult | None,
) -> dict[str, dict[str, Any]]:
    """Warm the heatmap before and after Compass loads and its default selected asset."""
    day = provider.as_of().astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    # useDataAsOf uses the midnight after the snapshot day. Keep the actual browser range here.
    end = day + timedelta(days=1)
    instruments = {inst.id: inst for inst in provider.instruments()}
    fallback = [inst.id for inst in instruments.values() if inst.asset_class in DEFAULT_COMPASS_ASSET_CLASSES]
    assets = str(compass.params.get("series", "")).split(",") if compass is not None else []
    universe = [asset for asset in assets if asset in instruments]
    requests = {
        f"regime:heatmap:{name}": {
            "studyId": "corr_heatmap", "params": {"series": ",".join(series), "window": _first_correlation_window()},
            "range": {"from": (end - timedelta(days=365)).isoformat(), "to": end.isoformat()},
        }
        for name, series in (("catalogue", fallback), ("compass", universe)) if len(series) >= 2
    }
    if compass is None or not isinstance(compass.payload, LensPayload):
        return requests
    data = compass.payload.data or {}
    ranked = []
    for values in data.get("rows", []):
        row = dict(zip(data["columns"], values, strict=True))
        asset = row["asset"]
        if (asset in universe and row["window"] == 60 and row["offsetDays"] == 0
                and row["beta"] is not None and (row["correlation"] is not None or asset == "btc")):
            q = row["betaQ"] if row["betaQ"] is not None else float("inf")
            ranked.append((q, instruments[asset].symbol.casefold(), asset))
    if ranked:
        _, _, asset = min(ranked)
        requests["regime:selectedBeta"] = {
            "studyId": "rolling_beta", "params": {"x": "us10y_real", "y": asset, "window": "60D"},
            "range": {"from": (end - timedelta(days=120)).isoformat(), "to": end.isoformat()},
        }
    return requests
