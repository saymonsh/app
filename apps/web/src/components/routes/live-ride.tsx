import { useEffect, useState } from "react"
import { TrainFront, X } from "lucide-react"
import type { RouteItem } from "@/lib/api/types"
import { rideProgress, type RideStop } from "@/lib/ride"
import { formatClock, naiveNow, type NaiveTime } from "@/lib/time"
import { stationNameById } from "@/data/stations"
import { useLocale, useT } from "@/i18n"
import { cn } from "@/lib/cn"

const TICK_MS = 15_000

/** "I'm on this train": where the trip is now. The route itself refreshes every minute with the search results. */
export function LiveRide({ route, onStop }: { route: RouteItem; onStop: () => void }) {
  const t = useT()
  const locale = useLocale()
  const [now, setNow] = useState(() => naiveNow())
  useEffect(() => {
    const id = setInterval(() => setNow(naiveNow()), TICK_MS)
    return () => clearInterval(id)
  }, [])

  const { stops, status, progress } = rideProgress(route, now)
  const name = (stop: RideStop) => stationNameById(stop.stationId, locale)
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
  const liveText = status.kind === "missedChange" ? headline : focus ? `${t(focus.state === "current" ? "ride.now" : "ride.next")}: ${name(focus)}` : ""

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

      {missedAhead && <p className="mt-2 text-[14px] text-danger-text">{t("details.missedChange")}</p>}

      {/* Place axis: the stations along one line, spaced by time, with the train between them. */}
      <div className="relative mx-3 mb-7 mt-6 h-1 rounded-full bg-line" aria-hidden="true">
        <div className="absolute inset-y-0 start-0 rounded-full bg-brand" style={{ width: `${progress * 100}%` }} />
        {stops.map((stop, i) => (
          <span
            key={`${stop.stationId}-${i}`}
            className={cn(
              "absolute top-1/2 size-3 -translate-y-1/2 rounded-full border-2 bg-surface ltr:-translate-x-1/2 rtl:translate-x-1/2",
              stop.state === "passed" || stop.state === "current" ? "border-brand bg-brand" : "border-line-strong",
              stop.isChange && "size-3.5 border-warning-text",
            )}
            style={{ insetInlineStart: `${stop.position * 100}%` }}
          />
        ))}
        <TrainFront
          className="absolute -top-6 size-5 text-brand-text ltr:-translate-x-1/2 rtl:translate-x-1/2"
          style={{ insetInlineStart: `${progress * 100}%` }}
        />
        <span className="absolute top-3 -start-3 whitespace-nowrap text-[12px] text-muted">
          {name(stops[0])}
        </span>
        <span className="absolute top-3 -end-3 whitespace-nowrap text-[12px] text-muted">
          {name(last)}
        </span>
      </div>

      <ol className="flex flex-col">
        {stops.map((stop, i) => (
          <StopRow key={`${stop.stationId}-${i}`} stop={stop} name={name(stop)} isLast={i === stops.length - 1} />
        ))}
      </ol>

      <p className="mt-2 text-[12px] text-muted">{t("ride.estimate")}</p>
    </section>
  )
}

function StopRow({ stop, name, isLast }: { stop: RideStop; name: string; isLast: boolean }) {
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
      {label && (
        <span className={cn("badge text-[12px]", stop.state === "passed" ? "bg-line/60" : "bg-brand-soft text-brand-text")}>{label}</span>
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
      <span className="text-danger-text" title={t("ride.expected", { time: formatClock(expected) })}>
        {formatClock(expected)}
      </span>{" "}
      <s className="text-[12px] text-muted">{formatClock(scheduled)}</s>
    </>
  )
}
