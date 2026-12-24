// Builds src/lib/rail-tracks.json: the track between every two stations that are neighbours on the rail network.
// Run once, by hand, when OSM or the station list changes (not part of dev/build):
//   bun run scripts/build-rail-tracks.ts <overpass.json>
// <overpass.json> is the answer of overpass-api.de to:
//   [out:json][timeout:180];way["railway"="rail"](29.4,34.2,33.4,35.9);out geom;
// (A box, not the IL area: the line to Yitzhak Navon crosses the Green Line, and the area query drops ~260 m of it.)
// The committed rail-tracks.json was built from that box query, downloaded 2026-12-21 (OSM base 18:15Z, 2279 ways).
// Station positions come from apps/api/src/data/rail-stations-geo.json (packages/stations has 3 wrong ones).
// Track data © OpenStreetMap contributors, ODbL.
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { cleanTracks } from "./clean-rail-tracks"

type LatLon = [number, number]
interface Way { nodes: number[]; geometry: { lat: number; lon: number }[]; tags?: Record<string, string> }
interface Station { id: string; lat: number; lon: number }

const here = dirname(fileURLToPath(import.meta.url))
const ways: Way[] = JSON.parse(readFileSync(process.argv[2]!, "utf8")).elements.filter((e: { type: string }) => e.type === "way")
const stations: Station[] = JSON.parse(readFileSync(join(here, "../../api/src/data/rail-stations-geo.json"), "utf8"))

function meters(a: LatLon, b: LatLon): number {
  const x = ((b[1] - a[1]) * Math.PI) / 180 * Math.cos((((a[0] + b[0]) / 2) * Math.PI) / 180)
  const y = ((b[0] - a[0]) * Math.PI) / 180
  return 6371000 * Math.hypot(x, y)
}

// The network: every OSM node on a track, linked to its neighbours along the way. Yard tracks are left out.
const at = new Map<number, LatLon>()
const links = new Map<number, { to: number; m: number }[]>()
const link = (a: number, b: number, m: number) => {
  if (!links.has(a)) links.set(a, [])
  links.get(a)!.push({ to: b, m })
}
for (const way of ways) {
  if (way.tags?.service === "yard") continue
  way.nodes.forEach((n, i) => at.set(n, [way.geometry[i]!.lat, way.geometry[i]!.lon]))
  for (let i = 1; i < way.nodes.length; i++) {
    const a = way.nodes[i - 1]!, b = way.nodes[i]!, m = meters(at.get(a)!, at.get(b)!)
    link(a, b, m)
    link(b, a, m)
  }
}

// Join every dead end to the nearest node of another way: within 25 m ahead of it (OSM ways that meet without sharing a node),
// or within 300 m when that node is a dead end too and both tracks point at each other (a piece missing from the download,
// like the ones the IL area drops). The direction check keeps the ends of two parallel tracks from joining sideways.
// ponytail: O(dead ends x nodes) scan, fine for one country; a real buffer stop that happens to face another one gets joined too.
const wayOf = new Map<number, number>()
ways.forEach((way, i) => { if (way.tags?.service !== "yard") for (const n of way.nodes) wayOf.set(n, i) })
const ahead = (end: number, to: number) => { // cos of the angle between "the track runs into end" and "end -> to"
  const [p, e, t] = [at.get(links.get(end)![0]!.to)!, at.get(end)!, at.get(to)!]
  const k = Math.cos((e[0] * Math.PI) / 180)
  const [ux, uy, vx, vy] = [(e[1] - p[1]) * k, e[0] - p[0], (t[1] - e[1]) * k, t[0] - e[0]]
  return (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1)
}
let joined = 0
for (const [n, next] of links) {
  if (next.length !== 1) continue
  let best = 0, bestM = Infinity
  for (const [m, p] of at) {
    if (m === n || wayOf.get(m) === wayOf.get(n) || next[0]!.to === m) continue
    const d = meters(at.get(n)!, p)
    if (d >= bestM) continue
    const gap = links.get(m)!.length === 1 && d < 300 && ahead(n, m) > 0.9 && ahead(m, n) > 0.9
    if (d < 2 || (d < 25 && ahead(n, m) > 0.5) || gap) { best = m; bestM = d }
  }
  if (best) { link(n, best, bestM); link(best, n, bestM); joined++ }
}

