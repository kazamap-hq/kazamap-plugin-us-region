// Street name normalization. The ADDRFEAT import (us.street_name and us.street_core in normalize.ts, run in DuckDB) and the address parser (JS)
// apply the same rules to get the same string. Both sides of a match are normalized the same way, so abbreviating even words inside a
// name (the BEACH of BEACH 116 ST) does not cause a mismatch.
// - Drop `.` -> uppercase -> drop a hyphen between a letter and a digit (AVE A-10 -> AVE A10) -> collapse whitespace.
// - Per word: drop an ordinal suffix (74TH -> 74; NYC addresses are 74 AVE), turn the words FIRST to TWENTIETH into digits
//   (FIFTH AVE -> 5 AVE), then apply the suffix abbreviation (USPS Publication 28 Appendix C1) to every word.
// - Directional abbreviations (Appendix C2) apply only to the first and last words.
// - The directional-stripped form (street_core) drops a leading and a trailing directional only when two or more words remain
//   (S ATLANTIC AVE -> ATLANTIC AVE; AVE N is kept).
// Uppercasing is JS toUpperCase and DuckDB upper; they agree for ASCII and letters such as n-tilde. Only the German sharp s differs
// (JS gives SS, DuckDB gives the capital sharp s).

/** USPS Publication 28 Appendix C1 (suffixes): abbreviation -> spellings (the full name and common abbreviations). */
const SUFFIXES: Record<string, string[]> = {
    ALY: ["ALLEE", "ALLEY", "ALLY"], ANX: ["ANEX", "ANNEX", "ANNX"], ARC: ["ARCADE"], AVE: ["AV", "AVEN", "AVENU", "AVENUE", "AVN", "AVNUE"],
    BYU: ["BAYOO", "BAYOU"], BCH: ["BEACH"], BND: ["BEND"], BLF: ["BLUF", "BLUFF"], BLFS: ["BLUFFS"], BTM: ["BOT", "BOTTM", "BOTTOM"],
    BLVD: ["BOUL", "BOULEVARD", "BOULV"], BR: ["BRNCH", "BRANCH"], BRG: ["BRDGE", "BRIDGE"], BRK: ["BROOK"], BRKS: ["BROOKS"], BG: ["BURG"],
    BGS: ["BURGS"], BYP: ["BYPA", "BYPAS", "BYPASS", "BYPS"], CP: ["CAMP", "CMP"], CYN: ["CANYN", "CANYON", "CNYN"], CPE: ["CAPE"],
    CSWY: ["CAUSEWAY", "CAUSWA"], CTR: ["CEN", "CENT", "CENTER", "CENTR", "CENTRE", "CNTER", "CNTR"], CTRS: ["CENTERS"],
    CIR: ["CIRC", "CIRCL", "CIRCLE", "CRCL", "CRCLE"], CIRS: ["CIRCLES"], CLF: ["CLIFF"], CLFS: ["CLIFFS"], CLB: ["CLUB"], CMN: ["COMMON"],
    CMNS: ["COMMONS"], COR: ["CORNER"], CORS: ["CORNERS"], CRSE: ["COURSE"], CT: ["COURT"], CTS: ["COURTS"], CV: ["COVE"], CVS: ["COVES"],
    CRK: ["CREEK"], CRES: ["CRESCENT", "CRSENT", "CRSNT"], CRST: ["CREST"], XING: ["CROSSING", "CRSSNG"], XRD: ["CROSSROAD"],
    XRDS: ["CROSSROADS"], CURV: ["CURVE"], DL: ["DALE"], DM: ["DAM"], DV: ["DIV", "DIVIDE", "DVD"], DR: ["DRIV", "DRIVE", "DRV"],
    DRS: ["DRIVES"], EST: ["ESTATE"], ESTS: ["ESTATES"], EXPY: ["EXP", "EXPR", "EXPRESS", "EXPRESSWAY", "EXPW"], EXT: ["EXTENSION", "EXTN", "EXTNSN"],
    FLS: ["FALLS"], FRY: ["FERRY", "FRRY"], FLD: ["FIELD"], FLDS: ["FIELDS"], FLT: ["FLAT"], FLTS: ["FLATS"], FRD: ["FORD"], FRDS: ["FORDS"],
    FRST: ["FOREST", "FORESTS"], FRG: ["FORG", "FORGE"], FRGS: ["FORGES"], FRK: ["FORK"], FRKS: ["FORKS"], FT: ["FORT", "FRT"],
    FWY: ["FREEWAY", "FREEWY", "FRWAY", "FRWY"], GDN: ["GARDEN", "GARDN", "GRDEN", "GRDN"], GDNS: ["GARDENS", "GRDNS"],
    GTWY: ["GATEWAY", "GATEWY", "GATWAY", "GTWAY"], GLN: ["GLEN"], GLNS: ["GLENS"], GRN: ["GREEN"], GRNS: ["GREENS"], GRV: ["GROV", "GROVE"],
    GRVS: ["GROVES"], HBR: ["HARB", "HARBOR", "HARBR", "HRBOR"], HBRS: ["HARBORS"], HVN: ["HAVEN"], HTS: ["HEIGHTS", "HT"],
    HWY: ["HIGHWAY", "HIGHWY", "HIWAY", "HIWY", "HWAY"], HL: ["HILL"], HLS: ["HILLS"], HOLW: ["HLLW", "HOLLOW", "HOLLOWS", "HOLWS"],
    IS: ["ISLAND", "ISLND"], ISS: ["ISLANDS", "ISLNDS"], ISLE: ["ISLES"], JCT: ["JCTION", "JCTN", "JUNCTION", "JUNCTN", "JUNCTON"],
    JCTS: ["JCTNS", "JUNCTIONS"], KY: ["KEY"], KYS: ["KEYS"], KNL: ["KNOL", "KNOLL"], KNLS: ["KNOLLS"], LK: ["LAKE"], LKS: ["LAKES"],
    LNDG: ["LANDING", "LNDNG"], LN: ["LANE"], LGT: ["LIGHT"], LGTS: ["LIGHTS"], LF: ["LOAF"], LCK: ["LOCK"], LCKS: ["LOCKS"],
    LDG: ["LDGE", "LODG", "LODGE"], LOOP: ["LOOPS"], MNR: ["MANOR"], MNRS: ["MANORS"], MDW: ["MEADOW"], MDWS: ["MEADOWS", "MEDOWS"],
    ML: ["MILL"], MLS: ["MILLS"], MSN: ["MISSN", "MSSN"], MTWY: ["MOTORWAY"], MT: ["MNT", "MOUNT"],
    MTN: ["MNTAIN", "MNTN", "MOUNTAIN", "MOUNTIN", "MTIN"], MTNS: ["MNTNS", "MOUNTAINS"], NCK: ["NECK"], ORCH: ["ORCHARD", "ORCHRD"],
    OVAL: ["OVL"], OPAS: ["OVERPASS"], PARK: ["PRK", "PARKS"], PKWY: ["PARKWAY", "PARKWY", "PKWAY", "PKY", "PARKWAYS", "PKWYS"],
    PSGE: ["PASSAGE"], PATH: ["PATHS"], PIKE: ["PIKES"], PNE: ["PINE"], PNES: ["PINES"], PL: ["PLACE"], PLN: ["PLAIN"], PLNS: ["PLAINS"],
    PLZ: ["PLAZA", "PLZA"], PT: ["POINT"], PTS: ["POINTS"], PRT: ["PORT"], PRTS: ["PORTS"], PR: ["PRAIRIE", "PRR"],
    RADL: ["RAD", "RADIAL", "RADIEL"], RNCH: ["RANCH", "RANCHES", "RNCHS"], RPD: ["RAPID"], RPDS: ["RAPIDS"], RST: ["REST"],
    RDG: ["RDGE", "RIDGE"], RDGS: ["RIDGES"], RIV: ["RIVER", "RVR", "RIVR"], RD: ["ROAD"], RDS: ["ROADS"], RTE: ["ROUTE"], SHL: ["SHOAL"],
    SHLS: ["SHOALS"], SHR: ["SHOAR", "SHORE"], SHRS: ["SHOARS", "SHORES"], SKWY: ["SKYWAY"], SPG: ["SPNG", "SPRING", "SPRNG"],
    SPGS: ["SPNGS", "SPRINGS", "SPRNGS"], SPUR: ["SPURS"], SQ: ["SQR", "SQRE", "SQU", "SQUARE"], SQS: ["SQRS", "SQUARES"],
    STA: ["STATION", "STATN", "STN"], STRA: ["STRAV", "STRAVEN", "STRAVENUE", "STRAVN", "STRVN", "STRVNUE"], STRM: ["STREAM", "STREME"],
    ST: ["STREET", "STRT", "STR"], STS: ["STREETS"], SMT: ["SUMIT", "SUMITT", "SUMMIT"], TER: ["TERR", "TERRACE"], TRWY: ["THROUGHWAY"],
    TRCE: ["TRACE", "TRACES"], TRAK: ["TRACK", "TRACKS", "TRK", "TRKS"], TRFY: ["TRAFFICWAY"], TRL: ["TRAIL", "TRAILS", "TRLS"],
    TRLR: ["TRAILER", "TRLRS"], TUNL: ["TUNEL", "TUNLS", "TUNNEL", "TUNNELS", "TUNNL"], TPKE: ["TRNPK", "TURNPIKE", "TURNPK"],
    UPAS: ["UNDERPASS"], UN: ["UNION"], UNS: ["UNIONS"], VLY: ["VALLEY", "VALLY", "VLLY"], VLYS: ["VALLEYS"], VIA: ["VDCT", "VIADCT", "VIADUCT"],
    VW: ["VIEW"], VWS: ["VIEWS"], VLG: ["VILL", "VILLAG", "VILLAGE", "VILLG", "VILLIAGE"], VLGS: ["VILLAGES"], VL: ["VILLE"],
    VIS: ["VIST", "VISTA", "VST", "VSTA"], WALK: ["WALKS"], WL: ["WELL"], WLS: ["WELLS"], WAY: ["WY"],
}

