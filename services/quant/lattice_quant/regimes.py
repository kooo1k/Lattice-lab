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
    Assumption, MethodInfo, OverlayPayload, PaneLine, Range, Shading, Stat, StudyDef, StudyInput, StudyResult,
)
from scipy.stats import chi2
from statsmodels.tsa.regime_switching.markov_regression import MarkovRegression

from lattice_quant.helpers import aligned_frame
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION

STATES = ("calm", "normal", "stressed")
REGIME_CACHE_VERSION = f"qe15-filtered-365-v1:{VERSION}"
_FIT_LOCKS = tuple(Lock() for _ in range(16))
FILTER_CALIBRATION = 90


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
def _read_regime_cache(snapshot: Path, snapshot_version: tuple[int, int], sidecar_version: tuple[int, int]) -> dict[str, str]:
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
        source = snapshot.stat()
        sidecar = snapshot_regime_cache_path(snapshot).stat()
        return _read_regime_cache(snapshot, (source.st_mtime_ns, source.st_size),
                                  (sidecar.st_mtime_ns, sidecar.st_size))
    except OSError:
        return {}


@dataclass(frozen=True)
class Regimes:
    variances: np.ndarray
    probabilities: np.ndarray
    labels: np.ndarray
    converged: bool


def _estimate(y: np.ndarray, maxiter: int):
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
        fitted = model.fit(start_params=start, disp=False, maxiter=maxiter, em_iter=5,
                           search_reps=0, cov_type="none")
    return fitted


@lru_cache(maxsize=8)
def _fit(values: tuple[float, ...], *, filtered: bool = False) -> Regimes:
    y = np.asarray(values)
    fitted = _estimate(y, 400 if filtered else 100)
    model = fitted.model
    scale = y.std(ddof=1)
    variances = np.array([fitted.params[i] for i, name in enumerate(model.param_names)
                          if name.startswith("sigma2[")]) * scale ** 2
    order = np.argsort(variances)
    probabilities = np.asarray(fitted.filtered_marginal_probabilities if filtered
                               else fitted.smoothed_marginal_probabilities)[:, order]
    if not np.isfinite(variances).all() or not np.isfinite(probabilities).all():
        raise ValueError("Markov regime fit produced nonfinite estimates")
    converged = bool(fitted.mle_retvals.get("converged", False))
    return Regimes(variances[order], probabilities, probabilities.argmax(axis=1), converged)


@lru_cache(maxsize=16)
def _filter_calibration(prior: tuple[float, ...]):
    return _estimate(np.asarray(prior), 100)


def causal_probabilities(values: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, bool]:
    """Hold estimated parameters fixed after calibration; each update uses observations through that date."""
    prior = values[:FILTER_CALIBRATION]
    fitted = _filter_calibration(tuple(prior))
    scale = prior.std(ddof=1)
    variances = fitted.params[-3:] * scale ** 2
    order = np.argsort(variances)
    model = MarkovRegression((values - prior.mean()) / scale, k_regimes=3, trend="n", switching_variance=True)
    filtered = model.filter(fitted.params, cov_type="none")
    probabilities = np.asarray(filtered.filtered_marginal_probabilities)[FILTER_CALIBRATION - 1:, order]
    transition = np.asarray(filtered.regime_transition)[:, :, 0].T[np.ix_(order, order)]
    return probabilities, transition, variances[order], bool(fitted.mle_retvals["converged"])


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
    filtered, transition, variances, filter_converged = causal_probabilities(y.to_numpy())
    dates = [date.isoformat() for date in y.index]
    current = int(filtered[-1].argmax())
    initial = FILTER_CALIBRATION - 1
    filtered_labels = filtered.argmax(axis=1)
    last_change = np.flatnonzero(filtered_labels != current)
    current_since = dates[initial + (int(last_change[-1]) + 1 if len(last_change) else 0)]
    aligned = y.to_numpy()[initial:]
    summary = {
        "states": list(STATES), "currentState": STATES[current],
        "currentSince": current_since,
        "currentProbability": float(filtered[-1, current]), "stayingProbability": float(transition[current, current]),
        "transitionMatrix": transition.tolist(), "calibrationObservations": FILTER_CALIBRATION,
        "converged": filter_converged,
        "stateStats": [{"state": name, "meanReturn": float(np.average(aligned, weights=filtered[:, i]))
                        if filtered[:, i].sum() else None, "volatility": float(np.sqrt(variances[i])),
                        "durationPeriods": float(1 / (1 - transition[i, i])) if transition[i, i] < 1 else None}
                       for i, name in enumerate(STATES)],
    }
    lines = [PaneLine(name=f"{name} probability ({method})", points=list(zip(index, values[:, i], strict=True)))
             for method, index, values in (("filtered", dates[initial:], filtered),
                                           ("smoothed", dates, fitted.probabilities))
             for i, name in enumerate(STATES)]
    spans = []
    for offset, probabilities in ((0, fitted.probabilities[:initial]), (initial, filtered)):
        labels, begin = probabilities.argmax(axis=1), 0
        for end in range(1, len(labels) + 1):
            if end == len(labels) or labels[end] != labels[begin]:
                state = int(labels[begin])
                probability = (filtered[-1, current] if offset + end == len(y)
                               else probabilities[begin:end, state].mean())
                spans.append(Shading(from_=dates[offset + begin], to=dates[offset + end - 1],
                                     state=STATES[state], probability=float(probability)))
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
        study_id="regime_shading", params={"y": str(ctx.params.get("y", "y")), "regimeSummary": json.dumps(summary)},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict="conditional" if fitted.converged and filter_converged else "unstable", stats=statistics,
        payload=OverlayPayload(shading=spans, lines=lines),
        method=MethodInfo(model="regime_shading", version=VERSION,
                          formula="r_t-mean(r)=sigma_(S_t)*epsilon_t; S_t follows a 3-state Markov chain",
                          assumptions=[Assumption(name="optimizer converged", ok=fitted.converged,
                                                  detail="Deterministic persistent-transition start; 100 iterations."),
                                       Assumption(name="retrospective state estimates", ok=True,
                                                  detail="Smoothed probabilities use the entire selected range; "
                                                  "they supply the shading before the causal filter is calibrated. "
                                                  "States are ordered by variance."),
                                       Assumption(name="real-time state estimates", ok=filter_converged,
                                                  detail="Calibrates on the first 90 returns. Subsequent filtered values "
                                                  "use only returns available through their date. The final filtered "
                                                  "probabilities determine the current state. Transition rows are "
                                                  "origin states. Mean returns are weighted by filtered membership."),
                                       Assumption(name="Gaussian within-state returns", ok=False,
                                                  detail="Not established. Volatility intervals are conditional "
                                                  "chi-square approximations, ignoring fitted-state uncertainty; "
                                                  "no annualization or automatic return transformation.")]),
        provenance=ctx.provenance,
        python_snippet="from lattice_quant.regimes import fit_regimes\n"
        "fitted = fit_regimes(y)\nprint(fitted.variances, fitted.probabilities)")


register(Model(StudyDef(id="regime_shading", name="Volatility regimes", category="overlay",
                        placement="overlay", question="Which volatility state was in force?",
                        method="3-state Markov-switching variance; filtered and smoothed probabilities",
                        inputs=[StudyInput(name="y", kind="instrument")]), VERSION, run, min_obs=90))
