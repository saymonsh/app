import { describe, expect, test } from "bun:test"
import type { RouteItem, Train } from "@/lib/api/types"
import { naiveFromParts } from "@/lib/time"
import { holdRide, nextChange, rideProgress, sameTrip, stopKey } from "./ride"

const at = (time: string) => naiveFromParts("2026-12-21", time)
const train = (
  number: number,
  from: string,
  to: string,
  dep: string,
  arr: string,
  delay: number,
  stops: Array<[string, string, string, boolean?]> = [],
) =>
  ({
    trainNumber: number,
    originStationId: from,
    destinationStationId: to,
    departureTime: at(dep),
    arrivalTime: at(arr),
    originPlatform: 1,
    destinationPlatform: 2,
    delay,
    stopStations: stops.map(([stationId, a, d, cancelled = false]) => ({
      stationId,
      arrivalTime: at(a),
      departureTime: at(d),
      platform: 3,
      platformChanged: false,
      cancelled,
    })),
  }) as unknown as Train

// Savidor 10:00 → HaShalom 10:06 → Airport 10:20, change, Airport 10:26 → Navon 10:38. First train 2 minutes late.
const route = {
  trains: [
    train(1, "3700", "8600", "10:00", "10:20", 2, [["4600", "10:06", "10:07"]]),
    train(2, "8600", "680", "10:26", "10:38", 0),
  ],
} as RouteItem

const states = (time: string) =>
  rideProgress(route, at(time))
    .stops.map((s) => s.state[0])
    .join("")

