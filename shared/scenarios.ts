// Scenarios for U.S. public data. They build the reference data used by code_join (GEOID, ZCTA -> boundary) from the Census Bureau's TIGER/Line.
// The states, counties and county subdivisions of the Cartographic Boundary Files (simplified boundaries for display) are a separate kind
// of reference data (us.cb.*). Their terms of use rule out area calculations, geocoding and exact spatial relationships, but thematic maps
// joined by GEOID are their intended use. They are clipped to the shoreline and the Great Lakes, so they also serve as the high-zoom source
// boundaries of the us_blank basemap (TIGER/Line includes the water of the Great Lakes and bays).
//
// - Only the latest edition is kept (as in Japan). TIGER/Line is the 2026 edition (www2 directory TIGER2026; the landing page still showed 2025 as of 2026-10-10),
//   Cartographic Boundary is the 2025 edition (GENZ2025). The year is part of URLs and file names, so bump the constants below for a new edition.
// - Everything is a Shapefile (.cpg is UTF-8). Coordinates are NAD83 lon/lat (the .prj has no EPSG code, so 4269).
// - Per-state files are chosen by the "state" scope (all 56 states if none is chosen). Per-county files use the "county" scope (chosen from
//   the region master us.area). ADDRFEAT (address ranges, reference data of the geocoder) is per county. ROADS comes later.
// - Sizes (checked against HEAD requests and directory listings on 2026-10-10): ZCTA is a single nationwide file of 529 MB
//   (within the default import.max_upload_bytes of 1 GiB).
// - ACS (American Community Survey) uses the 5-year per-table files (Table-Based Summary File; pipe-delimited .dat; no key needed).
//   One file holds every geographic level (nation, states, counties, tracts, ZCTAs, ...), so GEO_ID (e.g. 0500000US06037) is joined to boundaries
//   with the code keys (us.county etc.). Only commonly used tables are included (1,198 exist). Annotation values (-666666666 etc.) become null via us.acs_value.
// - GNIS (place names, USGS) is a pipe-delimited text file per state (BOM at the start, dates as MM/DD/YYYY). Without a state it is one nationwide file.
//
// SECURITY (SSRF): acquire.hosts holds only www2.census.gov (TIGER/Line, CB, ACS) and prd-tnm.s3.amazonaws.com (GNIS).
// URLs are built only from the templates below and values from the fixed state list. When changing: never add a host or take URL parts from user input.
import type { ScenarioDef, ScenarioGroupDef, ScenarioPlanDef, ScenarioScopeDef } from "kazamap-plugin-api"
import { US_STATES } from "./states"

/** Scenario groups (publishers) of the us pack. */
export const US_SCENARIO_GROUPS: ScenarioGroupDef[] = [
    { id: "us.census", label: { ja_JP: "米国国勢調査局（Census Bureau）", en_US: "U.S. Census Bureau" } },
    { id: "us.usgs", label: { ja_JP: "米国地質調査所（USGS）", en_US: "U.S. Geological Survey" } },
]

const HOST = "www2.census.gov"
const TIGER_YEAR = "2026"
const TIGER_BASE = `https://${HOST}/geo/tiger/TIGER${TIGER_YEAR}`
const CB_YEAR = "2025"
const CB_BASE = `https://${HOST}/geo/tiger/GENZ${CB_YEAR}/shp`
const ACS_YEAR = "2024"
/** Period of the 5-year estimates (2020-2024). */
const ACS_PERIOD = `${Number(ACS_YEAR) - 4}-${ACS_YEAR}`
const ACS_BASE = `https://${HOST}/programs-surveys/acs/summary_file/${ACS_YEAR}/table-based-SF/data/5YRData`
const GNIS_HOST = "prd-tnm.s3.amazonaws.com"
const GNIS_BASE = `https://${GNIS_HOST}/StagedProducts/GeographicNames/DomesticNames`
/** NAD83 lon/lat (GCS_North_American_1983 in the .prj of TIGER/Line and CB; the GNIS metadata horizdn is NAD83 too). */
const NAD83 = 4269

/** Choose by state (all states if none is chosen). */
const STATE_SCOPE: ScenarioScopeDef = {
    id: "state",
    label: { ja_JP: "州", en_US: "States" },
    values: US_STATES.map(([fips, usps, name]) => ({ value: fips, label: { en_US: `${name} (${usps})` } })),
    // Moves the small map of the scope field to the chosen state (the value is the FIPS = the master's code; it stays the code because the county scope uses it as parentScope).
    bbox: { master: "us.area", level: "state" },
}

/** Choose by state (USPS abbreviation, since GNIS file names use it). Without a choice, the single nationwide file is used. */
const STATE_USPS_SCOPE: ScenarioScopeDef = {
    id: "state",
    label: { ja_JP: "州", en_US: "States" },
    values: US_STATES.map(([, usps, name]) => ({ value: usps, label: { en_US: `${name} (${usps})` } })),
    bbox: { master: "us.area", level: "state", value: "extra.usps" },
}

