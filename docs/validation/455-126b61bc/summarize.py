"""Recompute #455 elapsed time percentiles from synthetic observations."""
import csv
from collections import defaultdict
from math import ceil, isfinite
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FIELDS = ("writer_ms", "deferred_ms", "commit_ms", "overhead_ms")
BATCHES = {
    ("initial", variant, history): 3
    for variant in ("control", "indexedclock")
    for history in (200, 2000)
}
BATCHES.update({
    ("01", "control", 200): 10,
    ("02", "indexedclock", 200): 10,
    ("03", "indexedclock", 200): 10,
    ("04", "control", 200): 10,
})


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def read_csv(name):
    with (ROOT / name).open(encoding="utf-8", newline="") as stream:
        yield from csv.DictReader(stream)


def key(record):
    return record["batch"], record["variant"], int(record["history"])


def summarize():
    races = set()
    for row in read_csv("collisions.csv"):
        batch = key(row)
        check(batch not in races, "duplicate collision batch")
        races.add(batch)
        check([row[k] for k in ("attempts", "confirmed", "rejected")] == ["2", "1", "1"],
              "unexpected same-slot result")
        check(row["reason"] in ("BOOKING_TECHNICIAN_UNAVAILABLE", "BOOKING_SLOT_TAKEN"),
              "unexpected rejection")
    check(races == BATCHES.keys(), "incomplete collision batches")

    expected = {
        (*batch, scenario, n, ordinal)
        for batch, count in BATCHES.items()
        for scenario in ("same-shop", "across-shops")
        for n in range(1, count + 1)
        for ordinal in range(1, 5)
    }
    count = len(expected)
    groups = defaultdict(list)
    for row in read_csv("timings.csv"):
        batch = key(row)
        label = (*batch, row["scenario"])
        entry = (*label, int(row["round"]), int(row["ordinal"]))
        check(entry in expected, "unexpected or duplicate timing")
        expected.remove(entry)
        values = tuple(float(row[f]) for f in FIELDS)
        check(all(isfinite(x) and x >= 0 for x in values), "invalid timing")
        groups[label].append(values)
        if batch[0] != "initial":
            groups[("pooled", *label[1:])].append(values)
    check(not expected, "missing timing")

    print(f"Non-overlap writes: {count}. Same-slot pairs: {len(races)}, one confirmed per pair.")
    print("batch variant history scenario n", *(f + "(p50/p95)" for f in FIELDS))
    for label, values in sorted(groups.items()):
        n = len(values)
        results = []
        for column in zip(*values):
            ordered = sorted(column)
            results.append("/".join(f"{ordered[ceil(p*n)-1]:.3f}" for p in (0.50, 0.95)))
        print(*label, n, *results)


if __name__ == "__main__":
    summarize()
