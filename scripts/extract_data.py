#!/usr/bin/env python3
"""
WalkForDignity - Location Mapping Master -> points.json extractor.

Reads the "Location Mapping Master" sheet of WalkforDignity.xlsx, parses the
coordinates stored in the column literally named "Column 14" (format
"23.0911305, 72.6603406"), and falls back to geocoding when that column is
empty. The fallback builds a query from the Start Point / End Point / Night
Halt / Taluka / District columns and geocodes it with an external service
(Photon by default - no API key, Nominatim or Google as alternatives).

Output: client/public/data/points.json (plus points.geojson for GIS tools).

Usage examples
--------------
# Parse only (no network):
python scripts/extract_data.py --input WalkforDignity.xlsx

# Parse + geocode missing coordinates with Photon (free, no key):
python scripts/extract_data.py --input WalkforDignity.xlsx --geocode

# Use Google Geocoding API instead:
python scripts/extract_data.py --geocode --geocoder google --google-key AIza...

# Run offline using a previously written cache:
python scripts/extract_data.py --geocode --cache scripts/geocode_cache.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from collections import OrderedDict

import pandas as pd

# ---------------------------------------------------------------------------
# Sheet column headers -> internal field keys.
# The coordinate column is matched by header string (it is literally
# "Column 14" in the source file).
# ---------------------------------------------------------------------------
HEADER_TO_FIELD = {
    "Day": "day",
    "Date": "date",
    "State": "state",
    "District": "district",
    "Taluka": "taluka",
    "Start Point": "startPoint",
    "End Point": "endPoint",
    "Column 14": "coordRaw",
    "KM": "km",
    "Rest Point 1": "restPoint1",
    "Rest Point 2": "restPoint2",
    "Night Halt": "nightHalt",
    "Route Status": "routeStatus",
    "District Collector Name": "districtCollectorName",
    "District Collector Mobile Number": "districtCollectorMobile",
    "Sarpanch Name": "sarpanchName",
    "Sarpanch Mobile": "sarpanchMobile",
    "Talati Name": "talatiName",
    "Talati Mobile": "talatiMobile",
    "Gram Panchayat Name": "gramPanchayatName",
    "Panchayat Address": "panchayatAddress",
    "CSC Centre Name": "cscCentreName",
    "CSC Operator Name": "cscOperatorName",
    "CSC Mobile": "cscMobile",
    "School Name": "schoolName",
    "Principal Name": "principalName",
    "Principal Mobile": "principalMobile",
    "College Name": "collegeName",
    "Hospital/PHC Name": "hospitalName",
    "Hospital Contact": "hospitalContact",
    "Police Station": "policeStation",
    "Police Contact": "policeContact",
    "Local NGO": "localNgo",
    "NGO Contact Person": "ngoContactPerson",
    "NGO Mobile": "ngoMobile",
    "Labour Chowk Location/Union": "labourChowk",
    "Worker Cluster Type": "workerClusterType",
    "Local Media Name": "localMediaName",
    "Reporter Name": "reporterName",
    "Reporter Mobile": "reporterMobile",
    "Influencer Name": "influencerName",
    "Influencer Mobile": "influencerMobile",
    "Volunteer Lead": "volunteerLead",
    "Volunteer Mobile": "volunteerMobile",
    "Accommodation Type": "accommodationType",
    "Accommodation Contact": "accommodationContact",
    "Medical Support": "medicalSupport",
    "Local Sponsor": "localSponsor",
    "Meeting Planned": "meetingPlanned",
    "Night Halt Confirmed": "nightHaltConfirmed",
    "Social Media Coverage": "socialMediaCoverage",
}

# Header names that appear more than once. The first occurrence wins the base
# key; later occurrences get the given suffix.
DUPLICATE_HEADERS = {"Remarks": "remarksFinal"}

# How output fields are grouped for the UI sidebar. Fields that carry a large
# amount of per-district data live in the "district" group (shown as its own
# section); everything else is shown in a single "Stop Details" section.
FIELD_GROUPS = OrderedDict(
    [
        (
            "locationDetails",
            [
                "day", "date", "state", "district", "taluka", "startPoint",
                "endPoint", "km", "restPoint1", "restPoint2", "nightHalt",
                "routeStatus", "remarks",
                "sarpanchName", "sarpanchMobile", "talatiName", "talatiMobile",
                "gramPanchayatName", "panchayatAddress",
                "cscCentreName", "cscOperatorName", "cscMobile",
                "schoolName", "principalName", "principalMobile", "collegeName",
                "hospitalName", "hospitalContact", "policeStation", "policeContact",
                "localMediaName", "reporterName", "reporterMobile",
                "influencerName", "influencerMobile",
                "volunteerLead", "volunteerMobile", "accommodationType",
                "accommodationContact", "medicalSupport", "localSponsor",
                "meetingPlanned", "nightHaltConfirmed", "socialMediaCoverage",
            ],
        ),
        (
            "district",
            [
                "districtCollectorName", "districtCollectorMobile",
                "localNgo", "ngoContactPerson", "ngoMobile",
                "labourChowk", "workerClusterType",
            ],
        ),
    ]
)

INDIA_BBOX = {"min_lat": 6.0, "max_lat": 38.0, "min_lng": 67.0, "max_lng": 99.0}
CLEAN_RE = re.compile(r"\s+")
URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)

# Rough bounding boxes for the states present in the source sheet. Used to
# validate coordinates from the "Column 14" cell: if a coord lands outside the
# stated state, it is almost certainly a copy-paste error (e.g. the Manki stop
# in Karnataka carries a Gujarat coordinate) and we fall back to geocoding.
STATE_BBOX = {
    "gujarat": {"min_lat": 20.1, "max_lat": 24.7, "min_lng": 68.1, "max_lng": 74.5},
    "maharashtra": {"min_lat": 15.6, "max_lat": 22.0, "min_lng": 72.6, "max_lng": 80.9},
    "karnataka": {"min_lat": 11.6, "max_lat": 18.3, "min_lng": 74.1, "max_lng": 78.6},
    "goa": {"min_lat": 14.9, "max_lat": 15.8, "min_lng": 73.7, "max_lng": 74.3},
    "kerala": {"min_lat": 8.0, "max_lat": 12.8, "min_lng": 74.7, "max_lng": 77.4},
    "tamil nadu": {"min_lat": 8.0, "max_lat": 13.6, "min_lng": 76.2, "max_lng": 80.4},
}


def coord_matches_state(lat: float, lng: float, state: str | None) -> bool:
    """True when the coordinate plausibly falls inside the stated state."""
    bbox = STATE_BBOX.get((state or "").strip().lower())
    if not bbox:
        return True  # unknown state -> don't reject
    return (
        bbox["min_lat"] <= lat <= bbox["max_lat"]
        and bbox["min_lng"] <= lng <= bbox["max_lng"]
    )


# ---------------------------------------------------------------------------
# Small text / value helpers
# ---------------------------------------------------------------------------
def clean_text(value: object) -> str | None:
    """Collapse whitespace/newlines into a single clean string or None."""
    if value is None:
        return None
    text = str(value).replace("\u00a0", " ").strip()
    text = URL_RE.sub("", text)  # drop embedded map/url links
    text = CLEAN_RE.sub(" ", text).strip()
    return text or None


def primary_token(value: object) -> str | None:
    """Best single token for geocoding: the first meaningful line/word set."""
    text = clean_text(value)
    if not text:
        return None
    first_line = str(value).splitlines()[0].strip()
    return clean_text(first_line) or text


def to_number(value: object):
    """Convert numeric-ish cells (KM, Day) to int/float or None."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        f = float(value)
        return int(f) if f.is_integer() else f
    text = str(value).strip().replace(",", "")
    try:
        f = float(text)
        return int(f) if f.is_integer() else f
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# Coordinate parsing from the "Column 14" cell
# ---------------------------------------------------------------------------
def parse_coord_cell(raw: object) -> dict | None:
    """'23.0911305, 72.6603406' -> {lat, lng}. Validates against India bbox."""
    if raw is None:
        return None
    text = str(raw).replace("|", ",").replace(";", ",").strip()
    parts = [p.strip() for p in re.split(r"[,\s]+", text) if p.strip()]
    if len(parts) < 2:
        return None
    try:
        a, b = float(parts[0]), float(parts[1])
    except ValueError:
        return None
    for lat, lng in ((a, b), (b, a)):
        if -90 <= lat <= 90 and -180 <= lng <= 180:
            if INDIA_BBOX["min_lat"] <= lat <= INDIA_BBOX["max_lat"] and \
               INDIA_BBOX["min_lng"] <= lng <= INDIA_BBOX["max_lng"]:
                return {"lat": lat, "lng": lng}
    return None