/**
 * Counties that have no ADDRFEAT file (5 in American Samoa and 3 in the Northern Mariana Islands: the difference between the 3,227 entries of the
 * TIGER 2026 ADDRFEAT directory and the 3,235 counties of the region master). They are left out of the choices. Compare again when the edition changes.
 */
const ADDRFEAT_MISSING = ["60010", "60020", "60030", "60040", "60050", "69085", "69100", "69120"]

/**
 * Choose by county (5-digit GEOID). There is no nationwide file. The list is the counties of the region master (us.area) as of January 1 of the TIGER/Line edition year.
 * If a state (STATE_SCOPE) is chosen, only counties in it are offered (the state only narrows the choices and is not used for fetching).
 */
const COUNTY_SCOPE: ScenarioScopeDef = {
    id: "county",
    label: { ja_JP: "郡", en_US: "Counties" },
    list: { master: "us.area", level: "county", parentScope: "state", asOf: `${TIGER_YEAR}-01-01`, exclude: ADDRFEAT_MISSING },
    pattern: "[0-9]{5}",
    codeKey: "us.county",
    hint: {
        ja_JP: "郡ごとに取得します（州の選択は候補を絞るだけで、取得には使いません）。",
        en_US: "Files are fetched per county (the state selection only narrows the choices).",
    },
    required: true,
}

const PUBLISHER = { ja_JP: "米国国勢調査局", en_US: "U.S. Census Bureau" }
/**
 * Work of the federal government (17 U.S.C. section 105). Summarizes the Use Constraints of the TIGER/Line technical documentation and ISO metadata.
 * It asks to name the Census Bureau as the source (a request, not copyright). Outside the United States the U.S. government may assert copyright (usa.gov).
 */
const LICENSE_BASE = "Public domain in the United States (17 U.S.C. §105; not copyrighted). Acknowledge the U.S. Census Bureau as the source. The U.S. government may assert copyright outside the United States."

const tiger = {
    group: "us.census",
    publisher: PUBLISHER,
    version: TIGER_YEAR,
    licenseClass: "public_domain" as const,
    license: `${LICENSE_BASE} “TIGER/Line” is a registered trademark of the U.S. Census Bureau and may not be used in product names. Boundaries are for statistical purposes and do not convey legal jurisdiction or ownership.`,
    attribution: `Source: U.S. Census Bureau, ${TIGER_YEAR} TIGER/Line Shapefiles`,
    homepage: "https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html",
}
const cb = {
    group: "us.census",
    publisher: PUBLISHER,
    version: CB_YEAR,
    licenseClass: "public_domain" as const,
    license: `${LICENSE_BASE} Cartographic boundary files are generalized for display: do not show them at scales larger than their stated scale, and do not use them for area or perimeter calculations, address geocoding, or determining precise spatial relationships.`,
    attribution: `Source: U.S. Census Bureau, ${CB_YEAR} Cartographic Boundary Files`,
    homepage: "https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html",
}

const TIGER_HINT = {
    ja_JP: "統計の集計のための境界で、法的な境界・権利を示すものではありません。GEOID（州 2 桁＋郡 3 桁＋…）でほかの表と結べます。",
    en_US: "Boundaries for statistical tabulation; they do not represent legal boundaries or rights. Join other tables by GEOID (state 2 digits + county 3 digits + …).",
}
const CB_HINT = {
    ja_JP: "表示向けに簡略化した境界（1:500,000）で、海岸線・五大湖で切ってあります。GEOID でほかの表と結んで主題図にできます。面積の計算・空間の結合・ジオコーディングには TIGER/Line を使ってください。",
    en_US: "Boundaries generalized for display (1:500,000), clipped to the shoreline and the Great Lakes. Join other tables by GEOID for thematic maps. Use TIGER/Line for area calculations, spatial joins and geocoding.",
}

type Column = [source: string, type?: "bigint", normalize?: string[]]
/** Columns: source name -> lowercase (the trailing 20 of 2020-based layers is dropped). ALAND and AWATER are numbers (DBF N14). */
const columnsOf = (cols: Column[]): ScenarioPlanDef["columns"] =>
    cols.map(([source, type, normalize]) => ({ source, name: source.toLowerCase().replace(/20$/, ""), type: type ?? "text", ...(normalize ? { normalize } : {}) }))
const AREA: Column[] = [["ALAND", "bigint"], ["AWATER", "bigint"]]
const INTPT: Column[] = [["INTPTLAT"], ["INTPTLON"]]

const plan = (cols: Column[], defaultTable: string): ScenarioPlanDef => ({
    format: "shapefile",
    columns: columnsOf(cols),
    geometry: { type: "native", column: "geom", srid: NAD83 },
    defaultTable,
    fileImportable: true,
    indexes: [["geoid"]],
})

