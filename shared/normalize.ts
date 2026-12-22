// Value normalizers for the U.S. (NormalizerDef).
// They run as DuckDB SQL macros (the same SQL on the server and in the web UI preview). The JS versions are used for the web UI's
// guessing, sample display and the contract tests.
// MM/DD/YYYY dates (en_us.date_mdy) live in the language pack en_us.
// - us.acs_value: turns ACS (American Community Survey) annotation values (-666666666 etc.) of table-based files into null.
//   Never chosen by guessing (indistinguishable from an ordinary numeric column); written on the columns of the ACS scenarios.
// - us.street_name, us.street_core: street name normalization (street.ts). The ADDRFEAT scenario columns and the address parser use the
//   same rules. Never chosen by guessing.
import type { NormalizerDef } from "kazamap-plugin-api"
import {
    DIRECTIONAL_ABBR, DIRECTIONAL_CODES, EDGE_SPACE_RE_SRC, HYPHEN_RE_SRC, NormalizeStreetCore, NormalizeStreetName, ORDINAL_RE_SRC, SPACES_RE_SRC,
    ORDINAL_WORDS, SUFFIX_ABBR, SUFFIX_CODES,
} from "./street"

/** DuckDB string literal (as in standard SQL, a backslash is not special). */
const lit = (s: string) => `'${s.replaceAll("'", "''")}'`

// ------------------------------------------------------------------ ACS annotation values

/**
 * Annotation values that ACS table-based files (Table-Based Summary File) put in place of estimates and margins of error. They land in numeric
 * columns, so averages and the like go wrong if they are kept.
 * -666666666: sample too small to estimate. -999999999: margin of error cannot be given. -888888888: not applicable.
 * -222222222: margin of error cannot be given (controlled value). -333333333: the median is in an open-ended top or bottom interval (margin column).
 * -555555555: the estimate is a controlled value with no margin of error.
 * -666666666, -222222222, -333333333 and -555555555 were checked against the 2024 5-year tables b01003 and b19013; the others follow the ACS documentation.
 */
export const ACS_ANNOTATION_VALUES = ["-666666666", "-999999999", "-888888888", "-222222222", "-333333333", "-555555555"]

/** Null for an annotation value; otherwise the trimmed input (null if empty). */
export const NormalizeAcsValue = (s: string): string | null => {
    const t = s.trim()
    return t === "" || ACS_ANNOTATION_VALUES.includes(t) ? null : t
}

/** Normalizer that turns ACS annotation values into null. Not chosen by guessing. */
export const ACS_VALUE: NormalizerDef = {
    id: "us.acs_value",
    label: { ja_JP: "ACS の注記の値を空に", en_US: "ACS annotation values to null" },
    hint: {
        ja_JP: "米国の ACS の表で、推定できない・誤差が無いことを示す -666666666・-555555555 などを空にします（型は数値に）",
        en_US: "Turns ACS annotation values such as -666666666 and -555555555 (no estimate / no margin of error) into null (numeric types)",
    },
    types: ["integer", "bigint", "double precision", "numeric"],
    guessType: "bigint",
    // Never chosen by guessing: no column is made only of annotation values, and it cannot be told from an ordinary numeric column.
    looksLike: () => false,
    apply: NormalizeAcsValue,
    macros: [
        `CREATE OR REPLACE TEMP MACRO kz_us_acs_value(s) AS CASE WHEN trim(s) IN (${ACS_ANNOTATION_VALUES.map(lit).join(", ")}) THEN NULL ELSE nullif(trim(s), '') END`,
    ],
    sql: "kz_us_acs_value({value})",
    ai: "\"us.acs_value\" for American Community Survey estimate/margin columns: annotation values like -666666666 and -555555555 become null (numeric types only)",
}

// ------------------------------------------------------------------ Street names

const mapLit = (m: Map<string, string>) => `MAP {${[...m].map(([k, v]) => `${lit(k)}: ${lit(v)}`).join(", ")}}`

