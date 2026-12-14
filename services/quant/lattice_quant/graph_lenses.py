"""Pairwise correlation lenses and an empirical spectrum with an MP noise reference."""
import numpy as np
from lattice_contracts.models import LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult

from lattice_quant.bootstrap import stationary_interval
from lattice_quant.edges import assumptions, rolling_edges, universe, windows_param
from lattice_quant.registry import Model, ModelContext, register, verdict_from_q
from lattice_quant.study_helpers import VERSION


def _result(ctx: ModelContext, study_id: str, payload: LensPayload,
            statistics: list[Stat], params: dict[str, str | float], formula: str,
            snippet: str) -> StudyResult:
    qs = [s.q for s in statistics if s.q is not None]
    return StudyResult(study_id=study_id, params=params,
                       range=Range(from_=ctx.range_from, to=ctx.range_to),
                       verdict=verdict_from_q(min(qs)) if qs else "conditional", stats=statistics,
                       payload=payload, method=MethodInfo(model=study_id, version=VERSION,
                                                          formula=formula, assumptions=assumptions()),
                       provenance=ctx.provenance, python_snippet=snippet)


def surface(ctx: ModelContext) -> StudyResult:
    frame, windows = universe(ctx), windows_param(ctx)
    edges = rolling_edges(frame, windows)
    x = str(ctx.params.get("x", frame.columns[0]))
    y = str(ctx.params.get("y", frame.columns[1]))
    x = "x" if x not in frame and "x" in frame else x
    y = "y" if y not in frame and "y" in frame else y
    if x not in frame or y not in frame or x == y:
        raise ValueError("surface requires two distinct selected universe members")
    selected = edges[(edges.kind == "correlation")
                     & (((edges.x == x) & (edges.y == y)) | ((edges.x == y) & (edges.y == x)))]
    complete = sorted(int(w) for w in selected.window.unique())
    if not complete:
        raise ValueError("insufficient_data: no complete surface horizon")
    times = frame.index[max(complete) - 1:]
    z = [selected[selected.window == w].set_index("time").loc[times, "value"].tolist()
         for w in complete]
    last = selected[selected.time == frame.index[-1]]
    stats = [Stat(name=f"{x}/{y} rho ({r.window})", value=r.value, ci=(r.lo, r.hi), p=r.p, q=r.q)
             for r in last.itertuples()]
    return _result(ctx, "corr_surface", LensPayload(lens="surface3d", title="Correlation across horizons",
                                                    data={"x": [t.isoformat() for t in times], "y": complete,
                                                          "availableWindows": complete,
                                                          "z": z, "xLabel": "time",
                                                          "yLabel": "window (observations)", "zLabel": "rho"}),
                   stats, {"x": x, "y": y, "series": ",".join(frame), "window": ",".join(map(str, windows))},
                   "rho_w(t)=corr(X[t-w+1:t],Y[t-w+1:t]); signed Pearson correlation",
                   "from lattice_quant.edges import rolling_edges\n"
                   f"edges = rolling_edges(frame, {windows!r})\n"
                   f"print(edges[(edges.kind == 'correlation') & (edges.x == {x!r}) & (edges.y == {y!r})])")


def heatmap(ctx: ModelContext) -> StudyResult:
    frame, windows = universe(ctx), windows_param(ctx, "60")
    if len(windows) != 1:
        raise ValueError("heatmap requires one observation window")
    selected = windows[0]
    available = [size for size in sorted({30, 60, 120, selected})
                 if size <= len(frame) and (frame.tail(size).nunique() > 1).all()]
    latest = []
    if selected in available:
        edges = rolling_edges(frame.tail(selected), windows)
        latest = edges.loc[edges.kind == "correlation"].itertuples()
    matrix, significant = np.eye(len(frame.columns)), np.zeros((len(frame.columns), len(frame.columns)), bool)
    stats = []
    for row in latest:
        i, j = frame.columns.get_loc(row.x), frame.columns.get_loc(row.y)
        matrix[i, j] = matrix[j, i] = row.value
        significant[i, j] = significant[j, i] = row.q < 0.05
        stats.append(Stat(name=f"{row.x}/{row.y} rho", value=row.value,
                          ci=(row.lo, row.hi), p=row.p, q=row.q))
    return _result(ctx, "corr_heatmap", LensPayload(lens="heatmap", title="Universe correlation map",
                                                    data={"labels": frame.columns.tolist(),
                                                          "matrix": matrix.tolist() if stats else [],
                                                          "availableWindows": available,
                                                          "observations": len(frame),
                                                          "windowReason": None if stats else
                                                          "The selected series lack a complete, varying sample for this window.",
                                                          "significant": significant.tolist()}),
                   stats, {"series": ",".join(frame), "window": windows[0]},
                   "symmetric Pearson matrix; significance mask=q_BH<0.05; diagonal untested",
                   "from lattice_quant.edges import rolling_edges\n"
                   f"edges = rolling_edges(frame, {windows!r})\nprint(edges[edges.kind == 'correlation'].tail())")


