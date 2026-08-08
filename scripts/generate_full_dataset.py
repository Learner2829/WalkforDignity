#!/usr/bin/env python3
"""
Generate the complete 1,095-stop All India dataset.

Workflow
--------
1. Load the 92 validated stops from points.json (extracted from the xlsx).
2. Insert extra anchor cities so the grand All India circuit covers every
   mainland state / UT (Maharashtra, Andhra, Telangana, Odisha, West Bengal,
   the seven North-Eastern states, Sikkim, Bihar, UP, MP, Jharkhand,
   Chhattisgarh, Rajasthan, Punjab, J&K, Himachal, Uttarakhand, Delhi).
3. Request the full route with the FREE OSRM car profile (prefers main roads
   and National Highways), split into small chunks because OSRM caps the
   number of coordinates per request.
4. Resample the route geometry into EXACTLY --target-points points, spaced
   evenly along the route (~10 km apart when the circuit is ~11,000 km).
5. Enrich every point with the FREE APIs:
     - Photon (komoot) reverse geocoding -> name, locality, city, district,
       state, postcode, place type
     - Open-Meteo elevation API -> elevation in metres
6. Tag each point with its nearest original stop (if within 5 km) so the
   rich metadata from the Excel file stays cross-referenceable.
7. Write:
     - client/public/data/points.json            (app data - 1095 points)
     - client/public/downloads/all_india_1095_points.json   (download)
     - client/public/downloads/all_india_1095_points.csv    (download)
     - client/public/downloads/all_india_1095_points.geojson(download)
     - client/public/data/original_93_points.json          (backup)

Usage
-----
python scripts/generate_full_dataset.py --dry-run     # route distance + spacing only
python scripts/generate_full_dataset.py               # full generation (geocode + elevation)
python scripts/generate_full_dataset.py --no-elevation --no-geocode   # offline
"""

from __future__ import annotations

import argparse
import builtins
import json
import math
import os
import random
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

# ---------------------------------------------------------------------------
# Extra anchor cities that complete the All India circuit (beyond the original
# 92 validated stops which already trace Gujarat -> Karnataka -> Goa -> Kerala
# -> Kanyakumari along the west coast).
# ---------------------------------------------------------------------------
MAHARASHTRA_INSERTS = [
    ("Nashik", 19.9975, 73.7898),
    ("Pune", 18.5204, 73.8567),
    ("Kolhapur", 16.7050, 74.2433),
]

# East-coast return, North-Eastern arc, Northern arc, and back to Gujarat.
EAST_NORTH_ANCHORS = [
    ("Rameswaram", 9.2876, 79.3129),
    ("Madurai", 9.9252, 78.1198),
    ("Puducherry", 11.9416, 79.8083),
    ("Chennai", 13.0827, 80.2707),
    ("Nellore", 14.4426, 79.9865),
    ("Vijayawada", 16.5062, 80.6480),
    ("Hyderabad", 17.3850, 78.4867),
    ("Nagpur", 21.1458, 79.0882),
    ("Raipur", 21.2514, 81.6296),
    ("Bhubaneswar", 20.2961, 85.8245),
    ("Puri", 19.8135, 85.8312),
    ("Kolkata", 22.5726, 88.3639),
    ("Siliguri", 26.7271, 88.3953),
    ("Gangtok", 27.3389, 88.6065),      # Sikkim
    ("Siliguri", 26.7271, 88.3953),
    ("Guwahati", 26.1445, 91.7362),     # Assam
    ("Itanagar", 27.0844, 93.6053),     # Arunachal Pradesh
    ("Kohima", 25.6751, 94.1086),       # Nagaland
    ("Imphal", 24.8170, 93.9368),       # Manipur
    ("Aizawl", 23.7271, 92.7176),       # Mizoram
    ("Agartala", 23.8315, 91.2868),     # Tripura
    ("Shillong", 25.5788, 91.8933),     # Meghalaya
    ("Guwahati", 26.1445, 91.7362),
    ("Patna", 25.5941, 85.1376),        # Bihar
    ("Varanasi", 25.3176, 82.9739),
    ("Ranchi", 23.3441, 85.3096),       # Jharkhand
    ("Prayagraj", 25.4358, 81.8463),
    ("Lucknow", 26.8467, 80.9462),
    ("Agra", 27.1767, 78.0081),
    ("Gwalior", 26.2183, 78.1828),      # Madhya Pradesh
    ("Delhi", 28.6139, 77.2090),
    ("Amritsar", 31.6340, 74.8723),     # Punjab
    ("Jammu", 32.7266, 74.8570),        # J&K
    ("Srinagar", 34.0837, 74.7973),     # Kashmir valley
    ("Jammu", 32.7266, 74.8570),
    ("Shimla", 31.1048, 77.1734),       # Himachal Pradesh
    ("Chandigarh", 30.7333, 76.7794),
    ("Dehradun", 30.3165, 78.0322),     # Uttarakhand
    ("Haridwar", 29.9457, 78.1642),
    ("Delhi", 28.6139, 77.2090),
    ("Jaipur", 26.9124, 75.7873),       # Rajasthan
    ("Udaipur", 24.5854, 73.7125),
    ("Ahmedabad", 23.0225, 72.5714),    # back to start -> loop closed
]

