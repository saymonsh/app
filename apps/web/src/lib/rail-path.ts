import tracks from "@/lib/rail-tracks.json"
import type { Train } from "@/lib/api/types"
import { leave, reach, trackPlace, type Ride } from "@/lib/ride"
import type { NaiveTime } from "@/lib/time"

// Where to draw the train on the map: on the track between its last stop and the next one, by the expected times from ride.ts.
// Tracks come from scripts/build-rail-tracks.ts (© OpenStreetMap contributors, ODbL).
// ponytail: between two stops the train speeds up, runs at one even speed and slows down; the line's speed limits are not known.

export type LatLon = [number, number]

const stations = tracks.stations as unknown as Record<string, LatLon>
const next = new Map<string, { to: string; m: number; line: LatLon[] }[]>()
for (const s of tracks.segments) {
  const line = s.line as unknown as LatLon[],
    m = length(line)
  if (!next.has(s.a)) next.set(s.a, [])
  if (!next.has(s.b)) next.set(s.b, [])
  next.get(s.a)!.push({ to: s.b, m, line })
  next.get(s.b)!.push({ to: s.a, m, line: [...line].reverse() })
}

export function meters(a: LatLon, b: LatLon): number {
  const x = (((b[1] - a[1]) * Math.PI) / 180) * Math.cos((((a[0] + b[0]) / 2) * Math.PI) / 180)
  const y = ((b[0] - a[0]) * Math.PI) / 180
  return 6371000 * Math.hypot(x, y)
}

function length(line: LatLon[]): number {
  let m = 0
  for (let i = 1; i < line.length; i++) m += meters(line[i - 1]!, line[i]!)
  return m
}

export function stationPoint(id: string): LatLon | undefined {
  return stations[id]
}

/** The track from station a to station b: the shortest way over the station-to-station segments.
 *  A straight line when the network has no way between them; undefined for an unknown station. */
export function legPath(a: string, b: string): LatLon[] | undefined {
  const from = stations[a],
    to = stations[b]
  if (!from || !to) return undefined
  if (a === b) return [from]
  // ponytail: Dijkstra with a linear scan for the nearest open station; 69 stations, so no heap is needed.
  const dist = new Map([[a, 0]]),
    via = new Map<string, { at: string; line: LatLon[] }>(),
    done = new Set<string>()
  for (;;) {
    let here: string | undefined
    for (const [id, d] of dist) if (!done.has(id) && (here === undefined || d < dist.get(here)!)) here = id
    if (here === undefined || here === b) break
    done.add(here)
    for (const step of next.get(here) ?? []) {
      const d = dist.get(here)! + step.m
      if (d < (dist.get(step.to) ?? Infinity)) {
        dist.set(step.to, d)
        via.set(step.to, { at: here, line: step.line })
      }
    }
  }
  if (!via.has(b)) return [from, to]
  // Each segment starts and ends at its stations' own points, so the line passes through every station on the way.
  const path: LatLon[] = [to]
  for (let id = b; id !== a; id = via.get(id)!.at) path.unshift(...via.get(id)!.line.slice(0, -1))
  return path
}

/** The line between two stops of a ride: along the track, or straight across a walk between two stations. */
export function rideLeg(here: { place: string }, ahead: { place: string; walk: boolean }) {
  if (!ahead.walk) return legPath(here.place, ahead.place)
  const a = stationPoint(here.place),
    b = stationPoint(ahead.place)
  return a && b ? [a, b] : undefined
}

/** The whole trip as one line, with how far along it (in metres) each point and each stop is. */
export interface RidePath {
  line: LatLon[]
  at: number[]
  stops: number[]
}

export function ridePath(ride: Ride): RidePath {
  const first = ride.stops[0] && stationPoint(ride.stops[0].place)
  const path: RidePath = { line: first ? [first] : [], at: first ? [0] : [], stops: [0] }
  ride.stops.slice(1).forEach((ahead, i) => {
    for (const p of rideLeg(ride.stops[i]!, ahead) ?? []) {
      const last = path.line.at(-1)
      const m = last ? meters(last, p) : 0
      if (last && m === 0) continue
      path.at.push((path.at.at(-1) ?? 0) + m)
      path.line.push(p)
    }
    path.stops.push(path.at.at(-1) ?? 0)
  })
  return path
}

/** A passenger train's usual speeding up and braking, in m/s². */
const ACCEL = 0.5

