"""Regenerate the model-fit fixture offline from the recorded DA-28 NVDAx sample."""
import json
from pathlib import Path

import pandas as pd
from lattice_contracts.models import Assumption, Provenance, Series, StudyResult
from lattice_data.monday_open import extract_monday_open_windows

from lattice_quant.registry import ModelContext, get

ROOT = Path(__file__).resolve().parents[2]


def build_fixture() -> StudyResult:
    recording = ROOT / "services/data/fixtures/coingecko/rwas_nvidia_hourly_100d.json"
    raw = json.loads(recording.read_text(encoding="utf-8"))["tokenized_prices"]
    points = [(pd.Timestamp(timestamp, unit="ms", tz="UTC").isoformat(), price) for timestamp, price in raw]
    provenance = Provenance(source="coingecko", endpoint="/rwas/{id}/market_chart",
                            fetched_at="2026-12-11T14:31:00Z", as_of=points[-1][0], sample=True)
    prices = Series(instrument_id="nvdax", field="price", freq="1h", points=points, provenance=provenance)
    windows = extract_monday_open_windows(prices)
    index = pd.to_datetime([window.monday_open_at for window in windows], utc=True)
    weekend = pd.Series([window.weekend_return for window in windows], index=index)
    monday = pd.Series([window.monday_gap for window in windows], index=index)
    btc_recording = ROOT / "services/data/fixtures/coingecko/coins_bitcoin_daily_2y.json"
    btc_points = json.loads(btc_recording.read_text(encoding="utf-8"))["prices"]
    btc_prices = pd.Series([price for _, price in btc_points],
                           index=pd.to_datetime([stamp for stamp, _ in btc_points], unit="ms", utc=True))
    btc_returns = btc_prices.pct_change(fill_method=None).iloc[1:]
    btc_provenance = Provenance(source="coingecko", endpoint="/coins/{id}/market_chart/range",
                                fetched_at=provenance.fetched_at, as_of=btc_prices.index[-1].isoformat(),
                                sample=True)
    ctx = ModelContext(
        inputs={"NVDA Monday gap": monday, "weekend": weekend, "BTC daily": btc_returns,
                "regime_cutoff": pd.Series([window.friday_close_at for window in windows], index=index)},
        params={"y": "NVDA Monday gap", "estimator": "HAC", "hacLags": 3,
                "regimeSource": "BTC daily", "terms": [
                    {"id": "weekend", "label": "NVDAx weekend move"},
                    {"id": "stress_weekend", "label": "Stress × weekend", "role": "interaction",
                     "inputs": ["weekend", "regime:stressed"]},
                ]},
        range_from=points[0][0], range_to=points[-1][0], provenance=[provenance, btc_provenance],
    )
    result = get("model_fit").run(ctx)
    result.method.assumptions.append(Assumption(
        name="recorded DA-28 sample", ok=True,
        detail="Data by CoinGecko API. The target is the DA-28 NVDAx opening proxy gap. "
               "The QE-15 regime uses BTC daily returns strictly before each DA-28 Friday close.",
    ))
    return result


if __name__ == "__main__":
    fixture = ROOT / "contracts/fixtures/study_model_fit.json"
    fixture.write_text(build_fixture().model_dump_json(by_alias=True, indent=2) + "\n", encoding="utf-8")
