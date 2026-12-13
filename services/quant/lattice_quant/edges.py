"""All-pair rolling HAC correlations/betas with complete per-time BH families."""
from itertools import combinations

import numpy as np
import pandas as pd
from lattice_contracts.models import (
    Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult,
)
from scipy.stats import norm

from lattice_quant.helpers import aligned_frame, positive_integer
from lattice_quant.registry import Model, ModelContext, register, verdict_from_q
from lattice_quant.regression_warnings import inspect_beta
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import grouped_fdr


def universe(ctx: ModelContext) -> pd.DataFrame:
    selection = ctx.params.get("series", "all")
    names = sorted(ctx.inputs) if selection == "all" else str(selection).split(",")
    if len(names) < 2 or len(names) != len(set(names)) or any(name not in ctx.inputs for name in names):
        raise ValueError("universe requires at least two distinct available input series")
    frame = aligned_frame({name: ctx.inputs[name] for name in names})
    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if start.tz is None or end.tz is None or start > end:
        raise ValueError("range must be ordered and timezone-aware")
    frame = frame.loc[start:end]
    if len(frame) < 30:
        raise ValueError("insufficient_data: at least 30 selected observations required")
    return frame


def windows_param(ctx: ModelContext, default: str = "30,60,120") -> tuple[int, ...]:
    value = ctx.params.get("window", default)
    values = str(value).split(",") if isinstance(value, str) else [value]
    windows = tuple(positive_integer(float(v), "window", 3) for v in values)
    if len(set(windows)) != len(windows):
        raise ValueError("rolling windows must be distinct observation counts")
    return windows


