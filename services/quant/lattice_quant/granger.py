"""Directional Granger F-test, with VAR lag order selected by BIC."""
import numpy as np
from lattice_contracts.models import Assumption, LagEffect, Stat, StudyInput, StudyResult
from scipy.stats import norm
from statsmodels.tsa.api import VAR

from lattice_quant.regression_warnings import inspect_fit
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import ModelContext
from lattice_quant.study_helpers import pair
from lattice_quant.test_support import definition, install, result

QUESTION = "Does X improve forecasts of Y beyond Y's own past?"


def granger_test(values: np.ndarray, maxlags: int = 5) -> tuple[float, float, int]:
    """values columns are x then y; include a constant in the bivariate VAR."""
    maxlags = positive_integer(maxlags, "maxlags")
    if (values.ndim != 2 or values.shape[1] != 2 or len(values) < 30
            or not np.isfinite(values).all() or np.any(np.ptp(values, axis=0) == 0)):
        raise ValueError("Granger requires at least 30 finite nonconstant paired observations")
    if maxlags > (len(values) - 3) // 3:
        raise ValueError("insufficient_data: maxlags leaves too few VAR degrees of freedom")
    model = VAR(values[:, [1, 0]])
    try:
        lag = int(model.select_order(maxlags=maxlags, trend="c").selected_orders["bic"])
        if lag == 0:
            return 0.0, 1.0, 0
        fitted = model.fit(lag, trend="c")
        inspect_fit({"x": values[:, 0], "y": values[:, 1]}, fitted.resid[:, 0], 2 * lag + 1, "BIC-selected VAR")
        # Require full-rank lagged regressors and nonsingular innovations.
        if (np.linalg.matrix_rank(fitted.endog_lagged) < fitted.endog_lagged.shape[1]
                or np.linalg.matrix_rank(fitted.sigma_u) < 2):
            raise ValueError("VAR design or innovations are singular")
        tested = fitted.test_causality(0, [1], kind="f")
    except np.linalg.LinAlgError as exc:
        raise ValueError("VAR design or innovations are singular") from exc
    return float(tested.test_statistic), float(tested.pvalue), lag


def run(ctx: ModelContext) -> StudyResult:
    values = pair(ctx).to_numpy()
    maximum = positive_integer(ctx.params.get("maxlags", 5), "maxlags")
    statistic, p, lag = granger_test(values, maximum)
    tested = result(ctx, "granger", QUESTION, Stat(name="Granger F", value=statistic, p=p),
                  "Y_t = c + sum a_j Y_(t-j) + sum b_j X_(t-j); H0: all b_j=0",
                  "BIC selects lag order including zero; lag zero gives F=0,p=1 (no lagged test). "
                  "Nominal post-selection F p-value; q=p for this direction. Lag effects use the full requested "
                  "VAR order with pointwise normal 95% intervals. Prediction, not causation.",
                  "import numpy as np\nfrom lattice_quant.granger import granger_test\n"
                  f"F, p, lag = granger_test(np.column_stack([x, y]), maxlags={maximum})\nprint(F, p, lag)",
                  params={"maxlags": maximum, "lag": lag},
                  extra=[Stat(name="BIC-selected lag", value=lag)],
                  assumptions=[Assumption(name="stationary inputs and well-specified VAR", ok=False,
                                          detail="Not established; supply stationary transformations. "
                                          "Classical F calibration assumes homoskedastic innovations.")])
    full = VAR(values[:, [1, 0]]).fit(maximum, trend="c")
    if np.linalg.matrix_rank(full.endog_lagged) == full.endog_lagged.shape[1]:
        if maximum != lag:
            inspect_fit({"x": values[:, 0], "y": values[:, 1]}, full.resid[:, 0], 2 * maximum + 1,
                        "Lag profile VAR")
        effects = full.params[2::2, 0]
        errors = full.stderr[2::2, 0] * norm.isf(.025)
        if np.isfinite(effects).all() and np.isfinite(errors).all():
            tested.payload.lag_effects = [LagEffect(lag=i, beta=beta, ci_low=beta - width, ci_high=beta + width,
                                                    selected=i <= lag)
                                          for i, (beta, width) in enumerate(zip(effects, errors, strict=True), start=1)]
    return tested


install(definition("granger", QUESTION, "VAR; BIC-selected lag; directional F-test",
                   [StudyInput(name="maxlags", kind="number", default=5)]), run)
