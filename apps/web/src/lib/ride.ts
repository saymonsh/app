import type { RouteItem, Train } from "@/lib/api/types"
import { addDays, addMinutes, isSameDay, naiveFromParts, dateKey, type NaiveTime } from "@/lib/time"

// Where a rider is on a trip, worked out from the timetable and the live delay (refreshed with the search results).
// The position between two stations is interpolated by time; where the train's GPS is known, its times are first moved
// by `drift` so that the place they give is the measured one (see train-fix.ts).

export type StopState = "passed" | "current" | "next" | "upcoming"

export interface RideStop {
  stationId: string
  /** The station's id in rail-tracks.json (see `trackPlace`). */
  place: string
  trainNumber: number
  /** Scheduled times; null where the trip starts (no arrival) or ends (no departure). */
  arrival: NaiveTime | null
  departure: NaiveTime | null
  /** Expected times: scheduled plus the delay of the train that serves that side of the stop. */
  expectedArrival: NaiveTime | null
  expectedDeparture: NaiveTime | null
  delay: number
  platform: number
  isChange: boolean
  /** Reached on foot from the stop before (a change between two stations), not along the track. */
  walk: boolean
  /** A change the delays leave no time for: the next train is expected to leave before this one gets in. */
  missed: boolean
  state: StopState
}

export type RideStatus =
  | { kind: "waiting"; minutes: number }
  | { kind: "atStation"; stop: number; minutes: number }
  | { kind: "moving"; stop: number; minutes: number }
  | { kind: "missedChange"; stop: number }
  | { kind: "arrived" }

export interface Ride {
  stops: RideStop[]
  status: RideStatus
  /** Where the train is drawn: on the line from stops[stop] toward the next stop, 0 = at stops[stop]. By expected time. */
  train: { stop: number; fraction: number }
}

const VALLEY_LINE = ["1240", "1250", "1260", "1280"]
/** Where a train calls on the map: the station, but HaMifratz Central has a place of its own for the Valley line's platforms. */
export const trackPlace = (train: Pick<Train, "routeStations">, id: string) =>
  id === "1220" && train.routeStations?.some((s) => VALLEY_LINE.includes(s.stationId)) ? "1220v" : id

/** How long a train stands at a stop, and one that is late: 50 to 75 seconds were measured, 40 to 50 on late trains. */
const STAND_MS = 60_000
const LATE_STAND_MS = 40_000
/** A train making up time covers a leg in no less than this share of its planned time. */
const HURRY = 0.8

const HALF_DAY = 12 * 60 * 60_000

type Draft = Omit<RideStop, "state">

/**
 * The same trip in a newer search result: the same train numbers (its id) on the same day, or — when a train number
 * changes — the same planned start between the same stations. Ids repeat every day, so the day always counts.
 */
export const sameTrip = (a: RouteItem, b: RouteItem) =>
  isSameDay(a.departureTime, b.departureTime) &&
  (a.id === b.id ||
    (a.departureTime === b.departureTime &&
      a.trains[0]?.originStationId === b.trains[0]?.originStationId &&
      a.trains.at(-1)?.destinationStationId === b.trains.at(-1)?.destinationStationId))

/**
 * Names a stop across refreshes by its station and planned time: indexes move when a stop before it is cancelled, and
 * a train can get a new number on the way.
 */
export const stopKey = (s: Pick<RideStop, "stationId" | "arrival" | "departure">) => `${s.stationId}@${s.arrival ?? s.departure}`

type Times = Pick<RideStop, "expectedArrival" | "expectedDeparture">
/** When the train is expected in at a stop (where the trip starts: when it leaves). */
export const reach = (s: Times) => (s.expectedArrival ?? s.expectedDeparture) as NaiveTime
/** When it is expected out. Leaving never comes before arriving: a missed change keeps the rider at the station. */
export const leave = (s: Times) => Math.max(s.expectedDeparture ?? 0, s.expectedArrival ?? 0) as NaiveTime

