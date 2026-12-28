import { lazy, Suspense, useEffect, useState } from "react"
import { X } from "lucide-react"
import type { RouteItem } from "@/lib/api/types"
import { awaitedRide, holdRide, nextChange, rideProgress, stopKey, type Hold, type RideStop } from "@/lib/ride"
import { naiveNow, setServerClock } from "@/lib/time"
import { stationNameById } from "@/data/stations"
import { useLocale, useT } from "@/i18n"
import { cn } from "@/lib/cn"

const TICK_MS = 15_000
const STALE_MS = 2 * 60_000

// The map, Leaflet and the track file load only once a ride is open; with no network then, the ride shows without it.
const RideMap = lazy(() => import("./ride-map").catch(() => ({ default: MapFailed })))
function MapFailed() {
  return <p className="mt-3 text-[13px] text-muted">{useT()("ride.mapFailed")}</p>
}

/** Where the train is on the list of stops: at `from`, or `fraction` of the way from it to `to`. */
export interface TrainPlace {
  trainNumber: number
  from: string
  to: string | undefined
  fraction: number
}

/** "I'm on this train": where the trip is now. The route itself refreshes every minute with the search results. */
export function LiveRide({
  route,
  left,
  onLeft,
  onTrain,
  updatedAt,
  refreshing,
  onStop,
}: {
  route: RouteItem
  /** The last stop the rider was seen leaving, kept across refreshes (see `rideProgress`). */
  left: string | null
  onLeft: (left: string) => void
  /** Told where the train is, for the trip's list of stops to mark. */
  onTrain: (place: TrainPlace) => void
  /** When the results were fetched; null when the trip is no longer in them. */
  updatedAt: number | null
  /** Newer results are on their way: back in a tab left for a while, nothing is said of the old ones until these are in. */
  refreshing: boolean
  onStop: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const [now, setNow] = useState(() => naiveNow())
  // The position comes from the clock, so a device clock minutes off moves the train as far. The server's clock is
  // read from a small file of this site (no request to the railway).
  useEffect(() => {
    fetch("/robots.txt", { method: "HEAD", cache: "no-store" })
      .then((response) => {
        setServerClock(response.headers.get("date"))
        setNow(naiveNow())
      })
      .catch(() => {})
  }, [])

  // When the delay changes, the train goes on from where it was seen: it does not skip a stop, or go back from one.
  const [known, setKnown] = useState<{ route: RouteItem; hold: Hold | null; awaitedHold: Hold | null }>({
    route,
    hold: null,
    awaitedHold: null,
  })
  let { hold, awaitedHold } = known
  if (known.route !== route) {
    const delays = (r: RouteItem) => r.trains.map((tr) => tr.delay).join(",")
    if (delays(known.route) !== delays(route)) {
      const time = naiveNow()
      const before = rideProgress(known.route, time, left, hold)
      awaitedHold = holdRide(awaitedRide(known.route, before, time, awaitedHold), time)
      hold = holdRide(before, time)
    }
    setKnown({ route, hold, awaitedHold })
  }

  const ride = rideProgress(route, now, left, hold)
  const { stops, status } = ride
  // Also right when a stop is reached or left, so the train on the map does not wait there for the next tick.
  // While the rider waits for a train: that train, on its way to them.
  const awaited = awaitedRide(route, ride, now, awaitedHold)
  const changes = [ride, awaited].flatMap((r) => (r && nextChange(r, now)) ?? [])
  const change = changes.length ? Math.min(...changes) : undefined
  useEffect(() => {
    const id = setTimeout(() => setNow(naiveNow()), Math.min(TICK_MS, change === undefined ? TICK_MS : change - now))
    return () => clearTimeout(id)
  }, [now, change])
  const seen = stops.map((s) => s.state).lastIndexOf("passed")
  const seenKey = seen > stops.findIndex((s) => stopKey(s) === left) ? stopKey(stops[seen]!) : null
  useEffect(() => {
    if (seenKey) onLeft(seenKey)
  }, [seenKey, onLeft])
  const seenTrain = awaited ?? ride
  const { stationId: from, trainNumber } = seenTrain.stops[seenTrain.train.stop]!
  const to = seenTrain.stops[seenTrain.train.stop + 1]?.stationId
  const { fraction } = seenTrain.train
  useEffect(() => onTrain({ trainNumber, from, to, fraction }), [onTrain, trainNumber, from, to, fraction])
  const stationName = (id: string) => stationNameById(id, locale) || t("ride.station", { id })
  const name = (stop: RideStop) => stationName(stop.stationId)
  const age = updatedAt === null ? 0 : Date.now() - updatedAt
  const stale = age > STALE_MS && !refreshing
  const endsEarly = route.trains.filter((tr) => tr.isLastStopChanged)
  const last = stops[stops.length - 1]

  /** The train the rider waits for is in: it stands at their station until it leaves. */
  const trainIsIn = awaited?.status.kind === "atStation" && awaited.stops[awaited.status.stop]!.stationId === stops[0].stationId

  let headline: string
  if (status.kind === "waiting")
    headline = t(trainIsIn ? "ride.atStation" : "ride.waiting", { station: name(stops[0]), minutes: status.minutes })
  else if (status.kind === "missedChange") headline = t("ride.missed", { station: name(stops[status.stop]) })
  else if (status.kind === "arrived") headline = t("ride.arrived", { station: name(last) })
  else if (status.kind === "moving") headline = t("ride.moving", { station: name(stops[status.stop]), minutes: status.minutes })
  else {
    const stop = stops[status.stop]
    headline = stop.isChange
      ? t("ride.change", { station: name(stop), number: stop.trainNumber, minutes: status.minutes })
      : t("ride.atStation", { station: name(stop), minutes: status.minutes })
  }

  const missedAhead = status.kind !== "missedChange" && stops.find((s) => s.missed)
  // Read out only when the stop changes, not every minute the countdown moves.
  const focus = stops.find((s) => s.state === "current") ?? stops.find((s) => s.state === "next")
  const liveText =
    status.kind === "missedChange"
      ? headline
      : focus
        ? `${t(focus.state === "current" ? "ride.now" : "ride.next")}: ${name(focus)}`
        : ""

  return (
    <section className="rounded-2xl border border-brand/40 bg-surface px-4 py-3" aria-label={t("ride.title")}>
      <div className="flex items-start justify-between gap-3">
        <p className={cn("text-[17px] font-bold", status.kind === "missedChange" && "text-danger-text")}>{headline}</p>
        <span className="sr-only" aria-live="polite">
          {liveText}
        </span>
        <button type="button" className="icon-btn shrink-0" onClick={onStop} aria-label={t("ride.stop")}>
          <X className="size-5" />
        </button>
      </div>

      {route.isCancelled && <p className="mt-2 text-[14px] font-bold text-danger-text">{t("ride.cancelled")}</p>}
      {endsEarly.map((tr) => (
        <p key={tr.trainNumber} className="mt-2 text-[14px] text-danger-text">
          {t("details.lastStopChanged", { station: stationName(tr.lastStopId) })}
        </p>
      ))}
      {missedAhead && <p className="mt-2 text-[14px] text-danger-text">{t("details.missedChange")}</p>}
      {updatedAt === null ? (
        <p className="mt-2 text-[14px] text-warning-text">{t("ride.lost")}</p>
      ) : (
        stale && <p className="mt-2 text-[14px] text-warning-text">{t("ride.stale", { minutes: Math.floor(age / 60_000) })}</p>
      )}

      <Suspense fallback={<div className="mt-3 h-44 lg:h-56" />}>
        <RideMap
          ride={ride}
          awaited={awaited}
          train={route.trains.find((tr) => tr.trainNumber === trainNumber)}
          dim={updatedAt === null || stale}
          cancelled={route.isCancelled}
        />
      </Suspense>

      <p className="mt-2 text-[12px] text-muted">{t("ride.estimate")}</p>
    </section>
  )
}
