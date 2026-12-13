"""Claim-specific plans and statistical adapters; claim parsing is outside this module."""
from dataclasses import dataclass
from typing import Literal

import numpy as np
from lattice_contracts.models import Assumption, HypothesisSpec, Stat, StudyInput, StudyResult

from lattice_quant.bootstrap import stationary_interval
from lattice_quant.correlation import _rho, _rho_batch
from lattice_quant.registry import ModelContext
from lattice_quant.study_helpers import pair
from lattice_quant.test_support import definition, install, result

ClaimType = Literal["correlation", "prediction", "cointegration", "weekend"]


@dataclass(frozen=True)
class BatteryTest:
    study_id: str
    role: Literal["support", "stability", "diagnostic"]


def claim_type(spec: HypothesisSpec) -> ClaimType:
    transforms = spec.cause.transform, spec.effect.transform
    if transforms == ("weekend_return", "monday_gap"):
        if spec.cause.instrument_id != spec.effect.instrument_id:
            raise ValueError("weekend-gap battery requires one tokenized instrument")
        return "weekend"
    if any(t not in ("level", "diff", "return") for t in transforms):
        raise ValueError("unsupported hypothesis transforms")
    text = spec.claim.casefold()
    if "cointegrat" in text:
        if transforms != ("level", "level"):
            raise ValueError("cointegration claims require supplied level transforms")
        return "cointegration"
    if any(word in text for word in ("predict", "forecast", "leads", "granger")):
        if transforms == ("level", "level"):
            raise ValueError("prediction battery requires explicit stationary transforms, not two raw levels")
        return "prediction"
    if transforms == ("level", "level"):
        raise ValueError("level association is vulnerable to spurious correlation; specify cointegration or stationary transforms")
    return "correlation"


def choose_battery(spec: HypothesisSpec) -> tuple[BatteryTest, ...]:
    kind = claim_type(spec)
    if kind == "weekend":
        return (BatteryTest("weekend_sensitivity", "support"),
                BatteryTest("weekend_walk_forward", "support"),
                BatteryTest("weekend_placebo", "support"),
                BatteryTest("weekend_bootstrap", "support"),
                BatteryTest("structural_break_test", "stability"),
                BatteryTest("adf_residuals", "diagnostic"))
    if kind == "prediction":
        return (BatteryTest("granger", "support"), BatteryTest("walk_forward", "support"),
                BatteryTest("placebo", "support"), BatteryTest("structural_break_test", "stability"),
                BatteryTest("adf_residuals", "diagnostic"))
    if kind == "cointegration":
        return (BatteryTest("adf_residuals", "support"), BatteryTest("structural_break_test", "stability"))
    return (BatteryTest("correlation_test", "support"), BatteryTest("correlation_placebo", "support"),
            BatteryTest("structural_break_test", "stability"))


def contemporaneous_placebo(values: np.ndarray) -> tuple[float, float]:
    x, y = values[:, 0] - values[:, 0].mean(), values[:, 1] - values[:, 1].mean()
    scale = np.sqrt((x @ x) * (y @ y))
    if scale <= 0:
        raise ValueError("placebo link requires nonconstant paired variables")
    observed = float(x @ y / scale)
    null = np.fft.irfft(np.conj(np.fft.rfft(x)) * np.fft.rfft(y), n=len(x))[1:] / scale
    p = float((1 + np.count_nonzero(abs(null) >= abs(observed) - 1e-12)) / len(x))
    return observed, p


def correlation_test(ctx: ModelContext) -> StudyResult:
    values = pair(ctx).to_numpy()
    interval = stationary_interval(values, _rho, block_size=min(5, len(values)), reps=399,
                                   vectorized_statistic=_rho_batch)
    p = float((1 + np.count_nonzero(abs(interval.draws - interval.estimate) >= abs(interval.estimate)))
              / (len(interval.draws) + 1))
    return result(ctx, "correlation_test", "Is the contemporaneous link distinguishable from zero?",
                  Stat(name="Pearson rho", value=interval.estimate, ci=interval.ci, p=p),
                  "rho=corr(X,Y); stationary paired bootstrap, centered two-sided p",
                  "399 draws, seed 0, block length 5; no causal interpretation.",
                  "from lattice_quant.bootstrap import stationary_interval\n"
                  "import numpy as np\n"
                  "fit = stationary_interval(np.column_stack([x,y]), lambda a: np.corrcoef(a.T)[0,1], reps=399)\n"
                  "print(fit.estimate, fit.ci)",
                  effect_ok=interval.ci[0] > 0 or interval.ci[1] < 0,
                  assumptions=[Assumption(name="local stationarity", ok=False, detail="Not established.")])


