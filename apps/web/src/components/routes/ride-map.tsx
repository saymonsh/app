import { useEffect, useMemo, useRef, useState } from "react"
import type { Map as LeafletMap, LayerGroup, Point } from "leaflet"
import "leaflet/dist/leaflet.css"
import type { Ride } from "@/lib/ride"
import { mapFile } from "@/lib/map-file"
import { pathPart, rideLegs, ridePath, stationPoint, trainMeters, type LatLon } from "@/lib/rail-path"
import { naiveSkew } from "@/lib/time"
import { stationNameById } from "@/data/stations"
import { useLocale, useT } from "@/i18n"
import { cn } from "@/lib/cn"

/** Close enough to see the train move: about 4 m a pixel. */
const FOLLOW_ZOOM = 15
/** The train is drawn at about its real length, but never shorter than this many pixels. */
const TRAIN_M = 200
const TRAIN_PX = 30
const CARS = 3
/** How fast the train on screen closes in on a position that jumped (a new delay). */
const GLIDE_MS = 500

// A street map under the ride, in greys so the ride's line stands out. The map is our own file (lib/map-file.ts).
// Leaflet touches window on import, so it loads in the browser only (the page is rendered on the server first).
// Default export: live-ride.tsx loads this file (and Leaflet with it) only when a ride is open.
export default function RideMap({ ride, dim, cancelled }: { ride: Ride; dim: boolean; cancelled: boolean }) {
  const t = useT()
  const locale = useLocale()
  // Near: the map runs along with the train. Whole: the full trip.
  const [whole, setWhole] = useState(false)
  const [zoom, setZoom] = useState(0)
  const [, setSize] = useState<Point>()
  const [failed, setFailed] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<{ m: LeafletMap; layer: LayerGroup; L: typeof import("leaflet") } | null>(null)
  const trip = ride.stops.map((s) => s.stationId).join(",")
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the path depends on the stations only
  const path = useMemo(() => ridePath(ride), [trip])
  // The train is moved between renders, from the latest ride.
  const latest = useRef(ride)
  latest.current = ride

  useEffect(() => {
    let gone = false
    let made: LeafletMap | undefined
    Promise.all([import("leaflet"), import("pmtiles")])
      .then(async ([L, { PMTiles }]) => {
        // protomaps-leaflet looks for a global L, already when it loads.
        Object.assign(window, { L: L.default ?? L })
        return { L, PMTiles, leafletLayer: (await import("protomaps-leaflet")).leafletLayer }
      })
      .then(
        ({ L, PMTiles, leafletLayer }) => {
          if (gone || !box.current) return
          made = L.map(box.current, { zoomControl: false, scrollWheelZoom: false, zoomSnap: 0.25, maxZoom: 17 })
          leafletLayer({
            url: new PMTiles(mapFile),
            maxDataZoom: 14,
            flavor: "light",
            lang: locale,
            attribution:
              '<a href="https://protomaps.com">Protomaps</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
          }).addTo(made)
          made.on("zoomend", () => setZoom(made!.getZoom()))
          setMap({ m: made, layer: L.layerGroup().addTo(made), L })
        },
        () => !gone && setFailed(true),
      )
    return () => {
      gone = true
      made?.remove()
      setMap(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the map is made once per trip; the drawing below follows the ride
  }, [trip, locale])

  const here = ride.train.stop
  useEffect(() => {
    if (!map) return
    const { L, m } = map
    if (!whole) {
      // Held on the train by the effect below, so a finger on the map scrolls the page.
      m.dragging.disable()
      return () => void m.dragging.enable()
    }
    const points = path.line.length ? path.line : ([[31.5, 34.9]] as LatLon[])
    const fit = () =>
      m.fitBounds(L.latLngBounds(points), {
        paddingTopLeft: [20, 20],
        paddingBottomRight: [20, 28],
        maxZoom: 14,
        animate: false,
      })
    fit()
    // The window changed size: fit at once, then draw again so the names are placed for the new size.
    const onResize = () => {
      fit()
      setSize(m.getSize())
    }
    m.on("resize", onResize)
    return () => void m.off("resize", onResize)
  }, [map, whole, path])

  // The train itself: moved every frame along the track, with the map under it in the near view.
  const train = useRef<SVGSVGElement>(null)
  useEffect(() => {
    if (!map || !train.current) return
    const { m } = map
    const svg = train.current
    const pane = m.getPane("train") ?? m.createPane("train")
    pane.style.zIndex = "620" // over the stations, under their names
    pane.appendChild(svg)
    const mapPane = m.getPane("mapPane")!
    const all = <E extends Element>(name: string) => Array.from(svg.querySelectorAll<E>(`[data-part="${name}"]`))
    const [casing] = all<SVGElement>("casing")
    const cars = all<SVGElement>("car")
    const [walker] = all<SVGElement>("walker")
    const skew = naiveSkew()
    let shown: number | undefined
    let before = 0
    let drawn = ""
    let laid = ""
    let zooming = false

    const draw = (time: number) => {
      if (zooming) return
      const target = trainMeters(latest.current, path, Date.now() + skew)
      svg.style.display = target === undefined ? "none" : ""
      if (target === undefined) {
        shown = undefined
        return
      }
      shown = shown === undefined ? target : target + (shown - target) * Math.exp(-(time - before) / GLIDE_MS)
      before = time
      if (!whole && drawn === "") m.setView(pathPart(path, shown, shown)[0]!, FOLLOW_ZOOM, { animate: false })

      // Not latLngToLayerPoint, which rounds to whole pixels: at this pace the train would tick from one to the next.
      const pixels = (p: LatLon) => m.project(p).subtract(m.getPixelOrigin())
      const list = (points: LatLon[]) =>
        points
          .map(pixels)
          .map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`)
          .join(" ")
      // The line and the stations stay put on the map; only a new zoom or a map set up afresh moves them.
      const ground = `${m.getZoom()},${m.getPixelOrigin()}`
      if (ground !== laid) {
        laid = ground
        const legs = rideLegs(latest.current)
        all("leg").forEach((leg, i) => leg.setAttribute("points", list(legs[i]?.line ?? [])))
        all<SVGElement>("station").forEach((dot, i) => {
          const p = stationPoint(latest.current.stops[i]!.stationId)
          dot.style.display = p ? "" : "none"
          if (!p) return
          dot.setAttribute("cx", String(pixels(p).x))
          dot.setAttribute("cy", String(pixels(p).y))
        })
      }
      const middle = pixels(pathPart(path, shown, shown)[0]!)
      const key = `${middle.x.toFixed(1)},${middle.y.toFixed(1)},${m.getZoom()},${m.getSize()}`
      if (key === drawn) return
      drawn = key

      if (!whole) {
        const off = middle.subtract(m.containerPointToLayerPoint(m.getSize().divideBy(2)))
        const step = off.round()
        if (step.x || step.y) m.panBy(step, { animate: false })
        // Leaflet moves by whole pixels; the rest is added on top.
        mapPane.style.translate = `${step.x - off.x}px ${step.y - off.y}px`
      }

      const perPixel = (40075016 * Math.cos((m.getCenter().lat * Math.PI) / 180)) / 2 ** (m.getZoom() + 8)
      const size = Math.min(Math.max(TRAIN_M, TRAIN_PX * perPixel), path.at.at(-1) ?? 0)
      const back = Math.min(Math.max(0, shown - size / 2), (path.at.at(-1) ?? 0) - size)
      const points = (from: number, to: number) => list(pathPart(path, from, to))
      const { stops, train: position, status } = latest.current
      const onFoot = status.kind === "moving" && !!stops[position.stop + 1]?.walk
      walker!.style.display = onFoot ? "" : "none"
      walker!.setAttribute("cx", String(middle.x))
      walker!.setAttribute("cy", String(middle.y))
      casing!.style.display = onFoot ? "none" : ""
      // The round ends of a stroke reach half its width past the line: 3 px a car, and 1 px between cars.
      const inset = 4 * perPixel
      casing!.setAttribute("points", points(back + inset, back + size - inset))
      cars.forEach((car, i) => {
        car.style.display = onFoot ? "none" : ""
        car.setAttribute("points", points(back + (size * i) / CARS + inset, back + (size * (i + 1)) / CARS - inset))
      })
    }

    const onZoomStart = () => {
      zooming = true
      svg.style.visibility = "hidden"
    }
    const onZoomEnd = () => {
      zooming = false
      svg.style.visibility = ""
      draw(performance.now())
    }
    m.on("zoomstart", onZoomStart)
    m.on("zoomend", onZoomEnd)
    draw(performance.now())

    let frame = 0
    let timer: ReturnType<typeof setInterval> | undefined
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) timer = setInterval(() => draw(performance.now()), 15_000)
    else {
      const run = (time: number) => {
        draw(time)
        frame = requestAnimationFrame(run)
      }
      frame = requestAnimationFrame(run)
    }
    return () => {
      cancelAnimationFrame(frame)
      clearInterval(timer)
      m.off("zoomstart", onZoomStart)
      m.off("zoomend", onZoomEnd)
      mapPane.style.translate = ""
    }
  }, [map, whole, path])

  useEffect(() => {
    if (!map) return
    const { L, layer, m } = map
    layer.clearLayers()
    // Names only for the stations that matter to this trip: where it starts and ends, the changes, and the next stop.
    // ponytail: a name that would sit on one already drawn is left out (pixel check at this zoom; redrawn on zoom).
    const named: { x: number; y: number }[] = []
    ride.stops.forEach((s, i) => {
      const p = stationPoint(s.stationId)
      if (!p) return
      const big = i === 0 || i === ride.stops.length - 1 || s.isChange
      if (whole && !big && i !== here + 1) return
      const label = (direction: "left" | "right") => {
        L.tooltip({
          permanent: true,
          direction,
          offset: [direction === "right" ? 6 : -6, 0],
          className: "ride-map-name",
        })
          .setLatLng(p)
          .setContent(stationNameById(s.stationId, locale))
          .addTo(layer)
      }
      // Running with the train, stations come and go one at a time: every name fits.
      if (!whole) return label("right")
      const { x, y } = m.latLngToContainerPoint(p)
      // A name at the top edge, or down on the credit line, would be cut or covered: leave it out (the fit keeps 30px free below).
      if (y < 14 || y > m.getSize().y - 24) return
      if (named.some((n) => Math.abs(n.y - y) < 28 && Math.abs(n.x - x) < 150)) return
      named.push({ x, y })
      label(x < m.getSize().x / 2 ? "right" : "left")
    })
  })

  if (failed) return <p className="mt-3 text-[13px] text-muted">{t("ride.mapFailed")}</p>
  return (
    <div className="mt-3">
      {/* The switch sits above the map, not on it, so it never covers a station name. */}
      <div className="mb-1.5 flex justify-end">
        <button
          type="button"
          onClick={() => setWhole((w) => !w)}
          className="rounded-full px-2 py-0.5 text-[13px] font-semibold text-brand-text hover:bg-brand/10"
        >
          {t(whole ? "ride.mapNear" : "ride.mapWhole")}
        </button>
      </div>
      {/* Moved into the map's own layers once it is made. */}
      <div hidden>
        <svg
          ref={train}
          width="1"
          height="1"
          aria-hidden="true"
          className={cn("pointer-events-none absolute overflow-visible", dim ? "text-muted" : "text-brand-strong")}
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {/* The line and the stations are in the same drawing as the train, so they move as one. */}
          {rideLegs(ride).map((leg, i) => (
            <polyline
              key={i}
              data-part="leg"
              stroke={`var(--color-${cancelled ? "danger" : leg.walk || leg.passed ? "line-strong" : "brand"})`}
              strokeWidth={leg.walk ? 3 : 5}
              strokeDasharray={leg.walk ? "1 7" : cancelled ? "8 6" : undefined}
            />
          ))}
          {ride.stops.map((stop, i) => (
            <circle
              key={i}
              data-part="station"
              r={i === 0 || i === ride.stops.length - 1 || stop.isChange ? 6 : 4}
              fill="#fff"
              stroke="var(--color-brand-strong)"
              strokeWidth="2"
            />
          ))}
          <polyline data-part="casing" stroke="#fff" strokeWidth="11" />
          {Array.from({ length: CARS }, (_, i) => (
            <polyline key={i} data-part="car" stroke="currentColor" strokeWidth="7" />
          ))}
          <circle data-part="walker" r="7" fill="currentColor" stroke="#fff" strokeWidth="3" />
        </svg>
      </div>
      <div
        ref={box}
        dir="ltr"
        data-zoom={zoom}
        className="h-44 w-full overflow-hidden rounded-xl border border-line lg:h-56 [&_.leaflet-tile-pane]:opacity-70 [&_.leaflet-tile-pane]:grayscale [&_.ride-map-name]:rounded-md [&_.ride-map-name]:border-0 [&_.ride-map-name]:px-1.5 [&_.ride-map-name]:py-0.5 [&_.ride-map-name]:text-[12px] [&_.ride-map-name]:font-semibold [&_.ride-map-name]:shadow-sm [&_.ride-map-name]:before:hidden"
      />
    </div>
  )
}
