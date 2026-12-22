// The regional part of the clues for scoring U.S. SRIDs (the subdivisions of SridProvider).
// The SRID table, candidates, datums, and .prj and file name hints are in the CRS pack us_crs (us_crs/shared/srid.ts).
// The zone numbers (values of STATE_ZONES) are the State Plane zone FIPS numbers of us_crs (0403 -> 403).
import type { SridProvider } from "kazamap-plugin-api"
import { UsAddressState } from "./geocoder"
import { STATE_NAMES } from "./states"

/** State (subdivision) -> its State Plane zones (SPCS83; a summary of spcs.ts in us_crs; Puerto Rico and the Virgin Islands share one zone). */
const STATE_ZONES: readonly (readonly [string, readonly number[]])[] = [
    ["Alabama", [101, 102]],
    ["Arizona", [201, 202, 203]],
    ["Arkansas", [301, 302]],
    ["California", [401, 402, 403, 404, 405, 406]],
    ["Colorado", [501, 502, 503]],
    ["Connecticut", [600]],
    ["Delaware", [700]],
    ["Florida", [901, 902, 903]],
    ["Georgia", [1001, 1002]],
    ["Idaho", [1101, 1102, 1103]],
    ["Illinois", [1201, 1202]],
    ["Indiana", [1301, 1302]],
    ["Iowa", [1401, 1402]],
    ["Kansas", [1501, 1502]],
    ["Kentucky", [1600, 1601, 1602]],
    ["Louisiana", [1701, 1702, 1703]],
    ["Maine", [1801, 1802]],
    ["Maryland", [1900]],
    ["Massachusetts", [2001, 2002]],
    ["Michigan", [2111, 2112, 2113]],
    ["Minnesota", [2201, 2202, 2203]],
    ["Mississippi", [2301, 2302]],
    ["Missouri", [2401, 2402, 2403]],
    ["Montana", [2500]],
    ["Nebraska", [2600]],
    ["Nevada", [2701, 2702, 2703]],
    ["New Hampshire", [2800]],
    ["New Jersey", [2900]],
    ["New Mexico", [3001, 3002, 3003]],
    ["New York", [3101, 3102, 3103, 3104]],
    ["North Carolina", [3200]],
    ["North Dakota", [3301, 3302]],
    ["Ohio", [3401, 3402]],
    ["Oklahoma", [3501, 3502]],
    ["Oregon", [3601, 3602]],
    ["Pennsylvania", [3701, 3702]],
    ["Rhode Island", [3800]],
    ["South Carolina", [3900]],
    ["South Dakota", [4001, 4002]],
    ["Tennessee", [4100]],
    ["Texas", [4201, 4202, 4203, 4204, 4205]],
    ["Utah", [4301, 4302, 4303]],
    ["Vermont", [4400]],
    ["Virginia", [4501, 4502]],
    ["Washington", [4601, 4602]],
    ["West Virginia", [4701, 4702]],
    ["Wisconsin", [4801, 4802, 4803]],
    ["Wyoming", [4901, 4902, 4903, 4904]],
    ["Alaska", [5001, 5002, 5003, 5004, 5005, 5006, 5007, 5008, 5009, 5010]],
    ["Hawaii", [5101, 5102, 5103, 5104, 5105]],
    ["Puerto Rico", [5200]], ["United States Virgin Islands", [5200]],
]

/** Zone -> its states (subdivisions). */
const ZONE_STATES: Record<number, string[]> = Object.fromEntries(STATE_ZONES.flatMap(([, zones]) => zones)
    .map(z => [z, STATE_ZONES.filter(([, zones]) => zones.includes(z)).map(([state]) => state)]))

/** SRID clues for the U.S.: states, their State Plane zones, and reading the state from the end of an address. */
export const US_SRID: SridProvider = {
    // U.S. addresses end with the state (..., Springfield, IL 62701), so the trailing abbreviation or name is read.
    subdivisions: { label: { ja_JP: "州", en_US: "state" }, names: [...STATE_NAMES], zones: ZONE_STATES, of: UsAddressState },
}
