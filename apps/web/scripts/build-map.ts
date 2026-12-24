// Cuts the background map (.map/<date>.pmtiles) into the parts that src/lib/map-file.ts reads, in public/map/<date>.
// Runs before dev/build; both folders are gitignored. The file is too big for the code branches, so a checkout without it downloads it
// from this repository's map-data branch (Protomaps keeps only recent builds). A build that cannot get the right file fails;
// dev (--optional) only warns, so it still starts with no network.
//
// A new map, with the pmtiles tool (github.com/protomaps/go-pmtiles) and a <date> that Protomaps still has:
//   pmtiles extract https://build.protomaps.com/<date>.pmtiles .map/<date>.pmtiles --bbox=34.2,29.45,35.95,33.35 --maxzoom=14
// add the file to the map-data branch (keep the old one while a deployed branch uses it; GitHub's limit is 100 MB a file),
// then set MAP_DATE in src/lib/map-file.ts and SHA256 here (sha256sum). Data © OpenStreetMap contributors, ODbL.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { MAP_DATE, PART } from "../src/lib/map-file"

const SHA256 = "928718fb9cf4de5e1f123cfa87208addea5f8c2939425176413d61dc2f036a2d"
const url = `https://raw.githubusercontent.com/saymonsh/app/map-data/${MAP_DATE}.pmtiles`

const source = resolve(import.meta.dir, `../.map/${MAP_DATE}.pmtiles`)
const maps = resolve(import.meta.dir, "../public/map")
const target = resolve(maps, MAP_DATE)

function check(file: Buffer, from: string) {
  const sha = createHash("sha256").update(file).digest("hex")
  if (sha !== SHA256) throw new Error(`${from} is not the expected file (sha256 ${sha}, expected ${SHA256})`)
  return file
}

async function download() {
  console.log(`map: downloading ${url}`)
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) })
      if (!res.ok) throw new Error(`${url} answered ${res.status}`)
      const file = check(Buffer.from(await res.arrayBuffer()), url)
      mkdirSync(dirname(source), { recursive: true })
      writeFileSync(`${source}.tmp`, file) // renamed when whole, so a stopped run leaves no half file
      renameSync(`${source}.tmp`, source)
      return file
    } catch (error) {
      if (attempt === 3) throw error
      await Bun.sleep(attempt * 2000)
    }
  }
}

try {
  const file = existsSync(source) ? check(readFileSync(source), source) : await download()
  const count = Math.ceil(file.length / PART)
  if (existsSync(target) && readdirSync(target).length === count) {
    console.log(`map: ${count} parts are ready`)
  } else {
    rmSync(maps, { recursive: true, force: true }) // the parts of an older map
    mkdirSync(target, { recursive: true })
    for (let n = 0; n < count; n++) writeFileSync(resolve(target, `${n}.bin`), file.subarray(n * PART, (n + 1) * PART))
    console.log(`map: wrote ${count} parts`)
  }
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  if (process.argv.includes("--optional")) {
    console.warn(`map: the ride map has no background: ${reason}`)
  } else {
    console.error(`map: cannot build without the ride map's background: ${reason} (see scripts/build-map.ts)`)
    process.exit(1)
  }
}
