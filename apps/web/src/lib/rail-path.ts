import tracks from "@/lib/rail-tracks.json"
import type { Ride } from "@/lib/ride"

// Where to draw the train on the map: on the track between its last stop and the next one, at the time fraction from ride.ts.
// Tracks come from scripts/build-rail-tracks.ts (© OpenStreetMap contributors, ODbL).
// ponytail: the time fraction is used as a distance fraction, so the train moves at one even speed along each leg.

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
  // Each segment starts and ends near its stations (underground platforms sit up to ~120 m off the station point),
  // so every station point on the way goes in before its segment: the line passes through each station.
  const path: LatLon[] = [to]
  for (let id = b; id !== a; id = via.get(id)!.at) path.unshift(stations[via.get(id)!.at]!, ...via.get(id)!.line)
  return path
}

/** The point at a share of the way along a line, by distance. */
export function pointAlong(line: LatLon[], fraction: number): LatLon {
  let left = length(line) * Math.min(1, Math.max(0, fraction))
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!,
      b = line[i]!,
      m = meters(a, b)
    if (left <= m && m > 0) return [a[0] + ((b[0] - a[0]) * left) / m, a[1] + ((b[1] - a[1]) * left) / m]
    left -= m
  }
  return line[line.length - 1]!
}

/** The line between two stops of a ride: along the track, or straight across a walk between two stations. */
export function rideLeg(here: { stationId: string }, ahead: { stationId: string; walk: boolean }) {
  if (!ahead.walk) return legPath(here.stationId, ahead.stationId)
  const a = stationPoint(here.stationId),
    b = stationPoint(ahead.stationId)
  return a && b ? [a, b] : undefined
}

/** Where the train is on the map now, and the track it is on (empty when it stands at a station). */
export function trainOnMap(ride: Ride): { at: LatLon; track: LatLon[] } | undefined {
  const { stop, fraction } = ride.train
  const here = ride.stops[stop],
    ahead = ride.stops[stop + 1]
  if (!here) return undefined
  if (!ahead || fraction <= 0) {
    const at = stationPoint(here.stationId)
    return at && { at, track: [] }
  }
  const track = rideLeg(here, ahead)
  return track && { at: pointAlong(track, fraction), track }
}

/** The ride's legs for drawing: the line, whether it is walked, and whether the train is already past it. */
export const rideLegs = (ride: Ride) =>
  ride.stops
    .slice(1)
    .map((ahead, i) => ({ line: rideLeg(ride.stops[i]!, ahead) ?? [], walk: ahead.walk, passed: i < ride.train.stop }))
