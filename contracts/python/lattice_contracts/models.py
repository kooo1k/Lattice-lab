"""Lattice shared contracts. FROZEN: changes go through docs/contract-requests.md.

Mirrors contracts/ts/index.ts. Python uses snake_case; the API serialises camelCase
(model_config alias_generator), so `fetched_at` is sent as `fetchedAt`.
"""
from __future__ import annotations

from typing import Any, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

Iso = str
Point = tuple[Iso, float]


class _M(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


SourceId = Literal["coingecko", "fred", "nyfed", "treasury", "fed_h41", "solana", "derived"]


class CleaningStep(_M):
    kind: Literal["gap_fill", "outlier_cap", "cross_pool_gap", "wash_trade_filter",
                  "thin_pool_filter", "honeypot_exclude", "calendar_align"]
    count: int
    detail: str


class Provenance(_M):
    source: SourceId
    endpoint: str
    fetched_at: Iso
    as_of: Iso
    cleaning: list[CleaningStep] = Field(default_factory=list)
    sample: bool = False


AssetClass = Literal["crypto", "solana_token", "tokenized_stock", "tokenized_commodity", "rate", "liquidity", "fx"]
Calendar = Literal["24x7", "nyse", "release"]


class InstrumentIds(_M):
    coingecko: Optional[str] = None
    solana_mint: Optional[str] = None
    fred: Optional[str] = None
    underlying: Optional[str] = None


class Instrument(_M):
    id: str
    symbol: str
    name: str
    asset_class: AssetClass
    calendar: Calendar
    ids: InstrumentIds = Field(default_factory=InstrumentIds)


Freq = Literal["1h", "1d", "1w"]
FieldName = Literal["price", "return", "level", "yield", "volume", "liquidity"]


class Series(_M):
    instrument_id: str
    field: FieldName
    freq: Freq
    points: list[Point]
    provenance: Provenance


Placement = Literal["pane", "overlay", "lens", "test"]
Category = Literal["time_series", "overlay", "lens", "test", "risk", "onchain"]


class StudyInput(_M):
    name: str
    kind: Literal["instrument", "window", "number", "choice"]
    default: Optional[Union[str, float]] = None
    options: Optional[list[str]] = None


class StudyDef(_M):
    id: str
    name: str
    category: Category
    placement: Placement
    question: str
    method: str
    inputs: list[StudyInput] = Field(default_factory=list)


Verdict = Literal["significant", "weak", "not_significant", "unstable", "passes", "fails", "conditional"]


class Stat(_M):
    name: str
    value: float
    ci: Optional[tuple[float, float]] = None
    p: Optional[float] = None
    q: Optional[float] = None


class Assumption(_M):
    name: str
    ok: bool
    detail: str


class MethodInfo(_M):
    model: str
    version: str
    formula: Optional[str] = None
    assumptions: list[Assumption] = Field(default_factory=list)


class Band(_M):
    lo: list[Point]
    hi: list[Point]


class PaneLine(_M):
    name: str
    points: list[Point]
    band: Optional[Band] = None
    axis: Optional[Literal["left", "right"]] = None


class RefLine(_M):
    value: float
    label: str


class PanePayload(_M):
    kind: Literal["pane"] = "pane"
    title: str
    lines: list[PaneLine]
    ref_lines: Optional[list[RefLine]] = None


class Shading(_M):
    from_: Iso = Field(alias="from")
    to: Iso
    state: Literal["calm", "normal", "stressed"]
    probability: Optional[float] = None


class Marker(_M):
    t: Iso
    label: str
    kind: Literal["event", "break"]


class OverlayPayload(_M):
    kind: Literal["overlay"] = "overlay"
    shading: Optional[list[Shading]] = None
    markers: Optional[list[Marker]] = None
    lines: Optional[list[PaneLine]] = None


LensKind = Literal["scatter", "distribution", "surface3d", "eigen", "heatmap", "fan", "leadlag", "table"]


class LensPayload(_M):
    """`data` shapes per lens kind are documented in contracts/ts/index.ts."""
    kind: Literal["lens"] = "lens"
    lens: LensKind
    title: str
    data: dict[str, Any]


class TestStatistic(_M):
    name: str
    value: float


class LagEffect(_M):
    lag: int
    beta: float
    ci_low: float
    ci_high: float
    selected: bool


class TestPayload(_M):
    kind: Literal["test"] = "test"
    question: str
    statistic: TestStatistic
    p: Optional[float] = None
    q: Optional[float] = None
    verdict: Verdict
    note: Optional[str] = None
    lag_effects: Optional[list[LagEffect]] = Field(default=None, exclude_if=lambda value: value is None)


class ModelTerm(_M):
    id: str
    label: str
    role: Literal["regressor", "interaction", "regime"]


class ModelFitSpec(_M):
    y: str
    terms: list[ModelTerm]
    estimator: Literal["OLS", "HAC"]
    hac_lags: int
    regime: Literal["all", "calm", "stressed"]


class ModelCoefficient(_M):
    term: str
    label: str
    estimate: float
    se: float
    t: float
    p: float
    ci_low: float
    ci_high: float


class ModelFitSummary(_M):
    n: int
    r2: float
    adj_r2: float
    sigma: float
    aic: float
    bic: float


class ModelFitPoint(_M):
    date: Iso
    y: float
    x: dict[str, float]
    fitted: float
    pi_low: float
    pi_high: float
    std_resid: Optional[float]
    regime: Optional[Literal["calm", "normal", "stressed"]]
    rolling_beta: Optional[float]
    rolling_low: Optional[float]
    rolling_high: Optional[float]


class ModelDiagnostic(_M):
    id: str
    label: str
    stat: Optional[float]
    p: Optional[float]
    passed: Optional[bool] = Field(alias="pass")
    detail: str


class ModelAcfPoint(_M):
    lag: int
    value: float


class ModelQqPoint(_M):
    theoretical: float
    sample: float


class ModelPlacebo(_M):
    observed: float
    shuffled: list[float]
    p: float


class ModelForecastPoint(_M):
    date: Iso
    predicted: float
    actual: float
    hit: bool


class ModelWalkForward(_M):
    points: list[ModelForecastPoint]
    rate: Optional[float]
    ci_low: Optional[float]
    ci_high: Optional[float]
    p: Optional[float]


class ModelComparison(_M):
    model: str
    terms: list[str]
    r2: float
    aic: float
    delta_aic: float


class RegimeCounts(_M):
    calm: int
    normal: int
    stressed: int


class PositionExposure(_M):
    trade_size_usd: float
    account_size_usd: float
    account_share_pct: float
    label: str


class ModelPayload(_M):
    kind: Literal["model"] = "model"
    spec: ModelFitSpec
    coefficients: list[ModelCoefficient]
    fit: ModelFitSummary
    series: list[ModelFitPoint]
    diagnostics: list[ModelDiagnostic]
    acf: list[ModelAcfPoint]
    acf_bound: float
    qq: list[ModelQqPoint]
    placebo: ModelPlacebo
    walk_forward: ModelWalkForward
    comparison: list[ModelComparison]
    finding: str
    regime_counts: Optional[RegimeCounts] = Field(default=None, exclude_if=lambda value: value is None)
    exposure: Optional[PositionExposure] = Field(default=None, exclude_if=lambda value: value is None)


class Range(_M):
    from_: Iso = Field(alias="from")
    to: Iso


class StudyRefusal(_M):
    reason: str
    observation_count: int
    minimum_required: int
    regime: Optional[str] = Field(default=None, exclude_if=lambda value: value is None)
    regime_counts: Optional[RegimeCounts] = Field(default=None, exclude_if=lambda value: value is None)


class StudyResult(_M):
    study_id: str
    params: dict[str, Union[str, float]] = Field(default_factory=dict)
    range: Range
    verdict: Optional[Verdict] = None
    stats: list[Stat] = Field(default_factory=list)
    payload: Union[PanePayload, OverlayPayload, LensPayload, TestPayload, ModelPayload] = Field(discriminator="kind")
    method: MethodInfo
    provenance: list[Provenance] = Field(default_factory=list)
    python_snippet: Optional[str] = None
    refusal: Optional[StudyRefusal] = Field(default=None, exclude_if=lambda value: value is None)


class HypothesisSide(_M):
    instrument_id: str
    transform: str
    horizon: Optional[str] = None


class HypothesisSample(_M):
    from_: Iso = Field(alias="from")
    to: Iso
    freq: Freq


class HypothesisSpec(_M):
    claim: str
    cause: HypothesisSide
    effect: HypothesisSide
    direction: Literal["same", "opposite", "any"]
    sample: HypothesisSample
    alpha: float = 0.05


class HypothesisResult(_M):
    id: str
    spec: HypothesisSpec
    tests: list[StudyResult]
    overall: Verdict
    passed: int
    total: int
    would_change: list[str] = Field(default_factory=list)
    lead_lag: Optional[LensPayload] = None
    blink_url: Optional[str] = None


class Holding(_M):
    instrument_id: str
    symbol: str
    amount: float
    value_usd: Optional[float]
    priced: bool


class Portfolio(_M):
    wallet: str
    holdings: list[Holding]
    total_usd: float
    provenance: list[Provenance] = Field(default_factory=list)


class SourceHealth(_M):
    source: SourceId
    status: Literal["live", "degraded", "down", "not_connected", "snapshot", "not_in_snapshot"]
    captured_at: Optional[Iso] = None
    last_success: Optional[Iso]
    freshness_seconds: Optional[float]
    usage_pct: Optional[float]
    feeds: list[str] = Field(default_factory=list)