# ---------------------------------------------------------------------------
# Geocoding backends
# ---------------------------------------------------------------------------
def _http_get_json(url: str, timeout: int = 25):
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "WalkforDignity-GIS/1.0 (all-india trip mapper)"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def geocode_photon(query: str) -> dict | None:
    url = (
        "https://photon.komoot.io/api/?q=" + urllib.parse.quote(query)
        + f"&limit=1&lang=en&bbox={INDIA_BBOX['min_lng']},{INDIA_BBOX['min_lat']},{INDIA_BBOX['max_lng']},{INDIA_BBOX['max_lat']}"
    )
    data = _http_get_json(url)
    features = data.get("features") or []
    if not features:
        return None
    lon, lat = features[0]["geometry"]["coordinates"]
    return {"lat": float(lat), "lng": float(lon)}


def geocode_nominatim(query: str) -> dict | None:
    url = (
        "https://nominatim.openstreetmap.org/search?q="
        + urllib.parse.quote(query)
        + "&format=json&limit=1&countrycodes=in"
    )
    data = _http_get_json(url)
    if not data:
        return None
    return {"lat": float(data[0]["lat"]), "lng": float(data[0]["lon"])}


def geocode_google(query: str, api_key: str) -> dict | None:
    if not api_key:
        return None
    url = (
        "https://maps.googleapis.com/maps/api/geocode/json?address="
        + urllib.parse.quote(query)
        + "&region=in&key=" + urllib.parse.quote(api_key)
    )
    data = _http_get_json(url)
    if data.get("status") != "OK" or not data.get("results"):
        return None
    loc = data["results"][0]["geometry"]["location"]
    return {"lat": loc["lat"], "lng": loc["lng"]}


