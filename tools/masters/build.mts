// Builds the region master (us.area) data file data/masters/us_area.jsonl and shared/states.gen.ts for the U.S.
// The master is the source of truth: the state constants (US_STATES) are generated from it too. The output is committed to git
// (so a build does not fetch from outside every time).
//
//   cd api && npx tsx ../plugins/us_all/us/tools/masters/build.mts [--cache <dir>] [--keep] [--clean]
//   --cache <dir>  Where downloads are kept (default ~/.cache/kazamap-us-masters; under HOME so docker (colima) can mount it; the zips total about 650 MB).
//   --keep         Keep the working PostGIS container instead of removing it (for investigation; the name is kz-us-masters).
//   --clean        Run ST_CoverageClean even when there are no invalid edges (to exercise that path).
//
// Waits while another master build is running (a container named kz-*-masters, such as the jp pack's kz-jp-masters):
// running two at once in an 8 GiB VM makes PG crash.
//
// Needs: docker, unzip, network access (www2.census.gov). No npm dependencies (Node standard library only).
// After building, check the master rows with `cd api && npx tsx ../plugin-api/check.ts ../plugins/us_all/us --official` (the same CheckMasterRows the core runs before copying).
//
// Sources and steps:
// 1. Names, parent-child relations and shapes come from TIGER/Line STATE, COUNTY and COUSUB (Census Bureau; public domain in the U.S.).
//    The current edition is 2026 (as of 2026-01-01).
// 2. County history: changes since 2010 from the Census "Substantial Changes to Counties and County Equivalent Entities" are kept by hand in CHANGES.
//    The differences between the code sets of the TIGER editions (2013, 2019, 2021, 2026) are verified to match CHANGES, and the build stops if they differ.
//    Shapes of abolished versions come from older editions. For a rename-only change, the new code's 2026 shape is used.
//    County subdivisions exist only for the current edition.
// 3. Shapes are built in a PostGIS container with GEOS 3.12 or later. Simplified are the county subdivisions (current) and counties of old versions:
//    drop islands under 1 ha (the largest part of each code stays)
//    -> if there are invalid edges, ST_CoverageClean (per state, then regrouped per Census division)
//    -> ST_CoverageSimplify with 0.002 degrees
//    -> ST_ReducePrecision to snap to the TWKB grid and keep the shapes valid -> base64 of TWKB with 5 digits.
//    A current county is the simplified subdivisions merged, and a state is its counties merged (ST_CoverageUnion; merging uses the shapes before snapping to the grid).
//    bbox is the extent before dropping islands (for shapes crossing the antimeridian: the narrower arc of longitude, as two boxes split at the antimeridian).
//    The representative point is ST_PointOnSurface (5 digits; small areas that would fall outside their shape when rounded are not rounded).
//    COUSUBFP = 00000 (undefined water) gets no row but is merged into the county shape.
// 4. TIGER/Line shapes include the water of the Great Lakes and bays, so before dropping islands they are clipped to the "land" made by merging the
//    Cartographic Boundary (CB, 1:500,000) states. This aligns the shoreline with the CB that is the source boundary at high zoom of the us_blank basemap.
//    Names, codes and parent-child relations stay as in TIGER/Line (CB is up to the 2025 edition and differs from the 2026 county subdivisions in about 70 cases).
//    A subdivision that would be left with nothing after clipping (e.g. only small islands that CB dropped) keeps its unclipped shape.
//    bbox and the representative point are also taken from the clipped shape (so the point does not land inside a lake).

import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACK_DIR = path.resolve(HERE, "../..")
const OUT_JSONL = path.join(PACK_DIR, "data/masters/us_area.jsonl")
const OUT_GEN = path.join(PACK_DIR, "shared/states.gen.ts")

const args = process.argv.slice(2)
const argOf = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const CACHE = path.resolve(argOf("cache") ?? path.join(homedir(), ".cache/kazamap-us-masters"))
const KEEP = args.includes("--keep")
const CLEAN = args.includes("--clean")

// ------------------------------------------------------------------ Sources

const TIGER = "https://www2.census.gov/geo/tiger"
/** The current edition (same as TIGER_YEAR in the scenarios) and its as-of date (Census products are as of January 1). */
const YEAR = "2026"
const AS_OF = `${YEAR}-01-01`

