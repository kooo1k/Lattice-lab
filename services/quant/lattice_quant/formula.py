"""A bounded arithmetic grammar for derived time series (BL-13)."""

from __future__ import annotations

import math
import operator
import re
from dataclasses import dataclass

import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, MethodInfo, PaneLine, PanePayload, Range, Stat, StudyDef, StudyInput
from lattice_contracts.models import StudyResult

from lattice_quant.helpers import ObservationShortfall
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.series_units import encode_series_metadata

STUDY_ID = "formula_series"
VERSION = "0.1.0"
TOKEN = re.compile(r"\s*(?:(?P<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|"
                   r"(?P<name>[a-z][a-z0-9_]*)|(?P<symbol>[+*/(),-]))", re.ASCII)
ROLLING = {"rolling_mean", "rolling_sum", "rolling_std", "rolling_min", "rolling_max"}
BINARY = {"+": operator.add, "-": operator.sub, "*": operator.mul, "/": np.divide}


@dataclass(frozen=True)
class Expression:
    kind: str
    value: str | float | int
    children: tuple[Expression, ...] = ()

    def references(self) -> set[str]:
        if self.kind == "series":
            return {str(self.value)}
        return set().union(*(child.references() for child in self.children))

    def lookback(self) -> int:
        extra = (int(self.value) if self.kind == "lag" else
                 int(self.value) - 1 if self.kind in ROLLING else 0)
        return extra + max((child.lookback() for child in self.children), default=0)


class Parser:
    def __init__(self, tokens: list[tuple[str, str]]) -> None:
        self.tokens = [*tokens, ("end", "")]
        self.position = 0

    def consume(self) -> tuple[str, str]:
        token = self.tokens[self.position]
        self.position += 1
        return token

    def expect(self, symbol: str) -> None:
        if self.tokens[self.position][1] != symbol:
            raise ValueError(f"Expected {symbol!r} in the formula.")
        self.consume()

    def binary(self, minimum: int = 0, depth: int = 0) -> Expression:
        left = self.primary(depth)
        levels = {"+": 1, "-": 1, "*": 2, "/": 2}
        while (precedence := levels.get(self.tokens[self.position][1], 0)) > minimum:
            _, symbol = self.consume()
            left = Expression("binary", symbol, (left, self.binary(precedence, depth + 1)))
        return left

    def primary(self, depth: int) -> Expression:
        if depth > 24:
            raise ValueError("The formula is nested too deeply.")
        kind, value = self.consume()
        if kind == "number":
            number = float(value)
            if not math.isfinite(number):
                raise ValueError("Formula numbers must be finite.")
            return Expression("number", number)
        if value in ("+", "-"):
            return Expression("unary", value, (self.primary(depth + 1),))
        if value == "(":
            item = self.binary(depth=depth + 1)
            self.expect(")")
            return item
        if kind != "name":
            raise ValueError("Expected a series, number or parenthesized expression.")
        if self.tokens[self.position][1] != "(":
            return Expression("series", value)
        if value not in {"lag", *ROLLING}:
            raise ValueError(f"Unknown formula function: {value}.")
        self.expect("(")
        child = self.binary(depth=depth + 1)
        self.expect(",")
        period_kind, period = self.consume()
        if period_kind != "number" or not period.isdecimal() or len(period) > 3 or not 1 <= int(period) <= 365:
            raise ValueError("Lag and rolling windows require a whole number from 1 to 365.")
        self.expect(")")
        return Expression(value, int(period), (child,))


def parse(expression: object) -> Expression:
    if not isinstance(expression, str) or not expression.strip() or len(expression) > 1024:
        raise ValueError("Supply a formula of 1 to 1,024 characters.")
    expression = expression.strip()
    tokens = []
    pos = 0
    while pos < len(expression):
        token = TOKEN.match(expression, pos)
        if token is None:
            raise ValueError(f"Unexpected formula character at position {pos + 1}.")
        tokens.append((token.lastgroup, token.group(token.lastgroup)))
        pos = token.end()
        if len(tokens) > 128:
            raise ValueError("The formula contains too many terms.")
    parser = Parser(tokens)
    tree = parser.binary()
    if parser.tokens[parser.position][0] != "end":
        raise ValueError("Unexpected term after the expression.")
    if not 1 <= len(tree.references()) <= 12:
        raise ValueError("A formula must reference one to 12 distinct series.")
    if tree.lookback() > 730:
        raise ValueError("Nested lag and rolling windows can look back at most 730 observations.")
    return tree


