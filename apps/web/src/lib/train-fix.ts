import type { RouteItem, Train } from "@/lib/api/types"
import { fromRunStart, rideProgress } from "@/lib/ride"
import { meters, ridePath, stationPoint, trainMeters, type LatLon, type RidePath } from "@/lib/rail-path"
import type { NaiveTime } from "@/lib/time"

// From where a train's GPS says it is to how late it runs. The ride is drawn from expected times (ride.ts), so a measured
// place is turned into the lateness that puts the train there at that moment: the list, the headline and the map then
// agree, the train keeps moving between one place and the next, and without a GPS place all goes on by the timetable.

export interface TrainFix {
  /** When it was measured (epoch ms) */
  at: number
  lat: number
  lon: number
  /** km/h */
  speed: number
  /** At the very same coordinates minutes before: standing, or a GPS that is stuck */
  still: boolean
}

/** What a train's latest usable place says. */
export interface Drift {
  /** Later than the railway's delay by this much, in milliseconds; negative when ahead of it. */
  ms: number
  /** The railway's delay it was worked out with, in minutes. */
  delay: number
  /** When the place was measured */
  at: NaiveTime
}

/** A place older than this is not used. */
export const FIX_MAX_AGE_MS = 3 * 60_000
/** Further off the train's track than this the place is wrong (the tracks are within 41 m in 99 of 100). */
const OFF_TRACK_M = 100
/** A train this near a stop may be standing at it: the GPS is somewhere along a train of up to 300 m. */
const AT_STOP_M = 300
/** Close enough: the times are not moved for less. */
const NEAR_M = 60
/** Lateness beyond the railway's delay that is still believed, and in what steps it is looked for. */
const EARLIEST_MS = -3 * 60_000
const LATEST_MS = 15 * 60_000
const STEP_MS = 5_000
/** For a train that has not moved from a stop: longer than this and it is likelier the GPS that stands. */
const LATEST_STANDING_MS = 3 * 60_000
/** Jerusalem Navon is deep underground: trains keep its place as their GPS until they are out of the tunnel, minutes later. */
const NO_GPS_STATION = "680"

/** How far along the path the place may be: more than one where the run passes the same track twice. */
function placesOn({ line, at }: RidePath, [lat, lon]: LatLon): number[] {
  const places: { m: number; off: number }[] = []
  const east = Math.cos((lat * Math.PI) / 180)
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!
    const b = line[i]!
    const dx = (b[1] - a[1]) * east
    const dy = b[0] - a[0]
    const share = Math.min(1, Math.max(0, ((lon - a[1]) * east * dx + (lat - a[0]) * dy) / (dx * dx + dy * dy || 1)))
    const off = meters([lat, lon], [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share])
    if (off > OFF_TRACK_M) continue
    const m = at[i - 1]! + (at[i]! - at[i - 1]!) * share
    // One place for each pass: the nearest point of the stretch in reach.
    const last = places.at(-1)
    if (last && m - last.m < 4 * OFF_TRACK_M) {
      if (off < last.off) places[places.length - 1] = { m, off }
    } else places.push({ m, off })
  }
  return places.map((p) => p.m)
}

/**
 * How much later than its delay `train` runs, by a place measured at `time`: of the values that put it there, the one
 * nearest to `before`. Undefined when the place cannot be right, or says nothing (the train has ended its run).
 */
export function driftOf(train: Train, fix: TrainFix, time: NaiveTime, before = 0): number | undefined {
  if (meters([fix.lat, fix.lon], stationPoint(NO_GPS_STATION)!) < AT_STOP_M) return undefined
  const run = fromRunStart(train) ?? train
  const rideWith = (drift: number) => rideProgress({ trains: [{ ...run, drift }] } as RouteItem, time)
  const path = ridePath(rideWith(0))
  const places = placesOn(path, [fix.lat, fix.lon])
  if (places.length === 0) return undefined
  const stopNear = places.some((m) => path.stops.some((stop) => Math.abs(stop - m) < AT_STOP_M))
  // Stuck: at the same point as minutes ago although it has a speed, or with none far from any stop.
  if (fix.still && (fix.speed > 0 || !stopNear)) return undefined

  let best: { drift: number; off: number } | undefined
  for (let drift = EARLIEST_MS; drift <= LATEST_MS; drift += STEP_MS) {
    const ride = rideWith(drift)
    if (ride.status.kind === "arrived") continue
    const drawn = trainMeters(ride, path, time)
    if (drawn === undefined) continue
    const off = Math.max(NEAR_M, Math.min(...places.map((m) => Math.abs(m - drawn))))
    if (!best || off < best.off || (off === best.off && Math.abs(drift - before) < Math.abs(best.drift - before)))
      best = { drift, off }
  }
  // A train standing at a stop is drawn at its middle, the GPS may be at its end.
  if (!best || best.off >= AT_STOP_M || (fix.still && best.drift > LATEST_STANDING_MS)) return undefined
  return best.drift
}

/**
 * The drift to go on with when the railway's delay has become `delay`: what the GPS had already shown is not added
 * again when the railway reports it later.
 */
export function driftNow(drift: Drift | undefined, delay: number): number {
  if (!drift) return 0
  const added = Math.max(0, delay - drift.delay) * 60_000
  return drift.ms > 0 ? Math.max(0, drift.ms - added) : drift.ms
}