/** One TIGER/Line layer (one nationwide file or per state). transform is for adding columns (columns are written with the names of the transform output). */
const tigerLayer = (p: {
    layer: string, file: string, perState: boolean, title: ScenarioDef["title"], hint?: ScenarioDef["hint"],
    columns: Column[], geoidDigits: number, detect: string[], reference: string, table: string, approxBytes: number, transform?: string,
}): ScenarioDef => ({
    ...tigerFiles(p),
    hint: p.hint ?? TIGER_HINT,
    // Layers are told apart by the GEOID digit count (tract and block group both have TRACTCE).
    detect: { columns: p.detect, geometry: true, values: { GEOID: `[0-9]{${p.geoidDigits}}` } },
    plan: { ...plan(p.columns, p.table), ...(p.transform ? { transform: { sql: p.transform } } : {}) },
    provides: { reference: p.reference },
})

/** The part of a TIGER/Line layer that does not depend on whether it is reference data (ID, attribution, fetch URLs). */
const tigerFiles = (p: { layer: string, file: string, perState: boolean, title: ScenarioDef["title"], approxBytes: number }) => ({
    id: `us.tiger.${p.file}`,
    title: p.title,
    ...tiger,
    acquire: {
        hosts: [HOST],
        ...(p.perState ? { scopes: [STATE_SCOPE] } : {}),
        files: p.perState
            ? [{ url: `${TIGER_BASE}/${p.layer}/tl_${TIGER_YEAR}_{state}_${p.file}.zip`, entry: `tl_${TIGER_YEAR}_{state}_${p.file}.shp`, each: "state", ifEmpty: "all" as const }]
            : [{ url: `${TIGER_BASE}/${p.layer}/tl_${TIGER_YEAR}_us_${p.file}.zip`, entry: `tl_${TIGER_YEAR}_us_${p.file}.shp` }],
        approxBytes: p.approxBytes,
    },
})

/** TIGER/Line line layers (roads, rail). They have no GEOID, so they are not reference data. */
const tigerLines = (p: { layer: string, file: string, perState: boolean, title: ScenarioDef["title"], hint: ScenarioDef["hint"], columns: Column[], table: string, approxBytes: number }): ScenarioDef => ({
    ...tigerFiles(p),
    hint: p.hint,
    plan: { ...plan(p.columns, p.table), indexes: [["linearid"]] },
})

const ROADS_HINT_TAIL = {
    ja_JP: "RTTYP は道路の種類（I＝州間高速道路・U＝国道・S＝州道・C＝郡道・M＝通称・O＝その他）、MTFCC は地物の分類（S1100＝主要道路・S1200＝二次道路）です。",
    en_US: "RTTYP is the route type (I = Interstate, U = U.S., S = State, C = County, M = Common name, O = Other); MTFCC is the feature class (S1100 = primary road, S1200 = secondary road).",
}

/**
 * Transform that unfolds ADDRFEAT (address range lines, per county) into one row per side (left, right).
 * - A house number is digits only (1 to 9 digits) or hyphenated (the 33-01 form in Queens). For hyphenated ones, the first part goes to hn_prefix
 *   (only when from and to share it) and the second part is the range. Sides with letters in the number (C98 etc.), an empty range side,
 *   or from and to of different forms produce no row.
 * - imputed: the house number is imputed (an I in FROMTYP / TOTYP). Kept rather than dropped.
 * - street and street_core are emitted as FULLNAME and normalized by the column normalizers (us.street_name, us.street_core).
 */
const ADDRFEAT_TRANSFORM = `WITH sides AS (
    SELECT TLID AS tlid, FULLNAME AS name, 'L' AS side, trim(LFROMHN) AS f, trim(LTOHN) AS t, ZIPL AS zip, PARITYL AS parity,
        coalesce(LFROMTYP = 'I' OR LTOTYP = 'I', false) AS imputed, geom
    FROM source
    UNION ALL
    SELECT TLID, FULLNAME, 'R', trim(RFROMHN), trim(RTOHN), ZIPR, PARITYR, coalesce(RFROMTYP = 'I' OR RTOTYP = 'I', false), geom
    FROM source
), typed AS (
    SELECT *,
        CASE WHEN regexp_full_match(f, '[0-9]{1,9}') AND regexp_full_match(t, '[0-9]{1,9}') THEN 'plain'
            WHEN regexp_full_match(f, '[0-9]{1,9}-[0-9]{1,9}') AND regexp_full_match(t, '[0-9]{1,9}-[0-9]{1,9}')
                AND split_part(f, '-', 1) = split_part(t, '-', 1) THEN 'hyphen' END AS kind
    FROM sides
)
SELECT tlid, name, name AS street, name AS street_core, zip,
    CASE WHEN kind = 'hyphen' THEN split_part(f, '-', 1) END AS hn_prefix,
    CAST(CASE WHEN kind = 'hyphen' THEN split_part(f, '-', 2) ELSE f END AS BIGINT) AS hn_from,
    CAST(CASE WHEN kind = 'hyphen' THEN split_part(t, '-', 2) ELSE t END AS BIGINT) AS hn_to,
    parity, side, imputed, geom
FROM typed
WHERE kind IS NOT NULL`

