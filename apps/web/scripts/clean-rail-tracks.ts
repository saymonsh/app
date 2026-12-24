// The last step of build-rail-tracks.ts: makes the segments meet at the stations the way a train runs through them.
// Also runs on its own over the committed src/lib/rail-tracks.json (running it again changes nothing):
//   bun run scripts/clean-rail-tracks.ts
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import known from "./station-tracks.json"

type LatLon = [number, number]
export interface Tracks {
  source: string
  stations: Record<string, LatLon>
  segments: { a: string; b: string; line: LatLon[] }[]
}

export function meters(a: LatLon, b: LatLon): number {
  const x = (((b[1] - a[1]) * Math.PI) / 180) * Math.cos((((a[0] + b[0]) / 2) * Math.PI) / 180)
  const y = ((b[0] - a[0]) * Math.PI) / 180
  return 6371000 * Math.hypot(x, y)
}
/** How far the line a-b-c turns at b, in degrees: 0 straight on, 180 back the way it came. */
export function turn(a: LatLon, b: LatLon, c: LatLon): number {
  const k = Math.cos((b[0] * Math.PI) / 180)
  const [ux, uy, vx, vy] = [(b[1] - a[1]) * k, b[0] - a[0], (c[1] - b[1]) * k, c[0] - b[0]]
  return (Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) * 180) / Math.PI
}
const between = (a: LatLon, b: LatLon, share: number): LatLon => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]

/** The point of a line nearest to p within its first `reach` metres, and how far along the line it is. */
function nearest(p: LatLon, line: LatLon[], reach: number) {
  let best = { point: line[0]!, off: meters(p, line[0]!), along: 0 }
  let along = 0
  const k = Math.cos((p[0] * Math.PI) / 180)
  for (let i = 1; i < line.length && along < reach; i++) {
    const [a, b] = [line[i - 1]!, line[i]!]
    const [dx, dy] = [(b[1] - a[1]) * k, b[0] - a[0]]
    const share = Math.min(1, Math.max(0, ((p[1] - a[1]) * k * dx + (p[0] - a[0]) * dy) / (dx * dx + dy * dy || 1)))
    const point = between(a, b, share)
    const off = meters(p, point)
    if (off < best.off) best = { point, off, along: along + share * meters(a, b) }
    along += meters(a, b)
  }
  return best
}

/** The line without its first `m` metres. */
function without(line: LatLon[], m: number): LatLon[] {
  for (let i = 1; i < line.length; i++) {
    const step = meters(line[i - 1]!, line[i]!)
    if (m < step) return [between(line[i - 1]!, line[i]!, m / step), ...line.slice(i)]
    m -= step
  }
  return line.slice(-1)
}
const length = (line: LatLon[]) => line.slice(1).reduce((m, p, i) => m + meters(line[i]!, p), 0)

/** The track over the gap between the starts of two lines, from the first to the second: straight, or an even curve. */
function bridge([a, a2]: LatLon[], [b, b2]: LatLon[]): LatLon[] | undefined {
  if (!a || !a2 || !b || !b2 || meters(a, b) < 1) return undefined
  const [out, into] = [turn(a2, a, b), turn(a, b, b2)]
  if (out > 60 || into > 60) return undefined
  if (out + into < 15) return [a, b]
  // A curve that leaves each line in its own direction, bent over a third of the gap at either end.
  const third = meters(a, b) / 3
  const [c, d] = [between(a, a2, -third / meters(a, a2)), between(b, b2, -third / meters(b, b2))]
  return Array.from({ length: 9 }, (_, i) => {
    const t = i / 8
    const [ac, cd, db] = [between(a, c, t), between(c, d, t), between(d, b, t)]
    return between(between(ac, cd, t), between(cd, db, t), t)
  })
}

/** The smallest turn at `place` with which a train on line `i` can run on along another line; 0 when it ends there. */
function straightest(place: LatLon, lines: LatLon[][], i: number): number {
  const next = (line: LatLon[]) => without(line, nearest(place, line, 800).along + 30)[0]!
  const turns = lines.filter((_, j) => j !== i).map((line) => turn(next(lines[i]!), place, next(line)))
  // More than this is a line that ends here, or where trains turn back.
  return Math.min(...turns.filter((d) => d < 150), 180) % 180
}
const round = (p: LatLon): LatLon => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]

type Segments = Tracks["segments"]
const knownTracks = known.stations as unknown as Record<string, { to: string; line: LatLon[] }[]>
const SPLIT = "1220"
const VALLEY = "1220v"

/** HaMifratz Central as two places, one on each line, since no point is on the tracks of both. */
function splitStation(segments: Segments): Segments {
  const name = (id: string, other: string) =>
    id === SPLIT && other !== VALLEY && other !== "2100" && knownTracks[VALLEY]!.some((x) => x.to === other) ? VALLEY : id
  const split = segments
    .filter((s) => ![s.a, s.b].includes(SPLIT) || ![s.a, s.b].includes(VALLEY))
    .map((s) => ({ ...s, a: name(s.a, s.b), b: name(s.b, s.a) }))
  // Both lines share the track to Haifa Center, up to the fork before the station.
  const shared = split.find((s) => [s.a, s.b].includes(SPLIT) && [s.a, s.b].includes("2100"))
  const done = split.some((s) => [s.a, s.b].includes(VALLEY) && [s.a, s.b].includes("2100"))
  if (shared && !done)
    split.push({ ...shared, a: shared.a === SPLIT ? VALLEY : shared.a, b: shared.b === SPLIT ? VALLEY : shared.b })
  return split
}

