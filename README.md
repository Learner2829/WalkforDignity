# WalkForDignity GIS

**All India Trip — Interactive GIS Map & Route Planner**

An end-to-end GIS application for planning a 1,095-stop walking trip across India. It turns a master Excel workbook of trip stops into an interactive Leaflet map, stores full metadata in SQLite, computes **highway-strict** driving routes through every stop, and exports everything back to Excel / GeoJSON / CSV.

<p align="center"><i>Every stop of the All India Trip plotted on an interactive map, with a routing engine that keeps the convoy on National Highways.</i></p>

---

## Table of Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Installation](#installation)
  - [Environment Variables](#environment-variables)
- [Data Pipeline](#data-pipeline)
  - [Extract from Excel](#extract-from-excel)
  - [Generate / merge datasets](#generate--merge-datasets)
- [Running the App](#running-the-app)
  - [Development](#development)
  - [Production](#production)
- [API Reference](#api-reference)
- [Routing](#routing)
  - [Providers](#providers)
  - [Highway-strict mode](#highway-strict-mode)
- [Data Model](#data-model)
- [Scripts Cheat Sheet](#scripts-cheat-sheet)
- [FAQ / Troubleshooting](#faq--troubleshooting)
- [License](#license)

---

## Features

- **Interactive map** — React + Leaflet with marker clustering, tooltips, and draggable markers.
- **Trip sidebar** — edit every stop's metadata (sarpanch, talati, CSC, schools, hospitals, police, media, NGOs, accommodation, medical support, sponsors, etc.) through a schema-driven form. New fields can be added on the fly.
- **Highway-strict routing** — compute a route through **any number of stops** using three interchangeable providers (OSRM, Mapbox, Google), all biased toward the arterial / National Highway network:
  - OSRM — car profile on the full OSM graph, **free and keyless**.
  - Mapbox — `driving-traffic` profile, excludes ferries.
  - Google — `mode=driving` + `avoid=ferries`; optionally **snaps every stop to the nearest road** (Google Roads API) for a strictly road-bound route.
  - Long trips are automatically chunked and stitched (Google/Mapbox cap at 23 intermediate waypoints; OSRM ~90/request).
- **Live geocoding** — free-text → coordinates via Photon (free, no key) or Google Geocoding.
- **SQLite persistence** — stops, metadata, and the schema live in a single `.db` file, auto-synced from `points.json` on every boot (merge preserves UI-saved data).
- **Excel export** — one-click `.xlsx` download of every stop with all metadata (live from the DB).
- **Data tooling** — Python scripts to parse the Excel master sheet, geocode missing coordinates, reverse-geocode, merge district metadata, and emit `points.json` / `points.geojson`.
- **Production-ready** — the Express server statically serves the built React app, so one process runs the whole thing.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, Vite 5, Leaflet 1.9, react-leaflet 4, react-leaflet-cluster (marker clustering) |
| Backend | Node.js, Express 4, CORS, dotenv |
| Database | SQLite via the built-in `node:sqlite` module (requires the `--experimental-sqlite` flag on Node < 22.5) |
| Data / GIS | Python 3 (extraction scripts), `xlsx` (JS Excel export), OSM tiles + OSRM / Mapbox / Google APIs |
| Maps | Leaflet + OpenStreetMap tiles (no key required) |

---

## Project Structure

```
WalkforDignity/
├── package.json                  # Root scripts (dev, build, seed, data extraction)
├── .env.example                  # Copy to .env and configure optional keys
├── .gitignore
├── prompts.txt                   # Geo-intel prompt template (10 km radius POI collection)
├── WalkforDignity.xlsx           # Master trip workbook (source of truth for stops)
│
├── scripts/                      # Python data pipeline
│   ├── extract_data.py           #   Excel → points.json / points.geojson (+ optional geocoding)
│   ├── generate_full_dataset.py  #   Builds the full all-India dataset (1095+ stops)
│   ├── merge_district_metadata.py#   Merge district-level metadata into points
│   ├── geocode_cache.json        #   Geocoding result cache (git-ignored)
│   └── revgeo_cache.json         #   Reverse-geocoding cache (git-ignored)
│
├── server/                       # Express API + SQLite
│   ├── index.mjs                 #   HTTP server + all API routes
│   ├── config.mjs                #   Environment-driven configuration
│   ├── db.mjs                    #   SQLite schema, seeding, CRUD
│   ├── seed.mjs                  #   Re-seed DB from points.json (with backup)
│   ├── routing.mjs               #   OSRM / Mapbox / Google highway-strict routing
│   ├── geocode.mjs               #   Photon / Google geocoding
│   ├── export.mjs                #   .xlsx export builder
│   └── fieldGroups.mjs           #   Default field-group schema (mirrors client)
│
└── client/                       # React frontend (Vite)
    ├── vite.config.js            #   Dev proxy: /api → http://localhost:4000
    ├── index.html
    └── src/
        ├── App.jsx               #   App shell + state management
        ├── main.jsx
        ├── styles.css
        ├── components/           #   TripMap, Sidebar, TopBar, RouteLayer
        ├── lib/api.js            #   API client (points, schema, route, geocode)
        └── data/                 #   (build artefacts live in client/public/data/)
    └── public/
        ├── data/                 #   points.json / points.geojson (git-ignored, generated)
        └── downloads/            #   All-India CSV / GeoJSON / JSON snapshots
```

---

## Getting Started

### Prerequisites

- **Node.js ≥ 20** (uses the built-in `node:sqlite` module; Node **22.5+** runs it natively, otherwise the `--experimental-sqlite` flag is already in every npm script).
- **Python 3** (only needed for the data-extraction scripts).
- A modern browser.

> **No API keys are required.** OSRM routing, Photon geocoding, and OSM tiles all work out of the box. Keys are optional upgrades (see below).

### Installation

From the project root:

```bash
npm run install:all   # installs root + client + server dependencies
```

or manually:

```bash
npm install
npm --prefix client install
npm --prefix server install
```

### Environment Variables

Copy the template and configure **only what you need**:

```bash
cp .env.example .env
```

| Variable | Required | Purpose |
|---|---|---|
| `PORT` | no | Express server port (default `4000`) |
| `MAPBOX_TOKEN` | no | Enables the **Mapbox** routing provider |
| `GOOGLE_MAPS_API_KEY` | no | Enables the **Google** routing provider |
| `GOOGLE_ROADS_API_KEY` | no | Snaps stops to the road network when Google + highway-strict is on |
| `GOOGLE_GEOCODE_API_KEY` | no | Uses Google Geocoding instead of free Photon |
| `POINTS_FILE` | no | Override seed data location (default `client/public/data/points.json`) |
| `DB_FILE` | no | Override SQLite file (default `server/data/walkfordignity.db`) |

All keys stay **server-side** — they never reach the browser (the Vite dev server proxies `/api` calls).

---

## Data Pipeline

The master source of truth is **`WalkforDignity.xlsx`** (the *"Location Mapping Master"* sheet). Python scripts transform it into the JSON consumed by the app.

### Extract from Excel

```bash
# 1. Parse only — no network calls (fast, uses coordinates already in the sheet)
npm run extract:data:offline

# 2. Parse + geocode rows missing coordinates with Photon (free, no key)
npm run extract:data

# Advanced usage — full control
python scripts/extract_data.py --input WalkforDignity.xlsx --geocode
python scripts/extract_data.py --geocode --geocoder google --google-key AIza...
python scripts/extract_data.py --geocode --cache scripts/geocode_cache.json   # reuse cache offline
```

What it does:

- Reads the Excel sheet and parses coordinates stored in the *"Column 14"* cell format (`23.0911305, 72.6603406`).
- For rows without coordinates, builds a query from `Start Point / End Point / Night Halt / Taluka / District` and geocodes it (Photon by default — Nominatim and Google are supported).
- Writes **`client/public/data/points.json`** and **`client/public/data/points.geojson`** (for GIS tools).
- Caches geocode results so re-runs are fast and offline-safe.

> These output files are git-ignored — they are build artefacts. The full dataset snapshot lives in `client/public/downloads/all_india_1095_points.*`.

### Generate / merge datasets

```bash
# Build the complete all-India dataset (1095+ stops)
python scripts/generate_full_dataset.py

# Merge district-level metadata into the points file
python scripts/merge_district_metadata.py
```

---

## Running the App

### Development

Run API **and** web client together with hot reload:

```bash
npm run dev
```

| Service | URL |
|---|---|
| Web app (Vite) | http://localhost:5173 |
| API (Express) | http://localhost:4000 |

The Vite dev server proxies `/api/*` to the Express backend, so the browser never talks to the routing providers directly.

On every boot the server **auto-syncs** SQLite from `client/public/data/points.json`:

- **Empty database** → full seed of all stops.
- **Unchanged `points.json`** → no-op.
- **`points.json` changed since the last boot** (tracked by a SHA-256 hash) → re-imports the changed points while **preserving DB-only data** such as AI geo-intel pasted from the UI and stops added via the app. No manual step needed.

To force a full reset from `points.json` (existing data is backed up to `walkfordignity.db.bak`, not merged):

```bash
npm run seed
```

### Production

```bash
npm run build    # builds the React app into client/dist
npm start        # Express serves the built app + API on the same port (4000)
```

Open http://localhost:4000 — the API and the map are served by a single process.

---

## API Reference

Base URL: `http://localhost:4000` (dev and production).

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Health check; lists routing providers and which keys are configured |
| `GET` | `/api/points` | All stops from SQLite (`{ meta, points[] }`) |
| `GET` | `/api/points/:id` | A single stop |
| `POST` | `/api/points` | Create a stop — body: `{ day, date, location: { lat, lng, ... }, fields[] }` |
| `PUT` | `/api/points/:id` | Update a stop (fields are upserted; empty values removed) |
| `DELETE` | `/api/points/:id` | Delete a stop |
| `GET` | `/api/schema` | Field-group schema: `{ groups: [{ key, title, fields[] }] }` |
| `POST` | `/api/route` | Compute a route — body: `{ points: [[lat,lng],...], provider, highwayStrict }` |
| `GET` | `/api/geocode?q=...` | Geocode free text (Photon or Google) → `{ lat, lng, displayName, provider }` |
| `GET` | `/api/export.xlsx` | Download every stop + full metadata as an `.xlsx` workbook |

Example — draw a route through three stops:

```bash
curl -X POST http://localhost:4000/api/route \
  -H "Content-Type: application/json" \
  -d '{
        "provider": "osrm",
        "highwayStrict": true,
        "points": [[23.0913, 72.6600], [22.3072, 73.1812], [21.1702, 72.8311]]
      }'
```

Response:

```json
{
  "provider": "osrm",
  "highwayStrict": true,
  "snappedToRoads": false,
  "chunkCount": 1,
  "stopCount": 3,
  "distanceKm": 317.6,
  "durationMin": 361.2,
  "geometry": [[23.09, 72.66], ...]
}
```

---

## Routing

### Providers

| Provider | Key needed | Notes |
|---|---|---|
| `osrm` | — | Free public OSRM server. Car profile on the full OSM graph. ~90 points/request (auto-chunked). |
| `mapbox` | `MAPBOX_TOKEN` | `mapbox/driving-traffic` profile (major roads + live traffic), `exclude=ferry`. |
| `google` | `GOOGLE_MAPS_API_KEY` | `mode=driving` + `avoid=ferries`. Waypoints sent as `via:` so the route flows through stops. |

### Highway-strict mode

Every provider is configured to **stay on arterial / National Highway roads** and reject small local lanes:

- **OSRM** — the car profile inherently favours major roads.
- **Mapbox** — the traffic profile is biased to major roads; ferries excluded.
- **Google** — driving mode prefers highways; ferries avoided. When `highwayStrict` is **on** *and* `GOOGLE_ROADS_API_KEY` is set, every stop is first **snapped to the nearest road** via the Google Roads API `nearestRoads` endpoint, forcing the route onto the road grid.

Chunking: Google/Mapbox cap intermediate waypoints at 23, so long point lists are split into overlapping per-request chunks and the polylines are stitched back into one route (boundary duplicates dropped). Trip length is therefore unlimited.

---

## Data Model

**`points`** — one row per trip stop:

```
id          INTEGER  (PK)
day         INTEGER
date        TEXT
lat, lng    REAL
geocoded    INTEGER  (0/1)
geocoder    TEXT     (photon | google | null)
query       TEXT     (free-text that was geocoded)
created_at / updated_at
```

**`point_values`** — dynamic key/value metadata per stop, keyed to a flexible **`fields` / `group_defs`** schema. Because the schema is data-driven, the sidebar can render any field and new fields are created the first time a stop uses them.

Default field groups (see `server/fieldGroups.mjs` / client `fieldGroups.js`):

| Group | Representative fields |
|---|---|
| `locationDetails` (Stop Details) | Day, Date, State, District, Taluka, Start/End Point, KM, Rest Points, Night Halt, Route Status, Sarpanch/Talati/Panchayat, CSC centre, Schools/Colleges, Hospital, Police, Media, Influencers, Volunteers, Accommodation, Medical, Sponsor, Meetings |
| `district` (District) | District Collector, Local NGO, Labour Chowk / Union, Worker Cluster Type |
| `placeInfo` (Place Info) | Place, Locality, City, District, State, Postcode, Type, Elevation, Distance from Start |
| `transport` (Transport & Vehicles) | Vehicle Number |

The **Excel export** flattens all of this into one sheet: `ID, Day, Date, Latitude, Longitude` followed by every group field.

---

## Scripts Cheat Sheet

| Command | What it does |
|---|---|
| `npm run extract:data` | Parse Excel + geocode missing coords (Photon) |
| `npm run extract:data:offline` | Parse Excel only (no network) |
| `npm run seed` | Re-seed SQLite from `points.json` (backs up existing DB) |
| `npm run install:all` | Install root, client, and server dependencies |
| `npm run dev` | Run API + web client concurrently with hot reload |
| `npm run build` | Build the React client for production |
| `npm start` | Serve built app + API from Express (port 4000) |

---

## FAQ / Troubleshooting

**"Data error: ... Is the API server running?"**
The frontend can't reach the API. Start it with `npm run dev` (or `npm start`), or check nothing else is using port `4000`.

**"No stops found in the database."**
The DB was empty at boot and `client/public/data/points.json` was missing. Run `npm run extract:data:offline` (or `:data`) to generate it, then restart the server (it auto-syncs) or `npm run seed` and refresh.

**I changed `points.json` but the map still shows old data.**
The DB only re-imports when `points.json` changes between restarts. Stop the server, restart it (the auto-sync runs on boot), or use `npm run seed` for a full reset. Note: `npm run seed` fails while the dev server is running (SQLite file lock) — stop it first.

**`Error: The module 'node:sqlite' was added in Node.js version 22.5.0`**
Your Node is older than 22.5.0. Upgrade Node, or the `--experimental-sqlite` flag will handle it on supported versions. The project targets Node ≥ 20.

**Route fails on Google/Mapbox with a key error**
Check `.env` is present at the project root and the relevant token/key is filled in. Keys never reach the browser — they are read server-side via `server/config.mjs`.

**The route provider returns no route**
Some stop pairs may not be connectable by the provider's road graph (e.g. ferries-only gaps with ferries excluded). Switch providers or turn off highway-strict mode.

---

## License

Private project. All rights reserved. Reuse of the trip data or code requires prior permission.
