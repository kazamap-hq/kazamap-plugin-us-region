// States and equivalents (the 56 rows of TIGER/Line STATE: 50 states, the District of Columbia and 5 island areas): FIPS (2 digits), USPS abbreviation, name.
// The constants are generated from the region master (data/masters/us_area.jsonl); tools/masters/build.mts writes states.gen.ts.
import { US_STATES } from "./states.gen"

export { US_AREA_AS_OF, US_STATES } from "./states.gen"
/** FIPS codes of all states and equivalents. */
export const STATE_FIPS = US_STATES.map(s => s[0])
/** Names of all states and equivalents. */
export const STATE_NAMES = US_STATES.map(s => s[2])
