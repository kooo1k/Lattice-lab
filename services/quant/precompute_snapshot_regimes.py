"""Precompute the causal weekend regime labels for a captured demo snapshot."""
import argparse
from concurrent.futures import ProcessPoolExecutor
from datetime import UTC
import json
from pathlib import Path

from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START
from lattice_quant.regimes import (
    REGIME_CACHE_VERSION, _filtered_label, file_sha256, regime_prefix_key, regime_prefixes,
    snapshot_regime_cache_path,
)

from app.model_inputs import build_model_context
from app.provider import ApiError
from app.snapshot import open_snapshot


def write_cache(snapshot: Path, *, workers: int = 4) -> int:
    snapshot_hash = file_sha256(snapshot)
    provider = open_snapshot(snapshot)
    end = provider.as_of().astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    start = XSTOCKS_LAUNCH_START
    prefixes = {}
    for asset in ("nvdax", "tslax", "aaplx", "spyx"):
        try:
            ctx = build_model_context(provider, {"y": f"{asset}_monday_gap", "regime": "calm",
                                                  "terms": [f"{asset}_weekend_move"]},
                                      start, end, start.isoformat(), end.isoformat())
        except ApiError as exc:
            if asset == "nvdax":
                raise
            print(f"{asset} unavailable in this recording ({exc.code})")
            continue
        _, windows = regime_prefixes(ctx.inputs[ctx.params["regimeSource"]], ctx.inputs["regime_cutoff"])
        prefixes.update((regime_prefix_key(values), tuple(values)) for values in windows.values())

    with ProcessPoolExecutor(max_workers=workers) as executor:
        labels = dict(zip(prefixes, executor.map(_filtered_label, prefixes.values()), strict=True))
    if file_sha256(snapshot) != snapshot_hash:
        raise ValueError("The snapshot changed while its regime labels were being computed")
    output = snapshot_regime_cache_path(snapshot)
    temporary = output.with_suffix(".tmp")
    temporary.write_text(json.dumps({"version": REGIME_CACHE_VERSION, "snapshotSha256": snapshot_hash,
                                     "labels": labels}, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    temporary.replace(output)
    return len(labels)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path, help="Replay this snapshot while building its adjacent cache")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    count = write_cache(args.snapshot, workers=args.workers)
    print(f"Cached {count} regime labels in {snapshot_regime_cache_path(args.snapshot)}")