/** Where a train was when its delay changed: at a stop, or due at it no sooner than `reach`. */
export interface Hold {
  key: string
  at: boolean
  reach: NaiveTime
}

/**
 * What to keep of a ride whose delay has just changed, for `rideProgress`: a train standing at a stop stays there, and
 * one on its way to a stop still calls at it, also when by the new delay it should have left already.
 */
export function holdRide(ride: Ride | undefined, now: NaiveTime): Hold | null {
  if (!ride || (ride.status.kind !== "atStation" && ride.status.kind !== "moving")) return null
  const stop = ride.stops[ride.status.stop]!
  if (stop.walk) return null
  const at = ride.status.kind === "atStation"
  return { key: stopKey(stop), at, reach: at ? reach(stop) : now + HURRY * (reach(stop) - now) }
}

/** The next time a stop is reached or left, when what the ride shows changes. */
export function nextChange(ride: Ride, now: NaiveTime): NaiveTime | undefined {
  const ahead = ride.stops.flatMap((s) => [reach(s), leave(s)]).filter((time) => time > now)
  return ahead.length ? Math.min(...ahead) : undefined
}

/** Whole minutes left, rounded up: under a minute still reads "1", never "0". */
const minutesBetween = (from: NaiveTime, to: NaiveTime) => Math.max(0, Math.ceil((to - from) / 60_000))

/**
 * `left`: the last stop the rider has already been seen leaving, as a `stopKey` (kept by the caller between refreshes). A delay that
 * grows afterwards moves the times of the stops ahead, but does not take the train back past that stop.
 * `hold`: where the train was when its delay last changed (see `holdRide`).
 */