type Vintage = "2013" | "2019" | "2021" | "2026"
/** As-of date of each edition. */
const VINTAGE_DATE: Record<Vintage, string> = { 2013: "2013-01-01", 2019: "2019-01-01", 2021: "2021-01-01", 2026: "2026-01-01" }
/** Nationwide county files per edition, pinned by sha256. The 2013 edition has no .cpg and its DBF is Latin-1. */
const COUNTY_FILES: { src: Vintage, sha256: string, encoding: string }[] = [
    { src: "2026", sha256: "b527c9ba7aeb8f17ef118f026eae5e5a938aa1d00b873bc32342d0dce59321c0", encoding: "UTF-8" },
    { src: "2021", sha256: "26890ff92275ff1392cd205c7021ba510b7f63f2ff985ca327b9f5fd5e9ecc90", encoding: "UTF-8" },
    { src: "2019", sha256: "4a2cdcc8a5d58caf88f9dc6595c4d89c51fdb56de738f615a8c5e3814dfcdea5", encoding: "UTF-8" },
    { src: "2013", sha256: "05f6008c0dd66efe94acd7194a149534e1a2d13065cd80f76c872497e42fd78b", encoding: "LATIN1" },
]
const STATE_SHA256 = "2e17ea40dff3e00163eec87a26efa0b0ff7e8fe364a191bf1a7754dcb49ea326"
/** County subdivisions come in one file per state (56; FIPS -> sha256). */
const COUSUB_FILES: [fips: string, sha256: string][] = [
    ["01", "897c5d09907783e528bfa31162fe775c00da58d49bba298872390e7287b3a246"],
    ["02", "e43a0ed6578a42a62097404b67458d0de7a4c83f1cc5aa611e79d98512c2415f"],
    ["04", "1f2a0cc4c0834503efd49ef423ef1407d03ddabf1024d5150cb0ec1b93ef9af2"],
    ["05", "3158a29cafe76527d8111d5ff6a67487fcbe5072e830664a25708bb9c15d08ce"],
    ["06", "3f99e7443f4456fadbd172063bb0d9cee6603a224e9da55c36e17a612ff6e45d"],
    ["08", "b9f4886895a383110db76ab61793d6bb6b3eea9f93edff5c1ae31f4232236cd4"],
    ["09", "12a8d846e1021257e9834ad57deb8aa4fef25e0e74b4f1932e3e6c35546ad7df"],
    ["10", "98bd9405e3bb0d6018cb3fbead2bfe3b24b8ef0e5ebdde6b4caee6b84881af0c"],
    ["11", "24150fd905c71066710890b48c273b656e9217da7c98c49b086074039f0bc1ae"],
    ["12", "f57a925111581347c04b9eddc0710760f315e3831ab2c0550acd09f9ae963f6c"],
    ["13", "69fd8066866bda0bc720a03743f6110ad9a75fb53dacc0d38066ac587676f3a4"],
    ["15", "a2af63e565de534c53b5ceb1d4ca7d6c460e3a15ed1c456f826aef12ca252f31"],
    ["16", "5d35f993a1083d20d02f77f18c419d24a0dec5d1670c2f0a21a6a0819b250831"],
    ["17", "ed9685564c92307c5eb539010433d68691c8b9934ff65c52246438fa6c11bfb9"],
    ["18", "e5c2a04f014a58e3cee099c9049f231aaa58012009b43b54eff3dc529e612b9d"],
    ["19", "2cca04e3dc9d69a015395f27b6b23d759a7a23b5732a19b59bee75820fdf70e1"],
    ["20", "3a87eba859d438730e886334c329352632b8508ff70a698b2051a423389d642a"],
    ["21", "455eb74e1de7c2ac79282d9ab0a65ddf9be233583b6cc2c5490475dafb9ba8a5"],
    ["22", "bae8a47a2245de88fca2214a0707df836a43cbd424f170096eff7bd0a1581b1b"],
    ["23", "3cd12bc70f10212f4994777dd9c8f926bd3c087d763fe9324129c08293d8000a"],
    ["24", "757e6cc48576346646fe26997f283f4eaae11c0f530a160849c5fc8146e438d3"],
    ["25", "63b555399664894bba33ea76786d99ed913f3ade84ae24b67cc83080c2d4179c"],
    ["26", "ebf2ac242266b05b0a079b4e9b21c2b0b545c272ac5b5fc1004359655ecf1c89"],
    ["27", "9a683c0b4cf3b45a879e53d77e6df5a46e70b988c2080881b5f082eaf380a74b"],
    ["28", "6c40e641d4b64e44f4cbd53aaf82f3e42b4bfbdb6390dbd9b37ab103246127cf"],
    ["29", "4e44befe9a45acbf71f0aa6ad443dc64d5add049ee81566e8895ebf466c15c22"],
    ["30", "0ceafbeabe34aaba0806e8fd3b72936353a1806de8b856990fd856d8ae7f87fa"],
    ["31", "0089b80b42a2df8d81b22f8ec6c7d6655883dacca4973688db371eb5ed364f76"],
    ["32", "e95d602701c253a528e388b6cc3a96ef6b03e205010f8de75e03e3f6a9b4bbd6"],
    ["33", "5bcfdbb5245e872fb9c718e604c5bf971928564d9515c08bd7c2fe813528a9c7"],
    ["34", "e83b45c07a423a1c7bf4a901f33e45a6048183542240fd020d0ad524ab4aa64d"],
    ["35", "e3068686b0283d406e07daaec10fa0135c23f39f515e82ad4f457316747f2b54"],
    ["36", "3da54034416870f669ffdbc8f0329a71412956a715096448f47e0e56a51da46b"],
    ["37", "0e5731d475ac8dc0fa8933972e0c25c2567c3534588844976c5d1a50bf8c7d03"],
    ["38", "c76327dbd6cfae484b343f3d7d15593db5c091576c95c1d838045be906488487"],
    ["39", "738844dc8889aba83d7994a8d298c4655ee5b8856bb65e264971f0b79c8137e7"],
    ["40", "2acb5e372db507e6cc36f72d19d1bb3336ee18e3b9ff2e0a0d56c63e7fa1c94e"],
    ["41", "3f50b088cf7a132e33f9e8a2747372c17f699577f5e7212e561735edd0758550"],
    ["42", "e16e672a187684607883cb8d358ee4adc992bfabb93ce68637becb53fd7e878d"],
    ["44", "e546ad6394ae034024a5d5980dc1513d37d61f68bdd0117ada468d50de08c5ce"],
    ["45", "c9470c02f3a6e81166e73f03cc022d34c4cc6c48188d56b6857f0a8d26482083"],
    ["46", "c71170620d9a0983ee87faea18e2c13864781542e9796f5d16f056e97363ae6f"],
    ["47", "ef7fe5a9ab6ce0edbd62c0beb4eb9f31aca95d39f7ca66738adb4b1e28e9b276"],
    ["48", "85c0ca8140b554012eaf1d46be8fef94aa6cda9abc3100ff8c1e584ca2909d7a"],
    ["49", "61ec9e3bb6a0cfbd09368a3ee7ae571726b52bdd769c2b694da3878079b57c65"],
    ["50", "cc6a79cf1f499fd004df1abdccf6627f6e85c1e173afce8f12674bcf561ad5de"],
    ["51", "a727d775d94aa315f6cf16c347bcbb022d884cadb0a6a866523b6e47fda09a8b"],
    ["53", "6482f71af0db441b3a1af45dbaebce74ce51906f1f240cde162dc8ea5a42c216"],
    ["54", "5b04eeacc14f4ecba97a99d99abb713e938cf001b1e8df3a370d302d678129fb"],
    ["55", "65e52b6f89b0e487bf774859486c5d257a98a8f51c84e3c1356c3422d71a4a15"],
    ["56", "272830795bbb589d0c9c000676bfa94401664eaaef5dfc45d803adbfe17cd7f6"],
    ["60", "8f7c436c0ed31ce5e6317fdb01625c7731bd4bd769dc8795226fa8f226bea883"],
    ["66", "f8475f1533c32372775c19d7716ff00845a284f735073cc714bbabe493905189"],
    ["69", "23556355acdfcaf6de5207201e655c69c2c5b017e1f6f8eaf1e4c5d9a9994c16"],
    ["72", "0bfe04ea11a77fcee2e2e4bb709941de5641cb183589d7ba259b038c98ed19f0"],
    ["78", "99570a0fda149b3cec639b62f1512052dcb56298d1df7df7793cc10cf12248d1"],
]