/** Word list macros (same steps as StreetWords in street.ts; directionals are handled in kz_us_street_name_list). */
const STREET_NAME_MACROS = [
    `CREATE OR REPLACE TEMP MACRO kz_us_street_name_suffix(w) AS coalesce(map_extract(${mapLit(SUFFIX_ABBR)}, w)[1], w)`,
    `CREATE OR REPLACE TEMP MACRO kz_us_street_name_dir(w) AS coalesce(map_extract(${mapLit(DIRECTIONAL_ABBR)}, w)[1], w)`,
    `CREATE OR REPLACE TEMP MACRO kz_us_street_name_words(s) AS list_transform(
        string_split(regexp_replace(regexp_replace(regexp_replace(upper(replace(s, '.', '')), ${lit(HYPHEN_RE_SRC)}, '\\1\\2', 'g'), ${lit(SPACES_RE_SRC)}, ' ', 'g'), ${lit(EDGE_SPACE_RE_SRC)}, '', 'g'), ' '),
        w -> kz_us_street_name_suffix(coalesce(map_extract(${mapLit(ORDINAL_WORDS)}, w)[1], regexp_replace(w, ${lit(ORDINAL_RE_SRC)}, '\\1'))))`,
    // Directionals apply only to the first and last words (w[2:-2] is the 2nd word up to the one before the last).
    `CREATE OR REPLACE TEMP MACRO kz_us_street_name_list(w) AS CASE WHEN len(w) < 2 THEN list_transform(w, x -> kz_us_street_name_dir(x))
        ELSE list_concat(list_concat([kz_us_street_name_dir(w[1])], w[2:-2]), [kz_us_street_name_dir(w[-1])]) END`,
    "CREATE OR REPLACE TEMP MACRO kz_us_street_name(s) AS nullif(array_to_string(kz_us_street_name_list(kz_us_street_name_words(s)), ' '), '')",
]

/** Normalizer that uppercases a street name and applies USPS abbreviations. Not chosen by guessing. */
export const STREET_NAME: NormalizerDef = {
    id: "us.street_name",
    label: { ja_JP: "米国の通り名をそろえる", en_US: "Standardize U.S. street names" },
    hint: {
        ja_JP: "大文字にし、USPS の略語にそろえます（North Topanga Canyon Boulevard → N TOPANGA CYN BLVD・74th Ave → 74 AVE）。ジオコーディングの照合用です",
        en_US: "Uppercases and applies USPS abbreviations (North Topanga Canyon Boulevard → N TOPANGA CYN BLVD, 74th Ave → 74 AVE). For geocoding matches",
    },
    types: ["text"],
    guessType: "text",
    looksLike: () => false,
    apply: NormalizeStreetName,
    macros: STREET_NAME_MACROS,
    sql: "kz_us_street_name({value})",
    ai: "\"us.street_name\" standardizes U.S. street names to USPS abbreviations in uppercase (for geocoding matches; text only)",
}

/** Uses the word list of us.street_name (macros run in registration order, so this goes after us.street_name). */
const DIRS_LIT = `[${DIRECTIONAL_CODES.map(lit).join(", ")}]`
const SUFFIXES_LIT = `[${SUFFIX_CODES.map(lit).join(", ")}]`

/** Normalizer like us.street_name that also drops leading and trailing directionals. Not chosen by guessing. */
export const STREET_CORE: NormalizerDef = {
    id: "us.street_core",
    label: { ja_JP: "米国の通り名をそろえる（方位を外す）", en_US: "Standardize U.S. street names (without directionals)" },
    hint: {
        ja_JP: "米国の通り名をそろえ、先頭と末尾の方位を外します（South Atlantic Avenue → ATLANTIC AVE）。ジオコーディングの照合用です",
        en_US: "Standardizes U.S. street names and drops leading/trailing directionals (South Atlantic Avenue → ATLANTIC AVE). For geocoding matches",
    },
    types: ["text"],
    guessType: "text",
    looksLike: () => false,
    apply: NormalizeStreetCore,
    macros: [
        `CREATE OR REPLACE TEMP MACRO kz_us_street_core_tail(w) AS CASE WHEN len(w) >= 3 AND list_contains(${DIRS_LIT}, w[-1]) THEN w[1:-2] ELSE w END`,
        // In "directional suffix 2-letter-directional", the first word is part of the street name (E ST SE in DC); W AVE S is a directional.
        `CREATE OR REPLACE TEMP MACRO kz_us_street_core_list(w) AS kz_us_street_core_tail(CASE WHEN len(w) >= 3 AND list_contains(${DIRS_LIT}, w[1])
            AND NOT (len(w) = 3 AND list_contains(${SUFFIXES_LIT}, w[2]) AND length(w[3]) = 2 AND list_contains(${DIRS_LIT}, w[3])) THEN w[2:] ELSE w END)`,
        "CREATE OR REPLACE TEMP MACRO kz_us_street_core(s) AS nullif(array_to_string(kz_us_street_core_list(kz_us_street_name_list(kz_us_street_name_words(s))), ' '), '')",
    ],
    sql: "kz_us_street_core({value})",
    ai: "\"us.street_core\" is \"us.street_name\" without leading/trailing directionals (text only)",
}

/** All normalizers of the us pack. */
export const US_NORMALIZERS: NormalizerDef[] = [ACS_VALUE, STREET_NAME, STREET_CORE]
