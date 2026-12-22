// U.S. geocoder: interpolates house numbers from the TIGER ADDRFEAT address ranges (us.addrfeat) and, when that fails,
// falls back step by step to the street line, ZIP (ZCTA), city (place) and state. The core builds the SQL; the pack only
// provides the address parser and declares the steps.
// - Parsing is rule-based only (libpostal needs several GB of data and is native, so it is not used). No reference rows or dictionaries are needed.
// - The one required reference is the state level of the region master us.area, so states can be resolved even if the user imported nothing.
//   The SRID of points is that of the imported reference data (4269).
// - The house number prefix (the 33 of 33-01 in Queens) splits the steps in two: with a prefix, match has number_prefix;
//   without one, number_plain holds the value only when there is no prefix.
// - Steps with the directional stripped from the street name (street_core) come after. The precision they hit is us.address_core.
// - ZIP and place steps use a point inside the area (point: surface); the state step uses the master's representative point (made with ST_PointOnSurface).
import type { AddressParser, GeocoderDef } from "kazamap-plugin-api"
import { US_STATES } from "./states"
import { NormalizeStreetCore, NormalizeStreetName, SUFFIX_ABBR } from "./street"

/** Distance in meters to offset the interpolated point from the street line. */
const OFFSET_M = 15

const USPS = new Map(US_STATES.map(([fips, usps, name]) => [usps, { fips, usps, name }]))
/** State name (uppercase) -> state. Longer names are tried first so that West Virginia does not match Virginia. */
const STATE_BY_NAME = new Map(US_STATES.map(([fips, usps, name]) => [name.toUpperCase(), { fips, usps, name }]))
const STATE_NAMES_RE = [...STATE_BY_NAME.keys()].sort((a, b) => b.length - a.length).join("|")

// SECURITY (ReDoS): these regexes run on user values on the API event loop. They assume the value was compacted (whitespace collapsed to one space)
// and never put a quantifier on whitespace. Trailing separators (spaces, commas) are dropped by trimTail, not by a regex.
/** Trailing ZIP (ZIP+4 too). */
const ZIP_TAIL_RE = /\b(\d{5})(?:-\d{4})?$/
/** Trailing country (, USA etc.). */
const COUNTRY_TAIL_RE = /(?:^|[ ,])(?:U\.?S\.?A?\.?|UNITED STATES(?: OF AMERICA)?)$/i
/**
 * Trailing state abbreviation or name (preceded by a comma or a space). Without a comma, it counts as a state only when a ZIP follows
 * or the value starts with a house number (so "LOG IN" is not picked up, while "123 MAIN ST SPRINGFIELD IL" is read).
 */
