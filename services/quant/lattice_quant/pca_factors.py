"""QE-13 Ledoit-Wolf covariance and principal-component factors for an asset group.

The aligned daily changes are standardized, so the factors describe shared movement rather than which asset is
most volatile. Their covariance is shrunk toward a scaled identity with the Ledoit-Wolf (2004) optimal intensity,
which keeps the estimate well conditioned when there are many assets for the number of days. The factors are the
eigenvectors of that matrix: explained variance per factor and each asset's loading. Parallel analysis tests each
factor: every column is shuffled on its own (keeping each asset's distribution, removing co-movement), and a
factor counts when its sample share beats the shuffled shares (BH across the factors shown).
"""
from __future__ import annotations

import json

import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult

from lattice_quant.evidence import check, evidence_note
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr, from_q

STUDY_ID = "pca_factors"
QUESTION = "How many common factors drive this group, and which assets load on them?"
PERMUTATIONS = 300
DEFAULT_GROUP = "btc,eth,sol,bnb,xrp,ada,doge,avax,link"


def ledoit_wolf(x: np.ndarray) -> tuple[np.ndarray, float]:
    """Shrunk covariance of demeaned rows x (n, p) toward mu*I, and the shrinkage intensity (Ledoit-Wolf 2004)."""
    x = np.asarray(x, dtype=float)
    n, p = x.shape
    x = x - x.mean(axis=0)
    s = x.T @ x / n
    mu = np.trace(s) / p
    d2 = np.sum((s - mu * np.eye(p)) ** 2) / p
    # sum_i ||x_i x_i' - S||^2 = sum_i ||x_i||^4 - n ||S||^2, since sum_i x_i x_i' = n S.
    b2_bar = (np.sum(np.sum(x * x, axis=1) ** 2) - n * np.sum(s * s)) / (n * n * p)
    b2 = min(b2_bar, d2)
    shrink = 0.0 if d2 == 0 else b2 / d2
    return shrink * mu * np.eye(p) + (1 - shrink) * s, float(shrink)