def correlation_placebo(ctx: ModelContext) -> StudyResult:
    observed, p = contemporaneous_placebo(pair(ctx).to_numpy())
    return result(ctx, "correlation_placebo", "Does the link beat circularly shifted contemporaneous links?",
                  Stat(name="Pearson rho", value=observed, p=p),
                  "p=(1+sum|corr(roll(X,s),Y)|>=|corr(X,Y)|)/n; s=1..n-1",
                  "Exhaustive stationary circular-shift diagnostic; no independent-row shuffle.",
                  "from lattice_quant.hypothesis_battery import contemporaneous_placebo\n"
                  "import numpy as np\nprint(contemporaneous_placebo(np.column_stack([x,y])))")


def weekend_component(ctx: ModelContext, study_id: str,
                      source: StudyResult | None = None, values: np.ndarray | None = None) -> StudyResult:
    from lattice_quant.weekend_gap import _beta_batch, run
    from lattice_quant.regression_warnings import inspect_beta

    supplied_source = source is not None
    source = run(ctx) if source is None else source
    if values is None:
        values = np.array([[point["x"], point["y"]] for point in source.payload.data["points"]])
    beta, gain, placebo = source.stats[:3]
    if supplied_source:
        inspect_beta(*values.T, beta.value, "Weekend-move regression")
    if study_id == "weekend_sensitivity":
        stat = Stat(name="Incremental beta (beta-1)", value=beta.value - 1,
                    ci=(beta.ci[0] - 1, beta.ci[1] - 1), p=beta.p)
    elif study_id == "weekend_walk_forward":
        stat = gain.model_copy(deep=True)
        stat.q = None
    elif study_id == "weekend_placebo":
        stat = Stat(name="Incremental-link placebo p", value=placebo.p, p=placebo.p)
    else:
        interval = stationary_interval(values, lambda a: float(_beta_batch(a[None])[0]),
                                       block_size=min(3, len(values)), reps=399,
                                       vectorized_statistic=_beta_batch)
        estimate = interval.estimate - 1
        p = float((1 + np.count_nonzero(abs(interval.draws - interval.estimate) >= abs(estimate))) / 400)
        stat = Stat(name="Bootstrap incremental beta", value=estimate,
                    ci=(interval.ci[0] - 1, interval.ci[1] - 1), p=p)
    tested = result(ctx, study_id, "Does weekend trading add information beyond the pre-open price?", stat,
                    source.method.formula or "", "Same DA-28 proxy and persistence baseline as weekend_gap. "
                    "The primary slope null is beta=1; components are adjusted together by the battery runner.",
                    source.python_snippet or "", assumptions=source.method.assumptions,
                    effect_ok=(stat.ci is None or stat.ci[0] > 0 or stat.ci[1] < 0))
    tested.params["seriesMetadata"] = source.params["seriesMetadata"]
    if source.verdict in ("conditional", "unstable"):
        tested.verdict = tested.payload.verdict = source.verdict
    return tested


install(definition("correlation_test", "Is the contemporaneous association nonzero?", "Stationary bootstrap rho test"), correlation_test)
install(definition("correlation_placebo", "Does the association beat shifted links?", "Contemporaneous circular placebo"), correlation_placebo)
for component in ("weekend_sensitivity", "weekend_walk_forward", "weekend_placebo", "weekend_bootstrap"):
    def run_component(ctx: ModelContext, sid: str = component) -> StudyResult:
        return weekend_component(ctx, sid)
    study = definition(component, "Does weekend trading predict the opening proxy?", "Weekend-gap evidence component")
    study.inputs = [StudyInput(name="asset", kind="instrument", default="nvdax"),
                    StudyInput(name="train_size", kind="number", default=8)]
    install(study, run_component)
