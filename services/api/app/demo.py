"""Default requests for the recorded weekend and macro workspaces."""
from datetime import UTC, datetime, timedelta
import logging
from typing import Any

from app.provider import ApiError, DataProvider
from app.source_calls import source_feed
from app.studies import StudyEvaluator
from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START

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
    for name, item in requests.items():
        try:
            with source_feed("workstation", f"Startup warmup: {name}"):
                evaluator.run(provider, study_id=item["studyId"], raw_params=item["params"], raw_range=item["range"])
        except ApiError as exc:
            logger.warning("Demo warmup %s unavailable (%s): %s", name, exc.code, exc.message)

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
