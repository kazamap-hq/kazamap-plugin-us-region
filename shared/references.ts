// Reference data kinds for the U.S. (the keys of import.reference in app.yaml). They are imported by the public data scenarios (provides in scenarios.ts).
// A boundary maps a code (GEOID, ZCTA) to a polygon. Column names are those of the imported table (TIGER/Line columns in lowercase,
// with the trailing 20 of 2020-based layers dropped). A table that app.yaml points to instead must have the same column names.
// The geocoder (geocode) uses the address ranges (us.addrfeat) and coarse steps on the same tables as the boundaries (*_point, sameTableAs).
import type { ReferenceKindDef } from "kazamap-plugin-api"

const boundary = (id: string, label: { ja_JP: string, en_US: string }, extra: Record<string, string> = {}): ReferenceKindDef =>
    ({ id, label, use: "boundary", columns: { code: "geoid", geometry: "geom", ...extra } })

/** A kind that uses a boundary table as a coarse geocoder step (it looks up the centroid). */
const point = (id: string, base: string, label: { ja_JP: string, en_US: string }, columns: Record<string, string>): ReferenceKindDef =>
    ({ id, label, use: "geocode", sameTableAs: base, columns: { ...columns, geometry: "geom" } })

/** All reference data kinds of the us pack. */
export const US_REFERENCES: ReferenceKindDef[] = [
    boundary("us.state", { ja_JP: "州", en_US: "States" }),
    boundary("us.county", { ja_JP: "郡", en_US: "Counties" }, { name: "namelsad" }),
    boundary("us.tract", { ja_JP: "センサス・トラクト", en_US: "Census tracts" }),
    boundary("us.bg", { ja_JP: "ブロック・グループ", en_US: "Block groups" }),
    boundary("us.place", { ja_JP: "プレイス（市・町）", en_US: "Places" }),
    boundary("us.cousub", { ja_JP: "郡の下位区分（タウンなど）", en_US: "County subdivisions" }),
    boundary("us.zcta", { ja_JP: "ZIP コードの区域（ZCTA）", en_US: "ZIP Code Tabulation Areas" }),
    // Simplified boundaries for display (Cartographic Boundary, 1:500,000, clipped to the shoreline and the Great Lakes), for thematic maps
    // and the high zoom of the us_blank basemap. For areas, spatial relationships and geocoding, use the TIGER/Line kinds above.
    boundary("us.cb.state", { ja_JP: "州（表示用・簡略化した境界）", en_US: "States (display, cartographic boundary)" }),
    boundary("us.cb.county", { ja_JP: "郡（表示用・簡略化した境界）", en_US: "Counties (display, cartographic boundary)" }, { name: "namelsad" }),
    boundary("us.cb.cousub", { ja_JP: "郡の下位区分（表示用・簡略化した境界）", en_US: "County subdivisions (display, cartographic boundary)" }),
    {
        // Address ranges (ADDRFEAT unfolded into one row per side; scenario us.tiger.addrfeat). Used by the interpolation steps (point: range).
        id: "us.addrfeat",
        label: { ja_JP: "番地範囲（ADDRFEAT）", en_US: "Address ranges (ADDRFEAT)" },
        use: "geocode",
        columns: {
            name: "name", street: "street", street_core: "street_core", zip: "zip", hn_prefix: "hn_prefix", hn_from: "hn_from", hn_to: "hn_to",
            parity: "parity", side: "side", geometry: "geom",
        },
    },
    point("us.zcta_point", "us.zcta", { ja_JP: "ZIP コードの区域（ジオコーディング）", en_US: "ZCTAs (geocoding)" }, { zip: "geoid" }),
    point("us.place_point", "us.place", { ja_JP: "プレイス（ジオコーディング）", en_US: "Places (geocoding)" }, { state: "statefp", name: "name_key", label: "name" }),
    point("us.state_point", "us.state", { ja_JP: "州（ジオコーディング）", en_US: "States (geocoding)" }, { usps: "stusps" }),
]