describe("rideProgress", () => {
  test("joins the change into one stop", () => {
    const { stops } = rideProgress(route, at("09:00"))
    expect(stops.map((s) => s.stationId)).toEqual(["3700", "4600", "8600", "680"])
    expect(stops[2].isChange).toBe(true)
    expect(stops[2].trainNumber).toBe(2)
    // Each side keeps its own train's delay: in at 10:22 (2 late), out at 10:26 (on time).
    expect([stops[2].expectedArrival, stops[2].expectedDeparture]).toEqual([at("10:22"), at("10:26")])
    expect(stops[2].missed).toBe(false)
  })
  test("follows the train along the trip, delay included", () => {
    expect(rideProgress(route, at("09:55")).status).toEqual({ kind: "waiting", minutes: 7 })
    expect(states("10:05")).toBe("pnuu") // left Savidor at 10:02, HaShalom next (10:08)
    expect(rideProgress(route, at("10:05")).status).toEqual({ kind: "moving", stop: 1, minutes: 3 })
    expect(states("10:08")).toBe("pcnu") // at HaShalom 10:08–10:09
    expect(states("10:24")).toBe("ppcn") // change at the airport, 10:22–10:26
    expect(rideProgress(route, at("10:24")).status).toEqual({ kind: "atStation", stop: 2, minutes: 2 })
    expect(rideProgress(route, at("10:40")).status).toEqual({ kind: "arrived" })
    expect(states("10:40")).toBe("pppp")
  })
  test("places the train between the stop it left and the next one", () => {
    expect(rideProgress(route, at("09:00")).train).toEqual({ stop: 0, fraction: 0 })
    expect(rideProgress(route, at("10:05")).train).toEqual({ stop: 0, fraction: 0.5 }) // 10:02 → 10:08
    expect(rideProgress(route, at("10:08")).train).toEqual({ stop: 1, fraction: 0 })
    expect(rideProgress(route, at("10:24")).train).toEqual({ stop: 2, fraction: 0 })
    expect(rideProgress(route, at("10:32")).train).toEqual({ stop: 2, fraction: 0.5 }) // 10:26 → 10:38
    expect(rideProgress(route, at("11:00")).train).toEqual({ stop: 3, fraction: 0 })
  })
  test("a change the delay makes impossible", () => {
    // First train 6 late: in at 10:26, the next train leaves 10:24.
    const late = {
      trains: [train(1, "3700", "8600", "10:00", "10:20", 6), train(2, "8600", "680", "10:24", "10:38", 0)],
    } as RouteItem
    expect(rideProgress(late, at("10:10")).stops[1].missed).toBe(true)
    expect(rideProgress(late, at("10:25")).status).toEqual({ kind: "moving", stop: 1, minutes: 1 })
    expect(rideProgress(late, at("10:27")).status).toEqual({ kind: "missedChange", stop: 1 })
    expect(
      rideProgress(late, at("10:27"))
        .stops.map((s) => s.state[0])
        .join(""),
    ).toBe("pcu")
    expect(rideProgress(late, at("10:35")).train).toEqual({ stop: 1, fraction: 0 })
  })
  test("skips cancelled stops and keeps both ends of a walk-over change", () => {
    const walk = {
      trains: [
        train(1, "3700", "4600", "10:00", "10:06", 0, [["4900", "10:03", "10:04", true]]),
        train(2, "4900", "680", "10:15", "10:40", 0),
      ],
    } as RouteItem
    const { stops } = rideProgress(walk, at("09:00"))
    expect(stops.map((s) => s.stationId)).toEqual(["3700", "4600", "4900", "680"])
    expect(stops.map((s) => s.isChange)).toEqual([false, true, true, false])
  })
  test("a walk-over change the delay makes impossible", () => {
    // Off at HaShalom 10:06 + 9 late = 10:15; the next train leaves the other station at 10:15.
    const walk = {
      trains: [train(1, "3700", "4600", "10:00", "10:06", 9), train(2, "4900", "680", "10:15", "10:40", 0)],
    } as RouteItem
    expect(rideProgress(walk, at("10:05")).stops[1].missed).toBe(true)
    expect(rideProgress(walk, at("10:20")).status).toEqual({ kind: "missedChange", stop: 1 })
  })
  test("a train that ends early ends the ride there", () => {
    const short = {
      trains: [
        {
          ...train(1, "3700", "8600", "10:00", "10:20", 0, [["4600", "10:06", "10:07"]]),
          lastStopId: "4600",
          isLastStopChanged: true,
        },
      ],
    } as unknown as RouteItem
    expect(rideProgress(short, at("09:00")).stops.map((s) => s.stationId)).toEqual(["3700", "4600"])
    expect(rideProgress(short, at("10:10")).status).toEqual({ kind: "arrived" })
  })
  test("a delay that grows does not take the train back past a stop it left", () => {
    const late = (delay: number) =>
      ({ trains: [train(1, "3700", "8600", "10:00", "10:20", delay, [["4600", "10:06", "10:07"]])] }) as RouteItem
    const before = rideProgress(late(0), at("10:12"))
    expect(before.train.stop).toBe(1) // left HaShalom at 10:07
    const left = stopKey(before.stops[1])
    const after = rideProgress(late(6), at("10:12"), left) // now 6 late: HaShalom would be 10:12–10:13
    expect(after.stops[1].state).toBe("passed")
    expect(after.status.kind).toBe("moving")
    expect(after.train).toEqual({ stop: 1, fraction: 0 })
    // The same, when the train also got a new number.
    const renumbered = { trains: [{ ...late(6).trains[0], trainNumber: 11 }] } as RouteItem
    expect(rideProgress(renumbered, at("10:12"), left).stops[1].state).toBe("passed")
  })
  test("a stop cancelled before the one left does not move the rider on", () => {
    const route = (cancelled: boolean) =>
      ({
        trains: [
          train(1, "3700", "8600", "10:00", "10:20", 0, [
            ["4600", "10:06", "10:07", cancelled],
            ["4900", "10:12", "10:13"],
          ]),
        ],
      }) as RouteItem
    expect(rideProgress(route(false), at("10:14")).stops[2].state).toBe("passed") // left Arlozorov at 10:13
    const after = rideProgress(route(true), at("10:14"), stopKey(rideProgress(route(false), at("10:14")).stops[2]))
    expect(after.stops.map((s) => s.state)).toEqual(["passed", "passed", "next"])
    expect(after.status.kind).toBe("moving")
  })
  test("a first train that ends early misses the change", () => {
    const short = {
      trains: [
        {
          ...train(1, "3700", "8600", "10:00", "10:20", 0, [["4600", "10:06", "10:07"]]),
          lastStopId: "4600",
          isLastStopChanged: true,
        },
        train(2, "8600", "680", "10:26", "10:38", 0),
      ],
    } as unknown as RouteItem
    expect(rideProgress(short, at("10:10")).status).toEqual({ kind: "missedChange", stop: 1 })
  })
  test("knows when the next stop is reached or left", () => {
    const one = { trains: [train(1, "3700", "8600", "10:00", "10:20", 2, [["4600", "10:06", "10:07"]])] } as RouteItem
    const next = (time: string) => nextChange(rideProgress(one, at(time)), at(time))
    expect(next("09:50")).toBe(at("10:02"))
    expect(next("10:03")).toBe(at("10:08"))
    expect(next("10:08")).toBe(at("10:09"))
    expect(next("10:22")).toBeUndefined()
  })
  test("never counts down to 0 minutes", () => {
    expect(rideProgress(route, naiveFromParts("2026-12-21", "10:01") + 40_000).status).toEqual({ kind: "waiting", minutes: 1 })
  })
})