def spectrum(values: np.ndarray) -> tuple[np.ndarray, float, list[list[float]]]:
    values = np.asarray(values, dtype=float)
    if (values.ndim != 2 or values.shape[1] < 2 or len(values) < max(30, values.shape[1] + 2)
            or not np.isfinite(values).all() or (values.std(axis=0) <= 0).any()):
        raise ValueError("spectrum requires finite nonconstant columns and more observations than assets")
    eigenvalues = np.linalg.eigvalsh(np.corrcoef(values, rowvar=False))[::-1]
    eigenvalues = np.maximum(eigenvalues, 0)
    gamma = values.shape[1] / (len(values) - 1)
    lower, upper = (1 - np.sqrt(gamma)) ** 2, (1 + np.sqrt(gamma)) ** 2
    xs = np.linspace(lower, upper, 101)
    density = np.sqrt(np.maximum((upper - xs) * (xs - lower), 0)) / (2 * np.pi * gamma * xs)
    return eigenvalues, float(upper), [[float(x), float(d)] for x, d in zip(xs, density, strict=True)]


def _largest_batch(samples: np.ndarray) -> np.ndarray:
    centered = samples - samples.mean(axis=1, keepdims=True)
    norm = np.sqrt((centered ** 2).sum(axis=1))
    if np.any(norm <= 0):
        raise ValueError("bootstrap spectrum contains a constant column")
    standardized = centered / norm[:, None, :]
    matrices = np.swapaxes(standardized, 1, 2) @ standardized
    return np.linalg.eigvalsh(matrices)[:, -1]


def eigen(ctx: ModelContext) -> StudyResult:
    frame, windows = universe(ctx), windows_param(ctx, "60")
    if len(windows) != 1 or len(frame) < windows[0]:
        raise ValueError("insufficient_data: spectrum requires one complete window")
    values = frame.iloc[-windows[0]:].to_numpy()
    eigenvalues, upper, density = spectrum(values)
    interval = stationary_interval(values, lambda a: float(_largest_batch(a[None])[0]),
                                   block_size=min(5, len(values)), reps=399,
                                   vectorized_statistic=_largest_batch)
    tested = _result(ctx, "eigen_spectrum", LensPayload(lens="eigen", title="Correlation eigenvalue spectrum",
                                                       data={"eigenvalues": eigenvalues.tolist(),
                                                             "mpEdge": upper, "mpDensity": density}),
                     [Stat(name="Largest correlation eigenvalue", value=float(eigenvalues[0]), ci=interval.ci),
                      Stat(name="MP upper noise edge", value=upper)],
                     {"series": ",".join(frame), "window": windows[0]},
                     "eigenvalues(corr(X)); MP upper edge=(1+sqrt(assets/(n-1)))^2",
                     "from lattice_quant.graph_lenses import spectrum\n"
                     f"eigenvalues, mp_edge, density = spectrum(frame.iloc[-{windows[0]}:].to_numpy())\n"
                     "print(eigenvalues, mp_edge)")
    tested.method.assumptions[-1].detail += (
        " MP is an iid standardized-noise asymptotic reference, not a calibrated p-value. "
        "Largest-eigenvalue CI is paired stationary bootstrap, 399 draws, seed 0, block length 5; "
        "it is not a null test. Verdict stays conditional, with no invented eigenvalue q-value.")
    return tested


for study_id, run, description in [
    ("corr_surface", surface, "Signed correlation term structure with universe-wide FDR"),
    ("corr_heatmap", heatmap, "Correlation matrix with universe-wide FDR mask"),
    ("eigen_spectrum", eigen, "Eigenvalue spectrum; MP noise edge; bootstrap uncertainty")]:
    register(Model(StudyDef(id=study_id, name=study_id.replace("_", " ").title(), category="lens",
                            placement="lens", question=description, method=description,
                            inputs=[StudyInput(name="series", kind="choice", default="all"),
                                    StudyInput(name="window", kind="window",
                                               default="30,60,120" if study_id == "corr_surface" else 60)]
                            + [StudyInput(name="x", kind="instrument"),
                               StudyInput(name="y", kind="instrument")]), VERSION, run))
