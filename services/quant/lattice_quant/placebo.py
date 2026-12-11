"""Circular-shift placebo preserving each series' order and autocorrelation."""
from dataclasses import dataclass

import numpy as np
from lattice_contracts.models import Assumption, Stat, StudyInput, StudyResult

from lattice_quant.helpers import positive_integer
from lattice_quant.registry import ModelContext
from lattice_quant.study_helpers import pair
from lattice_quant.test_support import definition, install, result

QUESTION = "Is the lagged X-Y link stronger than circularly shifted placebo links?"


@dataclass(frozen=True)
class PlaceboResult:
    correlation: float
    p: float
    null: np.ndarray
    offsets: np.ndarray


def circular_placebo(values: np.ndarray, guard: int = 5) -> PlaceboResult:
    guard = positive_integer(guard, "guard")
    if (values.ndim != 2 or values.shape[1] != 2 or len(values) < 30
            or not np.isfinite(values).all()):
        raise ValueError("placebo requires at least 30 finite paired observations")
    x, y = values[:-1, 0].copy(), values[1:, 1].copy()
    x -= x.mean()
    y -= y.mean()
    scale = np.sqrt((x @ x) * (y @ y))
    if scale <= 0:
        raise ValueError("placebo requires nonconstant lagged variables")
    offsets = np.arange(guard, len(x) - guard + 1)
    if not len(offsets):
        raise ValueError("insufficient_data: guard excludes all placebo shifts")
    # FFT correlation equals dot(roll(x, shift), y), including wraparound.
    correlations = np.fft.irfft(np.conj(np.fft.rfft(x)) * np.fft.rfft(y), n=len(x)) / scale
    observed = float(np.clip((x @ y) / scale, -1, 1))
    null = np.clip(correlations[offsets], -1, 1)
    # Numerical tolerance counts exact ties conservatively.
    p = float((1 + np.count_nonzero(np.abs(null) >= abs(observed) - 1e-12)) / (len(null) + 1))
    return PlaceboResult(observed, p, null, offsets)


def run(ctx: ModelContext) -> StudyResult:
    guard = positive_integer(ctx.params.get("guard", 5), "guard")
    tested = circular_placebo(pair(ctx).to_numpy(), guard)
    return result(ctx, "placebo", QUESTION,
                  Stat(name="Lag-one Pearson correlation", value=tested.correlation, p=tested.p),
                  "rho=corr(X_(t-1),Y_t); p=(1+sum|rho_shift|>=|rho|)/(1+N_shifts)",
                  "Two-sided exhaustive circular-shift placebo with add-one correction. "
                  "Wraparound is intentional; guard excludes shifts close to zero in either "
                  "direction. q=p for this prespecified link. This is a stationary-shift "
                  "surrogate diagnostic; excluded shifts make it an approximate null calibration.",
                  "import numpy as np\nfrom lattice_quant.placebo import circular_placebo\n"
                  f"tested = circular_placebo(np.column_stack([x, y]), guard={guard})\n"
                  "print(tested.correlation, tested.p)", params={"guard": guard},
                  extra=[Stat(name="Placebo shifts", value=len(tested.null))],
                  assumptions=[Assumption(name="stationary shift-invariant null", ok=False,
                                          detail="Not established; calendar effects and structural "
                                          "breaks can invalidate circular-shift calibration.")])


install(definition("placebo", QUESTION, "Lag-one correlation; exhaustive circular-shift placebo",
                   [StudyInput(name="guard", kind="number", default=5)]), run)
