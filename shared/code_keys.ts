// Code join keys for U.S. codes (GEOID, ZCTA), used by the core's code_join.
// The join runs inside PG, so the key-normalizing expression is PG SQL (an expression only, no functions are created).
// A JS version of the same rules is provided for guessing and the contract tests.
//
// GEOID (Census geographic code): state 2 digits + county 3 + tract 6 + block group 1, ... A place is state + 5 digits;
// a county subdivision (cousub) is county + 5 digits. The key is the digit string with the same length as the TIGER GEOID.
// - A lost leading zero (the column was read as a number: state 6, county 6037) is padded back, by one digit at most.
//   Shorter values are not keys.
// - "0500000US06037" (TIGER GEOIDFQ, ACS GEO_ID): the part after US. Only when the leading summary level (050 = county)
//   matches the kind. An ACS table file holds every level, so ZCTA "8600000US06001" must not join to county 06001.
// - The state part must be one of the 56 TIGER states and equivalents, or the value is not a key.
// - States also accept a USPS abbreviation (CA).
// ZCTA (ZIP Code Tabulation Area): 5 digits. ZIP+4 (12345-6789) keeps the first 5 digits; a lost leading zero (2134) is padded (3 digits at least).
// A ZCTA is not a ZIP code itself (e.g. PO-box-only ZIPs have no ZCTA), so unmatched rows in a join are normal.
//
// Before keying, the value is the original value as a string (the ".0" of a DuckDB decimal such as "6037.0" is dropped, as in the jp pack).
//
// SECURITY (SQL expressions): *KeySql only wraps the user's value-column expression (which the core substitutes for {value}) in a template
// and never embeds the value into SQL. The only embedded text is this file's fixed tables (state FIPS codes and abbreviations).
import type { CodeKeyDef } from "kazamap-plugin-api"
import { STATE_FIPS, US_STATES } from "./states"

/** GEOID kinds and their digit counts. */
const GEOID_KINDS = { state: 2, county: 5, cousub: 10, tract: 11, bg: 12, place: 7 } as const
type GeoidKind = keyof typeof GEOID_KINDS

/** Summary level (first 3 digits) of GEOIDFQ / GEO_ID. Only values of this level become keys of the kind. */
const SUMMARY_LEVELS: Record<GeoidKind | "zcta", string> = { state: "040", county: "050", cousub: "060", tract: "140", bg: "150", place: "160", zcta: "860" }

/** Prefix of GEOIDFQ / GEO_ID: summary level 3 chars + component 2 + 2 + "US" (ZCTA is 860Z200US). */
const FQ_PREFIX = String.raw`^[0-9A-Z]{7}US(?=[0-9])`
const FQ_PREFIX_RE = new RegExp(FQ_PREFIX)

/** String before keying. For GEOIDFQ / GEO_ID forms, the part after US, only if the summary level is `level` (other levels give null). */
const cleanJs = (value: string | number | null | undefined, level: string): string | null => {
    if (value === null || value === undefined) { return null }
    let s = String(value).trim().toUpperCase().replace(/\.0+$/, "")
    if (FQ_PREFIX_RE.test(s)) {
        if (!s.startsWith(level)) { return null }
        s = s.replace(FQ_PREFIX_RE, "")
    }
    return s === "" ? null : s
}

const USPS_FIPS = new Map(US_STATES.map(([fips, usps]) => [usps, fips]))

/** GEOID key (digit count of `kind`). Null if the value cannot be a key. */
const geoidKey = (kind: GeoidKind) => (value: string | number | null | undefined): string | null => {
    const s = cleanJs(value, SUMMARY_LEVELS[kind])
    if (!s) { return null }
    const len = GEOID_KINDS[kind]
    const key = kind === "state" && USPS_FIPS.has(s) ? USPS_FIPS.get(s)!
        : /^[0-9]+$/.test(s) && (s.length === len || s.length === len - 1) ? s.padStart(len, "0")
            : null
    return key && STATE_FIPS.includes(key.slice(0, 2)) ? key : null
}

/** ZCTA key (5 digits). Null if the value cannot be a key. */
export const NormalizeZcta = (value: string | number | null | undefined): string | null => {
    const s = cleanJs(value, SUMMARY_LEVELS.zcta)
    if (!s) { return null }
    const m = /^([0-9]{5})(?:-[0-9]{4})?$/.exec(s)
    if (m) { return m[1] }
    return /^[0-9]{3,4}$/.test(s) ? s.padStart(5, "0") : null
}