/** USPS Publication 28 Appendix C2 (directionals). */
const DIRECTIONALS: Record<string, string[]> = {
    N: ["NORTH"], S: ["SOUTH"], E: ["EAST"], W: ["WEST"], NE: ["NORTHEAST"], NW: ["NORTHWEST"], SE: ["SOUTHEAST"], SW: ["SOUTHWEST"],
}

const invert = (table: Record<string, string[]>): Map<string, string> =>
    new Map(Object.entries(table).flatMap(([abbr, forms]) => forms.map(f => [f, abbr] as const)))

/** Spelling -> abbreviation (the abbreviation itself is not included; a word not found stays as is). */
export const SUFFIX_ABBR = invert(SUFFIXES)
export const DIRECTIONAL_ABBR = invert(DIRECTIONALS)
/** Directional abbreviations (the ones street_core drops). */
export const DIRECTIONAL_CODES = Object.keys(DIRECTIONALS)
/** Suffix abbreviations (street_core uses them to tell whether a leading one-letter word is a street name or a directional). */
export const SUFFIX_CODES = Object.keys(SUFFIXES)

// Regexes that mean the same in JS and DuckDB (RE2); \s differs in range between RE2 and JS, so the classes are spelled out.
export const HYPHEN_RE_SRC = "([A-Z])-([0-9])"
export const SPACES_RE_SRC = "[\\t\\n\\f\\r ]+"
export const EDGE_SPACE_RE_SRC = "^ | $"
export const ORDINAL_RE_SRC = "^([0-9]+)(ST|ND|RD|TH)$"
const HYPHEN_RE = new RegExp(HYPHEN_RE_SRC, "g")
const SPACES_RE = new RegExp(SPACES_RE_SRC, "g")
const EDGE_SPACE_RE = new RegExp(EDGE_SPACE_RE_SRC, "g")
const ORDINAL_RE = new RegExp(ORDINAL_RE_SRC)
/** Ordinal words -> digits (TIGER mostly has 5th Ave but also First St; both sides are made the same). */
export const ORDINAL_WORDS = new Map([
    "FIRST", "SECOND", "THIRD", "FOURTH", "FIFTH", "SIXTH", "SEVENTH", "EIGHTH", "NINTH", "TENTH",
    "ELEVENTH", "TWELFTH", "THIRTEENTH", "FOURTEENTH", "FIFTEENTH", "SIXTEENTH", "SEVENTEENTH", "EIGHTEENTH", "NINETEENTH", "TWENTIETH",
].map((w, i) => [w, String(i + 1)]))

