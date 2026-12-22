// Cuts the background map (.map/<date>.pmtiles) into the parts that src/lib/map-file.ts reads, in public/map/<date>.
// Runs before dev/build; both folders are gitignored. To make the file, with the pmtiles tool (github.com/protomaps/go-pmtiles):
//   pmtiles extract https://build.protomaps.com/<date>.pmtiles .map/<date>.pmtiles --bbox=34.2,29.45,35.95,33.35 --maxzoom=14
// Protomaps keeps only recent builds, so a new file usually means a new MAP_DATE. Data © OpenStreetMap contributors, ODbL.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { MAP_DATE, PART } from "../src/lib/map-file"

const source = resolve(import.meta.dir, `../.map/${MAP_DATE}.pmtiles`)
const maps = resolve(import.meta.dir, "../public/map")
const target = resolve(maps, MAP_DATE)

if (!existsSync(source)) {
  console.warn(`map: ${source} is missing, so the ride map has no background (see scripts/build-map.ts)`)
} else {
  const file = readFileSync(source)
  const count = Math.ceil(file.length / PART)
  if (existsSync(target) && readdirSync(target).length === count) {
    console.log(`map: ${count} parts are ready`)
  } else {
    rmSync(maps, { recursive: true, force: true }) // the parts of an older map
    mkdirSync(target, { recursive: true })
    for (let n = 0; n < count; n++) writeFileSync(resolve(target, `${n}.bin`), file.subarray(n * PART, (n + 1) * PART))
    console.log(`map: wrote ${count} parts`)
  }
}