def build_geocoder(name: str, google_key: str, sleep: float):
    if name == "google":
        return lambda q: geocode_google(q, google_key), 0.0
    if name == "nominatim":
        return geocode_nominatim, max(sleep, 1.1)
    return geocode_photon, max(sleep, 0.0)


def build_query_candidates(row: dict) -> list[str]:
    """Ordered list of query strings, most specific first.

    Because the source data occasionally holds junk/label text in the District
    column (e.g. "southern sub-district"), we generate multiple variants that
    progressively drop admin levels so a clean {place, state, India} query
    still gets tried.
    """
    district = row.get("district")
    taluka = row.get("taluka")
    state = row.get("state")
    admin_levels = [
        [x for x in (district, taluka) if x],   # district + taluka
        [x for x in (taluka,) if x],            # taluka only
        [x for x in (district,) if x],          # district only
    ]

    def join(parts):
        return ", ".join([x for x in parts if x]) or None

    cands = []
    places = [row[k] for k in ("endPoint", "nightHalt", "startPoint") if row.get(k)]

    for place in places:
        for adm in admin_levels:
            cands.append(join([place, *adm, state, "India"]))
        cands.append(join([place, state, "India"]))
        cands.append(join([place, "India"]))
        cands.append(place)

    if not places:
        # Only rows with an actual admin anchor are locatable. A bare state or
        # "India" would geocode to a meaningless centroid, so stay null instead.
        if district:
            cands.append(join([district, state, "India"]))
            cands.append(join([district, "India"]))
        elif taluka:
            cands.append(join([taluka, state, "India"]))

    dedup = []
    for c in cands:
        if c and c not in dedup:
            dedup.append(c)
    return dedup


