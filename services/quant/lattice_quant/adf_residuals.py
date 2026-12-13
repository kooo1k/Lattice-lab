"""Residual ADF statistic with estimated-regression (Engle-Granger) calibration."""
from inspect import signature

import numpy as np
import statsmodels.api as sm
from lattice_contracts.models import Assumption, Stat, StudyInput, StudyResult
from statsmodels.tsa.stattools import adfuller, coint

from lattice_quant.regression_warnings import inspect_fit
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import ModelContext
from lattice_quant.study_helpers import pair
from lattice_quant.test_support import definition, install, result

QUESTION = "Do regression residuals reject a unit root under residual-test calibration?"


def residual_adf(values: np.ndarray, maxlags: int = 5) -> tuple[float, float, int]:
    maximum = positive_integer(maxlags, "maxlags", 0)
    if (values.ndim != 2 or values.shape[1] != 2 or len(values) < 30
            or not np.isfinite(values).all()):
        raise ValueError("residual ADF requires at least 30 finite paired observations")
    if maximum > len(values) // 2 - 1:
        raise ValueError("insufficient_data: maxlags exceeds the residual ADF sample limit")
    x, y = values.T
    design = sm.add_constant(x, has_constant="add")
    if np.linalg.matrix_rank(design) < 2:
        raise ValueError("residual regression requires a nonconstant predictor")
    fit = sm.OLS(y, design).fit()
    inspect_fit({"x": x, "y": y}, fit.resid, 2, "Cointegration regression")
    if fit.rsquared >= 1 - 100 * np.sqrt(np.finfo(float).eps):
        raise ValueError("near-perfect collinearity makes residual ADF inference unreliable")
    options = {"result_object": False} if "result_object" in signature(adfuller).parameters else {}
    tested = adfuller(fit.resid, maxlag=maximum, regression="n", autolag="BIC", **options)
    # Ordinary ADF p-values are invalid for estimated residuals; coint supplies
    # the MacKinnon surface for a two-variable regression with an intercept.
    statistic, p, _ = coint(y, x, trend="c", maxlag=maximum, autolag="BIC")
    if not np.isfinite([statistic, p]).all():
        raise ValueError("residual ADF statistic or p-value is undefined")
    return float(statistic), float(p), int(tested[2])


def run(ctx: ModelContext) -> StudyResult:
    maximum = positive_integer(ctx.params.get("maxlags", 5), "maxlags", 0)
    statistic, p, lag = residual_adf(pair(ctx).to_numpy(), maximum)
    return result(ctx, "adf_residuals", QUESTION, Stat(name="Residual ADF", value=statistic, p=p),
                  "u=Y-OLS(Y~1+X); delta u_t=gamma*u_(t-1)+sum phi_j*delta u_(t-j)+e_t",
                  "H0: residual unit root; rejection supports residual stationarity. BIC selects "
                  "ADF lags. Engle-Granger/MacKinnon p-value accounts for estimated residuals; "
                  "q=p. A nonsignificant result does not prove a unit root. Cointegration "
                  "interpretation additionally requires both input levels to be I(1).",
                  "import numpy as np\nfrom lattice_quant.adf_residuals import residual_adf\n"
                  f"statistic, p, lag = residual_adf(np.column_stack([x, y]), maxlags={maximum})\n"
                  "print(statistic, p, lag)", params={"maxlags": maximum, "lag": lag},
                  extra=[Stat(name="BIC-selected ADF lag", value=lag)],
                  assumptions=[Assumption(name="I(1) input levels and stable intercept regression", ok=False,
                                          detail="Not established. No input differencing is inferred; "
                                          "the caller must establish integration orders.")])


install(definition("adf_residuals", QUESTION, "Residual ADF; BIC; Engle-Granger p-value",
                   [StudyInput(name="maxlags", kind="number", default=5)]), run)