/** The share of the way covered after `t` of a leg of `way` metres that takes `total`: from standing, up to speed, and back to standing. */
export function travelled(t: number, total: number, way: number): number {
  if (t <= 0) return 0
  if (t >= total) return 1
  if (t > total / 2) return 1 - travelled(total - t, total, way)
  // The speed that covers the way in time with this acceleration; when none does, speed up to the middle.
  const seconds = total / 1000
  const spare = (ACCEL * seconds) ** 2 - 4 * ACCEL * way
  const ramp = spare > 0 ? ((ACCEL * seconds - Math.sqrt(spare)) / 2 / ACCEL) * 1000 : total / 2
  return (t < ramp ? (t * t) / (2 * ramp) : t - ramp / 2) / (total - ramp)
}

/** How far along the path the train is, in metres. Undefined on a stretch between stations that are not on the map. */
export function trainMeters(ride: Ride, path: RidePath, now: NaiveTime): number | undefined {
  const { stop } = ride.train
  const here = ride.stops[stop],
    ahead = ride.stops[stop + 1]
  if (!here || !stationPoint(here.place)) return undefined
  const from = path.stops[stop]!
  if (ride.status.kind !== "moving" || !ahead) return from
  if (!stationPoint(ahead.place)) return undefined
  const start = leave(here),
    total = reach(ahead) - start,
    way = path.stops[stop + 1]! - from
  // A walk between two stations goes at one pace.
  if (ahead.walk) return from + way * Math.min(1, Math.max(0, (now - start) / Math.max(1, total)))
  return from + way * travelled(now - start, total, way)
}

/** The fastest a train is drawn when it makes up for a new delay, in m/s (160 km/h). */
const TOP_SPEED = 160 / 3.6
/** Further off than this it is put in its place at once: easing there would take many minutes. */
const FAR_OFF_M = 10_000

/**
 * Where to draw a train that was drawn at `shown`, when by the latest delay it is at `target`, having been at `before`
 * `seconds` ago. A new delay moves the target at once; the train gets there the way a train would. Behind, it runs
 * faster; ahead, it slows down until the target catches up. It never goes back.
 */
export function easeTrain(shown: number, target: number, before: number, seconds: number): number {
  const gap = target - shown
  if (Math.abs(gap) > FAR_OFF_M) return target
  // How far the train itself went, without a jump of the target.
  const ran = Math.min(Math.max(0, target - before), TOP_SPEED * seconds)
  if (gap < 0) return shown + ran * 0.4
  const extra = Math.min(15, gap / 4) * seconds
  return Math.min(target, shown + Math.max(ran, Math.min(ran + extra, TOP_SPEED * seconds)))
}

/** How long a train that is behind its place still stands at a stop, in seconds. */
const CATCH_UP_STAND = 40

/** The stop the drawn train last came to, and when, in milliseconds. */
export interface Call {
  m: number
  time: number
}

/**
 * Keeps a train that catches up from running through a stop: moving from `shown` to `next`, it halts at the first stop
 * on the way and stands there. `call` is what this gave the last time.
 */
export function callAtStops(shown: number, next: number, stops: number[], call: Call | undefined, time: number) {
  if (call && shown === call.m && time - call.time < CATCH_UP_STAND * 1000) return { shown, call }
  const stop = stops.find((m) => m > shown && m <= next)
  return stop === undefined ? { shown: next, call } : { shown: stop, call: { m: stop, time } }
}

/** The part of the path between two distances along it. */
export function pathPart({ line, at }: RidePath, from: number, to: number): LatLon[] {
  const point = (m: number): LatLon => {
    const i = at.findIndex((d) => d >= m)
    if (i <= 0) return line[i === 0 ? 0 : line.length - 1]!
    const a = line[i - 1]!,
      b = line[i]!,
      share = (m - at[i - 1]!) / (at[i]! - at[i - 1]!)
    return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]
  }
  return [point(from), ...line.filter((_, i) => at[i]! > from && at[i]! < to), point(to)]
}

/** The track a train covers without the rider: from where it starts to where they get on, and from where they get off to its end. */
export function restOfRun(train: Train): LatLon[][] {
  const run = train.routeStations.map((s) => s.stationId)
  const on = run.indexOf(train.originStationId)
  const off = run.indexOf(train.destinationStationId)
  if (on === -1 || off === -1) return []
  const track = (ids: string[]) => {
    const known = ids.map((id) => trackPlace(train, id)).filter(stationPoint)
    return known.slice(1).flatMap((id, i) => legPath(known[i]!, id)!)
  }
  // A train that now ends early goes no further than that.
  return [run.slice(0, on + 1), run.slice(off, run.lastIndexOf(train.lastStopId) + 1)]
    .map(track)
    .filter((line) => line.length > 0)
}

/** The ride's legs for drawing: the line, and whether it is walked. */
export const rideLegs = (ride: Ride) =>
  ride.stops.slice(1).map((ahead, i) => ({ line: rideLeg(ride.stops[i]!, ahead) ?? [], walk: ahead.walk }))