/**
 * County changes since 2010 from the Census "Substantial Changes to Counties and County Equivalent Entities: 1970-Present".
 * date is the effective date (the boundary of a half-open interval; only Connecticut uses 2022-01-01, matching the Census "products based on 2022").
 * old: the version up to that date (validTo). Name and shape come from the edition in src (with shapeOf, the 2026 shape of that code: a rename only, same shape).
 * new: the version from that date (validFrom) = the row of the 2026 edition. A code in both old and new gets its versions split under the same code
 * (a boundary change or a name change).
 */
const CHANGES: { date: string, note: string, old: { code: string, src: Vintage, shapeOf?: string }[], new: string[] }[] = [
    {
        date: "2013-01-03",
        note: "Petersburg Borough (02195) created from Petersburg Census Area (02195) and part of Hoonah-Angoon Census Area (02105); part of the former census area added to Prince of Wales-Hyder Census Area (02198)",
        old: [{ code: "02195", src: "2013" }, { code: "02105", src: "2013" }, { code: "02198", src: "2013" }],
        new: ["02195", "02105", "02198"],
    },
    {
        date: "2013-07-01",
        note: "Bedford city (51515) changed to town status and added to Bedford County (51019)",
        old: [{ code: "51515", src: "2013" }, { code: "51019", src: "2013" }],
        new: ["51019"],
    },
    { date: "2015-05-01", note: "Shannon County (46113) renamed Oglala Lakota County (46102)", old: [{ code: "46113", src: "2013", shapeOf: "46102" }], new: ["46102"] },
    { date: "2015-07-01", note: "Wade Hampton Census Area (02270) renamed Kusilvak Census Area (02158)", old: [{ code: "02270", src: "2013", shapeOf: "02158" }], new: ["02158"] },
    {
        date: "2019-01-02",
        note: "Valdez-Cordova Census Area (02261) split into Chugach Census Area (02063) and Copper River Census Area (02066)",
        old: [{ code: "02261", src: "2019" }],
        new: ["02063", "02066"],
    },
    {
        date: "2022-01-01",
        note: "Connecticut: the 8 counties replaced by 9 planning regions as county equivalents (87 FR 34235; Census products referenced to 2022 and later)",
        old: ["09001", "09003", "09005", "09007", "09009", "09011", "09013", "09015"].map(code => ({ code, src: "2021" as const })),
        new: ["09110", "09120", "09130", "09140", "09150", "09160", "09170", "09180", "09190"],
    },
]

/** Edition of the land-shaped Cartographic Boundary (same as CB_YEAR in the scenarios). Used to clip with the states and to compare against the merged counties (for inspection only). */
const CB_YEAR = "2025"
const CB_FILES = {
    state: "9cbfe171dad1555e11770c981d8f4db9e687a65c86f5bdae684eeb487e2e9b80",
    county: "aa976c00b181939755d0da757f4c7c2dc0103c3b3b4530fb2a91c2bb62fc777c",
}

/** GEOS 3.14 and PostGIS 3.6 (ST_CoverageSimplify needs GEOS 3.12 or later). An alpine image that also runs on arm64, pinned by digest (same as the jp build). */
const POSTGIS_IMAGE = "imresamu/postgis:17-3.6-alpine@sha256:1295532f3dc4a13b83354176544ee60d2b9be27ce00e5a6746c42b29037dce5f"
const CONTAINER = "kz-us-masters"

/** Simplification tolerance in degrees (county subdivisions and counties of old versions; current counties and states merge the subdivisions, so they have the same precision) and the area of islands to drop (m^2). */
const TOLERANCE = 0.002
const MIN_PART_M2 = 10_000
/** The same grid as the TWKB precision (5 digits = about 1 m). Simplified shapes are snapped to it with ST_ReducePrecision to keep them valid before encoding (so rounding does not create self-intersections). */
const GRID = 0.00001
/** Maximum number of invalid edges allowed after ST_CoverageClean (TIGER 2026 had 0 even before cleaning; the jp build left 20 after cleaning). */
const MAX_INVALID_EDGES = 40
/** Digits of the representative point (same as the jp pack). */
const POINT_DIGITS = 5

// ------------------------------------------------------------------ Helpers

const log = (...a: unknown[]) => console.log("[us-masters]", ...a)
/** Stops the build (it throws, so the container cleanup in try/finally runs). */
const fail = (message: string): never => { console.error("[us-masters]", message); throw new Error(message) }

const sha256File = async (file: string) => {
    const h = createHash("sha256")
    await pipeline(createReadStream(file), h)
    return h.digest("hex")
}

/** Downloads url into the cache (reuses an existing file) and verifies its sha256. */
const download = async (url: string, name: string, sha256: string): Promise<string> => {
    const file = path.join(CACHE, name)
    mkdirSync(path.dirname(file), { recursive: true })
    if (!existsSync(file)) {
        log("download", url)
        const res = await fetch(url)
        if (!res.ok || !res.body) { fail(`download failed: ${url} (${res.status})`) }
        await pipeline(Readable.fromWeb(res.body as never), createWriteStream(`${file}.part`))
        renameSync(`${file}.part`, file)
    }
    if (await sha256File(file) !== sha256) { fail(`sha256 mismatch: ${file}（出典が差し替わった。中身を見てから定数を直す）`) }
    return file
}

const run = (cmd: string, argv: string[], input?: string): string => {
    const r = spawnSync(cmd, argv, { input, encoding: "utf8", maxBuffer: 1 << 30 })
    if (r.status !== 0) { fail(`${cmd} ${argv.slice(0, 4).join(" ")} … failed:\n${r.stderr || r.stdout}`) }
    return r.stdout
}

