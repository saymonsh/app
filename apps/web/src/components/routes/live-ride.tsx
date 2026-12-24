import { lazy, Suspense, useEffect, useState } from "react"
import { TrainFront, X } from "lucide-react"
import type { RouteItem } from "@/lib/api/types"
import { nextChange, rideProgress, stopKey, type RideStop } from "@/lib/ride"
import { formatClock, naiveNow, setServerClock, type NaiveTime } from "@/lib/time"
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

/** "I'm on this train": where the trip is now. The route itself refreshes every minute with the search results. */
export function LiveRide({
  route,
  left,
  onLeft,
  updatedAt,
  onStop,
}: {
  route: RouteItem
  /** The last stop the rider was seen leaving, kept across refreshes (see `rideProgress`). */
  left: string | null
  onLeft: (left: string) => void
  /** When the results were fetched; null when the trip is no longer in them. */
  updatedAt: number | null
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

  const ride = rideProgress(route, now, left)
  const { stops, status, train } = ride
  // Also right when a stop is reached or left, so the train on the map does not wait there for the next tick.
  const change = nextChange(ride, now)
  useEffect(() => {
    const id = setTimeout(() => setNow(naiveNow()), Math.min(TICK_MS, change === undefined ? TICK_MS : change - now))
    return () => clearTimeout(id)
  }, [now, change])
  const seen = stops.map((s) => s.state).lastIndexOf("passed")
  const seenKey = seen > stops.findIndex((s) => stopKey(s) === left) ? stopKey(stops[seen]!) : null
  useEffect(() => {
    if (seenKey) onLeft(seenKey)
  }, [seenKey, onLeft])
  const stationName = (id: string) => stationNameById(id, locale) || t("ride.station", { id })
  const name = (stop: RideStop) => stationName(stop.stationId)
  const age = updatedAt === null ? 0 : Date.now() - updatedAt
  const endsEarly = route.trains.filter((tr) => tr.isLastStopChanged)
  const last = stops[stops.length - 1]

  let headline: string
  if (status.kind === "waiting") headline = t("ride.waiting", { station: name(stops[0]), minutes: status.minutes })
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
        age > STALE_MS && (
          <p className="mt-2 text-[14px] text-warning-text">{t("ride.stale", { minutes: Math.floor(age / 60_000) })}</p>
        )
      )}

      <Suspense fallback={<div className="mt-3 h-44 lg:h-56" />}>
        <RideMap ride={ride} dim={updatedAt === null || age > STALE_MS} cancelled={route.isCancelled} />
      </Suspense>

      <ol className="mt-2 flex flex-col">
        {stops.map((stop, i) => (
          <StopRow
            key={`${stop.stationId}-${i}`}
            stop={stop}
            name={name(stop)}
            isLast={i === stops.length - 1}
            boarding={i === 0}
            train={train.stop === i ? train.fraction : null}
          />
        ))}
      </ol>

      <p className="mt-2 text-[12px] text-muted">{t("ride.estimate")}</p>
    </section>
  )
}

/** `train`: the train is on this row's stretch of line, 0 = at this stop, 1 = at the next. */
function StopRow({
  stop,
  name,
  isLast,
  boarding,
  train,
}: {
  stop: RideStop
  name: string
  isLast: boolean
  boarding: boolean
  train: number | null
}) {
  const t = useT()
  const label = { passed: t("ride.passed"), current: t("ride.now"), next: t("ride.next"), upcoming: null }[stop.state]

  return (
    <li className={cn("relative flex items-center gap-3 py-1.5", stop.state === "passed" && "text-muted")}>
      {/* Rail line between the dots */}
      {!isLast && (
        <span
          className={cn("absolute start-[5px] top-1/2 h-full w-0.5", stop.state === "passed" ? "bg-brand" : "bg-line")}
          aria-hidden="true"
        />
      )}
      {/* ponytail: the stretch is drawn as this row's height; a taller next row (a change) puts the train a little early. */}
      {train !== null && train > 0 && (
        <span className="absolute start-[5px] top-1/2 w-0.5 bg-brand" style={{ height: `${train * 100}%` }} aria-hidden="true" />
      )}
      {train !== null && (
        <TrainFront
          className="absolute -start-1 z-10 size-5 -translate-y-1/2 rounded-full bg-surface p-0.5 text-brand-text"
          style={{ top: `calc(50% + ${train * 100}%)` }}
          aria-hidden="true"
        />
      )}
      <span
        className={cn(
          "relative size-3 shrink-0 rounded-full border-2",
          stop.state === "passed" && "border-brand bg-brand",
          stop.state === "current" && "border-brand bg-brand ring-4 ring-brand/25",
          stop.state === "next" && "border-brand bg-surface",
          stop.state === "upcoming" && "border-line-strong bg-surface",
        )}
        aria-hidden="true"
      />
      <span className={cn("min-w-0 flex-1 truncate text-[15px]", stop.state === "current" && "font-bold")}>
        {name}
        {stop.isChange && <span className="ms-1 text-[13px] text-warning-text">⇄</span>}
      </span>
      {/* Where to get on: the first train and each change (the platform of the train leaving). Outside the name, which
          gives way first on a narrow screen. */}
      {(boarding || stop.isChange) && stop.departure !== null && (
        <span className="shrink-0 text-[13px] text-muted">{t("details.platform", { platform: stop.platform })}</span>
      )}
      {label && (
        <span className={cn("badge text-[12px]", stop.state === "passed" ? "bg-line/60" : "bg-brand-soft text-brand-text")}>
          {label}
        </span>
      )}
      <span className="tabular shrink-0 text-[14px]">
        {/* A change shows both ends: getting in on one train, leaving on the next. */}
        {stop.isChange && stop.arrival !== null && stop.departure !== null ? (
          <span className="flex flex-col items-start leading-tight">
            <span>
              <span className="sr-only">{t("routes.arrival")} </span>
              <Clock scheduled={stop.arrival} expected={stop.expectedArrival} />
            </span>
            <span>
              <span className="sr-only">{t("routes.departure")} </span>
              <Clock scheduled={stop.departure} expected={stop.expectedDeparture} danger={stop.missed} />
            </span>
          </span>
        ) : (
          <Clock scheduled={stop.departure ?? stop.arrival} expected={stop.expectedDeparture ?? stop.expectedArrival} />
        )}
      </span>
    </li>
  )
}

/** Expected time, with the timetable time struck through beside it when they differ. */
function Clock({ scheduled, expected, danger }: { scheduled: NaiveTime | null; expected: NaiveTime | null; danger?: boolean }) {
  const t = useT()
  if (scheduled === null) return null
  if (expected === null || expected === scheduled)
    return <span className={cn(danger && "text-danger-text")}>{formatClock(scheduled)}</span>
  return (
    <>
      <span
        className={expected > scheduled ? "text-danger-text" : "text-success-text"}
        title={t("ride.expected", { time: formatClock(expected) })}
      >
        {formatClock(expected)}
      </span>{" "}
      <s className="text-[12px] text-muted">{formatClock(scheduled)}</s>
    </>
  )
}