export function cleanTracks(tracks: Tracks): Tracks {
  // The shortest way over the tracks may turn back at a switch, which only a shunting train does: not a way between stations.
  let segments = tracks.segments.filter(({ line }) =>
    line.every((p, i) => !line[i - 1] || !line[i + 1] || turn(line[i - 1]!, p, line[i + 1]!) < 120),
  )
  const stations = { ...tracks.stations }
  const at = (id: string) => segments.filter((s) => s.a === id || s.b === id)
  const joins = (x: string, y: string) => (s: { a: string; b: string }) => (s.a === x && s.b === y) || (s.a === y && s.b === x)
  if (stations[SPLIT]) segments = splitStation(segments)
  for (const id of Object.keys(stations)) {
    if (id in knownTracks) continue
    // Every line away from the station. Each starts at some track node up to ~250 m from it, on either side: one that
    // starts on the far side runs back past the station, and joined to the line that came in it drew a zigzag.
    const lines = at(id).map((s) => ({ s, line: s.a === id ? s.line : [...s.line].reverse() }))
    if (!lines.length) continue
    // Where the station is on the track: the nearest point to it on one of its lines, or on the gap between two that meet.
    const tracksHere: { track: LatLon[]; ends: number[] }[] = lines.map(({ line }) => ({ track: line, ends: [] }))
    lines.forEach((one, i) =>
      lines.slice(i + 1).forEach((other, j) => {
        const track = bridge(one.line, other.line)
        if (track) tracksHere.push({ track, ends: [i, i + 1 + j] })
      }),
    )
    const found = tracksHere
      .map((way) => ({ ...way, ...nearest(stations[id]!, way.track, 800) }))
      // At the end of a line nothing runs past the station: the line is drawn on to the station itself.
      .filter(({ along }) => along > 0)
      .map((way) => ({
        ...way,
        corner: Math.max(
          ...lines.map((_, i) =>
            straightest(
              way.point,
              lines.map(({ line }) => line),
              i,
            ),
          ),
        ),
      }))
      // First of all no line may come in at a sharp corner; then, the nearer the better.
      .sort((x, y) => Number(x.corner > 45) - Number(y.corner > 45) || x.off - y.off)[0]
    const place = found?.point ?? stations[id]!
    // The two that meet here first; any other then leaves in the direction of the straightest of them.
    const ends = found?.ends ?? []
    const main: LatLon[][] = []
    for (const i of [...ends, ...lines.keys()].filter((n, at, all) => all.indexOf(n) === at)) {
      const { s, line } = lines[i]!
      const { along, off } = nearest(place, line, 800)
      // Onto a parallel track at a slant, not sideways.
      const rest = without(line, along > 0 ? along + off * 8 : 0)
      const side = ends.indexOf(i)
      const from = main.reduce<LatLon[] | undefined>(
        (best, one) => (rest[0] && (!best || turn(one[1]!, place, rest[0]) < turn(best[1]!, place, rest[0])) ? one : best),
        undefined,
      )
      const gap =
        side < 0
          ? (from && bridge([place, from[1]!], rest)) || []
          : without(side ? found!.track : [...found!.track].reverse(), side ? found!.along : length(found!.track) - found!.along)
      const joined = [place, ...gap, ...rest].map(round).filter((p, n, all) => !n || meters(all[n - 1]!, p) > 1.5)
      if (side >= 0) main.push(joined)
      segments = segments.map((x) => (x === s ? { ...s, line: s.a === id ? joined : [...joined].reverse() } : x))
    }
    stations[id] = round(place)
  }
  for (const [id, lines] of Object.entries(knownTracks))
    for (const { to, line } of lines) {
      if (!segments.some(joins(id, to))) continue
      stations[id] = line[0]!
      segments = segments.map((s) => {
        if (!joins(id, to)(s)) return s
        const old = s.a === id ? s.line : [...s.line].reverse()
        const { along, off } = nearest(line.at(-1)!, old, 2000)
        const joined = [...line, ...without(old, along + off * 8)]
          .map(round)
          .filter((p, n, all) => !n || meters(all[n - 1]!, p) > 1.5)
        return { ...s, line: s.a === id ? joined : joined.reverse() }
      })
    }
  // A way over from one line's platforms to the other's, for a change there.
  if (stations[SPLIT] && stations[VALLEY]) segments.push({ a: SPLIT, b: VALLEY, line: [stations[SPLIT], stations[VALLEY]] })
  return { ...tracks, stations, segments }
}

if (import.meta.main) {
  const file = join(dirname(fileURLToPath(import.meta.url)), "../src/lib/rail-tracks.json")
  const before: Tracks = JSON.parse(readFileSync(file, "utf8"))
  const after = cleanTracks(before)
  writeFileSync(process.argv[2] ?? file, JSON.stringify(after))
  const moved = Object.entries(before.stations).map(([id, p]) => Math.round(meters(p, after.stations[id]!)))
  console.log(
    `segments ${before.segments.length} -> ${after.segments.length}, stations moved onto the track by up to ${Math.max(...moved)} m`,
  )
}