# ---------------------------------------------------------------------------
# Main extraction
# ---------------------------------------------------------------------------
def load_rows(xlsx_path: str, sheet: str) -> list[dict]:
    df = pd.read_excel(xlsx_path, sheet_name=sheet, dtype=object)
    df = df.fillna("")

    headers = [str(h).strip() for h in df.columns]
    if "Column 14" not in headers:
        sys.exit(
            f'ERROR: expected a column literally named "Column 14" in sheet '
            f'"{sheet}". Found: {headers}'
        )

    # Map each header position to a field key (handle duplicate headers).
    seen: dict[str, int] = {}
    col_to_field: dict[int, str] = {}
    for i, h in enumerate(headers):
        if h in seen:
            seen[h] += 1
            col_to_field[i] = DUPLICATE_HEADERS.get(h, f"{HEADER_TO_FIELD.get(h, h)}_{seen[h]}")
        else:
            seen[h] = 1
            col_to_field[i] = HEADER_TO_FIELD.get(h, h)
    # Normalise the coords column key to "coordRaw" regardless.
    coord_field = None
    for i, h in enumerate(headers):
        if h == "Column 14":
            coord_field = col_to_field[i]

    rows = []
    for _, sr in df.iterrows():
        rec: dict = {}
        for i, h in enumerate(headers):
            rec[col_to_field[i]] = sr.iloc[i]
        rec["coordFieldName"] = coord_field
        rows.append(rec)
    return rows


def normalize_row(row: dict) -> dict:
    out: dict = {}
    for key, val in row.items():
        if key == "coordFieldName":
            continue
        if key == "day":
            out[key] = to_number(val)
        elif key == "km":
            out[key] = to_number(val)
        elif key == "coordRaw":
            out["coordRaw"] = clean_text(val)
        else:
            out[key] = clean_text(val)
    return out


def geocode_row(row: dict, geocode_fn, cache: dict, do_geocode: bool) -> tuple[dict | None, str | None]:
    """Return (location dict or None, query used or None)."""
    for query in build_query_candidates(row):
        key = query.lower()
        if key in cache and cache[key]:
            return cache[key], query
        if not do_geocode:
            continue
        try:
            loc = geocode_fn(query)
        except Exception as exc:  # network issues etc.
            print(f"    !! geocoder error for {query!r}: {exc}")
            loc = None
        cache[key] = loc
        if loc:
            return loc, query
    return None, None