const STATE_CODE_TAIL_RE = /(, ?| )([A-Z]{2})$/
const STATE_NAME_TAIL_RE = new RegExp(`(, ?| )(${STATE_NAMES_RE})$`)
/** State name, case-insensitive (UsAddressState reads values that are not uppercased). */
const STATE_NAME_TAIL_I_RE = new RegExp(STATE_NAME_TAIL_RE.source, "i")
/** Trailing unit (APT 4, STE 200, # 12, UNIT B, NUMBER 11). A keyword followed by letters is ignored (the FL of VIA FLORESTA is not a floor); APT4 is read. */
const UNIT_TAIL_RE = /(?:[ ,](?:APT|APARTMENT|UNIT|STE|SUITE|RM|ROOM|FL|FLOOR|BLDG|DEPT|SPC|SPACE|LOT|TRLR|PH|PENTHOUSE|NUMBER)(?![A-Z])\.? ?#? ?| ?# ?)([A-Z0-9][A-Z0-9-]{0,15})$/
/** Unit without a keyword (110, 1-8, A119 after a street suffix). */
const BARE_UNIT_RE = /^(?:\d{1,6}[A-Z]?|[A-Z]{1,2}\d{1,6}|\d{1,6}-\d{1,6})$/
/** Leading house number (prefix-number). A letter written right after it and a trailing 1/2 are dropped (LA addresses like 3 1/2). */
const NUMBER_HEAD_RE = /^(\d{1,9})(?:-(\d{1,9}))?(?:[A-Z]| ?1\/2)? (.+)$/
/** Value starting with a house number (a hint for reading a trailing state in an address with neither comma nor ZIP). */
const NUMBER_START_RE = /^\d{1,9}[- ]/
/** PO box (not a street name). */
const PO_BOX_RE = /^(?:P\.?\s*O\.?\s*BOX|POST\s+OFFICE\s+BOX|BOX)\b/

/** Collapses whitespace (after NFKC). The regexes run on values in this form. */
const compact = (s: string) => s.normalize("NFKC").replace(/[\t\n\f\r ]+/g, " ").trim()

/** Drops trailing spaces and commas. */
const trimTail = (s: string) => {
    let end = s.length
    while (end > 0 && (s[end - 1] === " " || s[end - 1] === ",")) { end-- }
    return s.slice(0, end)
}

interface ParsedTail { rest: string, zip: string | null, state: { fips: string, usps: string, name: string } | null }

/** Strips the trailing country, ZIP and state (the value is uppercased and compacted). */
const takeTail = (s: string): ParsedTail => {
    let rest = trimTail(s.replace(COUNTRY_TAIL_RE, ""))
    let zip: string | null = null
    const z = ZIP_TAIL_RE.exec(rest)
    if (z) {
        zip = z[1]
        rest = trimTail(rest.slice(0, z.index))
    }
    let state: ParsedTail["state"] = null
    // A value that is only a state (TEXAS, TX).
    const whole = USPS.get(rest) ?? STATE_BY_NAME.get(rest)
    if (whole) { return { rest: "", zip, state: whole } }
    const ok = (m: RegExpExecArray | null) => !!m && (zip !== null || m[1].startsWith(",") || NUMBER_START_RE.test(rest))
    const code = STATE_CODE_TAIL_RE.exec(rest)
    const name = ok(code) && USPS.has(code![2]) ? null : STATE_NAME_TAIL_RE.exec(rest)
    if (ok(code) && USPS.has(code![2])) {
        state = USPS.get(code![2])!
        rest = rest.slice(0, code!.index)
    } else if (ok(name)) {
        state = STATE_BY_NAME.get(name![2])!
        rest = rest.slice(0, name!.index)
    }
    return { rest: trimTail(rest), zip, state }
}

/**
 * Splits the city off a comma-less "number street city": the street runs up to the last suffix (ST, AVE, ...; plus a following directional).
 * If the rest is only suffixes and directionals, or a single number, it is not a city (the BLVD of POWELLS COVE BLVD, the 27 of STATE RTE 27).
 */
const splitCity = (line: string): [string, string | null] => {
    const words = line.split(" ")
    for (let i = words.length - 2; i >= 2; i--) {
        if (suffixOf(words[i]) === null) { continue }
        const end = i + 1 < words.length && DIRECTIONALS.has(words[i + 1]) ? i + 2 : i + 1
        if (end >= words.length) { return [line, null] }
        const city = words.slice(end)
        if (city.every(w => suffixOf(w) !== null || DIRECTIONALS.has(w)) || (city.length === 1 && BARE_UNIT_RE.test(city[0]))) { continue }
        return [words.slice(0, end).join(" "), words.slice(end).join(" ")]
    }
    return [line, null]
}
const SUFFIX_VALUES = new Set(SUFFIX_ABBR.values())
const DIRECTIONALS = new Set(["N", "S", "E", "W", "NE", "NW", "SE", "SW", "NORTH", "SOUTH", "EAST", "WEST", "NORTHEAST", "NORTHWEST", "SOUTHEAST", "SOUTHWEST"])
/** Abbreviation of a street suffix (null if the word is not a suffix). */
const suffixOf = (w: string) => SUFFIX_ABBR.get(w) ?? (SUFFIX_VALUES.has(w) ? w : null)
/** Suffixes that take a trailing number as part of the street name (STATE RTE 27, US HWY 1, COUNTY RD 12). */
const NUMBERED_SUFFIXES = new Set(["HWY", "RTE", "RD", "FWY", "EXPY", "BYP", "TPKE", "PIKE", "LOOP", "SPUR"])

/**
 * Takes a keyword-less unit off the street name that follows the house number.
 * - A separate single letter (5507 D MARCHBANKS LN): if the rest is only suffixes and directionals, it is the street name (210 B ST SW).
 *   A one-letter directional stays a directional.
 * - A number after the suffix (S FLOWER ST 110): a leading pattern (AVE J8, AVE 26) and numbered suffixes (STATE RTE 27) are street names.
 */
const takeBareUnit = (street: string): [string, string | null] => {
    const words = street.split(" ")
    if (words.length >= 3 && /^[A-Z]$/.test(words[0]) && !DIRECTIONALS.has(words[0])
        && words.slice(1).some(w => suffixOf(w) === null && !DIRECTIONALS.has(w))) {
        return [words.slice(1).join(" "), words[0]]
    }
    const first = DIRECTIONALS.has(words[0]) ? 1 : 0
    const at = words.length - 2
    const suffix = at > first ? suffixOf(words[at]) : null
    if (suffix !== null && !NUMBERED_SUFFIXES.has(suffix) && BARE_UNIT_RE.test(words[at + 1])) {
        return [words.slice(0, -1).join(" "), words[at + 1]]
    }
    return [street, null]
}

const FIELDS = ["number", "number_prefix", "number_plain", "street", "street_core", "unit", "city", "city_key", "state", "state_fips", "zip"] as const
type Field = (typeof FIELDS)[number]

/** Parses an address into fields (fields that cannot be read are null). */
export const ParseUsAddress = (address: string): Record<Field, string | null> => {
    const out = Object.fromEntries(FIELDS.map(f => [f, null])) as Record<Field, string | null>
    const s = compact(address).toUpperCase()
    if (s === "") { return out }
    const { rest, zip, state } = takeTail(s)
    out.zip = zip
    out.state = state?.usps ?? null
    out.state_fips = state?.fips ?? null
    const parts = rest.split(",").map(p => p.trim()).filter(p => p !== "")
    let line = parts[0] ?? ""
    let city = parts.length >= 2 ? parts[parts.length - 1] : null
    // The unit is after a separate comma (123 Main St, Apt 4, Springfield).
    if (parts.length >= 3) { line = `${line} ${parts.slice(1, -1).join(" ")}` }
    const u = UNIT_TAIL_RE.exec(line)
    if (u) {
        out.unit = u[1]
        line = line.slice(0, u.index).trim()
    }
    if (city === null && state) {
        // With neither a house number nor a street suffix, "MOUNT VERNON, WA" is only a city.
        const last = line.split(" ").pop() ?? ""
        if (line !== "" && !NUMBER_HEAD_RE.test(line) && suffixOf(last) === null) {
            [line, city] = ["", line]
        } else {
            [line, city] = splitCity(line)
        }
    }
    out.city = city
    out.city_key = city ? NormalizeStreetName(city) : null
    const n = NUMBER_HEAD_RE.exec(line)
    let street = n ? n[3] : line
    if (n) {
        out.number_prefix = n[2] !== undefined ? n[1] : null
        out.number = n[2] ?? n[1]
        out.number_plain = n[2] === undefined ? n[1] : null
        const [rest, unit] = takeBareUnit(street)
        street = rest
        out.unit ??= unit
    }
    // A street without a house number is looked up at the street step. A PO box is not a street name.
    if (street !== "" && !PO_BOX_RE.test(street)) {
        out.street = NormalizeStreetName(street)
        out.street_core = NormalizeStreetCore(street)
    }
    return out
}

/**
 * Address -> state name (trailing abbreviation or name). Read only when a comma precedes it, a ZIP follows it, or the value starts with a house number,
 * so addresses of other countries and prose are not picked up. Used as SridProvider.subdivisions.of.
 */
export const UsAddressState = (address: string): string | null => {
    const s = trimTail(compact(address).replace(COUNTRY_TAIL_RE, ""))
    const zip = ZIP_TAIL_RE.exec(s)
    const rest = zip ? trimTail(s.slice(0, zip.index)) : s
    const code = STATE_CODE_TAIL_RE.exec(rest)
    const ok = (m: RegExpExecArray | null) => !!m && (zip !== null || m[1].startsWith(",") || NUMBER_START_RE.test(rest))
    if (ok(code) && USPS.has(code![2])) { return USPS.get(code![2])!.name }
    const name = STATE_NAME_TAIL_I_RE.exec(rest)
    if (ok(name)) { return STATE_BY_NAME.get(name![2].toUpperCase())?.name ?? null }
    return null
}

/** Whether a column name looks like an address (matched as a word). */
const ADDRESS_NAME_RE = /(?:^|[^a-z])(?:address|addr|street_?address|full_?address|location_?address|mailing_?address|site_?address)(?:$|[^a-z])/i

const parser = (): AddressParser => ({
    partitions: () => [],
    hasPartition: () => true,
    addPartition: () => undefined,
    parse: ParseUsAddress,
})

const level = (id: string, rank: "admin1" | "locality" | "street" | "address", ja_JP: string, en_US: string) => ({ id, rank, label: { ja_JP, en_US } })

/** Address range steps (with and without a number prefix, for the street name and the directional-stripped street name). */
const rangeSteps = (street: "street" | "street_core", lv: string) => [
    {
        level: lv, reference: "us.addrfeat", point: "range" as const,
        match: [["zip", "zip"], [street, street], ["number_prefix", "hn_prefix"]] as [string, string][],
        range: { number: "number", from: "hn_from", to: "hn_to", parity: "parity", side: "side", offset: OFFSET_M },
        address: [{ field: "number_prefix" }, "-", { field: "number" }, " ", { column: "name" }, " ", { field: "zip" }],
    },
    {
        level: lv, reference: "us.addrfeat", point: "range" as const,
        match: [["zip", "zip"], [street, street]] as [string, string][],
        where: { absent: ["hn_prefix"] },
        range: { number: "number_plain", from: "hn_from", to: "hn_to", parity: "parity", side: "side", offset: OFFSET_M },
        address: [{ field: "number_plain" }, " ", { column: "name" }, " ", { field: "zip" }],
    },
]

/** Geocoder declarations of the pack (the TIGER address range geocoder). */
export const US_GEOCODERS: GeocoderDef[] = [{
    id: "us.tiger",
    label: { ja_JP: "TIGER の番地範囲（米国）", en_US: "TIGER address ranges (U.S.)" },
    standardLabel: { ja_JP: "米国の住所", en_US: "U.S. addresses" },
    hint: {
        ja_JP: "番地は TIGER/Line の ADDRFEAT（郡ごとに取り込む）の番地範囲から内挿した推定の位置です（建物の位置ではありません）。",
        en_US: "House numbers are placed by interpolating TIGER/Line ADDRFEAT address ranges (imported per county); the points are estimates, not building locations.",
    },
    // Address ranges are looked up by ZIP, so addresses without a ZIP stop at the city (place) or state.
    missingHints: [{
        field: "zip",
        hint: {
            ja_JP: "ZIP コードが無いため、番地・通りでは引けず、市（プレイス）か州までになります。",
            en_US: "no ZIP Code, so they stop at the city (place) or state instead of the house number or street.",
        },
    }],
    levels: [
        level("us.state", "admin1", "州", "State"),
        level("us.place", "locality", "市・町（プレイス）", "City (place)"),
        level("us.zip", "locality", "ZIP コードの区域", "ZIP Code area"),
        level("us.street", "street", "通り", "Street"),
        level("us.address_core", "address", "番地（方位を補った通り名）", "House number (street without directional)"),
        level("us.address", "address", "番地", "House number"),
    ],
    references: [
        { master: "us.area", levels: ["state"], required: true },
        { kind: "us.addrfeat", required: false, recommended: true },
        { kind: "us.zcta_point", required: false },
        { kind: "us.place_point", required: false },
    ],
    fields: [...FIELDS],
    createParser: parser,
    steps: [
        ...rangeSteps("street", "us.address"),
        ...rangeSteps("street_core", "us.address_core"),
        { level: "us.street", reference: "us.addrfeat", point: "centroid", match: [["zip", "zip"], ["street", "street"]], address: [{ column: "name" }, " ", { field: "zip" }] },
        { level: "us.zip", reference: "us.zcta_point", point: "surface", match: [["zip", "zip"]], address: [{ field: "zip" }] },
        { level: "us.place", reference: "us.place_point", point: "surface", match: [["state_fips", "state"], ["city_key", "name"]], address: [{ column: "label" }, ", ", { field: "state" }] },
        { level: "us.state", reference: "us.area", point: "first", match: [["state", "extra.usps"]], address: [{ field: "state" }] },
    ],
    // The column name looks like an address, and at least half of the values split into house number and street with a readable ZIP or state.
    looksLike: (name, values) => {
        const filled = values.filter((v): v is string => typeof v === "string" && v.trim() !== "")
        if (filled.length === 0) { return false }
        const ok = filled.filter(v => {
            const p = ParseUsAddress(v)
            return p.number !== null && p.street !== null && (p.zip !== null || p.state !== null)
        }).length
        return ok * 2 >= filled.length && (ADDRESS_NAME_RE.test(name) || ok === filled.length)
    },
    ai: "U.S. addresses like \"123 N Main St Apt 4, Springfield, IL 62701\". Interpolated from TIGER/Line ADDRFEAT house-number ranges (import us.tiger.addrfeat per county) and offset 15 m to the side of the street; falls back to the street line, ZIP Code area (ZCTA), place and state. Without a ZIP Code only the place and state levels are used.",
}]