// A station owns every track node near it, so all its platforms count (underground stations sit ~120 m off their point).
// ponytail: a fixed radius; two stations closer than ~2 x 250 m would share nodes. The nearest pair today is ~2 km apart.
const owner = new Map<number, string>()
const zones = new Map<string, number[]>()
for (const s of stations) {
  const here: LatLon = [s.lat, s.lon]
  let nearest = Infinity
  for (const p of at.values()) nearest = Math.min(nearest, meters(here, p))
  const radius = Math.max(250, nearest + 100)
  const zone = [...at.keys()].filter((n) => meters(here, at.get(n)!) <= radius)
  zones.set(s.id, zone)
  for (const n of zone) owner.set(n, s.id)
}

// Smallest-first queue for the search below.
class Heap {
  private items: [number, number][] = []
  get size() { return this.items.length }
  push(item: [number, number]) {
    const a = this.items
    a.push(item)
    for (let i = a.length - 1; i > 0; ) {
      const up = (i - 1) >> 1
      if (a[up]![0] <= a[i]![0]) break
      ;[a[up], a[i]] = [a[i]!, a[up]!]
      i = up
    }
  }
  pop(): [number, number] {
    const a = this.items, top = a[0]!, last = a.pop()!
    if (a.length) {
      a[0] = last
      for (let i = 0; ; ) {
        const l = 2 * i + 1, r = l + 1
        let min = i
        if (l < a.length && a[l]![0] < a[min]![0]) min = l
        if (r < a.length && a[r]![0] < a[min]![0]) min = r
        if (min === i) break
        ;[a[min], a[i]] = [a[i]!, a[min]!]
        i = min
      }
    }
    return top
  }
}

// From each station, walk the tracks and stop at the first node of any other station: those stations are its neighbours.
const segments = new Map<string, { a: string; b: string; m: number; line: LatLon[] }>()
for (const s of stations) {
  const dist = new Map<number, number>(), from = new Map<number, number>(), heap = new Heap()
  for (const n of zones.get(s.id)!) { dist.set(n, 0); heap.push([0, n]) }
  while (heap.size) {
    const [d, n] = heap.pop()
    if (d > dist.get(n)!) continue
    const other = owner.get(n)
    if (other && other !== s.id) {
      const key = [s.id, other].sort().join("-")
      if (!segments.has(key) || segments.get(key)!.m > d) {
        const nodes = [n]
        while (from.has(nodes[0]!)) nodes.unshift(from.get(nodes[0]!)!)
        const line = nodes.map((x) => at.get(x)!)
        segments.set(key, { a: s.id, b: other, m: d, line })
      }
      continue
    }
    for (const { to, m } of links.get(n) ?? []) {
      if (d + m < (dist.get(to) ?? Infinity)) { dist.set(to, d + m); from.set(to, n); heap.push([d + m, to]) }
    }
  }
}

// Fewer points: drop the ones within 3 m of the straight line between their neighbours (Douglas-Peucker).
function simplify(line: LatLon[], tolerance = 3): LatLon[] {
  if (line.length < 3) return line
  const [a, b] = [line[0]!, line[line.length - 1]!]
  let worst = 0, index = 0
  const ab = meters(a, b)
  for (let i = 1; i < line.length - 1; i++) {
    const p = line[i]!
    const off = ab === 0 ? meters(a, p) : Math.abs(cross(a, b, p)) / ab
    if (off > worst) { worst = off; index = i }
  }
  if (worst <= tolerance) return [a, b]
  return [...simplify(line.slice(0, index + 1), tolerance).slice(0, -1), ...simplify(line.slice(index), tolerance)]
}
function cross(a: LatLon, b: LatLon, p: LatLon): number {
  const k = Math.cos((a[0] * Math.PI) / 180) * 111320, ky = 110540
  const [bx, by] = [(b[1] - a[1]) * k, (b[0] - a[0]) * ky], [px, py] = [(p[1] - a[1]) * k, (p[0] - a[0]) * ky]
  return bx * py - by * px
}
const round = (p: LatLon): LatLon => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]

const out = cleanTracks({
  source: "© OpenStreetMap contributors, ODbL",
  stations: Object.fromEntries(stations.map((s) => [s.id, [s.lat, s.lon]])),
  segments: [...segments.values()]
    .sort((x, y) => (x.a + x.b).localeCompare(y.a + y.b))
    .map((s) => ({ a: s.a, b: s.b, line: simplify(s.line).map(round) })),
})
writeFileSync(join(here, "../src/lib/rail-tracks.json"), JSON.stringify(out))
const alone = stations.filter((s) => !out.segments.some((g) => g.a === s.id || g.b === s.id))
console.log(`joined gaps ${joined}, segments ${out.segments.length}, points ${out.segments.reduce((n, s) => n + s.line.length, 0)}, stations with no neighbour: ${alone.map((s) => s.id).join(", ") || "none"}`)
