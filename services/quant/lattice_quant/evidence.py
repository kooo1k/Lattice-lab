"""Planning estimates based on the observed noise and a fixed test design."""
from math import ceil, isfinite, sqrt
from typing import Literal

from scipy.stats import norm

ALPHA = 0.05
POWER = 0.8
DIRECTION_MISMATCH = ("The observed effect points the other way; more data of the same kind "
                      "would not be expected to change the verdict.")
BEYOND_HISTORY = "far beyond any available history"


def check(label: str, value: float, threshold: float, *, minimum: bool = False, scale: float = 1.) -> dict:
    return {"label": label, "value": float(value), "threshold": float(threshold),
            "direction": "at_least" if minimum else "at_most", "scale": float(scale)}


def minimum_detectable_effect(se: float | None, *, one_sided: bool = False) -> float | None:
    if se is None or not isfinite(se) or se <= 0:
        return None
    return float(se * (norm.isf(ALPHA if one_sided else ALPHA / 2) + norm.ppf(POWER)))


def closest_check(checks: list[dict]) -> dict | None:
    """Pick the closest failed check, or the closest to failing when all pass."""
    def margin(item: dict) -> float:
        value = (item["value"] - item["threshold"]) / item["scale"]
        return value if item["direction"] == "at_least" else -value

    failed = [item for item in checks if margin(item) < 0]
    nearest = min(failed or checks, key=lambda item: abs(margin(item)), default=None)
    return {k: v for k, v in nearest.items() if k != "scale"} if nearest else None


def evidence_note(effect: float | None, se: float | None, n: int, unit: str, measure: str,
                  checks: list[dict], *, one_sided: bool = False,
                  expected_sign: Literal[-1, 1] | None = None) -> dict:
    """Use normal planning and SE proportional to 1/sqrt(n), at unchanged noise."""
    if effect is not None and not isfinite(effect):
        effect = None
    elif effect is not None:
        effect = float(effect)
    mismatch = effect is not None and (effect == 0 or (expected_sign is not None and expected_sign * effect < 0))
    mde = minimum_detectable_effect(se, one_sided=one_sided) if n > 0 else None
    additional = None
    if mde is not None and effect is not None and not mismatch:
        if mde <= abs(effect):
            additional = "already detectable"
        elif mde / sqrt(10) > abs(effect):
            additional = BEYOND_HISTORY
        else:
            additional = ceil(n * (mde / abs(effect)) ** 2) - n

    nearest = closest_check(checks)
    if mismatch:
        text = DIRECTION_MISMATCH
    elif mde is None:
        text = "There is too little information to say how small a change this study could pick up."
    elif additional == "already detectable":
        text = "The current sample is large enough to pick up a change of this size if the data stays this noisy."
    elif additional == BEYOND_HISTORY:
        text = "Detecting an effect of this size would require a sample far beyond any available history."
    elif additional is None:
        text = "The sample gives a sense of how small a change we could pick up, but the change seen is too small to plan around."
    else:
        text = "More observations would help pick up a change of this size if the data stays this noisy."
    if nearest and not mismatch:
        text += " The check shown is closest to changing its answer."
    return {"text": text, "measure": measure, "unit": unit, "observedEffect": effect, "sampleSize": n,
            "alpha": ALPHA, "power": POWER, "minimumDetectableEffect": mde,
            "additionalObservations": additional, "directionMismatch": mismatch, "closestCheck": nearest}
