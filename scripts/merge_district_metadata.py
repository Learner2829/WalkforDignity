#!/usr/bin/env python3
"""
Merge the rich Excel metadata from the original stops into the generated
All India dataset.

The 1095-point dataset is generated from the 93 original stops. Every generated
point that lands near an original stop carries a "nearOriginalStop" reference
(e.g. "Day 1 (Stop #1)") in its placeInfo group. This script copies the full
metadata of that original stop (district-level contacts, labour chowk / worker
cluster info, NGO contacts, remarks, etc.) onto the matching generated point so
the app can display the complete Excel information in the sidebar.

The original stop is extracted from the xlsx with extract_data.py using the
"Stop Details" + "District" grouping, so groups are copied as-is. Fields the
generated point already has (its own reverse-geocoded location details) are
never overwritten - only missing fields (Rest Point 1/2, Remarks, contacts)
are filled in.

It also re-appends the user-added stop #1096 (created through the app UI) that
only lives in the database, so a fresh re-seed does not lose it.

Usage:
    python scripts/merge_district_metadata.py \
        --source scripts/_fresh_93_points.json \
        --target client/public/data/points.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys

STOP_RE = re.compile(r"Stop #(\d+)")

# Stop #1096 was added through the app UI and only exists in the database.
# Reproduce it here so re-seeding from points.json does not drop it.
USER_ADDED_POINT = {
    "id": 1096,
    "day": 777,
    "date": "15-05-2027",
    "location": {
        "lat": 26.9124,
        "lng": 75.7873,
        "geocoded": False,
        "geocoder": None,
        "query": None,
    },
    "groups": {
        "locationDetails": {
            "day": 777,
            "date": "15-05-2027",
            "endPoint": "Jaipur",
        },
        "transport": {
            "vehicleNumber": "RJ-14-AB-1234",
        },
    },
}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", default="scripts/_fresh_93_points.json",
                    help="Fresh extract of the 93 original stops (full Excel columns)")
    ap.add_argument("--target", default="client/public/data/points.json",
                    help="Generated All India dataset to enrich")
    args = ap.parse_args()

    if not os.path.exists(args.source):
        sys.exit(f"ERROR: source not found: {args.source}")
    if not os.path.exists(args.target):
        sys.exit(f"ERROR: target not found: {args.target}")

    with open(args.source, "r", encoding="utf-8") as fh:
        originals = json.load(fh).get("points", [])
    with open(args.target, "r", encoding="utf-8") as fh:
        payload = json.load(fh)

    by_id = {int(p["id"]): p for p in originals}

    linked = enriched_district = enriched_details = 0
    for point in payload.get("points", []):
        ref = point.get("groups", {}).get("placeInfo", {}).get("nearOriginalStop")
        m = STOP_RE.search(str(ref or ""))
        if not m:
            continue
        orig = by_id.get(int(m.group(1)))
        if not orig:
            continue
        linked += 1
        groups = point.setdefault("groups", {})
        ogroups = orig.get("groups", {})

        district_vals = ogroups.get("district", {})
        if district_vals:
            merged = dict(groups.get("district", {}))
            for k, v in district_vals.items():
                if v is not None and str(v).strip() != "":
                    merged[k] = v
            if merged:
                groups["district"] = merged
                enriched_district += 1

        detail_vals = ogroups.get("locationDetails", {})
        if detail_vals:
            existing = dict(groups.get("locationDetails", {}))
            merged = dict(existing)
            for k, v in detail_vals.items():
                if v is None or str(v).strip() == "":
                    continue
                if k not in existing:
                    merged[k] = v
            if merged != existing:
                groups["locationDetails"] = merged
                enriched_details += 1

    existing_ids = {int(p["id"]) for p in payload.get("points", [])}
    if USER_ADDED_POINT["id"] not in existing_ids:
        payload["points"].append(USER_ADDED_POINT)

    payload.setdefault("meta", {})["totalPoints"] = len(payload["points"])

    os.makedirs(os.path.dirname(args.target), exist_ok=True)
    with open(args.target, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)

    print(f"linked {linked} generated stops to original stops")
    print(f"  +district metadata : {enriched_district}")
    print(f"  +stop details       : {enriched_details}")
    print(f"  total points        : {len(payload['points'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
