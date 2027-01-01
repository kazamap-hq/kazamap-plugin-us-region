// Region pack for the United States (part of the us_all bundle).
// Provides: SRID subdivisions (states), code keys (GEOID, ZCTA), value normalizers (ACS annotation values, street names), reference data kinds,
// scenarios for TIGER/Line, Cartographic Boundary, ACS and GNIS, USGS The National Map basemaps, and region-specific column name words.
// The geocoder interpolates TIGER address ranges (geocoder.ts); the Census Geocoder (an external API) is not used yet.
// Region masters (masters.ts): states, counties and county subdivisions.
// Language items (MM/DD/YYYY dates, encodings, date format candidates) are in en_us; the SRID table, candidates, datums and .prj hints are in us_crs.
import type { RegionPack } from "kazamap-plugin-api"
import { US_CODE_KEYS } from "./code_keys"
import { US_GEOCODERS } from "./geocoder"
import { US_AREA_MASTER } from "./masters"
import { US_NORMALIZERS } from "./normalize"
import { US_SCENARIO_GROUPS, US_SCENARIOS } from "./scenarios"
import { US_REFERENCES } from "./references"
import { US_SRID } from "./srid"

/** Basemap tiles of USGS The National Map (ArcGIS MapServer; the URL order is {z}/{y}/{x}; up to z16; outside the U.S. they return 404). */
const tnm = (service: string) => [`https://basemap.nationalmap.gov/arcgis/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`]
const TNM_ATTRIBUTION = '<a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" target="_blank" rel="noopener">USGS The National Map</a>'

/** The U.S. region pack. */
const pack: RegionPack = {
    basemaps: [
        {
            id: "usgs_topo",
            label: { ja_JP: "USGS 地形図（米国内のみ）", en_US: "USGS Topo (U.S. only)" },
            type: "raster",
            tiles: tnm("USGSTopo"),
            tileSize: 256,
            maxzoom: 16,
            attribution: TNM_ATTRIBUTION,
        },
        {
            id: "usgs_imagery",
            label: { ja_JP: "USGS 航空写真（米国内のみ）", en_US: "USGS Imagery (U.S. only)" },
            type: "raster",
            tiles: tnm("USGSImageryOnly"),
            tileSize: 256,
            maxzoom: 16,
            attribution: TNM_ATTRIBUTION,
            tone: "imagery",
        },
    ],
    srid: US_SRID,
    normalizers: US_NORMALIZERS,
    codeKeys: US_CODE_KEYS,
    words: {
        // Census geographic codes (GEOID, FIPS) and ZIP stay text even when numeric (leading zeros: state 06, county 001).
        codeColumn: {
            tokens: ["fips", "geoid", "geoidfq", "geoid20", "geoidfq20", "statefp", "countyfp", "tractce", "blkgrpce", "placefp", "cousubfp",
                "statens", "countyns", "placens", "cousubns", "cbsafp", "csafp", "zcta", "zcta5", "zcta5ce20", "zipcode"],
            substrings: ["fips", "geoid"],
        },
        // TIGER/Line representative points (INTPTLAT, INTPTLON; values are strings like "+42.9133974") and GNIS positions (prim_long_dec, prim_lat_dec).
        axis: {
            lon: { tokens: ["intptlon", "intptlon20"], substrings: ["long_dec"] },
            lat: { tokens: ["intptlat", "intptlat20"], substrings: ["lat_dec"] },
        },
    },
    scenarioGroups: US_SCENARIO_GROUPS,
    scenarios: US_SCENARIOS,
    references: US_REFERENCES,
    geocoders: US_GEOCODERS,
    // Region master (states, counties, county subdivisions). The data is data/masters/us_area.jsonl (the api copies it).
    masters: [US_AREA_MASTER],
    // Blank basemap generated from the master. Low zoom uses the master; from z11 it uses the original Cartographic Boundary (1:500,000) boundaries.
    // TIGER/Line includes the water of the Great Lakes and bays, so the shoreline-clipped CB is used (the master's shapes are clipped to the CB land too).
    // Colors follow the jp pack's gsi_vector_blank. Label fonts use the GSI glyphs until kazamap can distribute fonts.
    generatedBasemaps: [{
        id: "us_blank",
        label: { ja_JP: "米国の白地図（州・郡）", en_US: "U.S. blank map (states and counties)" },
        attribution: US_AREA_MASTER.source.attribution,
        layers: [
            { id: "state", master: "us.area", level: "state", kind: "polygon", detail: { scenario: "us.cb.state" } },
            { id: "county", master: "us.area", level: "county", kind: "polygon", minzoom: 4, detail: { scenario: "us.cb.county" } },
            // cousub is drawn dashed, so it is a boundary layer with each shared edge once (with polygon outlines a shared edge would be drawn twice in opposite directions and fill the dash gaps).
            { id: "cousub_boundary", master: "us.area", level: "cousub", kind: "boundary", minzoom: 8, detail: { scenario: "us.cb.cousub" } },
            { id: "state_label", master: "us.area", level: "state", kind: "point", minzoom: 3 },
            { id: "county_label", master: "us.area", level: "county", kind: "point", minzoom: 7 },
            { id: "cousub_label", master: "us.area", level: "cousub", kind: "point", minzoom: 10 },
        ],
        style: "data/basemaps/us_blank.json",
        variants: [{
            id: "us_blank_dark",
            label: { ja_JP: "米国の白地図（州・郡・ダーク）", en_US: "U.S. blank map (states and counties, dark)" },
            tone: "dark",
            style: "data/basemaps/us_blank_dark.json",
        }],
        // Built from the master and source boundaries above. Make a new release when they or the layers change (otherwise it is marked out of date once installed)
        prebuilt: {
            url: "https://github.com/kazamap-hq/kazamap-basemaps/releases/download/2026-12-27/us_blank.json",
            sha256: "a5ad2278aabe972de7a424a77efd5897ec9106f748cb57286bc2bef2004c4996",
            bytes: 332188514,
        },
    }],
}

export default pack
