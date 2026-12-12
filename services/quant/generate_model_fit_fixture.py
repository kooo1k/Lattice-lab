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
    # The stress flag uses only the known pre-open move, with a fixed descriptive cutoff.
    regime = weekend.abs().ge(0.02).map({False: "calm", True: "stressed"})
    ctx = ModelContext(
        inputs={"NVDA Monday gap": monday, "weekend": weekend, "regime": regime,
                "stress_indicator": regime.eq("stressed").astype(float)},
        params={"y": "NVDA Monday gap", "estimator": "HAC", "hacLags": 3,
                "terms": [
                    {"id": "weekend", "label": "NVDAx weekend move"},
                    {"id": "stress_weekend", "label": "Stress × weekend", "role": "interaction",
                     "inputs": ["weekend", "stress_indicator"]},
                ]},
        range_from=points[0][0], range_to=points[-1][0], provenance=[provenance],
    )
    result = get("model_fit").run(ctx)
    result.method.assumptions.append(Assumption(
        name="recorded DA-28 sample", ok=True,
        detail="Data by CoinGecko API. The target is the DA-28 NVDAx opening proxy gap. "
               "Stress is an absolute weekend move of at least 2%, observed before the opening target.",
    ))
    return result


if __name__ == "__main__":
    fixture = ROOT / "contracts/fixtures/study_model_fit.json"
    fixture.write_text(build_fixture().model_dump_json(by_alias=True, indent=2) + "\n", encoding="utf-8")
