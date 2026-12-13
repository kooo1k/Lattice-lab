"""Three-state Markov-switching volatility, ordered by estimated variance."""
import warnings
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
import json
import os
from pathlib import Path
from threading import Lock

import numpy as np
import pandas as pd
from lattice_contracts.models import (
    Assumption, MethodInfo, OverlayPayload, Range, Shading, Stat, StudyDef, StudyInput, StudyResult,
)
from scipy.stats import chi2
from statsmodels.tsa.regime_switching.markov_regression import MarkovRegression

from lattice_quant.helpers import aligned_frame
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION

STATES = ("calm", "normal", "stressed")
REGIME_CACHE_VERSION = f"qe15-filtered-365-v1:{VERSION}"
_FIT_LOCKS = tuple(Lock() for _ in range(16))


def snapshot_regime_cache_path(snapshot: Path) -> Path:
    return snapshot.with_name(f"{snapshot.name}.regimes.json")


def regime_prefix_key(values: np.ndarray) -> str:
    # Canonicalize last-bit differences in log returns across NumPy builds.
    canonical = np.round(values, 10).astype("<f8", copy=False)
    return sha256(canonical.tobytes()).hexdigest()


def file_sha256(path: Path) -> str:
    with path.open("rb") as stream:
        digest = sha256()
        for chunk in iter(lambda: stream.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


@lru_cache(maxsize=8)
def _read_regime_cache(snapshot: Path, snapshot_mtime: int, sidecar_mtime: int) -> dict[str, str]:
    try:
        raw = json.loads(snapshot_regime_cache_path(snapshot).read_text(encoding="utf-8"))
        if raw.get("version") == REGIME_CACHE_VERSION and raw.get("snapshotSha256") == file_sha256(snapshot):
            return {key: state for key, state in raw["labels"].items() if state in STATES}
    except (OSError, ValueError, TypeError, AttributeError, KeyError):
        pass
    return {}


def _cached_labels() -> dict[str, str]:
    default = Path(__file__).resolve().parents[3] / "data" / "demo-snapshot.json.gz"
    snapshot = Path(os.getenv("LATTICE_SNAPSHOT_PATH") or default)
    try:
        return _read_regime_cache(snapshot, snapshot.stat().st_mtime_ns,
                                  snapshot_regime_cache_path(snapshot).stat().st_mtime_ns)
    except OSError:
        return {}


@dataclass(frozen=True)
class Regimes:
    variances: np.ndarray
    probabilities: np.ndarray
    labels: np.ndarray
    converged: bool


@lru_cache(maxsize=8)
def _fit(values: tuple[float, ...], *, filtered: bool = False) -> Regimes:
    y = np.asarray(values)
    scale = y.std(ddof=1)
    if len(y) < 90 or not np.isfinite(y).all() or scale <= 0:
        raise ValueError("insufficient_data: Markov regimes require 90 finite nonconstant observations")
    standardized = (y - y.mean()) / scale
    model = MarkovRegression(standardized, k_regimes=3, trend="n", switching_variance=True)
    start = model.start_params.copy()
    for i, name in enumerate(model.param_names):
        if name.startswith("p["):
            source, target = map(int, name[2:-1].split("->"))
            start[i] = 0.9 if source == target else 0.05
    with warnings.catch_warnings(record=True):
        fitted = model.fit(start_params=start, disp=False, maxiter=400 if filtered else 100, em_iter=5,
                           search_reps=0, cov_type="none")
    variances = np.array([fitted.params[i] for i, name in enumerate(model.param_names)
                          if name.startswith("sigma2[")]) * scale ** 2
    order = np.argsort(variances)
    probabilities = np.asarray(fitted.filtered_marginal_probabilities if filtered
                               else fitted.smoothed_marginal_probabilities)[:, order]
    if not np.isfinite(variances).all() or not np.isfinite(probabilities).all():
        raise ValueError("Markov regime fit produced nonfinite estimates")
    converged = bool(fitted.mle_retvals.get("converged", False))
    return Regimes(variances[order], probabilities, probabilities.argmax(axis=1), converged)


def regime_prefixes(returns: pd.Series, cutoffs: pd.Series) -> tuple[np.ndarray, dict[int, np.ndarray]]:
    returns = aligned_frame({"returns": returns}, min_obs=90)["returns"]
    timestamps = [pd.Timestamp(value) for value in cutoffs]
    if any(pd.isna(stamp) or stamp.tz is None for stamp in timestamps):
        raise ValueError("regime cutoffs must be timezone-aware timestamps")
    ends = returns.index.searchsorted(pd.DatetimeIndex(timestamps), side="left")
    values = returns.to_numpy()
    return ends, {end: values[max(0, end - 365):end] for end in np.unique(ends)}


@lru_cache(maxsize=4096)
def _filtered_label(prefix: tuple[float, ...]) -> str:
    fitted = _fit(prefix, filtered=True)
    if not fitted.converged:
        raise ValueError("QE-15 Markov regime did not converge before a requested cutoff")
    return STATES[int(fitted.labels[-1])]


def pre_period_regimes(returns: pd.Series, cutoffs: pd.Series) -> pd.Series:
    """Use QE-15 on the latest 365 observations strictly before each cutoff."""
    ends, prefixes = regime_prefixes(returns, cutoffs)
    cache = _cached_labels()
    labels = {}
    for end, prefix in prefixes.items():
        key = regime_prefix_key(prefix)
        if key in cache:
            labels[end] = cache[key]
        else:
            with _FIT_LOCKS[int(key[:2], 16) % len(_FIT_LOCKS)]:
                labels[end] = _filtered_label(tuple(prefix))
    return pd.Series([labels[end] for end in ends], index=cutoffs.index, name="regime")


def fit_regimes(values: np.ndarray) -> Regimes:
    y = np.asarray(values, dtype=float)
    if y.ndim != 1:
        raise ValueError("regimes require one observation vector")
    fitted = _fit(tuple(y.tolist()))
    # Cached arrays are never exposed to callers for mutation.
    return Regimes(fitted.variances.copy(), fitted.probabilities.copy(),
                   fitted.labels.copy(), fitted.converged)


def input_series(ctx: ModelContext) -> pd.Series:
    key = str(ctx.params.get("y", "y"))
    if key not in ctx.inputs:
        key = next(iter(ctx.inputs)) if len(ctx.inputs) == 1 else key
    if key not in ctx.inputs:
        raise ValueError("missing regime input y")
    frame = aligned_frame({"y": ctx.inputs[key]}, min_obs=90)
    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if start.tz is None or end.tz is None or start > end:
        raise ValueError("range must be ordered and timezone-aware")
    y = frame.loc[start:end, "y"]
    if len(y) < 90:
        raise ValueError("insufficient_data: at least 90 observations in range required")
    return y


def run(ctx: ModelContext) -> StudyResult:
    y = input_series(ctx)
    fitted = fit_regimes(y.to_numpy())
    spans, begin = [], 0
    for end in range(1, len(y) + 1):
        if end == len(y) or fitted.labels[end] != fitted.labels[begin]:
            state = int(fitted.labels[begin])
            spans.append(Shading(from_=y.index[begin].isoformat(), to=y.index[end - 1].isoformat(),
                                 state=STATES[state], probability=float(
                                     fitted.probabilities[begin:end, state].mean())))
            begin = end
    statistics = []
    for state, variance in enumerate(fitted.variances):
        n = int((fitted.labels == state).sum())
        ci = None
        if n > 2:
            ci = (float(np.sqrt((n - 1) * variance / chi2.ppf(0.975, n - 1))),
                  float(np.sqrt((n - 1) * variance / chi2.ppf(0.025, n - 1))))
        statistics.append(Stat(name=f"{STATES[state]} volatility", value=float(np.sqrt(variance)), ci=ci))
    return StudyResult(
        study_id="regime_shading", params={"y": str(ctx.params.get("y", "y"))},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict="conditional" if fitted.converged else "unstable", stats=statistics,
        payload=OverlayPayload(shading=spans),
        method=MethodInfo(model="regime_shading", version=VERSION,
                          formula="r_t-mean(r)=sigma_(S_t)*epsilon_t; S_t follows a 3-state Markov chain",
                          assumptions=[Assumption(name="optimizer converged", ok=fitted.converged,
                                                  detail="Deterministic persistent-transition start; 100 iterations."),
                                       Assumption(name="retrospective state estimates", ok=True,
                                                  detail="Smoothed probabilities use the entire selected range; "
                                                  "not out-of-sample trading signals. States ordered by variance."),
                                       Assumption(name="Gaussian within-state returns", ok=False,
                                                  detail="Not established. Volatility intervals are conditional "
                                                  "chi-square approximations, ignoring fitted-state uncertainty; "
                                                  "no annualization or automatic return transformation.")]),
        provenance=ctx.provenance,
        python_snippet="from lattice_quant.regimes import fit_regimes\n"
        "fitted = fit_regimes(y)\nprint(fitted.variances, fitted.probabilities)")


register(Model(StudyDef(id="regime_shading", name="Volatility regimes", category="overlay",
                        placement="overlay", question="Which volatility state was in force?",
                        method="3-state Markov-switching variance; retrospective probabilities",
                        inputs=[StudyInput(name="y", kind="instrument")]), VERSION, run, min_obs=90))