describe("a stop the results give one time for", () => {
  const trip = (delay: number) =>
    ({
      trains: [
        train(1, "3700", "680", "10:00", "10:40", delay, [
          ["4600", "10:06", "10:06"],
          ["4900", "10:09", "10:09"],
          ["8600", "10:20", "10:20"],
        ]),
      ],
    }) as RouteItem
  const seconds = (time: string, s: number) => at(time) + s * 1000
  const standing = (r: ReturnType<typeof rideProgress>, i: number) =>
    (r.stops[i]!.expectedDeparture! - r.stops[i]!.expectedArrival!) / 1000

  test("the train is in a minute before it leaves, or 40 seconds when late", () => {
    expect(rideProgress(trip(0), seconds("10:05", -5)).status.kind).toBe("moving")
    expect(rideProgress(trip(0), seconds("10:05", 5)).status).toEqual({ kind: "atStation", stop: 1, minutes: 1 })
    expect(rideProgress(trip(0), seconds("10:06", 5)).status).toMatchObject({ kind: "moving", stop: 2 })
    expect(standing(rideProgress(trip(3), at("10:00")), 1)).toBe(40)
  })
  test("a delay that shrinks does not skip a stop", () => {
    const now = seconds("10:08", 0) // 3 late: due at the first stop at 10:08:20
    const before = rideProgress(trip(3), now)
    expect(rideProgress(trip(0), now).status).toMatchObject({ kind: "atStation", stop: 2 }) // without the hold it is one on
    const hold = holdRide(before, now)
    const calls = new Map<number, number>()
    for (let time = now; time < at("10:21"); time += 1000) {
      const { status } = rideProgress(trip(0), time, null, hold)
      if (status.kind === "atStation") calls.set(status.stop, (calls.get(status.stop) ?? 0) + 1)
    }
    expect([...calls.keys()]).toEqual([1, 2, 3])
    expect(Math.min(...calls.values())).toBeGreaterThanOrEqual(40)
    // By then it is on time again.
    expect(rideProgress(trip(0), now, null, hold).stops[3]!.expectedDeparture).toBe(at("10:20"))
  })
  test("a delay that grows while the train stands keeps it there", () => {
    const now = seconds("10:05", 30)
    const hold = holdRide(rideProgress(trip(0), now), now)
    expect(rideProgress(trip(1), now).status.kind).toBe("moving")
    expect(rideProgress(trip(1), now, null, hold).status).toEqual({ kind: "atStation", stop: 1, minutes: 2 })
  })
})

describe("sameTrip", () => {
  const trip = (number: number, day = "2026-12-21") =>
    ({
      id: String(number),
      departureTime: naiveFromParts(day, "10:00"),
      trains: [{ ...train(number, "3700", "8600", "10:00", "10:20", 0) }],
    }) as unknown as RouteItem
  test("finds the trip after its train number changes, but not the same train on another day", () => {
    expect(sameTrip(trip(101), trip(111))).toBe(true)
    expect(sameTrip(trip(101), trip(101, "2026-12-22"))).toBe(false)
    // The same train later the same day (its times were updated): still the ride.
    expect(sameTrip(trip(101), { ...trip(101), departureTime: naiveFromParts("2026-12-21", "10:01") })).toBe(true)
  })
})

test("a GPS lateness moves the times, but does not say that a change is missed", () => {
  const late = { ...route, trains: [{ ...route.trains[0]!, drift: 5 * 60_000 }, route.trains[1]!] } as RouteItem
  const { stops } = rideProgress(late, at("10:10"))
  expect(stops[1]!.expectedArrival).toBe(rideProgress(route, at("10:10")).stops[1]!.expectedArrival! + 5 * 60_000)
  expect(stops[2]!.missed).toBe(false)
})
