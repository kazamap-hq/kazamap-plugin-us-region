// Evaluation of us.tiger: looks up OpenAddresses address points and prints the count per stage and the error (m), then compares them together with
// the results for public facility addresses against geocode_eval.golden.json. The reference data and address points are not in the repository, so CI does not run this (run by hand).
//
//   cd api && npx tsx ../plugins/us_all/us/test/geocode_eval.mts [--update]
//
// Needs:
// - Reference data imported by scenarios into schema us_gr of kazamap's golden DB (GOLDEN_SUPERUSER_URL in api/.env):
//   us_addrfeat (us.tiger.addrfeat for Los Angeles County 06037, DC 11001, Queens 36081) and us_places (us.tiger.place for CA, NY, DC)
// - OpenAddresses address points ${US_OA_DIR:-~/Downloads/kazamap-dl/us/openaddresses}/{dc,nyc,la}_source.geojson.gz
//   (us/dc/statewide, us/ny/city_of_new_york, us/ca/los_angeles; licenses differ per source, so they are used for testing only)
// The sample is chosen by the first 2 hex digits of the address point's hash (DC 16/256, NYC 8/256, LA 1/256; only ZIPs present in ADDRFEAT). The same data gives the same result.
// Takes the golden DB lock, copies the region master (us.area), and restores it to the current gen registration when done.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import { SUPERUSER_URL, setupConfig } from "../../../../api/test/golden/common"

// pg is the api's (this repository has no node_modules; run from the api directory)
const pg = createRequire(path.join(process.cwd(), "package.json"))("pg") as typeof import("pg")

const SELF = fileURLToPath(import.meta.url)
const GOLDEN_PATH = path.join(path.dirname(SELF), "geocode_eval.golden.json")
const UPDATE = process.argv.includes("--update")

if (process.argv.includes("--restore")) {
    // Restore the region master to the current gen registration (active regions) in another process (config does not change once read)
    setupConfig({})
    const { SyncRegionMasters } = await import("../../../../api/src/manager/region_masters")
    await SyncRegionMasters()
    process.exit(0)
}

const OA_DIR = process.env.US_OA_DIR ?? path.join(os.homedir(), "Downloads/kazamap-dl/us/openaddresses")
const AREAS = [{ id: "dc", state: "DC", keep: 16 }, { id: "nyc", state: "NY", keep: 8 }, { id: "la", state: "CA", keep: 1 }]
/** Public facility addresses (to check stages and points; points are rounded to 1e-5 degrees). */
const FACILITIES = [
    "1600 Pennsylvania Ave NW, Washington, DC 20500",
    "1350 Pennsylvania Avenue Northwest, Washington, DC 20004",
    "120-55 Queens Blvd, Kew Gardens, NY 11415",
    "200 N Spring St, Los Angeles, CA 90012",
    "500 West Temple Street, Los Angeles, CA 90012",
    "350 Fifth Avenue, New York, NY 10118",
    "Pasadena, CA",
    "Texas",
]
const LEVELS = ["us.address", "us.address_core", "us.street", "us.zip", "us.place", "us.state"]

const t = (table: string) => ({ schema: "us_gr", table })
setupConfig({ regions: ["jp", "us"], import: { reference: { "us.addrfeat": t("us_addrfeat"), "us.place": t("us_places") } } })
const registry = await import("../../../../shared/plugin/registry")
const { PLUGIN_MODULES } = await import("../../../../shared/plugins.gen")
const usPack = (await import("../shared/index")).default
const packDir = path.resolve(path.dirname(SELF), "..")
const manifest = JSON.parse(fs.readFileSync(path.join(packDir, "kazamap-plugin.json"), "utf8"))
registry.UsePluginModules([...PLUGIN_MODULES.filter(m => m.manifest.id !== "us"), { manifest, pack: usPack, dir: packDir }] as never)
const { SyncRegionMasters } = await import("../../../../api/src/manager/region_masters")
const { GeocodeSamples, PrepareGeocodeMasters } = await import("../../../../api/src/manager/ingest/geocode")