/** One ACS table (5-year estimates). The table ID is lowercase; columns are pairs of estimate (E) and margin of error (M). */
const acsTable = (p: { table: string, title: ScenarioDef["title"], hint: ScenarioDef["hint"], pairs: number, type: "bigint" | "double precision", approxBytes: number }): ScenarioDef => {
    const upper = p.table.toUpperCase()
    const columns = Array.from({ length: p.pairs }, (_v, i) => String(i + 1).padStart(3, "0"))
        .flatMap(n => [`${upper}_E${n}`, `${upper}_M${n}`])
        .map(source => ({ source, name: source.toLowerCase(), type: p.type, normalize: ["us.acs_value"] }))
    const file = `acsdt5y${ACS_YEAR}-${p.table}.dat`
    return {
        id: `us.acs5.${p.table}`,
        group: "us.census",
        title: p.title,
        hint: {
            ja_JP: `${p.hint?.ja_JP ?? ""}全米のすべての地域の単位（全国・州・郡・トラクト・ZCTA など）が 1 つの表に入ります。GEO_ID（0500000US06037 の形）を州・郡などのコードとして境界と結んでください（先頭の要約の水準で単位を見分けます）。_m の列は誤差（90% の信頼区間の幅の半分）で、小さな単位ほど大きくなります。`.trim(),
            en_US: `${p.hint?.en_US ?? ""} All geographic levels (nation, states, counties, tracts, ZCTAs, …) are in one table. Join GEO_ID (e.g. 0500000US06037) to boundaries as a state/county/… code (the leading summary level tells the level). The _m columns are margins of error (90% confidence), which grow for small areas.`.trim(),
        },
        publisher: PUBLISHER,
        version: ACS_PERIOD,
        licenseClass: "public_domain",
        license: `${LICENSE_BASE} The Census Bureau's data catalog lists the ACS under CC0 1.0.`,
        attribution: `Source: U.S. Census Bureau, ${ACS_PERIOD} American Community Survey 5-Year Estimates`,
        homepage: "https://www.census.gov/programs-surveys/acs/data/summary-file.html",
        acquire: {
            hosts: [HOST],
            files: [{ url: `${ACS_BASE}/${file}`, entry: file }],
            approxBytes: p.approxBytes,
        },
        plan: {
            format: "csv",
            columns: [{ source: "GEO_ID", name: "geo_id", type: "text" }, ...columns],
            geometry: { type: "none" },
            defaultTable: `us_acs5_${p.table}`,
            fileImportable: true,
            indexes: [["geo_id"]],
        },
    }
}

/**
 * GNIS place names (per state or nationwide). Coordinates are NAD83 lon/lat (prim_*_dec). Dates are MM/DD/YYYY and are read with the core
 * date format M/d/yyyy (the MM/DD/YYYY normalizer lives in the en_us language pack, and a scenario cannot use another pack's normalizers).
 */
const MDY = { patterns: ["M/d/yyyy"] }
const GNIS_COLUMNS: { source: string, type: "text" | "date" | "double precision", date_format?: typeof MDY }[] = [
    { source: "feature_id", type: "text" }, { source: "feature_name", type: "text" }, { source: "feature_class", type: "text" },
    { source: "state_name", type: "text" }, { source: "state_numeric", type: "text" }, { source: "county_name", type: "text" }, { source: "county_numeric", type: "text" },
    { source: "map_name", type: "text" },
    { source: "date_created", type: "date", date_format: MDY }, { source: "date_edited", type: "date", date_format: MDY },
    { source: "bgn_type", type: "text" }, { source: "bgn_authority", type: "text" }, { source: "bgn_date", type: "date", date_format: MDY },
    { source: "prim_lat_dec", type: "double precision" }, { source: "prim_long_dec", type: "double precision" },
]

