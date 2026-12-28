import { brotliDecompressSync } from "node:zlib"
import type { TrainFix } from "@/lib/train-fix"

// Server only (node:zlib): the browser asks through find-train-fixes.ts.

/**
 * Where trains are by their GPS. The Ministry of Transport's real-time feed needs a key; the Public Knowledge Workshop
 * (Hasadna) asks it every minute for the whole country and publishes each answer as a file, named by its minute in UTC.
 * The file is the same for everyone, so nothing about the rider is sent there.
 */
const FILES = process.env.TRAIN_POSITIONS_BASE ?? "https://open-bus-siri-requester.hasadna.org.il"
const ISRAEL_RAILWAYS = "2"
const TIMEOUT_MS = 6_000
const MINUTE = 60_000
/** A file is written about a minute after its name; one is missing now and then. */
const LOOK_BACK = 4
/** The older file a place is compared with, to tell a GPS that is stuck. */
const COMPARE_MINUTES = 2
/** How long before looking again for a file that was not there. */
const RETRY_MS = 15_000

interface Visit {
  RecordedAtTime?: string
  MonitoredVehicleJourney?: {
    OperatorRef?: string
    VehicleRef?: string
    VehicleLocation?: { Longitude?: string; Latitude?: string }
    Velocity?: string
  }
}
interface Snapshot {
  Siri?: { ServiceDelivery?: { StopMonitoringDelivery?: Array<{ MonitoredStopVisit?: Visit[] }> } }
}
type Fixes = Map<number, Omit<TrainFix, "still">>

/** The trains in one file, by train number (which the feed gives as the vehicle). */
export function readFixes(snapshot: Snapshot): Fixes {
  const fixes: Fixes = new Map()
  for (const delivery of snapshot.Siri?.ServiceDelivery?.StopMonitoringDelivery ?? []) {
    for (const { RecordedAtTime, MonitoredVehicleJourney: journey } of delivery.MonitoredStopVisit ?? []) {
      if (journey?.OperatorRef !== ISRAEL_RAILWAYS) continue
      const lat = Number(journey.VehicleLocation?.Latitude)
      const lon = Number(journey.VehicleLocation?.Longitude)
      const at = Date.parse(RecordedAtTime ?? "")
      // A train with no GPS is at 0, 0.
      if (!lat || !lon || Number.isNaN(at)) continue
      fixes.set(Number(journey.VehicleRef), { at, lat, lon, speed: Number(journey.Velocity) || 0 })
    }
  }
  return fixes
}

/** Files already read, by minute; null: not there when last looked for. Values, not promises: Workers cannot share those between requests. */
const files = new Map<number, { fixes: Fixes | null; readAt: number }>()

async function readFile(minute: number): Promise<Fixes | null> {
  const known = files.get(minute)
  if (known && (known.fixes || Date.now() - known.readAt < RETRY_MS)) return known.fixes
  const name = new Date(minute * MINUTE).toISOString().slice(0, 16).replace(/[-T:]/g, "/")
  let fixes: Fixes | null = null
  try {
    const response = await fetch(`${FILES}/${name}.br`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (response.ok) fixes = readFixes(JSON.parse(brotliDecompressSync(await response.arrayBuffer()).toString()))
  } catch {
    // Out of reach or half written: the map goes on by the timetable.
  }
  files.set(minute, { fixes, readAt: Date.now() })
  for (const old of files.keys()) if (old < minute - LOOK_BACK - COMPARE_MINUTES) files.delete(old)
  return fixes
}

/** The latest place of each of these trains; one the feed does not have is left out. */
export async function latestFixes(trains: number[], now = Date.now()): Promise<Record<number, TrainFix>> {
  const thisMinute = Math.floor(now / MINUTE)
  for (let minute = thisMinute - 1; minute >= thisMinute - LOOK_BACK; minute--) {
    const fixes = await readFile(minute)
    if (!fixes) continue
    const before = await readFile(minute - COMPARE_MINUTES)
    return Object.fromEntries(
      trains.flatMap((train) => {
        const fix = fixes.get(train)
        const old = before?.get(train)
        return fix ? [[train, { ...fix, still: old?.lat === fix.lat && old.lon === fix.lon }]] : []
      }),
    )
  }
  return {}
}
