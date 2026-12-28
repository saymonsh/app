import { afterEach, expect, test } from "bun:test"
import { brotliCompressSync } from "node:zlib"
import { latestFixes, readFixes } from "./train-fixes"

const visit = (train: number, lat: number, speed = 90, operator = "2") => ({
  RecordedAtTime: "2026-12-28T12:49:26+02:00",
  MonitoredVehicleJourney: {
    OperatorRef: operator,
    VehicleRef: String(train),
    VehicleLocation: { Longitude: "35.09", Latitude: String(lat) },
    Velocity: String(speed),
  },
})
const file = (...visits: unknown[]) => ({
  Siri: { ServiceDelivery: { StopMonitoringDelivery: [{ MonitoredStopVisit: visits }] } },
})

const realFetch = globalThis.fetch
afterEach(() => void (globalThis.fetch = realFetch))
/** Serves these files by name; the rest are not there. */
const serve = (files: Record<string, unknown>) => {
  const asked: string[] = []
  globalThis.fetch = (async (url: string) => {
    const name = url.split(".il/")[1]!
    asked.push(name)
    return name in files
      ? new Response(new Uint8Array(brotliCompressSync(JSON.stringify(files[name]))))
      : new Response("", { status: 404 })
  }) as unknown as typeof fetch
  return asked
}

test("reads the trains only, without those that have no GPS", () => {
  const fixes = readFixes(file(visit(127, 32.98), visit(5, 32.1, 40, "3"), visit(128, 0)) as never)
  expect([...fixes]).toEqual([[127, { at: Date.parse("2026-12-28T10:49:26Z"), lat: 32.98, lon: 35.09, speed: 90 }]])
})

test("takes the newest file there is, and tells a train that has not moved", async () => {
  const asked = serve({
    "2026/12/28/10/49.br": file(visit(1, 32.5), visit(2, 32.7)),
    "2026/12/28/10/47.br": file(visit(1, 32.5), visit(2, 32.6)),
  })
  const now = Date.parse("2026-12-28T10:51:05Z")
  const fixes = await latestFixes([1, 2, 3], now)
  expect(Object.keys(fixes)).toEqual(["1", "2"])
  expect([fixes[1]!.still, fixes[2]!.still]).toEqual([true, false])
  expect(asked).toEqual(["2026/12/28/10/50.br", "2026/12/28/10/49.br", "2026/12/28/10/47.br"])
  // Asked again at once: from memory.
  await latestFixes([1], now)
  expect(asked).toHaveLength(3)
})

test("has no places when the files cannot be reached", async () => {
  globalThis.fetch = (async () => {
    throw new Error("down")
  }) as unknown as typeof fetch
  expect(await latestFixes([1], Date.parse("2026-12-28T15:00:00Z"))).toEqual({})
})
