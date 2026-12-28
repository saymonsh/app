import { describe, expect, test } from "bun:test"
import type { RouteItem, Train } from "@/lib/api/types"
import { naiveFromParts } from "@/lib/time"
import { pathPart, ridePath, trainMeters } from "./rail-path"
import { rideProgress } from "./ride"
import { driftNow, driftOf, type TrainFix } from "./train-fix"

const at = (time: string) => naiveFromParts("2026-12-28", time)
const stop = (stationId: string, time: string) => ({
  stationId,
  arrivalTime: at(time),
  departureTime: at(time),
  platform: 1,
  platformChanged: false,
  cancelled: false,
})
// Hof HaCarmel 12:34 → Binyamina 12:53 → Savidor 13:27, on a run that started in Haifa Center at 12:23.
const train = {
  trainNumber: 125,
  originStationId: "2300",
  destinationStationId: "3700",
  departureTime: at("12:34"),
  arrivalTime: at("13:27"),
  delay: 1,
  stopStations: [stop("2800", "12:53")],
  routeStations: [
    ["2100", "12:23"],
    ["2200", "12:28"],
    ["2300", "12:34"],
    ["2800", "12:53"],
    ["3700", "13:29"],
  ].map(([stationId, arrivalTime]) => ({ stationId, arrivalTime, platform: 1, cancelled: false })),
} as unknown as Train
const ride = (drift: number, time: string) => rideProgress({ trains: [{ ...train, drift }] } as RouteItem, at(time))

/** Where the train is at `time` when it runs `late` ms later than its delay says. */
const place = (late: number, time: string, more: Partial<TrainFix> = {}): TrainFix => {
  const there = ride(late, time)
  const path = ridePath(there)
  const m = trainMeters(there, path, at(time))!
  const [lat, lon] = pathPart(path, m, m)[0]!
  return { at: 0, lat, lon, speed: 120, still: false, ...more }
}

describe("driftOf", () => {
  test("finds how late the train runs from where it is", () => {
    for (const late of [-60_000, 0, 90_000, 5 * 60_000])
      expect(Math.abs(driftOf(train, place(late, "12:45"), at("12:45"))! - late)).toBeLessThanOrEqual(10_000)
  })
  test("gives the train's place back, to within a hundred metres", () => {
    const fix = place(100_000, "13:10")
    const drawn = ride(driftOf(train, fix, at("13:10"))!, "13:10")
    const real = ride(100_000, "13:10")
    const path = ridePath(real)
    expect(Math.abs(trainMeters(drawn, path, at("13:10"))! - trainMeters(real, path, at("13:10"))!)).toBeLessThan(100)
  })
  test("changes nothing while the place fits what is known", () => {
    expect(driftOf(train, place(40_000, "12:45"), at("12:45"), 40_000)).toBe(40_000)
  })
  test("knows a train before the rider's station", () => {
    // Hof HaCarmel's 12:34 train, still near Bat Galim at 12:31.
    const [lat, lon] = [32.8305, 34.9812]
    const run = { ...train, delay: 0 }
    const drift = driftOf(run, { at: 0, lat, lon, speed: 0, still: false }, at("12:31"))
    expect(drift).toBeGreaterThan(60_000)
  })
  test("does not believe a stuck GPS, a place off the track or one hours away", () => {
    const fix = place(0, "12:45")
    expect(driftOf(train, { ...fix, still: true }, at("12:45"))).toBeUndefined()
    expect(driftOf(train, { ...fix, still: true, speed: 0 }, at("12:45"))).toBeUndefined()
    expect(driftOf(train, { ...fix, lon: fix.lon + 0.01 }, at("12:45"))).toBeUndefined()
    expect(driftOf(train, fix, at("13:20"))).toBeUndefined()
  })
  test("believes a train that stands at a stop", () => {
    const standing = { ...place(0, "12:53"), speed: 0, still: true }
    expect(driftOf(train, standing, at("12:55"))).toBeGreaterThan(0)
    expect(driftOf(train, standing, at("13:02"))).toBeUndefined()
  })
  test("does not go by the GPS at the underground station in Jerusalem", () => {
    const jerusalem = { ...train, originStationId: "680", destinationStationId: "8600", stopStations: [], routeStations: [] }
    expect(driftOf(jerusalem, { at: 0, lat: 31.788, lon: 35.2025, speed: 0, still: false }, at("12:36"))).toBeUndefined()
  })
})

describe("driftNow", () => {
  test("does not add a delay the GPS had already shown", () => {
    const drift = { ms: 150_000, delay: 0, at: 0 }
    expect(driftNow(drift, 0)).toBe(150_000)
    expect(driftNow(drift, 2)).toBe(30_000)
    expect(driftNow(drift, 5)).toBe(0)
    expect(driftNow(undefined, 5)).toBe(0)
  })
})