const psql = (sql: string): string => run("docker", ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-q", "-At", "-F", "\t"], sql)
const rows = (sql: string): string[][] => psql(sql).replace(/\n$/, "").split("\n").filter(l => l !== "").map(l => l.split("\t"))

const startPostgis = async () => {
    spawnSync("docker", ["rm", "-f", "-v", CONTAINER])
    run("docker", ["run", "-d", "--name", CONTAINER, "-e", "POSTGRES_PASSWORD=kz", "-v", `${CACHE}:/in:ro`, POSTGIS_IMAGE])
    for (let i = 0; ; i++) {
        // The server stops once after initdb and restarts, so wait until it answers twice in a row.
        const ok = spawnSync("docker", ["exec", CONTAINER, "pg_isready", "-U", "postgres", "-h", "127.0.0.1"]).status === 0
        if (ok && spawnSync("docker", ["exec", CONTAINER, "psql", "-U", "postgres", "-Atc", "SELECT 1"]).status === 0) { break }
        if (i > 120) { fail("PostGIS did not start") }
        await new Promise(r => setTimeout(r, 1000))
    }
    // shp2pgsql on alpine does not run without libintl.
    run("docker", ["exec", CONTAINER, "apk", "add", "--no-cache", "-q", "gettext-libs"])
    psql("CREATE EXTENSION IF NOT EXISTS postgis;")
    log("PostGIS", psql("SELECT postgis_full_version();").split(" PROJ")[0])
}

/** Unzips into dir under the cache and loads the .shp into a PostGIS table (NAD83 lon/lat is treated as 4326; with append, rows are added). */
const loadShp = (zip: string, dir: string, shp: string, table: string, encoding: string, append = false) => {
    const out = path.join(CACHE, dir)
    if (!existsSync(path.join(out, shp))) { run("unzip", ["-o", "-q", zip, "-d", out]) }
    const r = spawnSync("docker", ["exec", CONTAINER, "sh", "-c",
        `shp2pgsql ${append ? "-a" : "-c"} -s 4326 -W ${encoding} -D /in/${dir}/${shp} ${table} | psql -q -U postgres -v ON_ERROR_STOP=1 >/dev/null`], { encoding: "utf8", maxBuffer: 1 << 26 })
    if (r.status !== 0) { fail(`shp2pgsql ${shp}: ${r.stderr}`) }
}

// ------------------------------------------------------------------ Master rows

type Level = "state" | "county" | "cousub"
interface Row {
    level: Level
    code: string
    parent?: string
    name: Record<string, string>
    validFrom?: string
    validTo?: string
    bbox?: Bbox
    point?: [number, number]
    geometry?: string
    extra?: Record<string, string>
}

interface CountyAttrs { code: string, name: string, namelsad: string, lsad: string, classfp: string, funcstat: string, countyns: string }
const countyAttrs = (src: Vintage): Map<string, CountyAttrs> => new Map(
    rows(`SELECT geoid, name, namelsad, lsad, classfp, funcstat, countyns FROM county_${src} ORDER BY geoid;`)
        .map(([code, name, namelsad, lsad, classfp, funcstat, countyns]) => [code, { code, name, namelsad, lsad, classfp, funcstat, countyns }]))

const countyRow = (a: CountyAttrs, dates: { validFrom?: string, validTo?: string }): Row => ({
    level: "county", code: a.code, parent: a.code.slice(0, 2), name: { en_US: a.namelsad }, ...dates,
    extra: { name: a.name, lsad: a.lsad, classfp: a.classfp, funcstat: a.funcstat, countyns: a.countyns },
})

/**
 * Verifies that the differences between the code sets of the editions match CHANGES.
 * For changes with as-of date a < effective date <= as-of date b, it derives the codes that disappear (in old, not in new), the codes that appear
 * (in new, not in old) and the codes whose versions split under the same code (the name may change), and compares them with the actual difference.
 */
const checkVintages = (attrs: Record<Vintage, Map<string, CountyAttrs>>) => {
    const vintages = (Object.keys(VINTAGE_DATE) as Vintage[]).sort()
    for (const [a, b] of vintages.slice(1).map((b, i) => [vintages[i], b] as const)) {
        const between = CHANGES.filter(c => VINTAGE_DATE[a] < c.date && c.date <= VINTAGE_DATE[b])
        const removed = new Set(between.flatMap(c => c.old.map(o => o.code).filter(code => !c.new.includes(code))))
        const created = new Set(between.flatMap(c => c.new.filter(code => !c.old.some(o => o.code === code))))
        const reversioned = new Set(between.flatMap(c => c.new.filter(code => c.old.some(o => o.code === code))))
        const A = attrs[a]
        const B = attrs[b]
        const onlyA = [...A.keys()].filter(k => !B.has(k))
        const onlyB = [...B.keys()].filter(k => !A.has(k))
        const renamed = [...A.keys()].filter(k => B.has(k) && A.get(k)!.namelsad !== B.get(k)!.namelsad && !reversioned.has(k))
        const same = (x: Iterable<string>, y: Iterable<string>) => [...x].sort().join() === [...y].sort().join()
        if (!same(onlyA, removed) || !same(onlyB, created) || renamed.length) {
            fail(`TIGER ${a} → ${b} differs from CHANGES: only in ${a} ${onlyA.join(", ") || "-"} (expected ${[...removed].join(", ") || "-"}); only in ${b} ${onlyB.join(", ") || "-"} (expected ${[...created].join(", ") || "-"}); renamed ${renamed.map(k => `${k} ${A.get(k)!.namelsad} → ${B.get(k)!.namelsad}`).join(", ") || "-"}`)
        }
        log(`TIGER ${a} → ${b} matches CHANGES`, { removed: removed.size, created: created.size, reversioned: reversioned.size })
    }
    for (const c of CHANGES) {
        for (const o of c.old) {
            if (VINTAGE_DATE[o.src] >= c.date) { fail(`CHANGES ${c.date}: the shape of ${o.code} is taken from TIGER ${o.src}, which is not before the change`) }
            if (!attrs[o.src].has(o.code)) { fail(`CHANGES ${c.date}: ${o.code} is not in TIGER ${o.src}`) }
            if (o.shapeOf && !attrs["2026"].has(o.shapeOf)) { fail(`CHANGES ${c.date}: ${o.shapeOf} is not in TIGER ${YEAR}`) }
        }
        for (const code of c.new) { if (!attrs["2026"].has(code)) { fail(`CHANGES ${c.date}: ${code} is not in TIGER ${YEAR}`) } }
    }
}

// ------------------------------------------------------------------ Shapes

/** One [west, south, east, north], or two boxes split at the antimeridian: [[west, south, 180, north], [-180, south, east, north]] (kazamap's PackBBox). */
type Bbox = [number, number, number, number] | [number, number, number, number][]

interface Shape { level: Level, code: string, src: string, bbox: Bbox, point: [number, number], geometry: string }

/**
 * bbox is the narrower arc of longitude. In SQL it is a box with west <= east or, for shapes crossing the antimeridian, a single box with
 * west > east (360 subtracted from the east edge of the ST_ShiftLongitude extent); it is split into two boxes when written out (bboxOf).
 * The shapes that cross are Alaska and Aleutians West Census Area and their subdivisions (their longitude span exceeds 180 degrees and gets narrower when shifted).
 */
const BBOX_SQL = (g: string) => `CASE WHEN ST_XMax(${g}) - ST_XMin(${g}) > 180
        AND ST_XMax(ST_ShiftLongitude(${g})) - ST_XMin(ST_ShiftLongitude(${g})) < ST_XMax(${g}) - ST_XMin(${g}) AND ST_XMax(ST_ShiftLongitude(${g})) > 180
    THEN ARRAY[ST_XMin(ST_ShiftLongitude(${g})), ST_YMin(${g}), ST_XMax(ST_ShiftLongitude(${g})) - 360, ST_YMax(${g})]
    ELSE ARRAY[ST_XMin(${g}), ST_YMin(${g}), ST_XMax(${g}), ST_YMax(${g})] END`
/** Splits a box with west > east (crossing the antimeridian) into two boxes. */
const bboxOf = ([w, s, e, n]: number[]): Bbox => w > e ? [[w, s, 180, n], [-180, s, e, n]] : [w, s, e, n]

const buildShapes = (oldShapes: { code: string, src: Vintage }[]): { shapes: Shape[], report: Record<string, unknown> } => {
    const copy = (table: string, list: string[][]) => `COPY ${table} FROM stdin;\n${list.map(r => r.join("\t")).join("\n")}\n\\.\n`
    psql(`CREATE TABLE old_shapes (code text, src text);\n${copy("old_shapes", oldShapes.map(o => [o.code, o.src]))}`)
    log("dump and clip to the CB land")
    // Land = the CB states merged (subdivided and indexed). shore is its outline (shoreline and border). A part that does not touch the outline is entirely land or entirely water, so it is not clipped.
    // Every aggregate is ordered (without it the order changed with parallel reads and the output shapes changed from build to build).
    psql(`
        CREATE TABLE land AS SELECT row_number() OVER () AS id, geom FROM (SELECT ST_Subdivide(ST_Union(geom ORDER BY geoid), 255) AS geom FROM cb_state) x;
        CREATE INDEX ON land USING gist (geom);
        CREATE TABLE shore AS SELECT ST_Subdivide(ST_Boundary(ST_Union(geom ORDER BY geoid)), 64) AS geom FROM cb_state;
        CREATE INDEX ON shore USING gist (geom);
        CREATE TABLE raw_parts AS
            SELECT level, src, code, (d).path[1] AS part, (d).geom AS geom FROM (
                SELECT 'county' AS level, '${YEAR}' AS src, geoid AS code, ST_Dump(geom) AS d FROM county_${YEAR}
                UNION ALL
                ${COUNTY_FILES.filter(f => f.src !== YEAR).map(f =>
                    `SELECT 'county', '${f.src}', geoid, ST_Dump(geom) FROM county_${f.src} WHERE geoid IN (SELECT code FROM old_shapes WHERE src = '${f.src}')`).join("\n                UNION ALL\n                ")}
                UNION ALL
                SELECT 'cousub', '${YEAR}', geoid, ST_Dump(geom) FROM cousub
            ) s;
        CREATE TABLE clipped AS
            SELECT level, src, code, part, (d).path[1] AS sub, (d).geom AS geom FROM (
                SELECT level, src, code, part, ST_Dump(geom) AS d FROM (
                SELECT level, src, code, part, CASE
                    WHEN EXISTS (SELECT 1 FROM shore s WHERE ST_Intersects(s.geom, r.geom))
                        THEN (SELECT ST_CollectionExtract(ST_UnaryUnion(ST_Collect(ST_Intersection(l.geom, r.geom) ORDER BY l.id)), 3) FROM land l WHERE ST_Intersects(l.geom, r.geom))
                    WHEN EXISTS (SELECT 1 FROM land l WHERE ST_Intersects(l.geom, ST_PointOnSurface(r.geom))) THEN r.geom
                    END AS geom
                FROM raw_parts r
                ) c WHERE geom IS NOT NULL AND NOT ST_IsEmpty(geom)
            ) c2;
    `)
    // A subdivision left with nothing after clipping keeps its unclipped shape (the row stays). COUSUBFP = 00000 (water, no row) is not restored, since that would bring water back into the county shape.
    const unclipped = psql(`
        INSERT INTO clipped SELECT r.level, r.src, r.code, r.part, NULL, r.geom FROM raw_parts r
            WHERE NOT (r.level = 'cousub' AND r.code LIKE '%00000')
                AND NOT EXISTS (SELECT 1 FROM clipped c WHERE (c.level, c.src, c.code) = (r.level, r.src, r.code))
            RETURNING level || ':' || src || ':' || code;`).trim().split("\n").filter(Boolean)
    const [rawKm2, clippedKm2] = psql("SELECT round((sum(ST_Area(geom::geography)) / 1e6)::numeric), round(((SELECT sum(ST_Area(geom::geography)) FROM clipped WHERE level = 'cousub') / 1e6)::numeric) FROM raw_parts WHERE level = 'cousub';").trim().split("\t")
    log("clipped", { cousubKm2: { before: Number(rawKm2), after: Number(clippedKm2) }, unclipped: [...new Set(unclipped)] })
    log("drop small islands")
    psql(`
        CREATE TABLE parts AS SELECT level, src, code, part, sub, geom FROM clipped;
        ALTER TABLE parts ADD COLUMN area float8;
        UPDATE parts SET area = ST_Area(geom::geography);
        -- bbox は島を落とす前の範囲（陸で切った後。現在の郡は TIGER の COUNTY を切った範囲）
        CREATE TABLE extents AS SELECT level, src, code, ${BBOX_SQL("g")} AS bbox
            FROM (SELECT level, src, code, ST_Collect(geom) AS g FROM parts GROUP BY level, src, code) x;
        -- 簡略化するのは下位区分（現在）と古いバージョンの郡。現在の郡・州は下位区分をつなぐ（判断 1-A）
        CREATE TABLE units AS
            SELECT level, src, code, ST_Multi(ST_Collect(geom ORDER BY part, sub)) AS geom FROM (
                SELECT *, row_number() OVER (PARTITION BY level, src, code ORDER BY area DESC) AS rn FROM parts WHERE NOT (level = 'county' AND src = '${YEAR}')
            ) p WHERE rn = 1 OR area >= ${MIN_PART_M2} GROUP BY level, src, code;
        ALTER TABLE units ADD COLUMN state text, ADD COLUMN division text;
        UPDATE units u SET state = s.geoid, division = s.division FROM state_${YEAR} s WHERE s.geoid = substr(u.code, 1, 2);
    `)
    const invalidEdges = (col: string) => Number(psql(`SELECT count(*) FROM (SELECT ST_CoverageInvalidEdges(${col}) OVER (PARTITION BY level, src ORDER BY code) AS e FROM units) x WHERE e IS NOT NULL;`))
    const before = invalidEdges("geom")
    const report: Record<string, unknown> = { clipped: { cousubKm2: { before: Number(rawKm2), after: Number(clippedKm2) }, unclipped: [...new Set(unclipped)] }, invalidEdges: { before } }
    if (before > 0 || CLEAN) {
        // Fix with ST_CoverageClean as the jp build does. The window is per state, then regrouped per Census division (9); a single nationwide window runs out of memory.
        log("coverage clean (1: by state)", { invalidEdges: before })
        psql(`ALTER TABLE units ADD COLUMN g1 geometry;
            UPDATE units u SET g1 = c.g FROM (SELECT level, src, code, ST_CoverageClean(geom) OVER (PARTITION BY level, src, state ORDER BY code) AS g FROM units) c
                WHERE u.level = c.level AND u.src = c.src AND u.code = c.code;`)
        const afterFirst = invalidEdges("g1")
        // The second pass (edges at state borders) is skipped when the first pass is within the limit (after clipping to land there are about 500 invalid edges before the first pass, and the division windows crashed PG in an 8 GiB VM).
        if (afterFirst > MAX_INVALID_EDGES) {
            log("coverage clean (2: by division)", { invalidEdges: afterFirst })
            psql(`UPDATE units u SET geom = ST_Multi(ST_CollectionExtract(c.g, 3)) FROM (SELECT level, src, code, ST_CoverageClean(g1) OVER (PARTITION BY level, src, division ORDER BY code) AS g FROM units) c
                    WHERE u.level = c.level AND u.src = c.src AND u.code = c.code;`)
        } else {
            psql("UPDATE units SET geom = ST_Multi(ST_CollectionExtract(g1, 3));")
        }
        psql("ALTER TABLE units DROP COLUMN g1;")
        const afterSecond = invalidEdges("geom")
        if (afterSecond > MAX_INVALID_EDGES) { fail(`invalid edges after cleaning: ${afterSecond} (> ${MAX_INVALID_EDGES})`) }
        report.invalidEdges = { before, afterFirst, afterSecond }
    }
    log("coverage simplify", report.invalidEdges)
    // g0: the simplified shape (used for merging). gs: the shape snapped to the grid (what gets encoded). Each level runs as a separate statement (memory).
    psql("ALTER TABLE units ADD COLUMN g0 geometry, ADD COLUMN gs geometry;")
    for (const level of ["cousub", "county"]) {
        psql(`UPDATE units u SET g0 = ST_SetSRID(c.g, 4326) FROM (SELECT src, code, ST_CoverageSimplify(geom, ${TOLERANCE}) OVER (PARTITION BY src ORDER BY code) AS g FROM units WHERE level = '${level}') c
            WHERE u.level = '${level}' AND u.src = c.src AND u.code = c.code;`)
    }
    psql(`UPDATE units SET gs = ST_Multi(ST_CollectionExtract(ST_ReducePrecision(g0, ${GRID}), 3));`)
    // A small area that vanishes when snapped to the grid (a thin subdivision narrower than 1 m) becomes the bounding box of its simplified shape widened by one grid cell.
    const collapsed = psql(`UPDATE units SET gs = ST_Multi(ST_Expand(ST_Envelope(g0), ${GRID})) WHERE gs IS NULL OR ST_IsEmpty(gs) RETURNING level || ':' || code;`).trim().split("\n").filter(Boolean)
    if (collapsed.length) { log("collapsed to a box", collapsed) }
    psql("CREATE INDEX ON units USING gist (gs);")
    const empty = psql("SELECT string_agg(level || ':' || src || ':' || code, ', ') FROM units WHERE g0 IS NULL OR ST_IsEmpty(g0) OR gs IS NULL OR ST_IsEmpty(gs);").trim()
    if (empty) { fail(`empty shapes after simplifying: ${empty}`) }
    // Overlaps between neighbors (within the same level and edition; only the slivers caused by snapping to the grid).
    const [pairs, overlapKm2] = psql(`SELECT count(*), coalesce(round((sum(a) / 1e6)::numeric, 4), 0) FROM (
            SELECT ST_Area(ST_CollectionExtract(ST_Intersection(a.gs, b.gs), 3)::geography) AS a
            FROM units a JOIN units b ON a.level = b.level AND a.src = b.src AND a.code < b.code AND ST_Intersects(a.gs, b.gs)) x WHERE a > 0;`).trim().split("\t")
    // A current county is its subdivisions merged and a state is its counties merged (merge the shapes before snapping, then snap).
    log("union counties and states")
    psql(`
        CREATE TABLE shapes AS
            SELECT u.level, u.code, u.src, u.g0, u.gs AS g, e.bbox FROM units u JOIN extents e USING (level, src, code)
            UNION ALL
            SELECT 'county', e.code, '${YEAR}', ST_SetSRID(ST_Multi(ST_CoverageUnion(u.g0 ORDER BY u.code)), 4326), NULL, e.bbox
            FROM units u JOIN extents e ON e.level = 'county' AND e.src = '${YEAR}' AND e.code = substr(u.code, 1, 5) WHERE u.level = 'cousub' GROUP BY e.code, e.bbox;
        INSERT INTO shapes
            SELECT 'state', s.code, '${YEAR}', ST_SetSRID(ST_Multi(ST_CoverageUnion(c.g0 ORDER BY c.code)), 4326), NULL, s.bbox
            FROM (SELECT code, ${BBOX_SQL("g")} AS bbox FROM (SELECT substr(code, 1, 2) AS code, ST_Collect(geom) AS g FROM parts WHERE level = 'county' AND src = '${YEAR}' GROUP BY 1) x) s
            JOIN shapes c ON c.level = 'county' AND c.src = '${YEAR}' AND substr(c.code, 1, 2) = s.code GROUP BY s.code, s.bbox;
        UPDATE shapes SET g = ST_Multi(ST_CollectionExtract(ST_ReducePrecision(g0, ${GRID}), 3)) WHERE g IS NULL;`)
    const missing = psql(`SELECT string_agg(code, ', ') FROM extents e WHERE e.level = 'county' AND e.src = '${YEAR}' AND NOT EXISTS (SELECT 1 FROM shapes s WHERE s.level = 'county' AND s.src = '${YEAR}' AND s.code = e.code);`).trim()
    if (missing) { fail(`counties without county subdivisions: ${missing}`) }
    const invalid = psql("SELECT string_agg(level || ':' || src || ':' || code || ' ' || ST_IsValidReason(g), ', ') FROM shapes WHERE g IS NULL OR ST_IsEmpty(g) OR NOT ST_IsValid(g);").trim()
    if (invalid) { fail(`invalid shapes: ${invalid}`) }
    // Discrepancy between the merged counties and the CB counties (symmetric difference / area; for inspection only: whether the shoreline clipping agrees).
    const [unionMax, unionMedian] = psql(`SELECT round(max(e)::numeric, 3), round((percentile_cont(0.5) WITHIN GROUP (ORDER BY e))::numeric, 3) FROM (
            SELECT ST_Area(ST_SymDifference(s.g, c.geom)::geography) / ST_Area(c.geom::geography) * 100 AS e
            FROM shapes s JOIN cb_county c ON c.geoid = s.code WHERE s.level = 'county' AND s.src = '${YEAR}') x;`).trim().split("\t")
    const out = psql(`
        SELECT level, code, src, round(bbox[1]::numeric, 5), round(bbox[2]::numeric, 5), round(bbox[3]::numeric, 5), round(bbox[4]::numeric, 5),
            CASE WHEN ok THEN round(ST_X(p)::numeric, ${POINT_DIGITS}) ELSE ST_X(p)::numeric END, CASE WHEN ok THEN round(ST_Y(p)::numeric, ${POINT_DIGITS}) ELSE ST_Y(p)::numeric END,
            replace(encode(ST_AsTWKB(g, 5), 'base64'), E'\\n', '')
        FROM (SELECT *, ST_Intersects(g, ST_SetSRID(ST_Point(round(ST_X(p)::numeric, ${POINT_DIGITS})::float8, round(ST_Y(p)::numeric, ${POINT_DIGITS})::float8), 4326)) AS ok
              FROM (SELECT *, ST_PointOnSurface(g) AS p FROM shapes) s0) s ORDER BY level, code, src;`)
    const shapes = out.trim().split("\n").map(line => {
        const [level, code, src, x0, y0, x1, y1, px, py, geometry] = line.split("\t")
        return { level: level as Level, code, src, bbox: bboxOf([x0, y0, x1, y1].map(Number)), point: [Number(px), Number(py)] as Shape["point"], geometry }
    })
    const stats = Object.fromEntries(rows("SELECT level, count(*), sum(ST_NPoints(geom)), sum(ST_NPoints(gs)) FROM units GROUP BY level ORDER BY level;")
        .map(([level, n, points, simplified]) => [level, { units: Number(n), points: Number(points), simplified: Number(simplified) }]))
    return { shapes, report: { ...stats, ...report, collapsed, overlap: { pairs: Number(pairs), km2: Number(overlapKm2) }, countyVsCb: { medianPct: Number(unionMedian), maxPct: Number(unionMax) } } }
}

// ------------------------------------------------------------------ Main

mkdirSync(CACHE, { recursive: true })
const stateZip = await download(`${TIGER}/TIGER${YEAR}/STATE/tl_${YEAR}_us_state.zip`, `tl_${YEAR}_us_state.zip`, STATE_SHA256)
const countyZips = new Map<Vintage, string>()
for (const f of COUNTY_FILES) { countyZips.set(f.src, await download(`${TIGER}/TIGER${f.src}/COUNTY/tl_${f.src}_us_county.zip`, `tl_${f.src}_us_county.zip`, f.sha256)) }
const cousubZips: [string, string][] = []
for (const [fips, sha256] of COUSUB_FILES) { cousubZips.push([fips, await download(`${TIGER}/TIGER${YEAR}/COUSUB/tl_${YEAR}_${fips}_cousub.zip`, `cousub/tl_${YEAR}_${fips}_cousub.zip`, sha256)]) }
const cbZip = async (layer: keyof typeof CB_FILES) => download(`${TIGER}/GENZ${CB_YEAR}/shp/cb_${CB_YEAR}_us_${layer}_500k.zip`, `cb_${CB_YEAR}_us_${layer}_500k.zip`, CB_FILES[layer])
const cbStateZip = await cbZip("state")
const cbCountyZip = await cbZip("county")

// Wait until any other master build (kz-*-masters) has finished.
for (let waited = 0; ; waited += 15) {
    const others = run("docker", ["ps", "--format", "{{.Names}}"]).split("\n").filter(n => /^kz-.*-masters$/.test(n) && n !== CONTAINER)
    if (!others.length) { break }
    if (waited === 0) { log("waiting for another masters build to finish", others) }
    if (waited > 3 * 3600) { fail(`another masters build is still running: ${others.join(", ")}`) }
    await new Promise(r => setTimeout(r, 15000))
}
await startPostgis()
let out: Row[] = []
let report: Record<string, unknown> = {}
try {
    log("load TIGER")
    loadShp(stateZip, `state_${YEAR}`, `tl_${YEAR}_us_state.shp`, `state_${YEAR}`, "UTF-8")
    for (const f of COUNTY_FILES) { loadShp(countyZips.get(f.src)!, `county_${f.src}`, `tl_${f.src}_us_county.shp`, `county_${f.src}`, f.encoding) }
    cousubZips.forEach(([fips, zip], i) => loadShp(zip, `cousub_${YEAR}`, `tl_${YEAR}_${fips}_cousub.shp`, "cousub", "UTF-8", i > 0))
    loadShp(cbStateZip, `cb_${CB_YEAR}_state`, `cb_${CB_YEAR}_us_state_500k.shp`, "cb_state", "UTF-8")
    loadShp(cbCountyZip, `cb_${CB_YEAR}_county`, `cb_${CB_YEAR}_us_county_500k.shp`, "cb_county", "UTF-8")

    // 1. States
    const states = rows(`SELECT geoid, stusps, name, statens, region, division FROM state_${YEAR} ORDER BY geoid;`)
    if (states.length !== 56) { fail(`states: ${states.length}`) }
    const stateRows: Row[] = states.map(([code, usps, name, statens, region, division]) =>
        ({ level: "state", code, name: { en_US: name }, extra: { usps, statens, region, division } }))

    // 2. Counties: match the differences between editions against CHANGES, then build the current rows (validFrom is the change date) and the old versions (validTo).
    const attrs = Object.fromEntries(COUNTY_FILES.map(f => [f.src, countyAttrs(f.src)])) as Record<Vintage, Map<string, CountyAttrs>>
    checkVintages(attrs)
    const validFrom = new Map<string, string>()
    for (const c of CHANGES) { for (const code of c.new) { validFrom.set(code, [validFrom.get(code) ?? "", c.date].sort().at(-1)!) } }
    const countyRows: Row[] = [...attrs["2026"].values()].map(a => countyRow(a, validFrom.has(a.code) ? { validFrom: validFrom.get(a.code) } : {}))
    const oldShapes: { code: string, src: Vintage }[] = []
    const oldRows: (Row & { shapeKey: string })[] = []
    for (const c of CHANGES) {
        for (const o of c.old) {
            // If the same code has an earlier change, the version starts at that date (it is not in the current table).
            const earlier = CHANGES.filter(x => x.date < c.date && x.new.includes(o.code)).map(x => x.date).sort().at(-1)
            const row = countyRow(attrs[o.src].get(o.code)!, { ...earlier ? { validFrom: earlier } : {}, validTo: c.date })
            if (o.shapeOf) { oldRows.push({ ...row, shapeKey: `county:${o.shapeOf}:${YEAR}` }) } else { oldShapes.push({ code: o.code, src: o.src }); oldRows.push({ ...row, shapeKey: `county:${o.code}:${o.src}` }) }
        }
    }
    for (const s of stateRows) { if (![...attrs["2026"].keys()].some(k => k.startsWith(s.code))) { fail(`state ${s.code} has no county`) } }

    // 3. County subdivisions (current edition only)
    // COUSUBFP = 00000 ("County subdivisions not defined" = undefined water) gets no row; its shape is merged into the county.
    const cousubRows: Row[] = rows("SELECT geoid, statefp || countyfp, name, namelsad, lsad, classfp, funcstat, cousubns FROM cousub WHERE cousubfp <> '00000' ORDER BY geoid;")
        .map(([code, parent, name, namelsad, lsad, classfp, funcstat, cousubns]) => {
            if (!attrs["2026"].has(parent)) { fail(`county subdivision ${code}: county ${parent} is not in TIGER ${YEAR}`) }
            return { level: "cousub", code, parent, name: { en_US: namelsad }, extra: { name, lsad, classfp, funcstat, cousubns } }
        })
    log("rows", { state: stateRows.length, county: countyRows.length, countyOld: oldRows.length, cousub: cousubRows.length })

    // 4. Shapes
    const built = buildShapes(oldShapes)
    report = built.report
    const shapeOf = new Map(built.shapes.map(s => [`${s.level}:${s.code}:${s.src}`, s]))
    const attach = (row: Row, key: string) => {
        const s = shapeOf.get(key)
        if (!s) { fail(`no shape for ${key}`) }
        Object.assign(row, { bbox: s!.bbox, point: s!.point, geometry: s!.geometry })
    }
    for (const r of stateRows) { attach(r, `state:${r.code}:${YEAR}`) }
    for (const r of countyRows) { attach(r, `county:${r.code}:${YEAR}`) }
    for (const r of oldRows) { attach(r, r.shapeKey) }
    for (const r of cousubRows) { attach(r, `cousub:${r.code}:${YEAR}`) }
    out = [...stateRows, ...countyRows, ...oldRows.map(({ shapeKey: _, ...r }) => r), ...cousubRows]
} finally {
    if (!KEEP) { spawnSync("docker", ["rm", "-f", "-v", CONTAINER]) }
}

// Output
const order: Level[] = ["state", "county", "cousub"]
out.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level) || a.code.localeCompare(b.code) || (a.validFrom ?? "").localeCompare(b.validFrom ?? "") || (a.validTo ?? "￿").localeCompare(b.validTo ?? "￿"))
mkdirSync(path.dirname(OUT_JSONL), { recursive: true })
const KEY_ORDER = ["level", "code", "parent", "name", "validFrom", "validTo", "bbox", "point", "geometry", "extra"] as const
writeFileSync(OUT_JSONL, out.map(r => JSON.stringify(Object.fromEntries(KEY_ORDER.filter(k => r[k] !== undefined).map(k => [k, r[k]])))).join("\n") + "\n")
const states = out.filter(r => r.level === "state")
writeFileSync(OUT_GEN, `// Generated by tools/masters/build.mts from the region master (data/masters/us_area.jsonl). Do not edit by hand.

/** As-of date of the region master us.area (the reference date of the TIGER/Line annual edition) */
export const US_AREA_AS_OF = ${JSON.stringify(AS_OF)}

/**
 * States and equivalents (the 56 rows of TIGER/Line STATE: 50 states, the District of Columbia and 5 island areas): FIPS (2 digits), USPS abbreviation, name.
 * The codes have gaps (03, 07, 14, 43 and 52 do not exist), so do not generate them as a sequence.
 */
export const US_STATES: readonly (readonly [fips: string, usps: string, name: string])[] = [
${states.map(s => `    ${JSON.stringify([s.code, s.extra!.usps, s.name.en_US])},`).join("\n")}
]
`)
log("wrote", path.relative(PACK_DIR, OUT_JSONL), `${out.length} rows`, path.relative(PACK_DIR, OUT_GEN), { asOf: AS_OF, ...report })