// ------------------------------------------------------------------ PG SQL (key expression templates)

/** Placeholder where the value expression goes in a template (SQL_VALUE of kazamap-plugin-api). */
const VALUE = "{value}"

/** Value string -> string before keying (PG; same rules as cleanJs). `text` is a text expression; `level` is a fixed value from SUMMARY_LEVELS. */
const cleanSql = (text: string, level: string) => `(SELECT CASE
    WHEN t ~ '${FQ_PREFIX}' THEN CASE WHEN left(t, 3) = '${level}' THEN NULLIF(regexp_replace(t, '${FQ_PREFIX}', ''), '') END
    ELSE NULLIF(t, '')
END FROM (SELECT regexp_replace(upper(btrim(${text})), '\\.0+$', '') AS t) AS kz_t)`

const stateListSql = STATE_FIPS.map(f => `'${f}'`).join(", ")
const uspsSql = US_STATES.map(([fips, usps]) => `WHEN '${usps}' THEN '${fips}'`).join(" ")

/** Template of the GEOID key expression (PG; same rules as geoidKey). A subquery computes the value only once. */
const geoidKeySql = (kind: GeoidKind) => {
    const len = GEOID_KINDS[kind]
    const usps = kind === "state" ? `WHEN s ~ '^[A-Z]{2}$' THEN CASE s ${uspsSql} END` : ""
    return `(SELECT CASE WHEN left(k, 2) IN (${stateListSql}) THEN k END FROM (SELECT CASE
    ${usps}
    WHEN s ~ '^[0-9]{${len - 1},${len}}$' THEN lpad(s, ${len}, '0')
END AS k FROM (SELECT ${cleanSql(VALUE, SUMMARY_LEVELS[kind])} AS s) AS kz_s) AS kz_k)`
}

/** Template of the ZCTA key expression (PG; same rules as NormalizeZcta). */
const ZctaKeySql = `(SELECT CASE
    WHEN s ~ '^[0-9]{5}(-[0-9]{4})?$' THEN left(s, 5)
    WHEN s ~ '^[0-9]{3,4}$' THEN lpad(s, 5, '0')
END FROM (SELECT ${cleanSql(VALUE, SUMMARY_LEVELS.zcta)} AS s) AS kz_s)`

// ------------------------------------------------------------------ Column guessing (web UI)

/** Splits a column name into words (lowercase, split on non-alphanumerics; the trailing 20 of GEOID20 / ZCTA5CE20 is dropped). */
const tokensOf = (name: string) => name.normalize("NFKC").toLowerCase().split(/[^a-z0-9]+/).filter(t => t !== "").map(t => t.replace(/(?<=[a-z])20$/, ""))

const filledOf = (values: (string | null)[]) => values.filter((v): v is string => v !== null && v.trim() !== "")

/** A column is accepted when at least this share of its values can be keys. */
const KEY_RATIO_MIN = 0.9


/** Column name (matched as a word) -> kind. For geoid and fips the kind is decided by the digit count of the values. */
const NAME_TOKENS: Record<GeoidKind, string[]> = {
    state: ["statefp", "statefips", "state", "st", "stusps", "stfips"],
    county: ["countyfips", "cntyfips", "county", "cofips"],
    tract: ["tract", "tractfips", "tractid"],
    bg: ["blockgroup", "bg", "bgfips", "blkgrp"],
    place: ["placefips", "place", "placeid"],
    cousub: ["cousub", "cousubfips", "mcd", "mcdfips"],
}
/** Column names whose kind is decided by the digit count of the values (GEOID, FIPS). */
const GENERIC_TOKENS = ["geoid", "geoidfq", "geo", "fips", "fipscode", "fipsid"]
const ZCTA_TOKENS = ["zcta", "zcta5", "zcta5ce", "zip", "zipcode", "zip5", "postal", "postalcode", "postcode"]

/**
 * Whether the column looks like a GEOID. GEOIDFQ (0500000US06037) decides the kind by its summary level. If the column name is a kind word
 * (state, county, ...), 90% or more of the values must be keys. If the name is GEOID or FIPS, 90% or more must be keys with that kind's
 * digit count (state 2, county 5, cousub 10, tract 11, block group 12, place 7).
 */
