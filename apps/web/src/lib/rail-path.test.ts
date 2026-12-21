import { describe, expect, test } from "bun:test"
import type { RouteItem, Train } from "@/lib/api/types"
import { naiveFromParts } from "@/lib/time"
import { legPath, meters, pointAlong, stationPoint, trainOnMap } from "./rail-path"
import { rideProgress } from "./ride"
import tracks from "./rail-tracks.json"

const length = (line: [number, number][]) => line.slice(1).reduce((m, p, i) => m + meters(line[i]!, p), 0)
const at = (time: string) => naiveFromParts("2026-12-21", time)

describe("rail-path", () => {
  test("every station has a neighbour on the track", () => {
    const linked = new Set(tracks.segments.flatMap((s) => [s.a, s.b]))
    expect(Object.keys(tracks.stations).filter((id) => !linked.has(id))).toEqual([])
  })
  test("Yitzhak Navon to the airport goes along the track, not straight", () => {
    const line = legPath("680", "8600")!
    expect(line[0]).toEqual(stationPoint("680")!)
    expect(line.at(-1)).toEqual(stationPoint("8600")!)
    const straight = meters(stationPoint("680")!, stationPoint("8600")!)
    expect(length(line)).toBeGreaterThan(straight * 1.02)
    expect(length(line)).toBeLessThan(straight * 1.3)
  })
  test("a long leg passes through the stations on the way", () => {
    const line = legPath("3700", "8600")! // Savidor to the airport, via HaShalom
    expect(line).toContainEqual(stationPoint("4600")!)
  })
  test("pointAlong goes by distance", () => {
    expect(
      pointAlong(
        [
          [0, 0],
          [0, 1],
          [0, 3],
        ],
        0.5,
      ),
    ).toEqual([0, 1.5])
    expect(
      pointAlong(
        [
          [0, 0],
          [0, 1],
        ],
        2,
      ),
    ).toEqual([0, 1])
  })
  test("the train is at the station, then on the track between stations", () => {
    const train = (n: number, from: string, to: string, dep: string, arr: string) =>
      ({
        trainNumber: n,
        originStationId: from,
        destinationStationId: to,
        departureTime: at(dep),
        arrivalTime: at(arr),
        originPlatform: 1,
        destinationPlatform: 2,
        delay: 0,
        stopStations: [],
      }) as unknown as Train
    const route = { trains: [train(1, "8600", "680", "10:00", "10:20")] } as RouteItem
    expect(trainOnMap(rideProgress(route, at("09:50")))!.at).toEqual(stationPoint("8600")!)
    const half = trainOnMap(rideProgress(route, at("10:10")))!
    expect(half.track.length).toBeGreaterThan(2)
    // 10:10 is half the leg's time, so the train is half the track's length from the airport, measured along the track.
    const upTo = half.track.findIndex((_, i) => i > 0 && length(half.track.slice(0, i + 1)) >= length(half.track) / 2)
    const walked = length([...half.track.slice(0, upTo), half.at])
    expect(Math.abs(walked - length(half.track) / 2)).toBeLessThan(1)
    expect(trainOnMap(rideProgress(route, at("10:30")))!.at).toEqual(stationPoint("680")!)
  })
  test("a walk between two stations is drawn straight, not along the track", () => {
    const train = (n: number, from: string, to: string, dep: string, arr: string) =>
      ({
        trainNumber: n,
        originStationId: from,
        destinationStationId: to,
        departureTime: at(dep),
        arrivalTime: at(arr),
        originPlatform: 1,
        destinationPlatform: 2,
        delay: 0,
        stopStations: [],
      }) as unknown as Train
    const walk = { trains: [train(1, "3700", "4600", "10:00", "10:06"), train(2, "4900", "8600", "10:20", "10:40")] } as RouteItem
    expect(trainOnMap(rideProgress(walk, at("10:12")))!.track).toEqual([stationPoint("4600")!, stationPoint("4900")!])
    // A change at one station: the leg into it is ridden, so it follows the track.
    const change = {
      trains: [train(1, "3700", "4600", "10:00", "10:06"), train(2, "4600", "680", "10:20", "10:40")],
    } as RouteItem
    const into = trainOnMap(rideProgress(change, at("10:03")))!.track
    expect(into).toEqual(legPath("3700", "4600")!)
    expect(into.length).toBeGreaterThan(2)
  })
})