def _unit(symbol: str, a: str, b: str) -> str:
    if symbol in {"+", "-"}:
        if a and b and a != b:
            raise ValueError(f"Cannot {('add' if symbol == '+' else 'subtract')} {a} and {b}.")
        return a or b
    if symbol == "*":
        return " × ".join(filter(None, (a, b)))
    if a == b:
        return ""
    return f"{a or '1'} / {b}" if b else a


def _evaluate(tree: Expression, ctx: ModelContext) -> tuple[float | pd.Series, str]:
    if tree.kind == "number":
        return float(tree.value), ""
    if tree.kind == "series":
        name = str(tree.value)
        if name not in ctx.inputs:
            raise ValueError(f"Formula series {name!r} was not supplied.")
        return ctx.inputs[name], ctx.series_metadata.get(name, {}).get("unit", "")
    left, unit = _evaluate(tree.children[0], ctx)
    if tree.kind == "unary":
        return (-left if tree.value == "-" else left), unit
    if tree.kind == "binary":
        right, right_unit = _evaluate(tree.children[1], ctx)
        if isinstance(left, pd.Series) and isinstance(right, pd.Series):
            left, right = left.align(right, join="inner")
        symbol = str(tree.value)
        with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
            value = BINARY[symbol](left, right)
        if isinstance(value, pd.Series):
            value = value.where(np.isfinite(value))
        elif not math.isfinite(value):
            raise ValueError("Formula arithmetic produced a nonfinite constant.")
        return value, _unit(symbol, unit, right_unit)
    if not isinstance(left, pd.Series):
        raise ValueError(f"{tree.kind} requires a series argument.")
    periods = int(tree.value)
    if tree.kind == "lag":
        return left.shift(periods), unit
    rolling = left.rolling(periods, min_periods=periods)
    operation = tree.kind.removeprefix("rolling_")
    return getattr(rolling, operation)(), unit


def formula_values(ctx: ModelContext) -> tuple[pd.Series, str]:
    values, unit = _evaluate(parse(ctx.params["expression"]), ctx)
    if not isinstance(values, pd.Series):
        raise ValueError("Formula must produce a time series.")
    values = values.loc[ctx.range_from:ctx.range_to]
    values = values[np.isfinite(values)]
    if values.empty:
        raise ObservationShortfall("No dates have enough observed inputs for the formula.", 0, 1)
    return values, unit or "1"


def run(ctx: ModelContext) -> StudyResult:
    expression = ctx.params["expression"]
    values, unit = formula_values(ctx)
    name = ctx.params.get("name", "Derived series")
    if not isinstance(name, str) or not name.strip() or len(name) > 120:
        raise ValueError("The series name must contain 1 to 120 characters.")
    label = name.strip()
    return StudyResult(
        study_id=STUDY_ID, range=Range(from_=ctx.range_from, to=ctx.range_to),
        params={"expression": expression, "unit": unit or "1",
                "seriesMetadata": encode_series_metadata({**ctx.series_metadata, "derived": {
                    "label": label, "unit": unit or "1",
                }})},
        payload=PanePayload(title=label, lines=[PaneLine(name=label, points=[
            (stamp.isoformat(), float(value)) for stamp, value in values.items()
        ])]),
        stats=[Stat(name="Derived observations", value=len(values))],
        method=MethodInfo(model=STUDY_ID, version=VERSION, formula=expression, assumptions=[
            Assumption(name="Observed past values", ok=True,
                       detail="Lags count observed rows. Rolling windows end at the current row. "
                              "Arithmetic across series uses matching timestamps. Nonfinite points are omitted."),
        ]),
        provenance=ctx.provenance,
    )


register(Model(StudyDef(id=STUDY_ID, name="Calculate a formula", question="What does this formula produce?",
                        category="time_series", placement="pane", method="Arithmetic and trailing window functions",
                        inputs=[StudyInput(name="expression", kind="choice"),
                                StudyInput(name="name", kind="choice", default="Derived series")]),
               VERSION, run, min_obs=1))
