import { describe, expect, test } from "bun:test"
import type { RouteItem, Train } from "@/lib/api/types"
import { naiveFromParts } from "@/lib/time"
import {
  callAtStops,
  easeTrain,
  legPath,
  meters,
  pathPart,
  restOfRun,
  ridePath,
  stationPoint,
  trainMeters,
  travelled,
} from "./rail-path"
import { awaitedRide, rideProgress } from "./ride"
import tracks from "./rail-tracks.json"
import { cleanTracks, turn, type Tracks } from "../../scripts/clean-rail-tracks"

const length = (line: [number, number][]) => line.slice(1).reduce((m, p, i) => m + meters(line[i]!, p), 0)
/** Where the train is, and how far along the whole path. */
const place = (route: RouteItem, time: string) => {
  const ride = rideProgress(route, at(time))
  const path = ridePath(ride)
  const m = trainMeters(ride, path, at(time))!
  return { m, path, point: pathPart(path, m, m)[0]! }
}
const at = (time: string) => naiveFromParts("2026-12-21", time)

describe("rail-path", () => {
  test("every station has a neighbour on the track", () => {
    const linked = new Set(tracks.segments.flatMap((s) => [s.a, s.b]))
    expect(Object.keys(tracks.stations).filter((id) => !linked.has(id))).toEqual([])
  })
  // A line that ran past a station and back drew a zigzag there, and one that turned back at a switch did in the open.
  test("no track doubles back, at a station or between two", () => {
    // Not the way over between the two places of HaMifratz Central.
    const segments = (tracks as unknown as Tracks).segments.filter((s) => s.a !== "1220" || s.b !== "1220v")
    const sharp = segments.flatMap(({ a, b, line }) =>
      line.slice(2).map((p, i) => ({ a, b, turn: turn(line[i]!, line[i + 1]!, p) })),
    )
    expect(sharp.filter((s) => s.turn > 60)).toEqual([])
    const out = (id: string) =>
      segments.filter((s) => s.a === id || s.b === id).map((s) => (s.a === id ? s.line : [...s.line].reverse()))
    const after = (line: [number, number][], m: number) => {
      const path = { line, at: line.map((_, i) => length(line.slice(0, i + 1))), stops: [] }
      return pathPart(path, m, m)[0]!
    }
    // Two lines that lie on each other as they leave a station also do further on: trains turn back there, or they part later.
    for (const id of Object.keys(tracks.stations))
      for (const one of out(id))
        for (const other of out(id)) {
          const away = (m: number) => turn(after(one, m), stationPoint(id)!, after(other, m))
          if (away(1200) < 60) expect([id, away(60) < 90]).toEqual([id, true])
        }
    // The file has been through the cleaning: doing it again changes nothing.
    expect(cleanTracks(tracks as unknown as Tracks)).toEqual(tracks as unknown as Tracks)
  })
  test("a line that starts beyond the station is cut to it, and one that turns back at a switch is left out", () => {
    const cleaned = cleanTracks({
      source: "",
      stations: { a: [32, 34.99], s: [32.0001, 35], b: [32, 35.01], c: [32, 35.02] },
      segments: [
        {
          a: "a",
          b: "s",
          line: [
            [32, 34.99],
            [32, 34.998],
          ],
        },
        {
          a: "s",
          b: "b",
          line: [
            [32, 34.9985],
            [32, 35.01],
          ],
        },
        {
          a: "a",
          b: "c",
          line: [
            [32, 34.99],
            [32, 35.02],
            [32.0001, 35],
          ],
        },
      ],
    })
    expect(cleaned.segments).toHaveLength(2)
    expect(cleaned.stations.s).toEqual([32, 35])
    expect(cleaned.segments[1]!.line[0]).toEqual([32, 35])
    expect(cleaned.segments[1]!.line.every((p) => p[1] >= 35)).toBe(true)
  })
  test("a Valley line train calls at its own platforms at HaMifratz Central, and a coast train at the others", () => {
    const run = (ids: string[]) =>
      ({
        trains: [
          {
            trainNumber: 1,
            originStationId: "2100",
            destinationStationId: ids.at(-1),
            departureTime: at("10:00"),
            arrivalTime: at("10:20"),
            delay: 0,
            stopStations: [{ stationId: "1220", arrivalTime: at("10:08"), departureTime: at("10:08") }],
            routeStations: ids.map((stationId) => ({ stationId })),
          },
        ],
      }) as unknown as RouteItem
    const valley = rideProgress(run(["2100", "1220", "1240"]), at("10:08"))
    expect(valley.stops.map((s) => s.place)).toEqual(["2100", "1220v", "1240"])
    expect(ridePath(valley).line).not.toContainEqual(stationPoint("1220")!)
    const coast = rideProgress(run(["2100", "1220", "1300"]), at("10:08"))
    expect(coast.stops.map((s) => s.place)).toEqual(["2100", "1220", "1300"])
    expect(ridePath(coast).line).not.toContainEqual(stationPoint("1220v")!)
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
  test("pathPart cuts by distance, and keeps the bends between", () => {
    const path = {
      line: [
        [0, 0],
        [0, 1],
        [1, 1],
      ] as [number, number][],
      at: [0, 10, 20],
      stops: [0, 20],
    }
    expect(pathPart(path, 5, 15)).toEqual([
      [0, 0.5],
      [0, 1],
      [0.5, 1],
    ])
    expect(pathPart(path, 0, 99)[0]).toEqual([0, 0])
    expect(pathPart(path, 0, 99).at(-1)).toEqual([1, 1])
  })
  test("a train starts and stops gently, and never goes back", () => {
    const total = 10 * 60_000
    const steps = Array.from({ length: 601 }, (_, s) => travelled(s * 1000, total, 15_000))
    expect(steps[0]).toBe(0)
    expect(steps[600]).toBe(1)
    expect(steps[300]).toBeCloseTo(0.5)
    const speeds = steps.slice(1).map((d, i) => d - steps[i]!)
    expect(speeds.every((v) => v > 0)).toBe(true)
    expect(speeds[0]!).toBeLessThan(speeds[300]! / 20)
    expect(speeds[599]!).toBeLessThan(speeds[300]! / 20)
    // No jerk where the speeding up ends and the slowing down starts.
    expect(Math.max(...speeds.slice(1).map((v, i) => Math.abs(v - speeds[i]!)))).toBeLessThan(speeds[300]! / 50)
  })
  test("speeds are those of a real train", () => {
    const top = (way: number, minutes: number) => {
      const total = minutes * 60_000
      return (travelled(total / 2 + 500, total, way) - travelled(total / 2 - 500, total, way)) * way * 3.6
    }
    // Jerusalem to the airport, 43 km in 20 minutes: 129 km/h on average.
    expect(top(42_900, 20)).toBeGreaterThan(130)
    expect(top(42_900, 20)).toBeLessThan(160)
    // From standing, half a metre a second faster each second.
    expect(travelled(10_000, 20 * 60_000, 42_900) * 42_900).toBeCloseTo(25)
    // Too far for the time at this acceleration: still from end to end.
    expect(travelled(30_000, 60_000, 5000)).toBeCloseTo(0.5)
  })
  test("a train stands at a stop until its time, and is on its way after it", () => {
    const via = (arrival: string, departure: string) =>
      ({
        trains: [
          {
            trainNumber: 1,
            originStationId: "8600",
            destinationStationId: "3700",
            departureTime: at("10:00"),
            arrivalTime: at("10:20"),
            originPlatform: 1,
            destinationPlatform: 2,
            delay: 0,
            stopStations: [{ stationId: "4900", arrivalTime: at(arrival), departureTime: at(departure), platform: 1 }],
          },
        ],
      }) as unknown as RouteItem
    const moved = (route: RouteItem, seconds: number) => {
      const now = at("10:13") + seconds * 1000
      const ride = rideProgress(route, now)
      const path = ridePath(ride)
      return trainMeters(ride, path, now)! - path.stops[1]!
    }
    expect(moved(via("10:13", "10:13"), -70)).toBeLessThan(0)
    expect(moved(via("10:13", "10:13"), -59)).toBe(0)
    expect(moved(via("10:13", "10:13"), -1)).toBe(0)
    expect(moved(via("10:13", "10:13"), 30)).toBeGreaterThan(0)
    expect(moved(via("10:11", "10:13"), -110)).toBe(0)
    expect(moved(via("10:11", "10:13"), 30)).toBeGreaterThan(0)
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
    expect(place(route, "09:50").point).toEqual(stationPoint("8600")!)
    const half = place(route, "10:10")
    // 10:10 is half the leg's time, so the train is half the track's length from the airport, measured along the track.
    expect(Math.abs(half.m - length(legPath("8600", "680")!) / 2)).toBeLessThan(1)
    expect(place(route, "10:30").point).toEqual(stationPoint("680")!)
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
    const walking = place(walk, "10:13")
    expect(walking.path.line.slice(-legPath("4900", "8600")!.length - 1)[0]).toEqual(stationPoint("4600")!)
    // On foot from 10:06 to 10:20 at one pace, so half way at 10:13.
    const [from, to] = [walking.path.stops[1]!, walking.path.stops[2]!]
    expect(to - from).toBeCloseTo(meters(stationPoint("4600")!, stationPoint("4900")!))
    expect(walking.m).toBeCloseTo((from + to) / 2)
    // A change at one station: the leg into it is ridden, so it follows the track.
    const change = {
      trains: [train(1, "3700", "4600", "10:00", "10:06"), train(2, "4600", "680", "10:20", "10:40")],
    } as RouteItem
    expect(place(change, "10:03").path.stops[1]).toBeCloseTo(length(legPath("3700", "4600")!))
  })
  test("the rest of a train's run: up to where the rider gets on, and on from where they get off", () => {
    const train = (lastStopId: string) =>
      ({
        originStationId: "3300",
        destinationStationId: "4600",
        lastStopId,
        routeStations: ["2300", "3300", "3500", "4600", "4900", "7300"].map((stationId) => ({ stationId })),
      }) as unknown as Train
    const [before, after] = restOfRun(train("7300"))
    expect([before!.at(0), before!.at(-1)]).toEqual([stationPoint("2300"), stationPoint("3300")])
    expect([after!.at(0), after!.at(-1)]).toEqual([stationPoint("4600"), stationPoint("7300")])
    // Ends early: at a stop past the rider's, and at one before it.
    expect(restOfRun(train("4900"))[1]!.at(-1)).toEqual(stationPoint("4900"))
    expect(restOfRun(train("3500"))).toHaveLength(1)
  })
})

describe("a new delay", () => {
  /** A train at 25 m/s whose place is put `jump` metres off, drawn 60 times a second: its speeds, and when it is in place. */
  const run = (jump: number) => {
    let shown = 0
    let aimed = 0
    const speeds: number[] = []
    for (let i = 1; i < 60 * 1200; i++) {
      const target = (i * 25) / 60 + jump
      const next = easeTrain(shown, target, aimed, 1 / 60)
      speeds.push((next - shown) * 60)
      shown = next
      aimed = target
      if (Math.abs(target - shown) < 1) return { speeds, seconds: i / 60 }
    }
    return { speeds, seconds: Infinity }
  }
  test("the train makes up for it at a train's speed, and never goes back", () => {
    const late = run(-1500)
    expect(Math.min(...late.speeds)).toBeGreaterThanOrEqual(0)
    expect(Math.min(...late.speeds.slice(1))).toBeGreaterThan(9)
    expect(Math.max(...late.speeds)).toBeLessThan(26)
    expect(late.seconds).toBeLessThan(120)
    const early = run(1500)
    expect(Math.min(...early.speeds)).toBeGreaterThanOrEqual(24.9)
    expect(Math.max(...early.speeds)).toBeLessThan(45)
    expect(early.seconds).toBeLessThan(180)
  })
  test("a train that catches up stands at a stop on its way", () => {
    const stops = [0, 500, 900]
    expect(callAtStops(480, 490, stops, undefined, 0)).toEqual({ shown: 490, call: undefined })
    const { shown, call } = callAtStops(490, 510, stops, undefined, 1000)
    expect(shown).toBe(500)
    expect(callAtStops(shown, 520, stops, call, 40_000).shown).toBe(500)
    expect(callAtStops(shown, 520, stops, call, 41_000).shown).toBe(520)
  })
  test("in place it stays in place; very far off it is put there at once", () => {
    expect(easeTrain(100, 100.4, 100, 1 / 60)).toBeCloseTo(100.4)
    expect(easeTrain(100, 100, 100, 1 / 60)).toBe(100)
    expect(easeTrain(20_000, 100, 20_000, 1 / 60)).toBe(100)
    // Back from a tab that was asleep for ten minutes.
    expect(easeTrain(100, 9000, 100, 600)).toBe(9000)
  })
})

describe("the train the rider waits for", () => {
  const train = (trainNumber: number, from: string, to: string, leaves: number, arrives: number, run: string[][], delay = 0) =>
    ({
      trainNumber,
      originStationId: from,
      destinationStationId: to,
      departureTime: leaves,
      arrivalTime: arrives,
      delay,
      stopStations: [],
      routeStations: run.map(([stationId, arrivalTime, cancelled]) => ({ stationId, arrivalTime, cancelled: !!cancelled })),
    }) as unknown as Train
  const wait = (trains: Train[], now: number) => {
    const route = { trains } as RouteItem
    return awaitedRide(route, rideProgress(route, now), now)
  }
  const run = [
    ["2300", "09:00"],
    ["3300", "09:30"],
    ["3500", "09:45"],
    ["4600", "10:00"],
    ["680", "10:30"],
  ]
  const first = (delay = 0) => train(1, "4600", "680", at("10:00"), at("10:30"), run, delay)

  test("comes along its own run, by its delay, and stands at the rider's station until it leaves", () => {
    const place = (now: string, delay = 0) => {
      const { stops, train: t } = wait([first(delay)], at(now))!
      return [stops[t.stop]!.stationId, t.fraction]
    }
    expect(place("08:50")).toEqual(["2300", 0])
    expect(place("09:15")).toEqual(["2300", 15 / 29]) // in at 09:29
    expect(place("09:40", 10)).toEqual(["3300", 0])
    // In 40 seconds before it leaves, late as it is.
    expect(place("10:05", 10)).toEqual(["3500", expect.closeTo(10 / (15 - 40 / 60))])
    expect(place("10:09", 10)).toEqual(["3500", expect.closeTo(14 / (15 - 40 / 60))])
    expect(wait([first()], at("09:59") + 1000)!.status).toEqual({ kind: "atStation", stop: 3, minutes: 1 })
    expect(wait([first()], at("10:00"))).toBeUndefined()
  })
  test("only while waiting, and not for a train that starts there or is cancelled", () => {
    expect(wait([first()], at("10:10"))).toBeUndefined()
    expect(wait([train(1, "2300", "680", at("09:00"), at("10:30"), run)], at("08:50"))).toBeUndefined()
    expect(wait([{ ...first(), isCancelled: true }], at("09:15"))).toBeUndefined()
  })
  test("at a change: the next train, also on the walk to it", () => {
    const next = [
      ["7300", "09:40"],
      ["4600", "10:20"],
      ["680", "10:40"],
    ]
    const second = train(2, "4600", "680", at("10:20"), at("10:40"), next)
    const same = [train(1, "3500", "4600", at("09:45"), at("10:00"), run), second]
    expect(wait(same, at("09:50"))).toBeUndefined()
    expect(wait(same, at("10:10"))!.stops.map((s) => s.stationId)).toEqual(["7300", "4600", "680"])
    expect(wait([train(1, "3300", "3500", at("09:30"), at("09:45"), run), second], at("09:50"))!.train).toEqual({
      stop: 0,
      fraction: 10 / 39,
    })
  })
  test("a run over midnight, and stations it skips", () => {
    const night = [
      ["2300", "23:30"],
      ["3300", "23:40", "x"],
      ["3500", "23:50"],
      ["4600", "00:10"],
      ["680", "00:40"],
    ]
    const midnight = at("00:00")
    const ride = wait([train(1, "4600", "680", midnight + 10 * 60_000, midnight + 40 * 60_000, night)], midnight)!
    expect(ride.stops.map((s) => s.stationId)).toEqual(["2300", "3500", "4600", "680"])
    expect(ride.train).toEqual({ stop: 1, fraction: 10 / 19 })
  })
})