OSRM_ENDPOINT = "https://router.project-osrm.org/route/v1/driving"
PHOTON_REVERSE = "https://photon.komoot.io/reverse"
BIGDATA_REVERSE = "https://api.bigdatacloud.net/data/reverse-geocode-client"
NOMINATIM_REVERSE = "https://nominatim.openstreetmap.org/reverse"
OPEN_METEO_ELEV = "https://api.open-meteo.com/v1/elevation"

OSRM_CHUNK = 60
ELEV_BATCH = 100
NEARBY_KM = 5.0
USER_AGENT = "WalkforDignity-GIS/2.0 (all-india trip generator)"

# Reverse-geocoding resilience (free APIs rate-limit hard under load).
REVGEO_MAX_ATTEMPTS = 4
REVGEO_BASE_WAIT = 4.0
CACHE_SAVE_EVERY = 100
PROVIDER_DEAD_AFTER = 3  # consecutive failures before a provider is skipped

# Per-provider fallback state, shared across enrichment worker threads.
_provider_failures = {"photon": 0, "bigdata": 0, "nominatim": 0}
_provider_lock = threading.Lock()
_nominatim_pace_lock = threading.Lock()  # Nominatim polite policy: ~1 req/s
_last_nominatim = [0.0]


def haversine_km(a, b):
    rlat, rlng, slat, slng = map(math.radians, (a[0], a[1], b[0], b[1]))
    dlat, dlng = slat - rlat, slng - rlng
    h = math.sin(dlat / 2) ** 2 + math.cos(rlat) * math.cos(slat) * math.sin(dlng / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(h))


def fetch_json(url, retries=4, timeout=45):
    """GET JSON with backoff. Rate-limit (429/5xx) waits honour Retry-After."""
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            last = exc
            if exc.code in (429, 500, 502, 503):
                wait = float(exc.headers.get("Retry-After", 0) or 0)
                wait = max(wait, 2 * (attempt + 1))
                time.sleep(wait + random.uniform(0, 1))
            else:
                time.sleep(1.5 * (attempt + 1))
        except Exception as exc:  # noqa: BLE001 - network / timeout errors
            last = exc
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"Request failed after {retries} tries: {last}")


def _route_chunk(chunk):
    """Route a single chunk; raises if OSRM cannot find a through-route."""
    geom = ";".join(f"{p[1]},{p[0]}" for p in chunk)
    url = (
        f"{OSRM_ENDPOINT}/{geom}"
        "?overview=full&geometries=geojson&steps=false&alternatives=false"
    )
    data = fetch_json(url)
    if data.get("code") != "Ok" or not data.get("routes"):
        raise RuntimeError(f"OSRM error: {data.get('code')} {data.get('message', '')}")
    route = data["routes"][0]
    part = [[la, ln] for ln, la in route["geometry"]["coordinates"]]
    return part, route.get("distance", 0)


def print(*args, **kwargs):
    """All progress output flushes immediately so a live log can be tailed."""
    kwargs.setdefault("flush", True)
    builtins.print(*args, **kwargs)


def route_geometry(coords):
    """Route through ordered [lat,lng] list via OSRM.

    Every consecutive pair is routed independently and stitched together. This
    is the most robust approach (single-pair requests always succeed, unlike
    long through-routes which OSRM occasionally rejects), and it is fast
    because pairs are requested concurrently.
    """
    pairs = list(zip(coords[:-1], coords[1:]))
    print(f"      routing {len(pairs)} legs concurrently (OSRM, highway-preferred) ...",
          flush=True)
    geometry = []
    total_m = 0
    with ThreadPoolExecutor(max_workers=12) as ex:
        results = list(ex.map(_route_chunk, pairs))
    for i, (part, dist) in enumerate(results):
        geometry.extend(part if not geometry else part[1:])
        total_m += dist
        if (i + 1) % 20 == 0 or i + 1 == len(results):
            print(f"      {i + 1}/{len(pairs)} legs routed ({total_m / 1000:,.0f} km so far)",
                  flush=True)
    return geometry, total_m