def main() -> int:
    ap = argparse.ArgumentParser(description="Extract points.json from WalkforDignity.xlsx")
    ap.add_argument("--input", default="WalkforDignity.xlsx", help="Path to the .xlsx file")
    ap.add_argument("--sheet", default="Location Mapping Master", help="Sheet name to read")
    ap.add_argument("--output", default="client/public/data/points.json", help="Output JSON path")
    ap.add_argument("--geojson-output", default="client/public/data/points.geojson", help="Output GeoJSON path (optional)")
    ap.add_argument("--geocode", action="store_true", help="Enable fallback geocoding for rows without coordinates")
    ap.add_argument("--geocoder", choices=["photon", "nominatim", "google"], default="photon")
    ap.add_argument("--google-key", default=os.environ.get("GOOGLE_GEOCODE_API_KEY", ""), help="Google Geocoding API key (when --geocoder google)")
    ap.add_argument("--cache", default="scripts/geocode_cache.json", help="Geocoding result cache file")
    ap.add_argument("--sleep", type=float, default=0.25, help="Seconds to pause between geocode requests")
    args = ap.parse_args()

    if not os.path.exists(args.input):
        sys.exit(f"ERROR: input file not found: {args.input}")

    print(f"[1/4] Reading sheet '{args.sheet}' from {args.input} ...")
    rows = load_rows(args.input, args.sheet)
    print(f"      parsed {len(rows)} raw rows")

    print("[2/4] Normalizing fields ...")
    rows = [normalize_row(r) for r in rows]
    rows = [r for r in rows if any(r.values())]  # drop fully empty trailing rows

    cache: dict = {}
    if os.path.exists(args.cache):
        try:
            with open(args.cache, "r", encoding="utf-8") as fh:
                cache = json.load(fh)
        except Exception:
            cache = {}

    geocode_fn, min_sleep = build_geocoder(args.geocoder, args.google_key, args.sleep)

    print(f"[3/4] Extracting coordinates (geocoder={args.geocoder}, geocode={args.geocode}) ...")
    points, missing = [], 0
    for idx, row in enumerate(rows, start=1):
        loc = parse_coord_cell(row.get("coordRaw"))
        if loc and not coord_matches_state(loc["lat"], loc["lng"], row.get("state")):
            print(f"    row {idx}: Column 14 coord outside stated state "
                  f"({row.get('state')}) -> using geocoding fallback")
            loc = None
        used = {"geocoded": False, "geocoder": None, "query": None}
        if loc is None:
            loc, query = geocode_row(row, geocode_fn, cache, args.geocode)
            if loc:
                used = {"geocoded": True, "geocoder": args.geocoder, "query": query}
            else:
                missing += 1
                if args.geocode:
                    print(f"    row {idx}: NO match for Day {row.get('day')} "
                          f"({row.get('endPoint') or row.get('startPoint')})")
        if loc is None:
            loc = {"lat": None, "lng": None}
        loc = {**loc, **used}

        groups = OrderedDict()
        for gname, fields in FIELD_GROUPS.items():
            values = {}
            for f in fields:
                v = row.get(f)
                if f == "remarks":
                    v = row.get("remarksFinal") or row.get("remarks")
                if v is not None and v != "":
                    values[f] = v
            groups[gname] = values

        point = {
            "id": idx,
            "day": row.get("day"),
            "date": row.get("date"),
            "location": loc,
            "groups": dict(groups),
        }
        points.append(point)
        if args.geocode:
            time.sleep(min_sleep)

    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    if args.cache and args.geocode:
        os.makedirs(os.path.dirname(args.cache), exist_ok=True)
        with open(args.cache, "w", encoding="utf-8") as fh:
            json.dump(cache, fh, ensure_ascii=False, indent=1)

    total = len(points)
    with_coords = sum(1 for p in points if p["location"].get("lat") is not None)
    geocoded = sum(1 for p in points if p["location"].get("geocoded"))

    payload = {
        "meta": {
            "source": os.path.basename(args.input),
            "sheet": args.sheet,
            "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "targetScale": 1095,
            "totalPoints": total,
            "withCoordinates": with_coords,
            "geocoded": geocoded,
            "needsGeocoding": total - with_coords,
        },
        "points": points,
    }

    with open(args.output, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)

    if args.geojson_output:
        features = []
        for p in points:
            if p["location"].get("lat") is None:
                continue
            props = {"id": p["id"], "day": p["day"], "date": p["date"]}
            for gname, values in p["groups"].items():
                props.update(values)
            features.append({
                "type": "Feature",
                "properties": props,
                "geometry": {
                    "type": "Point",
                    "coordinates": [p["location"]["lng"], p["location"]["lat"]],
                },
            })
        with open(args.geojson_output, "w", encoding="utf-8") as fh:
            json.dump({"type": "FeatureCollection", "features": features}, fh, ensure_ascii=False, indent=2)

    print(f"[4/4] Wrote {args.output}")
    print(f"      totalPoints={total}  withCoordinates={with_coords}  "
          f"geocodedFallback={geocoded}  needsGeocoding={missing}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
