"""Execute structured hypothesis specs against real inputs."""
from datetime import datetime, timedelta

import pandas as pd
from fastapi import APIRouter, Request
from lattice_contracts.models import CleaningStep, HypothesisSpec, Provenance
from lattice_data.adapters.fred import FredAdapter
from lattice_data.fred_client import FredAPIError
from lattice_data.storage import default_field_for_instrument
from lattice_quant.hypothesis_battery import choose_battery, claim_type
from lattice_quant.hypothesis_runner import HypothesisEvidenceResult, run_hypothesis
from lattice_quant.registry import ModelContext

from app.actions import blink_url, load_result, save_result
from app.executor import STUDY_EXECUTOR
from app.ledger import archive_preview, input_hash, record_requested, record_results, workspace_id
from app.model_inputs import _series
from app.provider import ApiError, DataProvider, get_provider, parse_query_timestamp
from app.source_calls import source_feed


router = APIRouter()


def _regular_context(spec: HypothesisSpec, provider: DataProvider, start: datetime, end: datetime) -> ModelContext:
    inputs, provenance = {}, []
    metadata = {}
    start_pad = start - timedelta(days=14)
    if spec.sample.freq == "1h":
        start_pad = start - timedelta(hours=2)
    for role, side in (("x", spec.cause), ("y", spec.effect)):
        inst, adapter = provider.resolve_instrument(side.instrument_id)
        metadata[role] = {"label": inst.name, "field": default_field_for_instrument(inst)}
        if isinstance(adapter, FredAdapter):
            if spec.sample.freq == "1h":
                raise ApiError(400, "invalid_params", "FRED inputs require daily or weekly sampling")
            try:
                observations = adapter.fetch_observations(inst, start_pad, end)
            except FredAPIError as exc:
                raise ApiError(502, "upstream_error", str(exc)) from exc
            released = {pd.Timestamp(o.release_at): o.value for o in observations
                        if pd.Timestamp(o.release_at) <= pd.Timestamp(end)}
            values = pd.Series(released, index=pd.DatetimeIndex(released, tz="UTC"), dtype=float).sort_index()
            fetched = adapter.client.last_success_at
            if fetched is None:
                raise ApiError(502, "upstream_error", "FRED did not provide a fetch timestamp")
            prov = Provenance(source="fred", endpoint="/fred/series/observations", fetched_at=fetched,
                              as_of=values.index[-1].isoformat() if len(values) else fetched,
                              sample=provider.fixture_mode)
        else:
            raw = provider.load_or_fetch_series(inst.id, field=default_field_for_instrument(inst),
                                                freq="1h" if spec.sample.freq == "1h" else "1d",
                                                start=start_pad, end=end, fill_gaps=False, observed_only=True)
            values, prov = _series(raw), raw.provenance
        if spec.sample.freq == "1w":
            days = values.index.ceil("D")
            index = days + pd.to_timedelta((-days.weekday) % 7, unit="D")
        else:
            index = values.index.ceil("h" if spec.sample.freq == "1h" else "D")
        values = values.set_axis(index).loc[~index.duplicated(keep="last")]
        inputs[role] = values
        provenance.append(prov)
    # Align the raw levels before the battery applies its specified transforms.
    frame = pd.concat(inputs, join="inner", axis=1).sort_index()
    for i, prov in enumerate(provenance):
        copied = prov.model_copy(deep=True)
        copied.cleaning.append(CleaningStep(kind="calendar_align", count=len(frame),
                                           detail="Matched observed time buckets at or after publication, without filling."))
        provenance[i] = copied
    return ModelContext({role: frame[role] for role in frame}, {}, spec.sample.from_, spec.sample.to, provenance,
                        metadata)


def _context(spec: HypothesisSpec, provider: DataProvider) -> ModelContext:
    start = parse_query_timestamp(spec.sample.from_, is_end=False)
    end = parse_query_timestamp(spec.sample.to, is_end=True)
    if start is None or end is None or start >= end:
        raise ApiError(400, "invalid_range", "Provide an ordered hypothesis sample")
    start, end = provider.snapshot_range(start, end)
    # Normalize to explicit timestamps before the quant range cuts.
    spec.sample.from_, spec.sample.to = start.isoformat(), end.isoformat()
    if claim_type(spec) != "weekend":
        return _regular_context(spec, provider, start, end)
    asset = spec.cause.instrument_id
    inst, _ = provider.resolve_instrument(asset)
    if inst.asset_class != "tokenized_stock" or spec.sample.freq != "1w":
        raise ApiError(400, "invalid_params", "Weekend tests require weekly outcomes from a tokenized stock")
    series = provider.load_or_fetch_series(asset, field="price", freq="1h",
                                           start=start, end=end, fill_gaps=False, observed_only=True)
    return ModelContext({asset: _series(series)}, {"asset": asset},
                        spec.sample.from_, spec.sample.to, [series.provenance])


@router.post("/hypothesis/run")
async def run(body: HypothesisSpec, request: Request, workspaceId: str | None = None):
    raw = await request.json()
    workspace = workspace_id(workspaceId if workspaceId is not None else raw.get("workspaceId"))
    record = record_requested(raw.get("record", False))
    return await STUDY_EXECUTOR.run(lambda: _run(body, request, workspace, record))


def evaluate_hypothesis(body: HypothesisSpec) -> HypothesisEvidenceResult:
    if not 0 < body.alpha < 1 or not body.claim.strip() or len(body.claim) > 600:
        raise ApiError(400, "invalid_params", "Supply a claim and alpha between zero and one")
    try:
        choose_battery(body)
        provider = get_provider()
        with source_feed("lab", "Hypothesis tests"):
            context = _context(body, provider)
            result = run_hypothesis(body, context)
    except ValueError as exc:
        raise ApiError(400, "invalid_params", str(exc)) from exc
    data_hash = input_hash(context)
    for test in result.tests:
        test.params.update(provider.snapshot_tags())
        test.params["dataHash"] = data_hash
    return result


def _run(body: HypothesisSpec, request: Request, workspace: str, record: bool):
    result = evaluate_hypothesis(body)
    params = body.model_dump(by_alias=True, mode="json")
    if record:
        record_results(workspace, [(test, params) for test in result.tests])
    else:
        for test in result.tests:
            archive_preview(test, params)
    save_result(result)
    result.blink_url = blink_url(request, result.id)
    return result.model_dump(by_alias=True, mode="json")


@router.get("/hypothesis/{result_id}")
def retrieve(result_id: str, request: Request):
    result = load_result(result_id)
    if result is None:
        raise ApiError(404, "not_found", "Lattice result not found")
    result.blink_url = blink_url(request, result.id)
    return result.model_dump(by_alias=True, mode="json")
