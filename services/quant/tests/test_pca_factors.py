"""QE-13 against scikit-learn (Ledoit-Wolf covariance and shrinkage, PCA explained variance) and numpy's
eigendecomposition; parallel analysis on data with and without a common factor."""
import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import StudyResult
from lattice_quant.pca_factors import factors, ledoit_wolf, parallel_analysis, sample_shares
from lattice_quant.registry import ModelContext, get

sklearn_cov = pytest.importorskip("sklearn.covariance")
sklearn_dec = pytest.importorskip("sklearn.decomposition")


def _group(n=500, p=6, load=0.8, seed=1):
    rng = np.random.default_rng(seed)
    common = rng.normal(size=n)
    return np.column_stack([load * common + rng.normal(size=n) for _ in range(p)])


@pytest.mark.parametrize("n,p", [(400, 5), (60, 20), (30, 40)])
def test_ledoit_wolf_matches_sklearn(n, p):
    x = np.random.default_rng(2).standard_t(5, (n, p))
    cov, shrink = ledoit_wolf(x)
    ref = sklearn_cov.LedoitWolf().fit(x)
    np.testing.assert_allclose(cov, ref.covariance_, rtol=1e-10, atol=1e-12)
    assert shrink == pytest.approx(ref.shrinkage_, rel=1e-10)


def test_factors_match_sklearn_pca_on_the_shrunk_covariance():
    x = _group()
    z = (x - x.mean(0)) / x.std(0)
    values, vectors, _ = factors(z)
    cov = sklearn_cov.LedoitWolf().fit(z).covariance_
    # PCA of data whose covariance is the shrunk matrix: its eigen-structure is the reference.
    ref = np.sort(np.linalg.eigvalsh(cov))[::-1]
    np.testing.assert_allclose(values, ref, rtol=1e-10)
    pca = sklearn_dec.PCA().fit(z)
    # With shrinkage d, eigenvalues are d mu + (1 - d) * sample eigenvalues; ordering and directions agree.
    np.testing.assert_allclose(np.abs(vectors[:, 0]), np.abs(pca.components_[0]), atol=1e-8)
    assert np.allclose(vectors.T @ vectors, np.eye(z.shape[1]))
    assert vectors[:, 0].sum() >= 0


def test_parallel_analysis_finds_one_common_factor():
    x = _group(n=400)
    z = (x - x.mean(0)) / x.std(0)
    p, null_share = parallel_analysis(z, 3, reps=200)
    assert p[0] < 0.01 and p[1] > 0.05
    assert null_share[0] < sample_shares(z)[0] and null_share[0] > null_share[1] > null_share[2]
    noise = np.random.default_rng(3).normal(size=(400, 6))
    p0, _ = parallel_analysis(noise, 1, reps=200)
    assert p0[0] > 0.05


def test_study_reports_explained_variance_and_loadings():
    x = _group(n=300, p=5)
    index = pd.date_range("2024-01-01", periods=300, tz="UTC")
    names = ["btc", "eth", "sol", "bnb", "xrp"]
    ctx = ModelContext(inputs={k: pd.Series(x[:, i], index=index) for i, k in enumerate(names)},
                       params={"series": ",".join(names), "factors": 2}, range_from=index[0].isoformat(),
                       range_to=index[-1].isoformat())
    res = StudyResult.model_validate(get("pca_factors").run(ctx).model_dump(by_alias=True))
    data = res.payload.data
    assert data["labels"] == names and len(data["loadings"]) == 2 and len(data["rows"]) == 2
    assert sum(data["explained"]) == pytest.approx(1)
    assert data["explained"][0] > 0.4 and res.verdict == "significant"
    assert all(v > 0 for v in data["loadings"][0])
    with pytest.raises(ValueError, match="insufficient_data"):
        get("pca_factors").run(ModelContext(inputs=ctx.inputs, params={"series": "btc,eth"},
                                            range_from=ctx.range_from, range_to=ctx.range_to))
