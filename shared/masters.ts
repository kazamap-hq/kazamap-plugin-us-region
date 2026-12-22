// Region master definition. The data file data/masters/us_area.jsonl is built by tools/masters/build.mts (from TIGER/Line and the Census list of county changes).
// The core (api) copies it into region_masters in the system schema, and scope lists and the like read it. This file is only the definition; it does not import the data.
import type { MasterDef } from "kazamap-plugin-api"
import { US_AREA_AS_OF } from "./states.gen"

/**
 * Master of states and equivalents (56), counties and equivalents (3,235) and county subdivisions (36,314; undefined areas with COUSUBFP 00000 get no row).
 * code is the 2-digit FIPS for states, the 5-digit GEOID for counties and the 10-digit GEOID for subdivisions.
 * Names are English only (counties and subdivisions use NAMELSAD, the full name including the type; the short NAME is extra.name).
 * extra: usps, statens, region and division for states; name, lsad, classfp, funcstat and countyns / cousubns for counties and subdivisions.
 * Only counties have versions (Census change list from 2010 on, e.g. Connecticut's 8 counties -> 9 planning regions). Subdivisions have only the current edition.
 * Shapes are TIGER/Line clipped to the land made by merging the Cartographic Boundary (2025 edition, 1:500,000) states (no water of the Great Lakes or bays).
 * bbox is a single box that does not cross the antimeridian. Alaska and Aleutians West Census Area (and their subdivisions), which cross it,
 * are widened to longitude -180 to 180.
 * No timeZone is given ("today" for "the version valid today" is the UTC date) because the U.S. spans several time zones and no single one fits.
 * For a few hours around the change date, the version switch can differ from the local date.
 */
export const US_AREA_MASTER: MasterDef = {
    id: "us.area",
    label: { ja_JP: "州・郡・郡の下位区分", en_US: "States, counties and county subdivisions" },
    levels: [
        { id: "state", label: { ja_JP: "州", en_US: "State" } },
        { id: "county", label: { ja_JP: "郡", en_US: "County" } },
        { id: "cousub", label: { ja_JP: "郡の下位区分", en_US: "County subdivision" } },
    ],
    file: "data/masters/us_area.jsonl",
    source: {
        name: { ja_JP: "U.S. Census Bureau TIGER/Line Shapefiles", en_US: "U.S. Census Bureau TIGER/Line Shapefiles" },
        license: "Public domain in the United States (17 U.S.C. §105)",
        attribution: "Source: U.S. Census Bureau, TIGER/Line Shapefiles (2026; 2013, 2019 and 2021 for former counties) clipped to the 2025 Cartographic Boundary Files, and Substantial Changes to Counties and County Equivalent Entities",
        asOf: US_AREA_AS_OF,
    },
    // Name in scope lists ("Los Angeles County, California").
    nameJoin: { en_US: { separator: ", ", order: "bottom_up" } },
}
