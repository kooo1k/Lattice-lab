"""Planning estimates based on the observed noise and a fixed test design."""
from math import ceil, isfinite

from scipy.stats import norm

ALPHA = 0.05
POWER = 0.8


def check(label: str, value: float, threshold: float, *, minimum: bool = False, scale: float = 1.) -> dict:
    return {"label": label, "value": float(value), "threshold": float(threshold),
            "direction": "at_least" if minimum else "at_most", "scale": float(scale)}


def evidence_note(effect: float | None, se: float | None, n: int, unit: str, measure: str,
                  checks: list[dict], *, one_sided: bool = False) -> dict:
    """Use normal planning and SE proportional to 1/sqrt(n), at unchanged noise."""
    if effect is not None and not isfinite(effect):
        effect = None
    mde, additional = None, None
    if n > 0 and se is not None and isfinite(se) and se > 0:
        mde = float(se * (norm.isf(ALPHA if one_sided else ALPHA / 2) + norm.ppf(POWER)))
        if effect:
            required = n * (mde / abs(effect)) ** 2
            if isfinite(required):
                additional = "already detectable" if required <= n else ceil(required) - n
    # Pick the closest failed check. If all pass, pick the closest to failing.
    def margin(item: dict) -> float:
        value = (item["value"] - item["threshold"]) / item["scale"]
        return value if item["direction"] == "at_least" else -value

    failed = [item for item in checks if margin(item) < 0]
    nearest = min(failed or checks, key=lambda item: abs(margin(item)), default=None)
    if nearest:
        nearest = {k: v for k, v in nearest.items() if k != "scale"}
    if mde is None:
        text = "There is too little information to say how small a change this study could pick up."
    elif additional == "already detectable":
        text = "The current sample is large enough to pick up a change of this size if the data stays this noisy."
    elif additional is None:
        text = "The sample gives a sense of how small a change we could pick up, but the change seen is too small to plan around."
    else:
        text = "More observations would help pick up a change of this size if the data stays this noisy."
    if nearest:
        text += " The check shown is closest to changing its answer."
    return {"text": text, "measure": measure, "unit": unit, "observedEffect": effect, "sampleSize": n,
            "alpha": ALPHA, "power": POWER, "minimumDetectableEffect": mde,
            "additionalObservations": additional, "closestCheck": nearest}