export function rideProgress(route: RouteItem, now: NaiveTime, leftKey: string | null = null, hold: Hold | null = null): Ride {
  const drafts: Draft[] = []
  // A train that ends early never reaches the station the next one leaves from.
  let endedEarly = false

  route.trains.forEach((train, index) => {
    const shift = (time: NaiveTime | null, delay: number) => (time === null ? null : addMinutes(time, delay) + (train.drift ?? 0))
    // Whether a change is missed goes by the railway's own delay: the GPS place is good to a minute or so, too little to say it.
    const officialDeparture = addMinutes(train.departureTime, train.delay)
    const first: Draft = {
      stationId: train.originStationId,
      place: trackPlace(train, train.originStationId),
      trainNumber: train.trainNumber,
      arrival: null,
      departure: train.departureTime,
      expectedArrival: null,
      expectedDeparture: shift(train.departureTime, train.delay),
      delay: train.delay,
      platform: train.originPlatform,
      isChange: index > 0,
      walk: false,
      missed: false,
    }
    const previous = drafts[drafts.length - 1]
    const officialArrival = previous && previous.arrival !== null ? addMinutes(previous.arrival, previous.delay) : 0
    if (index > 0 && previous && previous.stationId === first.stationId) {
      // A change at one station: arrive on the last train, leave on this one.
      Object.assign(previous, {
        departure: first.departure,
        expectedDeparture: first.expectedDeparture,
        platform: first.platform,
        delay: first.delay,
        isChange: true,
        missed: endedEarly || officialArrival > officialDeparture,
        trainNumber: train.trainNumber,
      })
    } else {
      // A change between two stations (walk over): both ends are marked.
      // ponytail: the walk itself is not timed; it only has to take more than no time (the next train leaves after this one gets in).
      if (previous)
        Object.assign(previous, {
          isChange: true,
          missed: endedEarly || officialArrival >= officialDeparture,
        })
      drafts.push({ ...first, walk: index > 0 })
    }

    // A train that now ends early (the API's last stop is one of its stops) ends the ride there.
    const end = train.isLastStopChanged ? train.stopStations.findIndex((s) => s.stationId === train.lastStopId) : -1
    endedEarly = end !== -1
    const stopStations = end === -1 ? train.stopStations : train.stopStations.slice(0, end)
    for (const stop of stopStations) {
      if (stop.cancelled) continue
      drafts.push({
        stationId: stop.stationId,
        place: trackPlace(train, stop.stationId),
        trainNumber: train.trainNumber,
        arrival: stop.arrivalTime,
        departure: stop.departureTime,
        expectedArrival: shift(stop.arrivalTime, train.delay),
        expectedDeparture: shift(stop.departureTime, train.delay),
        delay: train.delay,
        platform: stop.platform,
        isChange: false,
        walk: false,
        missed: false,
      })
    }

    const last = end === -1 ? null : train.stopStations[end]!
    drafts.push({
      stationId: last ? last.stationId : train.destinationStationId,
      place: trackPlace(train, last ? last.stationId : train.destinationStationId),
      trainNumber: train.trainNumber,
      arrival: last ? last.arrivalTime : train.arrivalTime,
      departure: null,
      expectedArrival: shift(last ? last.arrivalTime : train.arrivalTime, train.delay),
      expectedDeparture: null,
      delay: train.delay,
      platform: last ? last.platform : train.destinationPlatform,
      isChange: false,
      walk: false,
      missed: false,
    })
  })

  // The results mostly give a stop one time, the one the train leaves at: it gets in a little before.
  drafts.forEach((s, i) => {
    if (i === 0 || s.isChange || s.expectedArrival === null || s.expectedArrival !== s.expectedDeparture) return
    const sinceLast = s.expectedDeparture - leave(drafts[i - 1]!)
    s.expectedArrival -= Math.max(0, Math.min(s.delay > 0 ? LATE_STAND_MS : STAND_MS, sinceLast / 3))
  })

  const start = leave(drafts[0])
  // Stops up to `left` are behind the train whatever the times now say.
  // ponytail: if the stop at `left` is cancelled later, its key is lost and the progress kept with it goes too.
  const left = leftKey === null ? -1 : drafts.findIndex((s) => stopKey(s) === leftKey)
  const gone = (i: number) => i <= left

  // From the stop the train was held for, up to where the rider changes: each stop is still called at, as fast as a train would.
  const held = hold === null ? -1 : drafts.findIndex((s) => stopKey(s) === hold.key)
  if (hold && held > 0) {
    const planned = drafts.map((s) => ({ reach: reach(s), leave: leave(s) }))
    for (let i = held; i < drafts.length; i++) {
      const s = drafts[i]!
      const plan = planned[i]!
      if (i > held) {
        const before = planned[i - 1]!
        s.expectedArrival = Math.max(plan.reach, leave(drafts[i - 1]!) + HURRY * (plan.reach - before.leave))
      } else s.expectedArrival = hold.at ? hold.reach : Math.max(plan.reach, hold.reach)
      if (s.isChange || s.expectedDeparture === null) break
      s.expectedDeparture = Math.max(plan.leave, s.expectedArrival + Math.min(LATE_STAND_MS, plan.leave - plan.reach))
    }
  }

  // The stop the train is at, or else the first one still ahead.
  let current = drafts.findIndex((s, i) => i > 0 && !gone(i) && reach(s) <= now && now < leave(s))
  const ahead = drafts.findIndex((s, i) => !gone(i) && reach(s) > now)

  let status: RideStatus
  const missed = drafts.findIndex((s) => s.missed && reach(s) <= now)
  if (missed !== -1) {
    status = { kind: "missedChange", stop: missed }
    current = missed
  } else if (left < 0 && now < start) status = { kind: "waiting", minutes: minutesBetween(now, start) }
  else if (ahead === -1 && current === -1) status = { kind: "arrived" }
  else if (current !== -1) status = { kind: "atStation", stop: current, minutes: minutesBetween(now, leave(drafts[current])) }
  else status = { kind: "moving", stop: ahead, minutes: minutesBetween(now, reach(drafts[ahead])) }
  if (status.kind === "waiting") current = 0

  const stops = drafts.map((s, i): RideStop => {
    let state: StopState = "upcoming"
    if (i === current) state = "current"
    else if (status.kind === "missedChange") state = i < status.stop ? "passed" : "upcoming"
    else if (status.kind === "arrived" || gone(i) || leave(s) <= now) state = "passed"
    else if (status.kind === "moving" && i === status.stop) state = "next"
    else if (status.kind === "atStation" && i === status.stop + 1) state = "next"
    return { ...s, state }
  })

  // Stuck at a missed change: the rider stays there, whatever the clock says.
  let train = { stop: current === -1 ? 0 : current, fraction: 0 }
  if (status.kind === "arrived") train = { stop: drafts.length - 1, fraction: 0 }
  else if (status.kind === "moving") {
    const from = drafts[status.stop - 1]
    const leg = Math.max(reach(drafts[status.stop]) - leave(from), 1)
    train = { stop: status.stop - 1, fraction: Math.min(1, Math.max(0, (now - leave(from)) / leg)) }
  }
  return { stops, status, train }
}

