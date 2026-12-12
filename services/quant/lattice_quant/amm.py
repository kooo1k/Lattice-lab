"""Base-token sell quotes; prices are quote tokens per base token, amounts normalized."""
from dataclasses import dataclass
from math import isclose, isfinite
from collections.abc import Mapping

from scipy.optimize import brentq


def finite(value: object, name: str, *, positive: bool = False) -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite number")
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be a finite number") from exc
    if not isfinite(number) or (number <= 0 if positive else number < 0):
        raise ValueError(f"{name} must be finite and {'positive' if positive else 'nonnegative'}")
    return number


@dataclass(frozen=True)
class ConstantProduct:
    base_reserve: float
    quote_reserve: float
    fee: float = 0.0

    def __post_init__(self) -> None:
        finite(self.base_reserve, "base_reserve", positive=True)
        finite(self.quote_reserve, "quote_reserve", positive=True)
        if not 0 <= finite(self.fee, "fee") < 1:
            raise ValueError("fee must be a fraction in [0,1)")

    @property
    def price(self) -> float:
        return self.quote_reserve / self.base_reserve


@dataclass(frozen=True)
class LiquidityBand:
    sqrt_lower: float
    sqrt_upper: float
    liquidity: float

    def __post_init__(self) -> None:
        finite(self.sqrt_lower, "sqrt_lower", positive=True)
        finite(self.sqrt_upper, "sqrt_upper", positive=True)
        finite(self.liquidity, "liquidity", positive=True)
        if self.sqrt_lower >= self.sqrt_upper:
            raise ValueError("liquidity range must have lower < upper")


@dataclass(frozen=True)
class Concentrated:
    sqrt_price: float
    bands: tuple[LiquidityBand, ...]
    fee: float = 0.0

    def __post_init__(self) -> None:
        finite(self.sqrt_price, "sqrt_price", positive=True)
        if not self.bands or not 0 <= finite(self.fee, "fee") < 1:
            raise ValueError("concentrated pool requires bands and fee in [0,1)")
        for previous, following in zip(self.bands[:-1], self.bands[1:], strict=True):
            if previous.sqrt_upper > following.sqrt_lower:
                raise ValueError("bands must be sorted, nonoverlapping aggregate-liquidity intervals")
        if not any(b.sqrt_lower < self.sqrt_price <= b.sqrt_upper for b in self.bands):
            raise ValueError("spot price must be in a supplied active sell range")

    @property
    def price(self) -> float:
        return self.sqrt_price ** 2


Pool = ConstantProduct | Concentrated


@dataclass(frozen=True)
class SwapQuote:
    amount_in: float
    amount_out: float
    final_price: float
    impact: float


def position_amounts(liquidity: float, sqrt_price: float,
                     sqrt_lower: float, sqrt_upper: float) -> tuple[float, float]:
    band = LiquidityBand(sqrt_lower, sqrt_upper, liquidity)
    spot = finite(sqrt_price, "sqrt_price", positive=True)
    clamped = min(max(spot, band.sqrt_lower), band.sqrt_upper)
    return liquidity * (1 / clamped - 1 / sqrt_upper), liquidity * (clamped - sqrt_lower)


def reachable_bands(pool: Concentrated) -> list[tuple[float, float, float]]:
    active = next(i for i, band in enumerate(pool.bands)
                  if band.sqrt_lower < pool.sqrt_price <= band.sqrt_upper)
    result, upper = [], pool.sqrt_price
    for i in range(active, -1, -1):
        band = pool.bands[i]
        if i != active and not isclose(band.sqrt_upper, upper, rel_tol=1e-12, abs_tol=0):
            break  # A missing tick interval is not invented liquidity.
        result.append((upper, band.sqrt_lower, band.liquidity))
        upper = band.sqrt_lower
    return result


def sell_capacity(pool: Concentrated) -> float:
    return sum(liquidity * (1 / lower - 1 / upper)
               for upper, lower, liquidity in reachable_bands(pool)) / (1 - pool.fee)


def quote_sell(pool: Pool, amount: float) -> SwapQuote:
    amount = finite(amount, "amount")
    if amount == 0:
        return SwapQuote(0, 0, pool.price, pool.fee)
    effective = amount * (1 - pool.fee)
    if isinstance(pool, ConstantProduct):
        output = pool.quote_reserve * effective / (pool.base_reserve + effective)
        # Gross fees remain in the actual pool reserves.
        final = (pool.quote_reserve - output) / (pool.base_reserve + amount)
    else:
        capacity = sell_capacity(pool)
        if amount > capacity and not isclose(amount, capacity, rel_tol=1e-12):
            raise ValueError("insufficient_liquidity: sell exceeds the supplied contiguous tick ranges")
        output, remaining, final_sqrt = 0.0, effective, pool.sqrt_price
        for upper, lower, liquidity in reachable_bands(pool):
            used = min(remaining, liquidity * (1 / lower - 1 / upper))
            final_sqrt = max(lower, 1 / (1 / upper + used / liquidity))
            # L*(upper-final) == effective_input*upper*final, without cancellation
            # when a small token sale barely moves the square-root price.
            output += used * upper * final_sqrt
            remaining -= used
            if remaining <= max(1e-14 * effective, 1e-300):
                break
        final = final_sqrt ** 2
    return SwapQuote(amount, output, final, max(0.0, 1 - output / (amount * pool.price)))


def max_input(pool: Pool, max_impact: float) -> float:
    limit = finite(max_impact, "max_impact")
    if limit >= 1:
        raise ValueError("max_impact must be below 1")
    if limit <= pool.fee:
        return 0.0
    if isinstance(pool, ConstantProduct):
        return pool.base_reserve * (limit - pool.fee) / ((1 - pool.fee) * (1 - limit))
    capacity = sell_capacity(pool)
    if quote_sell(pool, capacity).impact <= limit:
        return capacity
    return float(brentq(lambda amount: quote_sell(pool, amount).impact - limit,
                        0, capacity, xtol=max(capacity * 1e-13, 1e-300)))


def pool_from_mapping(raw: object) -> Pool:
    if not isinstance(raw, Mapping):
        raise ValueError("pool must contain a normalized reserve or tick-range snapshot")
    try:
        fee = finite(raw["fee"], "fee")
        if raw["kind"] == "constant_product":
            return ConstantProduct(finite(raw["base_reserve"], "base_reserve", positive=True),
                                   finite(raw["quote_reserve"], "quote_reserve", positive=True), fee)
        if raw["kind"] == "concentrated":
            bands = tuple(LiquidityBand(finite(b["sqrt_lower"], "sqrt_lower", positive=True),
                                         finite(b["sqrt_upper"], "sqrt_upper", positive=True),
                                         finite(b["liquidity"], "liquidity", positive=True)) for b in raw["bands"])
            return Concentrated(finite(raw["sqrt_price"], "sqrt_price", positive=True), bands, fee)
    except (KeyError, TypeError) as exc:
        raise ValueError("pool snapshot is missing required reserves, fee or tick-range fields") from exc
    raise ValueError("pool.kind must be constant_product or concentrated")