/** Street name -> normalized word list (an empty array if empty). */
export const StreetWords = (s: string): string[] => {
    const t = s.replaceAll(".", "").toUpperCase().replace(HYPHEN_RE, "$1$2").replace(SPACES_RE, " ").replace(EDGE_SPACE_RE, "")
    if (t === "") { return [] }
    const words = t.split(" ").map(w => ORDINAL_WORDS.get(w) ?? w.replace(ORDINAL_RE, "$1")).map(w => SUFFIX_ABBR.get(w) ?? w)
    const dir = (w: string) => DIRECTIONAL_ABBR.get(w) ?? w
    return words.length < 2 ? words.map(dir) : [dir(words[0]), ...words.slice(1, -1), dir(words[words.length - 1])]
}

/**
 * Word list without directionals (a leading and a trailing one, only when two or more words remain).
 * In "directional suffix 2-letter-directional" the first word is part of the street name (E ST SE in a DC quadrant);
 * W AVE S in Lancaster (West Avenue S) is a directional.
 */
export const StreetCoreWords = (words: string[]): string[] => {
    const named = words.length === 3 && SUFFIX_CODES.includes(words[1]) && words[2].length === 2 && DIRECTIONAL_CODES.includes(words[2])
    const head = words.length >= 3 && DIRECTIONAL_CODES.includes(words[0]) && !named ? words.slice(1) : words
    return head.length >= 3 && DIRECTIONAL_CODES.includes(head[head.length - 1]) ? head.slice(0, -1) : head
}

/** Normalized street name (null if empty). */
export const NormalizeStreetName = (s: string): string | null => StreetWords(s).join(" ") || null
/** Normalized street name without directionals (null if empty). */
export const NormalizeStreetCore = (s: string): string | null => StreetCoreWords(StreetWords(s)).join(" ") || null