const looksLikeGeoid = (kind: GeoidKind) => (name: string, values: (string | null)[]): boolean => {
    const filled = filledOf(values)
    if (filled.length === 0) { return false }
    const normalize = geoidKey(kind)
    const keys = filled.filter(v => normalize(v) !== null).length
    if (keys < filled.length * KEY_RATIO_MIN) { return false }
    const fq = filled.filter(v => FQ_PREFIX_RE.test(v.trim().toUpperCase()))
    if (fq.length >= filled.length * KEY_RATIO_MIN) {
        return fq.every(v => v.trim().startsWith(SUMMARY_LEVELS[kind]))
    }
    const tokens = tokensOf(name)
    // A column such as "county_name" fails on its values (not keys). A "state" column filled with abbreviations such as CA is a state.
    if (tokens.some(t => NAME_TOKENS[kind].includes(t))) { return true }
    const exact = filled.filter(v => (cleanJs(v, SUMMARY_LEVELS[kind]) ?? "").length === GEOID_KINDS[kind]).length
    return tokens.some(t => GENERIC_TOKENS.includes(t)) && exact >= filled.length * KEY_RATIO_MIN
}

/** Whether the column looks like ZCTA / ZIP codes: the name matches and 90% or more are keys, or (by value only) 90% or more look like "12345-6789". */
export const LooksLikeZctaColumn = (name: string, values: (string | null)[]): boolean => {
    const filled = filledOf(values)
    if (filled.length === 0) { return false }
    const keys = filled.filter(v => NormalizeZcta(v) !== null).length
    if (tokensOf(name).some(t => ZCTA_TOKENS.includes(t)) && keys >= filled.length * KEY_RATIO_MIN) { return true }
    return filled.filter(v => /^\s*[0-9]{5}-[0-9]{4}\s*$/.test(v)).length >= filled.length * KEY_RATIO_MIN
}

/**
 * GEOID code key. With masterLevel, when no boundary table exists, it joins to the simplified geometry of that level of us.area
 * (the code is the GEOID, so the value is used as is). The geometry is the county subdivisions simplified to about 200 m, with counties and states merged from them.
 */
const geoid = (kind: GeoidKind, label: { ja_JP: string, en_US: string }, ai: string, masterLevel?: string): CodeKeyDef => ({
    id: `us.${kind}`,
    label,
    normalize: geoidKey(kind),
    keySql: geoidKeySql(kind),
    looksLike: looksLikeGeoid(kind),
    reference: { boundary: `us.${kind}`, ...masterLevel ? { master: { master: "us.area", levels: [masterLevel] } } : {} },
    ai,
})

/** Guessed in registration order. Finer kinds have more digits, so the order does not matter; ZCTA has 5 digits like a county, so it is told apart by column name. */
export const US_CODE_KEYS: CodeKeyDef[] = [
    geoid("state", { ja_JP: "州の FIPS コード", en_US: "state FIPS code" }, "\"us.state\" for US state FIPS codes (2 digits, e.g. 06) or USPS abbreviations (CA)", "state"),
    geoid("county", { ja_JP: "郡の FIPS コード（GEOID）", en_US: "county FIPS code (GEOID)" }, "\"us.county\" for US county FIPS codes (5 digits: state + county, e.g. 06037)", "county"),
    geoid("tract", { ja_JP: "センサス・トラクトの GEOID", en_US: "census tract GEOID" }, "\"us.tract\" for US census tract GEOIDs (11 digits)"),
    geoid("bg", { ja_JP: "ブロック・グループの GEOID", en_US: "block group GEOID" }, "\"us.bg\" for US block group GEOIDs (12 digits)"),
    geoid("place", { ja_JP: "プレイス（市・町）の GEOID", en_US: "place GEOID" }, "\"us.place\" for US place GEOIDs (7 digits: state + place)"),
    geoid("cousub", { ja_JP: "郡の下位区分（タウンなど）の GEOID", en_US: "county subdivision GEOID" }, "\"us.cousub\" for US county subdivision GEOIDs (10 digits: state + county + subdivision)", "cousub"),
    {
        id: "us.zcta",
        label: { ja_JP: "ZIP コード（ZCTA）", en_US: "ZIP code (ZCTA)" },
        normalize: NormalizeZcta,
        keySql: ZctaKeySql,
        looksLike: LooksLikeZctaColumn,
        reference: { boundary: "us.zcta" },
        ai: "\"us.zcta\" for US ZIP codes (5 digits; joined to ZIP Code Tabulation Areas, which approximate ZIP codes)",
    },
]