def resample(geometry, n_points):
    """Return exactly n_points coordinates spaced evenly along the polyline."""
    cum = [0.0]
    for a, b in zip(geometry[:-1], geometry[1:]):
        cum.append(cum[-1] + haversine_km(a, b))
    total = cum[-1]
    if total <= 0:
        raise RuntimeError("Route has zero length; cannot resample")
    spacing = total / (n_points - 1)
    targets = [spacing * i for i in range(n_points)]
    out, j = [], 1
    for t in targets:
        while j < len(cum) - 1 and cum[j] < t:
            j += 1
        seg = (t - cum[j - 1]) / max(cum[j] - cum[j - 1], 1e-9)
        seg = min(max(seg, 0.0), 1.0)
        a, b = geometry[j - 1], geometry[j]
        out.append([a[0] + (b[0] - a[0]) * seg, a[1] + (b[1] - a[1]) * seg])
    return out, total, spacing


def _provider_ok(name):
    with _provider_lock:
        return _provider_failures.get(name, 0) < PROVIDER_DEAD_AFTER


def _provider_mark(name, ok):
    with _provider_lock:
        _provider_failures[name] = 0 if ok else _provider_failures.get(name, 0) + 1


def _reverse_photon(lat, lng):
    url = f"{PHOTON_REVERSE}?lon={lng}&lat={lat}&lang=en"
    data = fetch_json(url, retries=1, timeout=10)
    f = (data.get("features") or [None])[0]
    if not f:
        return None
    p = f.get("properties", {})
    return {
        "placeName": p.get("name") or p.get("street") or p.get("city") or p.get("district"),
        "locality": p.get("locality"),
        "city": p.get("city"),
        "district": p.get("county") or p.get("district"),
        "state": p.get("state"),
        "postcode": p.get("postcode"),
        "country": p.get("country"),
        "placeType": p.get("osm_value") or p.get("type"),
    }


def _reverse_bigdata(lat, lng):
    url = (f"{BIGDATA_REVERSE}?latitude={lat}&longitude={lng}"
           "&localityLanguage=en")
    data = fetch_json(url, retries=2, timeout=15)
    if not data:
        return None
    admin = (data.get("localityInfo") or {}).get("administrative") or []
    district = next(
        (e.get("name") for e in admin if e.get("adminLevel") == 5), None
    ) or next((e.get("name") for e in admin if e.get("adminLevel") == 3), None)
    city = data.get("city") or data.get("locality")
    return {
        "placeName": city or data.get("locality"),
        "locality": data.get("locality"),
        "city": data.get("city"),
        "district": district,
        "state": data.get("principalSubdivision"),
        "postcode": data.get("postcode") or None,
        "country": data.get("countryName"),
        "placeType": None,
    }


def _reverse_nominatim(lat, lng):
    # Nominatim's usage policy: at most ~1 request/second, serialized.
    with _nominatim_pace_lock:
        elapsed = time.monotonic() - _last_nominatim[0]
        if elapsed < 1.1:
            time.sleep(1.1 - elapsed)
        try:
            url = (f"{NOMINATIM_REVERSE}?lat={lat}&lon={lng}"
                   "&format=jsonv2&zoom=14&addressdetails=1")
            data = fetch_json(url, retries=1, timeout=15)
        finally:
            _last_nominatim[0] = time.monotonic()
    if not data:
        return None
    ad = data.get("address") or {}
    locality = (ad.get("village") or ad.get("hamlet") or ad.get("town")
                or ad.get("suburb") or ad.get("city_district"))
    return {
        "placeName": data.get("name") or locality or ad.get("suburb"),
        "locality": locality,
        "city": ad.get("city") or ad.get("town"),
        "district": ad.get("county") or ad.get("state_district"),
        "state": ad.get("state"),
        "postcode": ad.get("postcode"),
        "country": ad.get("country"),
        "placeType": ad.get("suburb") or data.get("type"),
    }


