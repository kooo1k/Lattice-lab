"""Automatic time-series and on-chain pool cleaning pipeline (DA-24).

Runs after raw adapter fetches to repair short missing-interval gaps, remove
stale repeated-price runs from inactive/thin trading, cap extreme bad-tick /
innovation outliers using a trailing Median Absolute Deviation (MAD) filter,
and align mixed calendars (24/7 vs NYSE/release). Every non-zero modification is recorded as a
contract-valid CleaningStep on the Series' Provenance so the frontend Cleaning
log displays an honest, traceable audit trail.

The timestamps on either side of a gap determine whether it is short enough
to fill. Filled values come from the last observation before the gap.
"""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import numpy as np
import pandas as pd
from lattice_contracts.models import (
    Calendar,
    CleaningStep,
    Freq,
    Instrument,
    Point,
    Series,
)

from lattice_data.coingecko_client import format_iso_utc
from lattice_data.monday_open import is_nyse_trading_day

_MAD_TO_SIGMA = 1.4826


@dataclass(frozen=True)
class CleaningConfig:
    """Thresholds controlling automatic time-series cleaning."""

    fill_gaps: bool = True
    max_gap_bars: int = 3
    drop_stale_prices: bool = True
    max_stale_run: int = 4
    cap_outliers: bool = True
    outlier_window: int = 30
    outlier_mad_z: float = 5.0
    drop_reversing_spikes: bool = True
    spike_jump_pct: float = 0.10
    spike_revert_pct: float = 0.08
    spike_neighbor_tol_pct: float = 0.03


def _parse_iso_utc(ts: str) -> datetime:
    if ts.endswith("Z"):
        ts = ts[:-1] + "+00:00"
    dt = datetime.fromisoformat(ts)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _snap_timestamp(dt: datetime, freq: Freq, calendar: Calendar) -> datetime:
    dt_utc = dt.astimezone(UTC)
    if freq == "1h":
        return datetime(dt_utc.year, dt_utc.month, dt_utc.day, dt_utc.hour, tzinfo=UTC)
    # Keep release timestamps intact when they carry intraday publication times (e.g. 20:30Z H.4.1)
    if calendar == "release" and (dt_utc.hour != 0 or dt_utc.minute != 0 or dt_utc.second != 0):
        return dt_utc
    return datetime(dt_utc.year, dt_utc.month, dt_utc.day, tzinfo=UTC)


