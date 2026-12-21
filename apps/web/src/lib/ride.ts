import type { RouteItem } from "@/lib/api/types"
import { addMinutes, minutesBetween, type NaiveTime } from "@/lib/time"

// Where a rider is on a trip, worked out from the timetable and the live delay (refreshed with the search results).
// ponytail: the position between two stations is interpolated by time, not measured; the web has no GPS feed of its own.

export type StopState = "passed" | "current" | "next" | "upcoming"

export interface RideStop {
  stationId: string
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

type Draft = Omit<RideStop, "state">

export function rideProgress(route: RouteItem, now: NaiveTime): Ride {
  const drafts: Draft[] = []
  const shift = (time: NaiveTime | null, delay: number) => (time === null ? null : addMinutes(time, delay))

  route.trains.forEach((train, index) => {
    const first: Draft = {
      stationId: train.originStationId,
      trainNumber: train.trainNumber,
      arrival: null,
      departure: train.departureTime,
      expectedArrival: null,
      expectedDeparture: shift(train.departureTime, train.delay),
      delay: train.delay,
      platform: train.originPlatform,
      isChange: index > 0,
      missed: false,
    }
    const previous = drafts[drafts.length - 1]
    if (index > 0 && previous && previous.stationId === first.stationId) {
      // A change at one station: arrive on the last train, leave on this one.
      Object.assign(previous, {
        departure: first.departure,
        expectedDeparture: first.expectedDeparture,
        platform: first.platform,
        delay: first.delay,
        isChange: true,
        missed: (previous.expectedArrival ?? 0) > (first.expectedDeparture ?? 0),
        trainNumber: train.trainNumber,
      })
    } else {
      // A change between two stations (walk over): both ends are marked.
      if (previous) previous.isChange = true
      drafts.push(first)
    }

    for (const stop of train.stopStations) {
      if (stop.cancelled) continue
      drafts.push({
        stationId: stop.stationId,
        trainNumber: train.trainNumber,
        arrival: stop.arrivalTime,
        departure: stop.departureTime,
        expectedArrival: shift(stop.arrivalTime, train.delay),
        expectedDeparture: shift(stop.departureTime, train.delay),
        delay: train.delay,
        platform: stop.platform,
        isChange: false,
        missed: false,
      })
    }

    drafts.push({
      stationId: train.destinationStationId,
      trainNumber: train.trainNumber,
      arrival: train.arrivalTime,
      departure: null,
      expectedArrival: shift(train.arrivalTime, train.delay),
      expectedDeparture: null,
      delay: train.delay,
      platform: train.destinationPlatform,
      isChange: false,
      missed: false,
    })
  })

  const reach = (s: Draft) => (s.expectedArrival ?? s.expectedDeparture) as NaiveTime
  // Leaving never comes before arriving: a missed change keeps the rider at the station.
  const leave = (s: Draft) => Math.max(s.expectedDeparture ?? 0, s.expectedArrival ?? 0) as NaiveTime
  const start = leave(drafts[0])

  // The stop the train is at, or else the first one still ahead.
  let current = drafts.findIndex((s, i) => i > 0 && reach(s) <= now && now < leave(s))
  const ahead = drafts.findIndex((s) => reach(s) > now)

  let status: RideStatus
  const missed = drafts.findIndex((s) => s.missed && reach(s) <= now)
  if (missed !== -1) {
    status = { kind: "missedChange", stop: missed }
    current = missed
  } else if (now < start) status = { kind: "waiting", minutes: minutesBetween(now, start) }
  else if (ahead === -1 && current === -1) status = { kind: "arrived" }
  else if (current !== -1) status = { kind: "atStation", stop: current, minutes: minutesBetween(now, leave(drafts[current])) }
  else status = { kind: "moving", stop: ahead, minutes: minutesBetween(now, reach(drafts[ahead])) }
  if (status.kind === "waiting") current = 0

  const stops = drafts.map((s, i): RideStop => {
    let state: StopState = "upcoming"
    if (i === current) state = "current"
    else if (status.kind === "missedChange") state = i < status.stop ? "passed" : "upcoming"
    else if (status.kind === "arrived" || leave(s) <= now) state = "passed"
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
