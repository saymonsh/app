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
  state: StopState
  /** 0..1 along the trip, by expected time. */
  position: number
}

export type RideStatus =
  | { kind: "waiting"; minutes: number }
  | { kind: "atStation"; stop: number; minutes: number }
  | { kind: "moving"; stop: number; minutes: number }
  | { kind: "arrived" }

export interface Ride {
  stops: RideStop[]
  status: RideStatus
  /** 0..1 along the trip, by expected time. */
  progress: number
}

type Draft = Omit<RideStop, "state" | "position">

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
    }
    const previous = drafts[drafts.length - 1]
    if (index > 0 && previous) {
      // A change: arrive on the last train, leave on this one.
      Object.assign(previous, {
        departure: first.departure,
        expectedDeparture: first.expectedDeparture,
        platform: first.platform,
        delay: first.delay,
        isChange: true,
        trainNumber: train.trainNumber,
      })
    } else drafts.push(first)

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
    })
  })

  const reach = (s: Draft) => (s.expectedArrival ?? s.expectedDeparture) as NaiveTime
  const leave = (s: Draft) => (s.expectedDeparture ?? s.expectedArrival) as NaiveTime
  const start = leave(drafts[0])
  const end = reach(drafts[drafts.length - 1])
  const span = Math.max(end - start, 1)
  const along = (time: NaiveTime) => Math.min(1, Math.max(0, (time - start) / span))

  // The stop the train is at, or else the first one still ahead.
  let current = drafts.findIndex((s, i) => i > 0 && reach(s) <= now && now < leave(s))
  const ahead = drafts.findIndex((s) => reach(s) > now)

  let status: RideStatus
  if (now < start) status = { kind: "waiting", minutes: minutesBetween(now, start) }
  else if (ahead === -1 && current === -1) status = { kind: "arrived" }
  else if (current !== -1) status = { kind: "atStation", stop: current, minutes: minutesBetween(now, leave(drafts[current])) }
  else status = { kind: "moving", stop: ahead, minutes: minutesBetween(now, reach(drafts[ahead])) }
  if (status.kind === "waiting") current = 0

  const stops = drafts.map((s, i): RideStop => {
    let state: StopState = "upcoming"
    if (i === current) state = "current"
    else if (status.kind === "arrived" || leave(s) <= now) state = "passed"
    else if (status.kind === "moving" && i === status.stop) state = "next"
    else if (status.kind === "atStation" && i === status.stop + 1) state = "next"
    return { ...s, state, position: along(reach(s)) }
  })

  return { stops, status, progress: along(now) }
}