def _hac(influence: np.ndarray, estimate: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    n = influence.shape[1]
    lags = int(np.floor(4 * (n / 100) ** (2 / 9)))
    variance = (influence ** 2).sum(axis=1)
    for lag in range(1, lags + 1):
        variance += 2 * (1 - lag / (lags + 1)) * (
            influence[:, lag:] * influence[:, :-lag]).sum(axis=1)
    se = np.sqrt(np.maximum(variance, 0) * n / (n - 2))
    ratio = np.divide(np.abs(estimate), se, out=np.full(len(se), np.inf), where=se > 0)
    ratio[(se == 0) & (estimate == 0)] = 0
    p = 2 * norm.sf(ratio)
    critical = float(norm.ppf(0.975))
    return estimate - critical * se, estimate + critical * se, p


def rolling_edges(frame: pd.DataFrame, windows: tuple[int, ...] = (30, 60, 120)) -> pd.DataFrame:
    frame = aligned_frame({name: frame[name] for name in frame.columns})
    if frame.shape[1] < 2:
        raise ValueError("at least two universe members required")
    counts = [positive_integer(w, "window", 3) for w in windows]
    if not counts or len(set(counts)) != len(counts):
        raise ValueError("at least one distinct rolling window required")
    values, blocks = frame.to_numpy(), []
    for window in counts:
        if window > len(frame):
            continue
        chunks = np.lib.stride_tricks.sliding_window_view(values, window, axis=0)
        centered = chunks - chunks.mean(axis=2, keepdims=True)
        ss = (centered ** 2).sum(axis=2)
        if np.any(ss <= 0):
            raise ValueError("universe contains a constant rolling window; correlation is undefined")
        for i, j in combinations(range(frame.shape[1]), 2):
            x, y = centered[:, i], centered[:, j]
            covariance = (x * y).sum(axis=1)
            rho = np.clip(covariance / np.sqrt(ss[:, i] * ss[:, j]), -1, 1)
            zx, zy = x / np.sqrt(ss[:, i, None] / window), y / np.sqrt(ss[:, j, None] / window)
            influence = (zx * zy - 0.5 * rho[:, None] * (zx ** 2 + zy ** 2)) / window
            low, high, p = _hac(influence, rho)
            blocks.append(pd.DataFrame({"time": frame.index[window - 1:], "window": window,
                                         "x": frame.columns[i], "y": frame.columns[j],
                                         "kind": "correlation", "value": rho,
                                         "lo": np.clip(low, -1, 1), "hi": np.clip(high, -1, 1), "p": p}))
            for a, b in [(i, j), (j, i)]:
                beta = covariance / ss[:, a]
                residual = centered[:, b] - beta[:, None] * centered[:, a]
                influence = centered[:, a] * residual / ss[:, a, None]
                low, high, p = _hac(influence, beta)
                blocks.append(pd.DataFrame({"time": frame.index[window - 1:], "window": window,
                                             "x": frame.columns[a], "y": frame.columns[b],
                                             "kind": "beta", "value": beta, "lo": low, "hi": high, "p": p}))
    if not blocks:
        raise ValueError("insufficient_data: no complete rolling windows")
    edges = pd.concat(blocks, ignore_index=True)
    # One correlation per unordered pair; both beta directions. Horizons are in the
    # family. Each timestamp is a separate prespecified family, with no future rows.
    families = edges.groupby(["time", "kind"], sort=False).ngroup().to_numpy()
    edges["q"] = grouped_fdr(edges.p.to_numpy(), families)
    return edges


def assumptions() -> list[Assumption]:
    return [Assumption(name="prespecified FDR families", ok=True,
                       detail="At each timestamp, BH across all unordered pair/horizon correlations; "
                       "separately across both directed beta/horizon tests. No filtering by p first. "
                       "No FDR guarantee across time or separate study runs."),
            Assumption(name="local stationarity and BH dependence conditions", ok=False,
                       detail="Not established. Bartlett HAC normal approximation with n/(n-2) correction; "
                       "correlation uses its delta-method influence, beta uses OLS slope influence. "
                       "BH assumes independence or suitable positive dependence. Windows count observations.")]


def run(ctx: ModelContext) -> StudyResult:
    frame, windows = universe(ctx), windows_param(ctx)
    edges = rolling_edges(frame, windows)
    latest = edges.loc[edges.time == frame.index[-1]]
    betas = latest.loc[latest.kind == "beta"].sort_values("q")
    if not betas.empty:
        primary = next(betas.itertuples())
        x, y = frame[[primary.x, primary.y]].iloc[-primary.window:].to_numpy().T
        inspect_beta(x, y, primary.value, f"{primary.y} versus {primary.x}, strongest latest beta")
    statistics = [Stat(name=f"{r.kind} {r.y} ~ {r.x} ({r.window})", value=r.value,
                       ci=(r.lo, r.hi), p=r.p, q=r.q) for r in latest.itertuples()]
    columns = ["x", "y", "kind", "window", "value", "lo", "hi", "p", "q"]
    return StudyResult(
        study_id="pairwise_edges", params={"series": ",".join(frame.columns),
                                            "window": ",".join(map(str, windows))},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict=verdict_from_q(min(s.q for s in statistics)), stats=statistics,
        payload=LensPayload(lens="table", title="Latest pairwise correlations and betas",
                            data={"columns": columns, "rows": latest[columns].values.tolist()}),
        method=MethodInfo(model="pairwise_edges", version=VERSION,
                          formula="rho=cov(X,Y)/(sdX sdY); beta_Y~X=cov(X,Y)/varX", assumptions=assumptions()),
        provenance=ctx.provenance,
        python_snippet="from lattice_quant.edges import rolling_edges\n"
        f"edges = rolling_edges(frame, windows={windows!r})\nprint(edges.tail())")


register(Model(StudyDef(id="pairwise_edges", name="Universe pairwise edge job", category="lens",
                        placement="lens", question="Which universe links survive FDR adjustment?",
                        method="Rolling correlations and directed betas; HAC; BH across all pairs/horizons",
                        inputs=[StudyInput(name="x", kind="instrument"),
                                StudyInput(name="y", kind="instrument"),
                                StudyInput(name="series", kind="choice", default="all"),
                                StudyInput(name="window", kind="window", default="30,60,120")]), VERSION, run))