def _uses_business_weekday_grid(series: Series, calendar: Calendar, points: list[tuple[datetime, float]]) -> bool:
    if series.freq != "1d":
        return False
    if calendar == "nyse":
        return True
    if calendar == "release" and points:
        # Daily market-rate release series (DFII10, DGS10, DGS2, DTWEXBGS) live at 00:00Z on weekdays;
        # weekly/monthly macro releases (WRESBAL, PAYEMS, PCEPI) carry non-midnight release timestamps
        # and have multi-day spacing > 4 days.
        all_midnight = all(dt.hour == 0 and dt.minute == 0 for dt, _ in points)
        if not all_midnight or len(points) < 5:
            return False
        gaps = sorted((points[i][0] - points[i - 1][0]).days for i in range(1, len(points)))
        median_gap = gaps[len(gaps) // 2]
        return median_gap <= 3
    return False


def clean_series(
    series: Series,
    *,
    instrument: Instrument | None = None,
    config: CleaningConfig | None = None,
) -> Series:
    """Clean a raw adapter Series and record every modification in provenance.cleaning."""
    cfg = config or CleaningConfig()
    calendar: Calendar = instrument.calendar if instrument is not None else "24x7"
    symbol = instrument.symbol if instrument is not None else series.instrument_id

    if not series.points:
        return series.model_copy(deep=True)

    steps: list[CleaningStep] = list(series.provenance.cleaning)

    # 1. Calendar normalization, NYSE weekend exclusion, and duplicate-timestamp collapse
    snapped: dict[datetime, float] = {}
    calendar_changes = 0
    for raw_ts, raw_val in series.points:
        if raw_val is None or not math.isfinite(float(raw_val)):
            calendar_changes += 1
            continue
        dt = _parse_iso_utc(raw_ts)
        grid_dt = _snap_timestamp(dt, series.freq, calendar)
        if grid_dt != dt:
            calendar_changes += 1
        if calendar == "nyse" and series.freq == "1d" and not is_nyse_trading_day(grid_dt.date()):
            calendar_changes += 1
            continue
        if grid_dt in snapped:
            calendar_changes += 1
        snapped[grid_dt] = float(raw_val)

    ordered = sorted(snapped.items(), key=lambda pair: pair[0])
    if calendar_changes > 0:
        steps.append(
            CleaningStep(
                kind="calendar_align",
                count=calendar_changes,
                detail=(
                    f"Normalized {calendar_changes} off-grid, duplicate, or off-session "
                    f"timestamps for {symbol} ({calendar} {series.freq})."
                ),
            )
        )

    if not ordered:
        out = series.model_copy(deep=True)
        out.points = []
        out.provenance.cleaning = steps
        return out

    # 2. Stale repeated-price filter on 24/7 crypto/token feeds (skip tokenized RWAs whose
    # off-session resting hours are needed intact for Friday 16:00 / Monday 10:00 ET extraction).
    is_rwa = instrument is not None and instrument.asset_class in (
        "tokenized_stock",
        "tokenized_commodity",
    )
    if (
        cfg.drop_stale_prices
        and not is_rwa
        and series.field == "price"
        and calendar == "24x7"
        and cfg.max_stale_run >= 2
    ):
        filtered_stale: list[tuple[datetime, float]] = []
        run_len = 0
        stale_dropped = 0
        prev_price: float | None = None
        for dt, val in ordered:
            if prev_price is not None and abs(val - prev_price) <= 1e-12 * max(1.0, abs(prev_price)):
                run_len += 1
            else:
                run_len = 1
                prev_price = val
            if run_len > cfg.max_stale_run:
                stale_dropped += 1
                continue
            filtered_stale.append((dt, val))
        if stale_dropped > 0:
            ordered = filtered_stale
            steps.append(
                CleaningStep(
                    kind="thin_pool_filter",
                    count=stale_dropped,
                    detail=(
                        f"Removed {stale_dropped} stale price observations on {symbol} "
                        f"(>{cfg.max_stale_run} consecutive identical prints during inactive trading)."
                    ),
                )
            )

    # 2b. Isolated single-bar reversing bad-tick filter on intraday (1h) price feeds
    # (catches >=10% jump that immediately reverts >=8% back within 3% of the prior bar,
    # without touching sustained rallies/selloffs or creating gaps on daily series).
    if (
        cfg.drop_reversing_spikes
        and series.field == "price"
        and series.freq == "1h"
        and len(ordered) >= 3
    ):
        kept_ticks: list[tuple[datetime, float]] = [ordered[0]]
        dropped_ts: list[str] = []
        for idx in range(1, len(ordered) - 1):
            p_prev = ordered[idx - 1][1]
            dt_curr, p_curr = ordered[idx]
            p_next = ordered[idx + 1][1]
            if p_prev > 0.0 and p_curr > 0.0 and p_next > 0.0:
                r_in = (p_curr / p_prev) - 1.0
                r_out = (p_next / p_curr) - 1.0
                r_net = abs((p_next / p_prev) - 1.0)
                if (
                    abs(r_in) >= cfg.spike_jump_pct
                    and abs(r_out) >= cfg.spike_revert_pct
                    and (r_in * r_out < 0.0)
                    and r_net <= cfg.spike_neighbor_tol_pct
                ):
                    dropped_ts.append(format_iso_utc(dt_curr))
                    continue
            kept_ticks.append((dt_curr, p_curr))
        kept_ticks.append(ordered[-1])
        if dropped_ts:
            ordered = kept_ticks
            sample_ts = ", ".join(dropped_ts[:3])
            steps.append(
                CleaningStep(
                    kind="outlier_cap",
                    count=len(dropped_ts),
                    detail=(
                        f"Removed {len(dropped_ts)} isolated single-bar reversing bad tick(s) on "
                        f"{symbol} (>={int(cfg.spike_jump_pct * 100)}% jump reverting "
                        f">={int(cfg.spike_revert_pct * 100)}% on next bar: {sample_ts})."
                    ),
                )
            )

    # 3. Causal outlier capping (bad-tick spike repair on prices/levels/yields; MAD winsorizing on returns/volumes)
    if cfg.cap_outliers and len(ordered) >= max(8, cfg.outlier_window // 2):
        ordered, capped_count = _cap_series_outliers(
            ordered,
            field=series.field,
            window=cfg.outlier_window,
            mad_z=cfg.outlier_mad_z,
        )
        if capped_count > 0:
            steps.append(
                CleaningStep(
                    kind="outlier_cap",
                    count=capped_count,
                    detail=(
                        f"Capped {capped_count} extreme {series.field} outlier(s) on {symbol} "
                        f"exceeding {cfg.outlier_mad_z:.1f} trailing MADs (window={cfg.outlier_window})."
                    ),
                )
            )

    # 4. Measure gaps between observations and fill short ones with the preceding value.
    if cfg.fill_gaps and cfg.max_gap_bars > 0 and len(ordered) >= 2:
        ordered, filled_count = _fill_short_gaps(
            ordered,
            series=series,
            calendar=calendar,
            max_gap_bars=cfg.max_gap_bars,
        )
        if filled_count > 0:
            cadence_note = (
                "weekday sessions"
                if _uses_business_weekday_grid(series, calendar, ordered)
                else f"{series.freq} intervals"
            )
            steps.append(
                CleaningStep(
                    kind="gap_fill",
                    count=filled_count,
                    detail=(
                        f"Filled {filled_count} missing {cadence_note} on {symbol} with the last observed value. "
                        f"The next observation's timestamp determines the gap length. "
                        f"Gaps longer than {cfg.max_gap_bars} bars are left empty."
                    ),
                )
            )

    final_points: list[Point] = [(format_iso_utc(dt), val) for dt, val in ordered]
    out = series.model_copy(deep=True)
    out.points = final_points
    out.provenance.cleaning = steps
    if final_points and calendar != "release":
        out.provenance.as_of = final_points[-1][0]
    return out


def _cap_series_outliers(
    ordered: list[tuple[datetime, float]],
    *,
    field: str,
    window: int,
    mad_z: float,
) -> tuple[list[tuple[datetime, float]], int]:
    times = [p[0] for p in ordered]
    vals = [p[1] for p in ordered]
    n = len(vals)
    capped = 0

    if field == "return":
        cleaned = list(vals)
        min_hist = max(6, min(window, 10))
        for i in range(min_hist, n):
            hist = np.asarray(cleaned[max(0, i - window) : i], dtype=float)
            med = float(np.median(hist))
            sigma = _MAD_TO_SIGMA * float(np.median(np.abs(hist - med)))
            if sigma <= 1e-12:
                continue
            lo, hi = med - mad_z * sigma, med + mad_z * sigma
            if cleaned[i] < lo or cleaned[i] > hi:
                cleaned[i] = float(np.clip(cleaned[i], lo, hi))
                capped += 1
        return list(zip(times, cleaned, strict=True)), capped

    if field == "volume":
        cleaned = list(vals)
        log_vals = [math.log1p(max(0.0, v)) for v in vals]
        min_hist = max(6, min(window, 10))
        for i in range(min_hist, n):
            hist = np.asarray(log_vals[max(0, i - window) : i], dtype=float)
            med = float(np.median(hist))
            sigma = _MAD_TO_SIGMA * float(np.median(np.abs(hist - med)))
            if sigma <= 1e-12:
                continue
            hi_log = med + mad_z * sigma
            if log_vals[i] > hi_log:
                log_vals[i] = hi_log
                cleaned[i] = math.expm1(hi_log)
                capped += 1
        return list(zip(times, cleaned, strict=True)), capped

    # For price / level / yield: detect transient bad-tick wicks (extreme jump followed by
    # reversion, or extreme trailing spike at the final bar) so genuine permanent regime shifts
    # never cause multi-day drift.
    cleaned = list(vals)
    positive_log = all(v > 0.0 for v in vals)
    deltas: list[float] = [0.0]
    for i in range(1, n):
        if positive_log:
            deltas.append(math.log(vals[i] / vals[i - 1]))
        else:
            deltas.append(vals[i] - vals[i - 1])

    min_hist = max(6, min(window, 10))
    for i in range(min_hist, n):
        hist = np.asarray(deltas[max(1, i - window) : i], dtype=float)
        if len(hist) < 5:
            continue
        med = float(np.median(hist))
        sigma = _MAD_TO_SIGMA * float(np.median(np.abs(hist - med)))
        if sigma <= 1e-12:
            continue

        jump = math.log(vals[i] / cleaned[i - 1]) if positive_log and cleaned[i - 1] > 0 else (vals[i] - cleaned[i - 1])
        if abs(jump - med) <= mad_z * sigma:
            continue

        clamped_jump = float(np.clip(jump, med - mad_z * sigma, med + mad_z * sigma))
        candidate = (
            cleaned[i - 1] * math.exp(clamped_jump)
            if positive_log and cleaned[i - 1] > 0
            else cleaned[i - 1] + clamped_jump
        )

        # Verify isolated transient spike: either an extreme >2x threshold glitch on the final
        # bar, or a single-bar excursion that immediately reverses toward the capped level.
        if i == n - 1:
            is_transient = abs(jump - med) > (2.0 * mad_z * sigma)
        else:
            reverses = (vals[i] - cleaned[i - 1]) * (vals[i + 1] - vals[i]) < 0.0
            closer_to_base = abs(vals[i + 1] - cleaned[i - 1]) < abs(vals[i + 1] - vals[i])
            is_transient = reverses and closer_to_base

        if is_transient:
            cleaned[i] = candidate
            deltas[i] = clamped_jump
            capped += 1

    return list(zip(times, cleaned, strict=True)), capped


def _fill_short_gaps(
    ordered: list[tuple[datetime, float]],
    *,
    series: Series,
    calendar: Calendar,
    max_gap_bars: int,
) -> tuple[list[tuple[datetime, float]], int]:
    if series.freq == "1h":
        step = timedelta(hours=1)
        out: list[tuple[datetime, float]] = [ordered[0]]
        filled = 0
        for dt, val in ordered[1:]:
            prev_dt, prev_val = out[-1]
            missing_hours = round((dt - prev_dt).total_seconds() / 3600.0) - 1
            if 1 <= missing_hours <= max_gap_bars:
                for k in range(1, missing_hours + 1):
                    out.append((prev_dt + step * k, prev_val))
                    filled += 1
            out.append((dt, val))
        return out, filled

    if series.freq == "1w":
        step = timedelta(days=7)
        out = [ordered[0]]
        filled = 0
        for dt, val in ordered[1:]:
            prev_dt, prev_val = out[-1]
            missing_weeks = round((dt - prev_dt).total_seconds() / (7 * 86400.0)) - 1
            if 1 <= missing_weeks <= max_gap_bars:
                for k in range(1, missing_weeks + 1):
                    out.append((prev_dt + step * k, prev_val))
                    filled += 1
            out.append((dt, val))
        return out, filled

    # Daily ("1d")
    weekday_only = _uses_business_weekday_grid(series, calendar, ordered)
    if not weekday_only and calendar == "release":
        # Weekly/monthly release series (e.g. WRESBAL, PAYEMS, PCEPI) only update on release days
        return ordered, 0

    out = [ordered[0]]
    filled = 0
    for dt, val in ordered[1:]:
        prev_dt, prev_val = out[-1]
        missing_slots: list[datetime] = []
        cursor = prev_dt + timedelta(days=1)
        while cursor < dt:
            if calendar == "nyse":
                if is_nyse_trading_day(cursor.date()):
                    missing_slots.append(cursor)
            elif weekday_only:
                if cursor.weekday() < 5:
                    missing_slots.append(cursor)
            else:
                missing_slots.append(cursor)
            cursor += timedelta(days=1)

        if 1 <= len(missing_slots) <= max_gap_bars:
            for slot in missing_slots:
                out.append((slot, prev_val))
                filled += 1
        out.append((dt, val))

    return out, filled


def causal_utc_day(ts_iso: str) -> pd.Timestamp:
    """Map an ISO UTC timestamp to its causal UTC midnight (00:00:00Z).

    Observations already stamped at 00:00:00Z stay on that day; intraday release
    timestamps (e.g. Thursday 20:30:00Z H.4.1 release) map to the next UTC
    midnight so daily prices never react before a release occurs.
    """
    ts = pd.Timestamp(ts_iso)
    if ts.tzinfo is None:
        ts = ts.tz_localize("UTC")
    else:
        ts = ts.tz_convert("UTC")
    floored = ts.floor("D")
    if ts == floored:
        return floored
    return floored + pd.Timedelta(days=1)


def winsorize_innovations(
    series: pd.Series,
    *,
    window: int = 30,
    mad_z: float = 5.0,
) -> tuple[pd.Series, int]:
    """Causally winsorize extreme return/yield innovations using trailing MAD."""
    arr = series.to_numpy(dtype=float).copy()
    n = len(arr)
    capped = 0
    min_hist = max(10, min(window, 15))
    for i in range(min_hist, n):
        hist = arr[max(0, i - window) : i]
        finite_hist = hist[np.isfinite(hist)]
        if len(finite_hist) < 8:
            continue
        med = float(np.median(finite_hist))
        sigma = _MAD_TO_SIGMA * float(np.median(np.abs(finite_hist - med)))
        if sigma <= 1e-12:
            continue
        lo, hi = med - mad_z * sigma, med + mad_z * sigma
        if np.isfinite(arr[i]) and (arr[i] < lo or arr[i] > hi):
            arr[i] = float(np.clip(arr[i], lo, hi))
            capped += 1
    return pd.Series(arr, index=series.index, dtype=float), capped


def clean_onchain_pools(
    pools: Sequence[Mapping[str, Any]],
    *,
    min_liquidity_usd: float = 10_000.0,
    max_plausible_liquidity_usd: float = 1_000_000_000.0,
    exclude_honeypots: bool = True,
    max_volume_to_liquidity: float = 50.0,
    max_cross_pool_gap_pct: float = 5.0,
) -> tuple[list[dict[str, Any]], list[CleaningStep]]:
    """Filter and audit raw DEX pool records, emitting CleaningSteps for every rule."""
    steps: list[CleaningStep] = []
    current = [dict(p) for p in pools]

    if max_plausible_liquidity_usd > 0.0:
        kept_plausible: list[dict[str, Any]] = []
        implausible_names: list[str] = []
        for p in current:
            liq = float(p.get("reserve_in_usd") or p.get("liquidity_usd") or 0.0)
            if liq > max_plausible_liquidity_usd:
                implausible_names.append(str(p.get("name") or p.get("address") or "unknown"))
            else:
                kept_plausible.append(p)
        current = kept_plausible
        if implausible_names:
            sample_names = ", ".join(implausible_names[:3])
            steps.append(
                CleaningStep(
                    kind="outlier_cap",
                    count=len(implausible_names),
                    detail=(
                        f"Excluded {len(implausible_names)} pool(s) with implausible reported "
                        f"liquidity exceeding ${max_plausible_liquidity_usd:,.0f} ({sample_names})."
                    ),
                )
            )

    if exclude_honeypots:
        kept_hp: list[dict[str, Any]] = []
        hp_removed = 0
        for p in current:
            if p.get("is_honeypot") is True or str(p.get("honeypot_status", "")).lower() == "honeypot":
                hp_removed += 1
            else:
                kept_hp.append(p)
        current = kept_hp
        if hp_removed > 0:
            steps.append(
                CleaningStep(
                    kind="honeypot_exclude",
                    count=hp_removed,
                    detail=f"Excluded {hp_removed} pool(s) flagged as honeypots by security scanners.",
                )
            )

    if min_liquidity_usd > 0.0:
        kept_liq: list[dict[str, Any]] = []
        thin_removed = 0
        for p in current:
            liq = float(p.get("reserve_in_usd") or p.get("liquidity_usd") or 0.0)
            if liq < min_liquidity_usd:
                thin_removed += 1
            else:
                kept_liq.append(p)
        current = kept_liq
        if thin_removed > 0:
            steps.append(
                CleaningStep(
                    kind="thin_pool_filter",
                    count=thin_removed,
                    detail=(
                        f"Excluded {thin_removed} thin pool(s) with reserve liquidity "
                        f"below ${min_liquidity_usd:,.0f}."
                    ),
                )
            )

    if max_volume_to_liquidity > 0.0:
        kept_wash: list[dict[str, Any]] = []
        wash_removed = 0
        for p in current:
            liq = float(p.get("reserve_in_usd") or p.get("liquidity_usd") or 0.0)
            vol = float(p.get("volume_24h_usd") or 0.0)
            if liq > 0.0 and (vol / liq) > max_volume_to_liquidity:
                wash_removed += 1
            else:
                kept_wash.append(p)
        current = kept_wash
        if wash_removed > 0:
            steps.append(
                CleaningStep(
                    kind="wash_trade_filter",
                    count=wash_removed,
                    detail=(
                        f"Excluded {wash_removed} suspected wash-traded pool(s) with 24h volume/liquidity "
                        f"exceeding {max_volume_to_liquidity:.0f}x."
                    ),
                )
            )

    if max_cross_pool_gap_pct > 0.0:
        by_base: dict[str, list[float]] = {}
        for p in current:
            base = str(p.get("base_token_address") or p.get("base_symbol") or "").strip()
            px = p.get("base_token_price_usd")
            if base and px is not None:
                try:
                    fpx = float(px)
                    if fpx > 0.0 and math.isfinite(fpx):
                        by_base.setdefault(base, []).append(fpx)
                except (TypeError, ValueError):
                    pass
        divergent_tokens = 0
        for prices in by_base.values():
            if len(prices) >= 2:
                lo_px, hi_px = min(prices), max(prices)
                if lo_px > 0 and ((hi_px - lo_px) / lo_px) * 100.0 > max_cross_pool_gap_pct:
                    divergent_tokens += 1
        if divergent_tokens > 0:
            steps.append(
                CleaningStep(
                    kind="cross_pool_gap",
                    count=divergent_tokens,
                    detail=(
                        f"Flagged {divergent_tokens} token(s) with >{max_cross_pool_gap_pct:.1f}% "
                        f"price divergence across concurrent liquidity pools."
                    ),
                )
            )

    return current, steps