const R = 6371008.8, RAD = Math.PI / 180
const distance = (a: number[], b: number[]) => {
    const h = Math.sin((b[1] - a[1]) * RAD / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin((b[0] - a[0]) * RAD / 2) ** 2
    return 2 * R * Math.asin(Math.sqrt(h))
}
const percentile = (xs: number[], p: number) => {
    const s = [...xs].sort((x, y) => x - y)
    return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))])
}

const admin = new pg.Client({ connectionString: SUPERUSER_URL })
await admin.connect()
const result: Record<string, unknown> = {}
try {
    await SyncRegionMasters()
    const postgis = (await admin.query("SELECT n.nspname FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'postgis'")).rows[0].nspname
    const zips = new Set((await admin.query("SELECT DISTINCT zip FROM us_gr.us_addrfeat")).rows.map(r => r.zip as string))
    const geocoder = registry.GeocoderOf("us.tiger")!
    const masters = await PrepareGeocodeMasters(geocoder, admin as never)
    const geocode = (values: string[]) => GeocodeSamples(admin as never, postgis, geocoder, values, masters)

    const areas: Record<string, unknown> = {}
    for (const a of AREAS) {
        const rows: { input: string, point: number[] }[] = []
        const lines = readline.createInterface({ input: fs.createReadStream(path.join(OA_DIR, `${a.id}_source.geojson.gz`)).pipe(zlib.createGunzip()) })
        for await (const line of lines) {
            if (line.trim() === "") { continue }
            const f = JSON.parse(line), p = f.properties
            if (parseInt(p.hash.slice(0, 2), 16) >= a.keep || !p.number || !p.street || !zips.has(p.postcode)) { continue }
            const unit = p.unit ? ` ${p.unit}` : "", city = p.city ? `, ${p.city}` : ""
            rows.push({ input: `${p.number} ${p.street}${unit}${city}, ${a.state} ${p.postcode}`, point: f.geometry.coordinates })
        }
        const found: { level: string | null, d: number | null }[] = []
        for (let i = 0; i < rows.length; i += 2000) {
            const chunk = rows.slice(i, i + 2000)
            const res = await geocode(chunk.map(r => r.input))
            chunk.forEach((r, j) => found.push({ level: res[j].level, d: res[j].point ? distance(r.point, res[j].point!) : null }))
        }
        const levels: Record<string, unknown> = {}
        for (const level of [...LEVELS, null]) {
            const xs = found.filter(f => f.level === level)
            if (xs.length === 0) { continue }
            const ds = xs.map(x => x.d).filter((d): d is number => d !== null)
            levels[level ?? "none"] = {
                count: xs.length,
                percent: Math.round(xs.length * 1000 / rows.length) / 10,
                ...ds.length > 0 && ["us.address", "us.address_core", "us.street"].includes(level!) ? { p50_m: percentile(ds, 0.5), p90_m: percentile(ds, 0.9) } : {},
            }
        }
        areas[a.id] = { samples: rows.length, levels }
        console.log("[US_EVAL]", a.id, rows.length, JSON.stringify(levels))
    }
    result.areas = areas
    const facilities = await geocode(FACILITIES)
    result.facilities = FACILITIES.map((input, i) => ({
        input, level: facilities[i].level, address: facilities[i].address,
        point: facilities[i].point?.map(v => Math.round(v * 1e5) / 1e5) ?? null,
    }))
} finally {
    await admin.end()
    execFileSync("npx", ["tsx", SELF, "--restore"], { stdio: "inherit", env: { ...process.env, GOLDEN_NO_LOCK: "1" } })
}

const text = JSON.stringify(result, null, 2) + "\n"
if (UPDATE || !fs.existsSync(GOLDEN_PATH)) {
    fs.writeFileSync(GOLDEN_PATH, text)
    console.log("[US_EVAL] golden written", path.relative(process.cwd(), GOLDEN_PATH))
} else if (fs.readFileSync(GOLDEN_PATH, "utf8") !== text) {
    const out = GOLDEN_PATH.replace(/\.json$/, ".actual.json")
    fs.writeFileSync(out, text)
    console.error("[US_EVAL]", `golden mismatch. diff ${path.relative(process.cwd(), GOLDEN_PATH)} ${path.relative(process.cwd(), out)}`)
    process.exit(1)
} else {
    console.log("[US_EVAL] ok")
}
process.exit(0)
