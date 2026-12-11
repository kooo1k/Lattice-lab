import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import Provenance
from lattice_quant.registry import ModelContext


@pytest.fixture
def context():
    # Synthetic, deterministic observations carrying the shared fixture's sample provenance.
    fixture = Path(__file__).resolve().parents[3] / "contracts/fixtures/study_rolling_beta.json"
    provenance = [Provenance.model_validate(p) for p in json.loads(
        fixture.read_text(encoding="utf-8"))["provenance"]]
    rng = np.random.default_rng(123)
    index = pd.date_range("2024-01-01", periods=730, tz="UTC")
    x = rng.normal(size=len(index))
    y = 0.5 + 0.8 * x + rng.normal(size=len(index))
    return ModelContext(inputs={"x": pd.Series(x, index=index), "y": pd.Series(y, index=index)},
                        params={}, range_from=index[0].isoformat(), range_to=index[-1].isoformat(),
                        provenance=provenance)
