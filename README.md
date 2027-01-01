# kazamap-plugin-us-region

The United States region pack for [kazamap](https://github.com/kazamap-hq/kazamap), part of the bundle `kazamap-plugin-us` (`plugins/us_all/us`). The language pack `en_us` (`MM/DD/YYYY` dates, Windows-1252, date formats) and the coordinate systems pack `us_crs` (SRIDs) are in the same bundle.

| What | Files |
|---|---|
| Code keys: GEOIDs (FIPS) of states, counties, county subdivisions, tracts, block groups and places (GEOIDFQ and ACS GEO_ID only at a matching summary level), ZIP (ZCTA) | `shared/code_keys.ts` |
| Value readings: ACS annotation values to null (`us.acs_value`), street names to USPS abbreviations (`us.street_name`, `us.street_core`) | `shared/normalize.ts`, `shared/street.ts` |
| Reference types and public data scenarios: TIGER/Line 2026 (states, counties, county subdivisions, tracts, block groups, places, ZCTAs, primary roads, primary and secondary roads, rails, metro areas, address ranges), Cartographic Boundary 2025 (states, counties, county subdivisions), ACS 2020–2024 5-year estimates (population, age, household income, home value, rent), USGS place names (GNIS) | `shared/references.ts`, `shared/scenarios.ts` |
| Geocoder `us.tiger`: interpolation on TIGER address ranges (ADDRFEAT), then street, ZIP, place and state | `shared/geocoder.ts` |
| Basemaps: USGS The National Map (Topo, Imagery; nothing is shown outside the U.S.), and the blank map `us_blank` made from the master (ready-made files are in [kazamap-basemaps](https://github.com/kazamap-hq/kazamap-basemaps)) | `shared/index.ts`, `data/basemaps/` |
| Region master `us.area`: states (56), counties (3,235, with 16 former versions since 2010 such as Connecticut's planning regions) and county subdivisions (36,314): names, parents, periods of validity, bboxes, representative points and simplified boundaries. Made by `tools/masters/build.mts` from TIGER/Line and the Census list of county changes (the master is the source; `states.gen.ts` is generated from it) | `shared/masters.ts`, `data/masters/us_area.jsonl`, `tools/masters/build.mts` |
| SRID scoring by state: state names, the State Plane zones of each state, reading the state at the end of an address | `shared/srid.ts` |
| Column names of the region: Census codes kept as text, TIGER/Line and GNIS coordinate columns | `shared/index.ts` |

## Use

Clone the bundle `kazamap-plugin-us` into kazamap's `plugins/us_all` (see its README) and choose the United States in setup (`regions: [us]` in `app.yaml`).

## Remake the region master

When the TIGER/Line edition changes (every August to October). Fix the year and sha256 in `tools/masters/build.mts`, add any new entries of the Census county changes page (county-changes.html) to `CHANGES`, then run it. It needs docker and unzip (simplification runs in a throwaway PostGIS container with GEOS 3.12 or later).

```bash
cd kazamap/api && npx tsx ../plugins/us_all/us/tools/masters/build.mts --cache ~/.cache/kazamap-us-masters
```

## Check

From kazamap's `api` folder (kazamap's `plugin-api/README.md`):

```bash
cd kazamap/api && npx tsx ../plugin-api/check.ts ../plugins/us_all/us --official
```

```bash
cd kazamap/api && npx tsx ../plugin-api/harness/run.ts ../plugins/us_all/us
```

## License

Apache-2.0 (the pack's code). The data it imports is a work of the U.S. federal government (public domain in the United States); the sources are the U.S. Census Bureau and USGS. "TIGER/Line" is a registered trademark of the Census Bureau. See `NOTICE`.