def rev_geocode(lat, lng):
    """Reverse-geocode with provider fallback: Photon -> BigDataCloud -> Nominatim.

    A provider that fails repeatedly is skipped for the rest of the run so a
    blocked / throttled service can't stall the whole pipeline.
    """
    if _provider_ok("photon"):
        try:
            info = _reverse_photon(lat, lng)
            _provider_mark("photon", True)
            if info:
                return info
        except Exception:  # noqa: BLE001 - network / rate limit
            _provider_mark("photon", False)

    if _provider_ok("bigdata"):
        try:
            info = _reverse_bigdata(lat, lng)
            _provider_mark("bigdata", True)
            if info:
                return info
        except Exception:  # noqa: BLE001
            _provider_mark("bigdata", False)

    if _provider_ok("nominatim"):
        try:
            info = _reverse_nominatim(lat, lng)
            _provider_mark("nominatim", True)
            if info:
                return info
        except Exception:  # noqa: BLE001
            _provider_mark("nominatim", False)

    return None


def fetch_elevations(coords):
    """Batch elevation lookup via Open-Meteo (free, max 100 per request)."""
    out = []
    for i in range(0, len(coords), ELEV_BATCH):
        batch = coords[i : i + ELEV_BATCH]
        lats = ",".join(str(round(p[0], 5)) for p in batch)
        lngs = ",".join(str(round(p[1], 5)) for p in batch)
        url = f"{OPEN_METEO_ELEV}?latitude={lats}&longitude={lngs}"
        try:
            data = fetch_json(url)
            out.extend(data.get("elevation", [None] * len(batch)))
        except Exception as exc:  # noqa: BLE001
            print(f"    !! elevation batch failed: {exc}")
            out.extend([None] * len(batch))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="Generate the 1095-point All India dataset")
    ap.add_argument("--input", default="client/public/data/points.json",
                    help="Current validated stops (92 points) to embed as anchors")
    ap.add_argument("--output", default="client/public/data/points.json", help="App points.json output")
    ap.add_argument("--download-dir", default="client/public/downloads", help="Download folder")
    ap.add_argument("--backup", default="client/public/data/original_93_points.json",
                    help="Where to backup the original stops")
    ap.add_argument("--target-points", type=int, default=1095)
    ap.add_argument("--nominal-spacing-km", type=float, default=10.0,
                    help="Design spacing; the route is tuned so actual spacing is close to this")
    ap.add_argument("--start-date", default="2026-12-31", help="Day 1 date (YYYY-MM-DD)")
    ap.add_argument("--geocode", action="store_true", default=True,
                    help="Reverse-geocode each point (Photon, free)")
    ap.add_argument("--no-geocode", dest="geocode", action="store_false")
    ap.add_argument("--elevation", action="store_true", default=True,
                    help="Fetch elevation via Open-Meteo (free)")
    ap.add_argument("--no-elevation", dest="elevation", action="store_false")
    ap.add_argument("--cache", default="scripts/revgeo_cache.json", help="Reverse-geocode cache")
    ap.add_argument("--sleep", type=float, default=0.3, help="Delay between reverse-geocode calls")
    ap.add_argument("--revgeo-workers", type=int, default=3,
                    help="Concurrent reverse-geocode requests (keep low; Photon rate-limits)")
    ap.add_argument("--dry-run", action="store_true",
                    help="Only compute route distance / spacing, skip enrichment + output")
    args = ap.parse_args()

    with open(args.input, "r", encoding="utf-8") as fh:
        source = json.load(fh)
    src_points = source.get("points", [])

    # Backup the original validated dataset before replacing it.
    if not args.dry_run:
        os.makedirs(os.path.dirname(args.backup), exist_ok=True)
        with open(args.backup, "w", encoding="utf-8") as fh:
            json.dump(source, fh, ensure_ascii=False, indent=2)
        print(f"backed up original stops -> {args.backup}")

    valid = [
        p for p in src_points
        if p.get("location") and p["location"].get("lat") is not None
    ]
    print(f"[1/5] {len(valid)} valid stops loaded from {args.input}")

    # Build the full anchor list: original west-coast stops (Gujarat ->
    # Kanyakumari) + Maharashtra inserts + east coast / NE / north / loop home.
    anchors = []
    for p in valid:
        g = p.get("groups", {}).get("locationDetails", {})
        name = g.get("endPoint") or g.get("startPoint") or f"Stop {p['id']}"
        anchors.append((name, p["location"]["lat"], p["location"]["lng"]))
        if p["id"] == 10:  # after Vadodara -> add Maharashtra anchors
            anchors.extend(MAHARASHTRA_INSERTS)
    anchors.extend(EAST_NORTH_ANCHORS)

    anchor_coords = [[la, ln] for _, la, ln in anchors]
    print(f"[2/5] Routing {len(anchors)} anchors via OSRM (free, highway-preferred) ...")

    geometry, total_m = route_geometry(anchor_coords)
    total_km = total_m / 1000
    spacing = total_km / (args.target_points - 1)
    print(f"      route length = {total_km:,.0f} km over {len(geometry):,} geometry points")
    print(f"      -> exactly {args.target_points} points at {spacing:.2f} km spacing "
          f"(design ~{args.nominal_spacing_km:.0f} km)")

    if args.dry_run:
        print("      DRY RUN - not writing any data.")
        return 0

    samples, _, _ = resample(geometry, args.target_points)

    # Cache reverse geocodes across runs.
    cache: dict = {}
    if os.path.exists(args.cache):
        try:
            with open(args.cache, "r", encoding="utf-8") as fh:
                cache = json.load(fh)
        except Exception:
            cache = {}

    print(f"[3/5] Reverse-geocoding {len(samples)} points concurrently "
          f"(geocode={args.geocode}, workers={args.revgeo_workers}) ...")

    revgeo_lock = threading.Lock()

    def save_cache():
        """Persist the cache so an interrupted run resumes instead of restarting."""
        if not args.cache:
            return
        with revgeo_lock:
            os.makedirs(os.path.dirname(args.cache), exist_ok=True)
            with open(args.cache, "w", encoding="utf-8") as fh:
                json.dump(cache, fh, ensure_ascii=False, indent=1)

    def enrich_one(key, la, ln):
        if not args.geocode:
            return {}
        info = cache.get(key)
        if info is not None:
            return info
        for attempt in range(REVGEO_MAX_ATTEMPTS):
            try:
                info = rev_geocode(la, ln)
            except Exception as exc:  # noqa: BLE001 - rate limit / network
                info = None
                wait = REVGEO_BASE_WAIT * (2 ** attempt)
                print(f"    !! rev-geocode attempt {attempt + 1} failed for "
                      f"{key}: {exc} (retry in {wait:.0f}s)", flush=True)
                time.sleep(wait + random.uniform(0, 1))
                continue
            break  # got a result, or a clean "no result" - no point retrying
        if info:
            with revgeo_lock:
                cache[key] = info
        if args.sleep:
            time.sleep(args.sleep)
        return info or {}

    keys = [f"{round(la, 5)},{round(ln, 5)}" for la, ln in samples]
    enriched = []
    done = 0
    with ThreadPoolExecutor(max_workers=args.revgeo_workers) as ex:
        futures = [
            ex.submit(enrich_one, k, la, ln)
            for k, (la, ln) in zip(keys, samples)
        ]
        for i, fut in enumerate(futures, start=1):
            enriched.append(fut.result())
            done += 1
            if i % CACHE_SAVE_EVERY == 0 or i == len(futures):
                save_cache()
                if i % 200 == 0 or i == len(futures):
                    print(f"      {i}/{len(samples)} enriched", flush=True)

    if args.cache:
        os.makedirs(os.path.dirname(args.cache), exist_ok=True)
        with open(args.cache, "w", encoding="utf-8") as fh:
            json.dump(cache, fh, ensure_ascii=False, indent=1)

    print(f"[4/5] Elevation via Open-Meteo (elevation={args.elevation}) ...")
    elevations = fetch_elevations(samples) if args.elevation else [None] * len(samples)

    # Nearest original stop reference for every generated point.
    print("      tagging nearest original stops ...")
    orig = [(p["location"]["lat"], p["location"]["lng"], p) for p in valid]
    stop_ref = []
    for la, ln in samples:
        best, best_d = None, NEARBY_KM
        for ola, oln, op in orig:
            d = haversine_km((la, ln), (ola, oln))
            if d < best_d:
                best, best_d = op, d
        stop_ref.append({"id": best["id"], "day": best.get("day")} if best else None)

    # Build day / date sequence.
    start = date.fromisoformat(args.start_date)
    day_dates = [start + timedelta(days=i) for i in range(len(samples))]

    print(f"[5/5] Writing outputs ...")
    points = []
    for i, ((la, ln), info, elev, ref, d) in enumerate(
        zip(samples, enriched, elevations, stop_ref, day_dates), start=1
    ):
        name = info.get("placeName") or f"Waypoint {i}"
        prev_km = spacing * (i - 1)
        location_details = {
            "day": i,
            "date": d.strftime("%d-%m-%Y"),
            "state": info.get("state"),
            "district": info.get("district"),
            "taluka": info.get("city") or info.get("locality"),
            "startPoint": (points[-1]["groups"]["locationDetails"].get("endPoint")
                           if points else "Trip Start"),
            "endPoint": name,
            "km": round(spacing, 1),
            "nightHalt": name,
            "routeStatus": "Generated" if not ref else "Original Halt",
        }
        place_info = {
            "placeName": name,
            "locality": info.get("locality"),
            "city": info.get("city"),
            "district": info.get("district"),
            "state": info.get("state"),
            "postcode": info.get("postcode"),
            "placeType": info.get("placeType"),
            "country": info.get("country"),
            "elevationM": elev,
            "distanceFromStartKm": round(prev_km, 1),
        }
        if ref:
            place_info["nearOriginalStop"] = f"Day {ref['day']} (Stop #{ref['id']})"

        points.append({
            "id": i,
            "day": i,
            "date": location_details["date"],
            "location": {
                "lat": round(la, 6),
                "lng": round(ln, 6),
                "geocoded": False,
                "geocoder": None,
                "query": name,
            },
            "groups": {
                "locationDetails": {k: v for k, v in location_details.items() if v},
                "placeInfo": {k: v for k, v in place_info.items() if v is not None},
            },
        })

    states = sorted({p["groups"]["placeInfo"].get("state") for p in points
                     if p["groups"]["placeInfo"].get("state")})

    payload = {
        "meta": {
            "source": "OSRM route + reverse-geocode (Photon/BigDataCloud/Nominatim) + Open-Meteo elevation (all free)",
            "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "targetScale": args.target_points,
            "totalPoints": len(points),
            "withCoordinates": len(points),
            "geocoded": 0,
            "needsGeocoding": 0,
            "routeKm": round(total_km, 1),
            "avgSpacingKm": round(spacing, 2),
            "nominalSpacingKm": args.nominal_spacing_km,
            "statesCovered": states,
            "anchorsUsed": len(anchors),
        },
        "points": points,
    }

    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)
    print(f"      {args.output}  ({len(points):,} points)")

    os.makedirs(args.download_dir, exist_ok=True)
    base = os.path.join(args.download_dir, f"all_india_{args.target_points}_points")

    with open(base + ".json", "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)

    csv_rows = ["id,day,date,lat,lng,markerKm,legKm,placeName,locality,city,district,"
                "state,postcode,country,placeType,elevationM,nearOriginalStop"]
    for p in points:
        g = p["groups"]
        ld, pi = g["locationDetails"], g["placeInfo"]

        def esc(v):
            s = "" if v is None else str(v)
            return '"' + s.replace('"', '""') + '"' if any(c in s for c in ',"\n') else s

        csv_rows.append(",".join(map(esc, [
            p["id"], ld.get("day"), ld.get("date"), p["location"]["lat"],
            p["location"]["lng"], pi.get("distanceFromStartKm"), ld.get("km"),
            pi.get("placeName"), pi.get("locality"), pi.get("city"),
            pi.get("district"), pi.get("state"), pi.get("postcode"),
            pi.get("country"), pi.get("placeType"), pi.get("elevationM"),
            pi.get("nearOriginalStop"),
        ])))
    with open(base + ".csv", "w", encoding="utf-8-sig") as fh:
        fh.write("\n".join(csv_rows))
    print(f"      {base}.csv")

    features = []
    for p in points:
        g = p["groups"]
        props = {
            "id": p["id"], "day": p["day"], "date": p["date"],
            **{k: v for k, v in g["locationDetails"].items()},
            **{k: v for k, v in g["placeInfo"].items()},
        }
        features.append({
            "type": "Feature",
            "properties": props,
            "geometry": {
                "type": "Point",
                "coordinates": [p["location"]["lng"], p["location"]["lat"]],
            },
        })
    with open(base + ".geojson", "w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": features}, fh,
                  ensure_ascii=False, indent=1)
    print(f"      {base}.geojson")

    print()
    print("DONE")
    print(f"  points        : {len(points):,}")
    print(f"  route         : {total_km:,.0f} km")
    print(f"  avg spacing   : {spacing:.2f} km")
    print(f"  states covered: {len(states)}  ({', '.join(states)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