/** Where a train calls before the rider gets on, and there: its run has clock times only, so their days are worked out here. */
function callsBefore(train: Train) {
  const run = train.routeStations.filter((s) => !s.cancelled)
  const boards = run.findIndex((s) => s.stationId === train.originStationId)
  if (boards < 1) return undefined
  // Going back from the departure, a time far later than the one after it is of the day before.
  let after = train.departureTime
  const calls = run
    .slice(0, boards + 1)
    .reverse()
    .map(({ stationId, arrivalTime }) => {
      const time = naiveFromParts(dateKey(after), arrivalTime)
      after = Math.min(after, time - after > HALF_DAY ? addDays(time, -1) : time)
      return { stationId, time: after }
    })
    .reverse()
  return calls.some((c) => Number.isNaN(c.time)) ? undefined : calls
}

/** `train` from the start of its run, not from where the rider gets on. Undefined when it starts there. */
export function fromRunStart(train: Train): Train | undefined {
  const calls = callsBefore(train)
  if (!calls) return undefined
  const [first, ...rest] = calls
  return {
    ...train,
    originStationId: first!.stationId,
    departureTime: first!.time,
    stopStations: [
      ...rest.map(({ stationId, time }, i) => ({
        stationId,
        arrivalTime: time,
        departureTime: i === rest.length - 1 ? train.departureTime : time,
        platform: 0,
        platformChanged: false,
        cancelled: false,
      })),
      ...train.stopStations,
    ],
  }
}

/**
 * The train the rider is waiting for, on its own way to them: its run up to where they get on, and on to its next stop.
 * Undefined when they are not waiting, and when the train starts at their station.
 */
export function awaitedRide(route: RouteItem, ride: Ride, now: NaiveTime, hold: Hold | null = null): Ride | undefined {
  const { status, stops } = ride
  let at = -1
  if (status.kind === "waiting") at = 0
  else if (status.kind === "atStation" && stops[status.stop]!.isChange) at = status.stop
  else if (status.kind === "moving" && stops[status.stop]!.walk) at = status.stop
  const here = stops[at]
  const ahead = stops[at + 1]
  const train = here && route.trains.find((t) => t.trainNumber === here.trainNumber && t.originStationId === here.stationId)
  if (!train || !ahead || train.isCancelled || route.isCancelled) return undefined
  const run = fromRunStart({ ...train, stopStations: [] })
  if (!run) return undefined
  const approach: Train = {
    ...run,
    destinationStationId: ahead.stationId,
    arrivalTime: ahead.arrival ?? train.arrivalTime,
    isLastStopChanged: false,
  }
  return rideProgress({ ...route, trains: [approach] }, now, null, hold)
}