def factors(z: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """Eigenvalues (descending), loadings (columns, sign fixed so loadings sum to >= 0) and shrinkage."""
    cov, shrink = ledoit_wolf(z)
    values, vectors = np.linalg.eigh(cov)
    order = np.argsort(values)[::-1]
    values, vectors = values[order], vectors[:, order]
    vectors = vectors * np.where(vectors.sum(axis=0) < 0, -1.0, 1.0)
    return values, vectors, shrink


def sample_shares(z: np.ndarray) -> np.ndarray:
    """Explained-variance shares of the unshrunk sample covariance, descending."""
    vals = np.sort(np.linalg.eigvalsh(np.cov(z, rowvar=False)))[::-1]
    return vals / vals.sum()


def parallel_analysis(z: np.ndarray, count: int, reps: int = PERMUTATIONS, seed: int = 0) -> tuple[np.ndarray, np.ndarray]:
    """Horn's parallel analysis on the sample covariance (shrinkage would flatten shuffled data to equal shares):
    p-value per factor (share of shuffled samples whose k-th share is at least the observed) and the shuffled mean
    share per factor."""
    rng = np.random.default_rng(seed)
    observed = sample_shares(z)
    shuffled = np.empty((reps, len(observed)))
    for r in range(reps):
        shuffled[r] = sample_shares(np.column_stack([rng.permutation(col) for col in z.T]))
    exceed = (shuffled[:, :count] >= observed[:count]).sum(axis=0)
    return (1 + exceed) / (1 + reps), shuffled.mean(axis=0)[:count]


def run(ctx: ModelContext) -> StudyResult:
    names = [m.strip() for m in str(ctx.params.get("series") or DEFAULT_GROUP).split(",") if m.strip()]
    names = list(dict.fromkeys(n for n in names if n in ctx.inputs))
    if len(names) < 3:
        raise ValueError("insufficient_data: a factor analysis needs at least three series with data")
    frame = pd.DataFrame({k: ctx.inputs[k] for k in names}).dropna()
    frame = frame.loc[pd.Timestamp(ctx.range_from):pd.Timestamp(ctx.range_to)]
    if len(frame) < max(60, 3 * len(names)):
        raise ValueError(f"insufficient_data: {len(names)} series need at least {max(60, 3 * len(names))} shared days")
    count = min(positive_integer(ctx.params.get("factors", 3), "factors"), len(names))
    raw = frame.to_numpy(float)
    sd = raw.std(axis=0, ddof=0)
    if np.any(sd == 0):
        raise ValueError("A series does not move over this range")
    z = (raw - raw.mean(axis=0)) / sd
    values, vectors, shrink = factors(z)
    share = values / values.sum()
    p, null_share = parallel_analysis(z, count)
    q = adjust_fdr(p.tolist())
    stats = [Stat(name="Shrinkage toward equal variances", value=shrink)]
    rows = []
    for k in range(count):
        stats.append(Stat(name=f"Factor {k + 1} explained variance", value=float(share[k]), p=float(p[k]),
                          q=float(q[k])))
        top = np.argsort(-np.abs(vectors[:, k]))[:3]
        rows.append([f"Factor {k + 1}", float(values[k]), float(100 * share[k]), float(100 * share[: k + 1].sum()),
                     float(100 * null_share[k]), float(p[k]), float(q[k]),
                     ", ".join(f"{names[i]} {vectors[i, k]:+.2f}" for i in top)])
    n = len(frame)
    perm_sd = float(np.sqrt(null_share[0] * (1 - null_share[0]) / n))
    note = evidence_note(float(share[0] - null_share[0]), perm_sd, n, "share of variance",
                         "first factor share above shuffled data", [check("first factor q", float(q[0]), 0.05, scale=0.05)])
    return StudyResult(
        study_id=STUDY_ID,
        params={"series": ",".join(names), "factors": count, "evidenceNote": json.dumps(note)},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict=from_q(float(q[0])),
        stats=stats,
        payload=LensPayload(lens="table", title="Common factors", data={
            "columns": ["Factor", "Eigenvalue", "Explained, %", "Cumulative, %", "Shuffled data, %", "p", "q",
                        "Largest loadings"],
            "rows": rows, "labels": names,
            "explained": share.tolist(), "eigenvalues": values.tolist(),
            "loadings": [vectors[:, k].tolist() for k in range(count)],
            "shrinkage": shrink, "days": n, "permutations": PERMUTATIONS}),
        method=MethodInfo(
            model=STUDY_ID, version=VERSION,
            formula="S* = d mu I + (1 - d) S (Ledoit-Wolf d) on standardized changes; S* = V L V'; "
                    "share_k = l_k / sum(l); p_k from column-shuffled samples",
            assumptions=[
                Assumption(name="standardized changes", ok=True,
                           detail="Each series is scaled to unit variance, so a volatile asset does not dominate."),
                Assumption(name="one regime over the range", ok=False,
                           detail="Loadings are averages over the whole range; in a stress period the first factor "
                                  "usually grows."),
                Assumption(name="shuffling keeps each series' own shape", ok=True,
                           detail="Parallel analysis keeps every asset's distribution and removes only co-movement; "
                                  "it ignores autocorrelation."),
            ]),
        provenance=ctx.provenance,
        python_snippet=("import numpy as np\nfrom lattice_quant.pca_factors import factors, parallel_analysis\n"
                        "# r: aligned daily changes, one column per asset\n"
                        "z = (r - r.mean(0)) / r.std(0)\nvalues, loadings, shrink = factors(z)\n"
                        f"p, shuffled = parallel_analysis(z, {count})\nprint(values / values.sum(), p, shrink)"),
    )


register(Model(StudyDef(id=STUDY_ID, name="Common factors", category="lens", placement="lens", question=QUESTION,
                        method="Ledoit-Wolf shrunk covariance; principal components; parallel analysis",
                        inputs=[StudyInput(name="series", kind="choice", default=DEFAULT_GROUP),
                                StudyInput(name="factors", kind="number", default=3)]),
               VERSION, run, min_obs=60))