/** All scenarios of the us pack (TIGER/Line, Cartographic Boundary, ACS and GNIS). */
export const US_SCENARIOS: ScenarioDef[] = [
    tigerLayer({
        layer: "STATE", file: "state", perState: false,
        title: { ja_JP: "州（TIGER/Line）", en_US: "States (TIGER/Line)" },
        columns: [["REGION"], ["DIVISION"], ["STATEFP"], ["STATENS"], ["GEOID"], ["GEOIDFQ"], ["STUSPS"], ["NAME"], ["LSAD"], ["MTFCC"], ["FUNCSTAT"], ...AREA, ...INTPT],
        geoidDigits: 2, detect: ["STATEFP", "STATENS", "STUSPS", "GEOID"],
        reference: "us.state", table: "us_states", approxBytes: 9_957_057,
    }),
    tigerLayer({
        layer: "COUNTY", file: "county", perState: false,
        title: { ja_JP: "郡（TIGER/Line）", en_US: "Counties (TIGER/Line)" },
        columns: [["STATEFP"], ["COUNTYFP"], ["COUNTYNS"], ["GEOID"], ["GEOIDFQ"], ["NAME"], ["NAMELSAD"], ["LSAD"], ["CLASSFP"], ["MTFCC"], ["CSAFP"], ["CBSAFP"], ["METDIVFP"], ["FUNCSTAT"], ...AREA, ...INTPT],
        geoidDigits: 5, detect: ["STATEFP", "COUNTYFP", "COUNTYNS", "GEOID"],
        reference: "us.county", table: "us_counties", approxBytes: 83_378_454,
    }),
    tigerLayer({
        layer: "TRACT", file: "tract", perState: true,
        title: { ja_JP: "センサス・トラクト（TIGER/Line）", en_US: "Census tracts (TIGER/Line)" },
        columns: [["STATEFP"], ["COUNTYFP"], ["TRACTCE"], ["GEOID"], ["GEOIDFQ"], ["NAME"], ["NAMELSAD"], ["MTFCC"], ["FUNCSTAT"], ...AREA, ...INTPT],
        geoidDigits: 11, detect: ["STATEFP", "COUNTYFP", "TRACTCE", "GEOID"],
        reference: "us.tract", table: "us_tracts", approxBytes: 404_000_000,
    }),
    tigerLayer({
        layer: "BG", file: "bg", perState: true,
        title: { ja_JP: "ブロック・グループ（TIGER/Line）", en_US: "Block groups (TIGER/Line)" },
        columns: [["STATEFP"], ["COUNTYFP"], ["TRACTCE"], ["BLKGRPCE"], ["GEOID"], ["GEOIDFQ"], ["NAMELSAD"], ["MTFCC"], ["FUNCSTAT"], ...AREA, ...INTPT],
        geoidDigits: 12, detect: ["STATEFP", "COUNTYFP", "TRACTCE", "BLKGRPCE", "GEOID"],
        reference: "us.bg", table: "us_block_groups", approxBytes: 679_000_000,
    }),
    tigerLayer({
        layer: "PLACE", file: "place", perState: true,
        title: { ja_JP: "プレイス（市・町・CDP。TIGER/Line）", en_US: "Places (TIGER/Line)" },
        hint: {
            ja_JP: "市・町と、統計のための地区（CDP。法的な市ではない）です。郡をまたぐことがあります。GEOID は州 2 桁＋5 桁です。",
            en_US: "Incorporated places and census designated places (CDPs are not legal municipalities). Places may cross county lines. GEOID is state 2 digits + 5 digits.",
        },
        // name_key: NAME normalized with the same rules as street names (the geocoder's city step us.place_point matches it against the city of an address).
        columns: [["STATEFP"], ["PLACEFP"], ["PLACENS"], ["GEOID"], ["GEOIDFQ"], ["NAME"], ["NAME_KEY", undefined, ["us.street_name"]], ["NAMELSAD"], ["LSAD"], ["CLASSFP"], ["PCICBSA"], ["MTFCC"], ["FUNCSTAT"], ...AREA, ...INTPT],
        transform: "SELECT *, NAME AS NAME_KEY FROM source",
        geoidDigits: 7, detect: ["STATEFP", "PLACEFP", "PLACENS", "GEOID"],
        reference: "us.place", table: "us_places", approxBytes: 140_000_000,
    }),
    {
        id: "us.tiger.zcta520",
        title: { ja_JP: "ZIP コードの区域（ZCTA。TIGER/Line）", en_US: "ZIP Code Tabulation Areas (TIGER/Line)" },
        hint: {
            ja_JP: "ZCTA は郵便番号（ZIP）を国勢調査のブロックから近似した区域で、ZIP そのものではありません（私書箱だけの ZIP などは含まれません）。全国 1 ファイルで約 530 MB あります。",
            en_US: "ZCTAs approximate ZIP codes from census blocks; they are not ZIP codes themselves (PO-box-only ZIPs are not included). The national file is about 530 MB.",
        },
        ...tiger,
        detect: { columns: ["ZCTA5CE20", "GEOID20"], geometry: true },
        acquire: {
            hosts: [HOST],
            files: [{ url: `${TIGER_BASE}/ZCTA520/tl_${TIGER_YEAR}_us_zcta520.zip`, entry: `tl_${TIGER_YEAR}_us_zcta520.shp` }],
            approxBytes: 529_334_982,
        },
        plan: plan([["ZCTA5CE20"], ["GEOID20"], ["GEOIDFQ20"], ["CLASSFP20"], ["MTFCC20"], ["FUNCSTAT20"], ["ALAND20", "bigint"], ["AWATER20", "bigint"], ["INTPTLAT20"], ["INTPTLON20"]], "us_zctas"),
        provides: { reference: "us.zcta" },
    },
    tigerLayer({
        layer: "COUSUB", file: "cousub", perState: true,
        title: { ja_JP: "郡の下位区分（タウン・CCD。TIGER/Line）", en_US: "County subdivisions (TIGER/Line)" },
        hint: {
            ja_JP: "郡の下の区分です。北東部・中西部ではタウン・タウンシップ（法的な単位）、ほかの州では統計のための区分（CCD）です。GEOID は州 2 桁＋郡 3 桁＋5 桁です。",
            en_US: "Subdivisions of counties: towns and townships (legal units) in the Northeast and Midwest, statistical census county divisions (CCDs) elsewhere. GEOID is state 2 + county 3 + 5 digits.",
        },
        columns: [["STATEFP"], ["COUNTYFP"], ["COUSUBFP"], ["COUSUBNS"], ["GEOID"], ["GEOIDFQ"], ["NAME"], ["NAMELSAD"], ["LSAD"], ["CLASSFP"], ["MTFCC"], ["FUNCSTAT"], ...AREA, ...INTPT],
        geoidDigits: 10, detect: ["STATEFP", "COUNTYFP", "COUSUBFP", "COUSUBNS", "GEOID"],
        reference: "us.cousub", table: "us_county_subdivisions", approxBytes: 294_463_000,
    }),
    tigerLines({
        layer: "PRIMARYROADS", file: "primaryroads", perState: false,
        title: { ja_JP: "主要道路（TIGER/Line）", en_US: "Primary roads (TIGER/Line)" },
        hint: {
            ja_JP: `州間高速道路などの、出入りの制限された主要な道路（全国 1 ファイル・約 38 MB）です。${ROADS_HINT_TAIL.ja_JP}`,
            en_US: `Limited-access primary roads such as Interstates (one national file, about 38 MB). ${ROADS_HINT_TAIL.en_US}`,
        },
        columns: [["LINEARID"], ["FULLNAME"], ["RTTYP"], ["MTFCC"]],
        table: "us_primary_roads", approxBytes: 38_486_503,
    }),
    tigerLines({
        layer: "PRISECROADS", file: "prisecroads", perState: true,
        title: { ja_JP: "主要・二次道路（TIGER/Line）", en_US: "Primary and secondary roads (TIGER/Line)" },
        hint: {
            ja_JP: `主要道路と、国道・州道などの二次道路（州ごと）です。すべての道路（郡ごとの ROADS）はまだ持っていません。${ROADS_HINT_TAIL.ja_JP}`,
            en_US: `Primary roads plus secondary roads such as U.S. and State highways (by state). All roads (ROADS, by county) are not included yet. ${ROADS_HINT_TAIL.en_US}`,
        },
        columns: [["LINEARID"], ["FULLNAME"], ["RTTYP"], ["MTFCC"]],
        table: "us_prisec_roads", approxBytes: 280_444_000,
    }),
    tigerLines({
        layer: "RAILS", file: "rails", perState: false,
        title: { ja_JP: "鉄道（TIGER/Line）", en_US: "Railroads (TIGER/Line)" },
        hint: {
            ja_JP: "鉄道の線路（全国 1 ファイル・約 34 MB）です。MTFCC は R1011＝鉄道の本線・R1051＝路面電車など・R1052＝モノレールなどです。",
            en_US: "Railroad tracks (one national file, about 34 MB). MTFCC: R1011 = railroad main line, R1051 = streetcar/light rail, R1052 = monorail and similar.",
        },
        columns: [["LINEARID"], ["FULLNAME"], ["MTFCC"]],
        table: "us_rails", approxBytes: 33_791_836,
    }),
    {
        ...tigerFiles({
            layer: "CBSA", file: "cbsa", perState: false,
            title: { ja_JP: "都市圏（CBSA。TIGER/Line）", en_US: "Core based statistical areas (TIGER/Line)" },
            approxBytes: 34_991_980,
        }),
        hint: {
            ja_JP: "大都市圏（Metropolitan）・小都市圏（Micropolitan）の区域です（MEMI が 1＝大都市圏・2＝小都市圏）。GEOID（5 桁）は郡のコードと同じ桁ですが別のものです。",
            en_US: "Metropolitan and micropolitan statistical areas (MEMI 1 = metropolitan, 2 = micropolitan). The 5-digit GEOID has the same length as county codes but is a different code.",
        },
        plan: plan([["CSAFP"], ["CBSAFP"], ["GEOID"], ["GEOIDFQ"], ["NAME"], ["NAMELSAD"], ["LSAD"], ["MEMI"], ["MTFCC"], ...AREA, ...INTPT], "us_cbsas"),
    },
    {
        // Only for house-number geocoding (about 2.7 GB). The standard geocoding stops at the state (the representative point of us.area), so this is shown only when an extension pack is enabled.
        extension: true,
        ...tigerFiles({
            layer: "ADDRFEAT", file: "addrfeat", perState: false,
            title: { ja_JP: "番地範囲（ADDRFEAT。TIGER/Line）", en_US: "Address ranges (ADDRFEAT, TIGER/Line)" },
            // Total of all 3,227 counties (directory listing of 2026-10-22; the largest is Los Angeles County at 24 MB).
            approxBytes: 2_687_037_000,
        }),
        hint: {
            ja_JP: "道路の線と左右の番地の範囲です（郡ごと）。米国の住所のジオコーディングで、番地の位置を線の上に内挿するのに使います。1 本の線を左右の 2 行に分けて取り込みます。郡を後から足すときは、前に選んだ郡も一緒に選んでください（入れ替えなので）。番地の一部は推定（imputed）で、実際の番地と違うことがあります。",
            en_US: "Road lines with left/right address ranges (by county), used to interpolate house numbers along streets when geocoding U.S. addresses. Each line is imported as two rows (left and right side). When adding counties later, select the previous counties too (the table is replaced). Some ranges are imputed and may differ from actual addresses.",
        },
        acquire: {
            hosts: [HOST],
            scopes: [STATE_SCOPE, COUNTY_SCOPE],
            files: [{ url: `${TIGER_BASE}/ADDRFEAT/tl_${TIGER_YEAR}_{county}_addrfeat.zip`, entry: `tl_${TIGER_YEAR}_{county}_addrfeat.shp`, each: "county" }],
            approxBytes: 2_687_037_000,
        },
        detect: { columns: ["TLID", "FULLNAME", "LFROMHN", "LTOHN", "RFROMHN", "RTOHN", "ZIPL", "ZIPR", "PARITYL", "PARITYR"], geometry: true },
        plan: {
            format: "shapefile",
            transform: { sql: ADDRFEAT_TRANSFORM },
            columns: [
                { source: "tlid", name: "tlid", type: "bigint" },
                { source: "name", name: "name", type: "text" },
                { source: "street", name: "street", type: "text", normalize: ["us.street_name"] },
                { source: "street_core", name: "street_core", type: "text", normalize: ["us.street_core"] },
                { source: "zip", name: "zip", type: "text" },
                { source: "hn_prefix", name: "hn_prefix", type: "text" },
                { source: "hn_from", name: "hn_from", type: "bigint" },
                { source: "hn_to", name: "hn_to", type: "bigint" },
                { source: "parity", name: "parity", type: "text" },
                { source: "side", name: "side", type: "text" },
                { source: "imputed", name: "imputed", type: "boolean" },
            ],
            geometry: { type: "native", column: "geom", srid: NAD83 },
            defaultTable: "us_addrfeat",
            fileImportable: true,
            // Looked up by the step's semi-join (match fields: ZIP and street name).
            indexes: [["zip", "street"], ["zip", "street_core"], ["tlid"]],
        },
        provides: { reference: "us.addrfeat" },
    },
    // ACS 5-year estimates (commonly used tables; sizes from HEAD requests on 2026-10-10).
    acsTable({
        table: "b01003", pairs: 1, type: "bigint", approxBytes: 18_313_708,
        title: { ja_JP: `総人口（ACS ${ACS_PERIOD} 年の 5 年推計・B01003）`, en_US: `Total population (ACS ${ACS_PERIOD} 5-year, B01003)` },
        hint: { ja_JP: "総人口の推定値です。", en_US: "Estimated total population." },
    }),
    acsTable({
        table: "b01002", pairs: 3, type: "double precision", approxBytes: 26_666_521,
        title: { ja_JP: `年齢の中央値（ACS ${ACS_PERIOD} 年の 5 年推計・B01002）`, en_US: `Median age (ACS ${ACS_PERIOD} 5-year, B01002)` },
        hint: { ja_JP: "年齢の中央値（001＝全体・002＝男性・003＝女性）です。", en_US: "Median age (001 = total, 002 = male, 003 = female)." },
    }),
    acsTable({
        table: "b19013", pairs: 1, type: "bigint", approxBytes: 17_917_916,
        title: { ja_JP: `世帯所得の中央値（ACS ${ACS_PERIOD} 年の 5 年推計・B19013）`, en_US: `Median household income (ACS ${ACS_PERIOD} 5-year, B19013)` },
        hint: {
            ja_JP: `世帯所得の中央値（${ACS_YEAR} 年のドル）です。250,000 ドル以上は 250001 で入ります（誤差の列は空）。`,
            en_US: `Median household income (${ACS_YEAR} inflation-adjusted dollars). Values of $250,000 or more are given as 250001 (with an empty margin of error).`,
        },
    }),
    acsTable({
        table: "b25077", pairs: 1, type: "bigint", approxBytes: 18_496_426,
        title: { ja_JP: `持ち家の価値の中央値（ACS ${ACS_PERIOD} 年の 5 年推計・B25077）`, en_US: `Median home value (ACS ${ACS_PERIOD} 5-year, B25077)` },
        hint: { ja_JP: "持ち家（所有者の住む住宅）の価値の中央値（ドル）です。上の端の値は区間の上限で入ります。", en_US: "Median value of owner-occupied housing units (dollars). Top-coded values are given as the interval's bound." },
    }),
    acsTable({
        table: "b25064", pairs: 1, type: "bigint", approxBytes: 17_272_062,
        title: { ja_JP: `家賃の中央値（ACS ${ACS_PERIOD} 年の 5 年推計・B25064）`, en_US: `Median gross rent (ACS ${ACS_PERIOD} 5-year, B25064)` },
        hint: { ja_JP: "家賃（光熱費を含む総額・月額のドル）の中央値です。", en_US: "Median gross rent (monthly dollars, including utilities)." },
    }),
    {
        id: "us.usgs.gnis",
        group: "us.usgs",
        title: { ja_JP: "地名（GNIS）", en_US: "Geographic names (GNIS)" },
        hint: {
            ja_JP: "米国の地名の公式の一覧（川・集落・山・湖など。道路は含まない）の点です。州のファイルには州の境の外の地物も少し入ります。州を選ばなければ全国の 1 ファイル（展開後 約 150 MB）を取ります。",
            en_US: "The official list of U.S. geographic names (streams, populated places, summits, lakes, …; not roads) as points. State files include a few features just outside the state. Without a state, the national file (about 150 MB unzipped) is fetched.",
        },
        publisher: { ja_JP: "米国地質調査所", en_US: "U.S. Geological Survey" },
        version: "2026-09-30",
        licenseClass: "public_domain",
        license: "Public domain in the United States (U.S. Geological Survey; works of the U.S. government are not copyrighted). The metadata states no use constraints; acknowledgment of the U.S. Geological Survey would be appreciated. The U.S. government may assert copyright outside the United States.",
        attribution: "Source: U.S. Geological Survey, Geographic Names Information System (GNIS)",
        homepage: "https://www.usgs.gov/tools/geographic-names-information-system-gnis",
        acquire: {
            hosts: [GNIS_HOST],
            scopes: [STATE_USPS_SCOPE],
            files: [
                { url: `${GNIS_BASE}/DomesticNames_{state}_Text.zip`, entry: "Text/DomesticNames_{state}.txt", each: "state" },
                { url: `${GNIS_BASE}/DomesticNames_National_Text.zip`, entry: "Text/DomesticNames_National.txt", onlyIfEmpty: "state" },
            ],
            approxBytes: 45_985_727,
        },
        plan: {
            format: "csv",
            columns: GNIS_COLUMNS.map(c => ({ source: c.source, name: c.source, type: c.type, ...(c.date_format ? { date_format: c.date_format } : {}) })),
            geometry: { type: "xy", x: "prim_long_dec", y: "prim_lat_dec", srid: NAD83, column: "geom" },
            defaultTable: "us_gnis_names",
            fileImportable: true,
            indexes: [["feature_id"]],
        },
    },
    // Simplified boundaries for display (reference data of a different kind from TIGER/Line: us.cb.*). No file detection, because the columns are close to TIGER/Line.
    {
        id: "us.cb.state",
        title: { ja_JP: "州（簡略化した境界・1:500,000）", en_US: "States (cartographic boundary, 1:500,000)" },
        hint: CB_HINT,
        ...cb,
        acquire: {
            hosts: [HOST],
            files: [{ url: `${CB_BASE}/cb_${CB_YEAR}_us_state_500k.zip`, entry: `cb_${CB_YEAR}_us_state_500k.shp` }],
            approxBytes: 3_245_373,
        },
        plan: plan([["STATEFP"], ["STATENS"], ["GEOIDFQ"], ["GEOID"], ["STUSPS"], ["NAME"], ["LSAD"], ...AREA], "us_states_500k"),
        provides: { reference: "us.cb.state" },
    },
    {
        id: "us.cb.county",
        title: { ja_JP: "郡（簡略化した境界・1:500,000）", en_US: "Counties (cartographic boundary, 1:500,000)" },
        hint: CB_HINT,
        ...cb,
        acquire: {
            hosts: [HOST],
            files: [{ url: `${CB_BASE}/cb_${CB_YEAR}_us_county_500k.zip`, entry: `cb_${CB_YEAR}_us_county_500k.shp` }],
            approxBytes: 11_758_981,
        },
        plan: plan([["STATEFP"], ["COUNTYFP"], ["COUNTYNS"], ["GEOIDFQ"], ["GEOID"], ["NAME"], ["NAMELSAD"], ["STUSPS"], ["STATE_NAME"], ["LSAD"], ...AREA], "us_counties_500k"),
        provides: { reference: "us.cb.county" },
    },
    {
        id: "us.cb.cousub",
        title: { ja_JP: "郡の下位区分（簡略化した境界・1:500,000）", en_US: "County subdivisions (cartographic boundary, 1:500,000)" },
        hint: CB_HINT,
        ...cb,
        // Per-state files exist too, but the single nationwide file (40 MB) is enough.
        acquire: {
            hosts: [HOST],
            files: [{ url: `${CB_BASE}/cb_${CB_YEAR}_us_cousub_500k.zip`, entry: `cb_${CB_YEAR}_us_cousub_500k.shp` }],
            approxBytes: 40_390_819,
        },
        plan: plan([["STATEFP"], ["COUNTYFP"], ["COUSUBFP"], ["COUSUBNS"], ["GEOIDFQ"], ["GEOID"], ["NAME"], ["NAMELSAD"], ["STUSPS"], ["NAMELSADCO"], ["STATE_NAME"], ["LSAD"], ...AREA], "us_county_subdivisions_500k"),
        provides: { reference: "us.cb.cousub" },
    },
]
