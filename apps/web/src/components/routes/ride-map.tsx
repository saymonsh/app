import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import type { Map as LeafletMap, LatLng, LayerGroup, Point, ZoomAnimEvent, FitBoundsOptions } from "leaflet"
import { LocateFixed, Map as MapIcon } from "lucide-react"
import "leaflet/dist/leaflet.css"
import type { Train } from "@/lib/api/types"
import type { Ride } from "@/lib/ride"
import { mapFile } from "@/lib/map-file"
import {
  callAtStops,
  easeTrain,
  pathPart,
  restOfRun,
  rideLegs,
  ridePath,
  stationPoint,
  trainMeters,
  type LatLon,
  type Call,
  type RidePath,
} from "@/lib/rail-path"
import { naiveSkew } from "@/lib/time"
import { stationNameById } from "@/data/stations"
import { useLocale, useT } from "@/i18n"
import { cn } from "@/lib/cn"
import { Tooltip } from "../tooltip"

/** Close enough to see the train move: about 1 m a pixel. */
const FOLLOW_ZOOM = 17
/** The train is drawn to the map's scale: three cars, each as long and as wide as a car of Israel Railways' Siemens Desiro HC. */
const CARS = 3
const TRAIN_M = CARS * 26.2
const TRAIN_WIDTH_M = 2.82
/** Further out the width would be a pixel or two to scale: never thinner than this. */
const TRAIN_MIN_PX = 4
/** Further out than this the train is too short to make out: a dot, and only the main stations have their names. */
const TRAIN_MIN_ZOOM = 15.5
/** The track the train has already covered: the ride's blue, but lighter. */
const BEHIND = "color-mix(in srgb, var(--color-brand) 50%, white)"
/** How much turning is one zoom level: one notch of a mouse wheel. */
const WHEEL_PX = 120
/** How fast the map closes in on the zoom the wheel asked for. */
const WHEEL_MS = 80

/** What Leaflet's own pinch zoom moves the map with: any zoom, drawn at once, keeping the tiles. */
type ZoomableMap = LeafletMap & {
  _moveStart(zoomChanged: boolean, noMoveStart: boolean): void
  _move(center: LatLng, zoom: number, data: { pinch: true; round: false }): void
  _moveEnd(zoomChanged: boolean): void
  /** Ends a zoom animation at once; does nothing when none is running. */
  _onZoomTransitionEnd(): void
}

// A street map under the ride, in greys so the ride's line stands out. The map is our own file (lib/map-file.ts).
// Leaflet touches window on import, so it loads in the browser only (the page is rendered on the server first).
// Default export: live-ride.tsx loads this file (and Leaflet with it) only when a ride is open.
export default function RideMap({
  ride,
  awaited,
  train: running,
  dim,
  cancelled,
  placed,
}: {
  ride: Ride
  /** While the rider waits: the run of the train they wait for, up to them (see `awaitedRide`) */
  awaited: Ride | undefined
  /** The train the rider is on, or waits for */
  train: Train | undefined
  dim: boolean
  cancelled: boolean
  /** Whether the train's own place has been looked for: once it has, the train is put there at once */
  placed: boolean
}) {
  const t = useT()
  const locale = useLocale()
  // Near: the map runs along with the train; while the rider waits for it, it shows the train and them. Whole: the full trip.
  // A new object on every press, so that pressing the view already picked brings the map back to it.
  const [view, setView] = useState({ whole: false })
  const { whole } = view
  /** The rider zoomed or dragged the map away from the picked view. */
  const [moved, setMoved] = useState(false)
  const isMoved = useRef(moved)
  isMoved.current = moved
  const waiting = !!awaited
  /** The map holds a stretch in view instead of running along: the whole trip, or the way from the awaited train to the rider. */
  const framed = whole || waiting
  const [zoom, setZoom] = useState(0)
  const [, setFar] = useState(false)
  const [, setSize] = useState<Point>()
  const [failed, setFailed] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<{ m: LeafletMap; layer: LayerGroup; L: typeof import("leaflet") } | null>(null)
  const trip = ride.stops.map((s) => s.place).join(",")
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the path depends on the stations only
  const path = useMemo(() => ridePath(ride), [trip])
  const approach = awaited?.stops.map((s) => s.place).join(",")
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the path depends on the stations only
  const awaitedPath = useMemo(() => awaited && ridePath(awaited), [approach])
  // The rest of that train's run, before and after the rider's part of it.
  const run = running && [running.trainNumber, running.lastStopId, ...running.routeStations.map((s) => s.stationId)].join(",")
  // eslint-disable-next-line react-hooks/exhaustive-deps -- depends on the stations only
  const rest = useMemo(() => (running ? restOfRun(running) : []), [run])
  // The train is moved between renders, from the latest ride.
  const latest = useRef(ride)
  latest.current = ride
  const latestAwaited = useRef<{ ride: Ride; path: RidePath }>(undefined)
  latestAwaited.current = awaited && awaitedPath && { ride: awaited, path: awaitedPath }
  const latestPlaced = useRef(placed)
  latestPlaced.current = placed
  const latestRest = useRef(rest)
  latestRest.current = rest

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
          made = L.map(box.current, { zoomControl: false, scrollWheelZoom: false, zoomSnap: 0.25, minZoom: 6, maxZoom: 19 })
          leafletLayer({
            url: new PMTiles(mapFile),
            maxDataZoom: 14,
            flavor: "light",
            lang: locale,
            attribution:
              '<a href="https://protomaps.com">Protomaps</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
          }).addTo(made)
          const names = { zoomInTitle: t("ride.zoomIn"), zoomOutTitle: t("ride.zoomOut") }
          L.control.zoom({ position: "topleft", ...names }).addTo(made)
          made.on("zoom", () => setFar(made!.getZoom() < TRAIN_MIN_ZOOM))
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
  /** Set while the map closes in by itself, which is not the rider moving it. */
  const closing = useRef<LeafletMap>(undefined)
  const lastFrame = useRef<unknown[]>([])
  /** What a framed view holds: the trip in the whole view, and the way from the awaited train, wherever it is now, to the rider. */
  const inFrame = () => {
    const wait = latestAwaited.current
    const { shown, on } = lastDrawn.current
    const from = wait && (on === wait.path ? shown : trainMeters(wait.ride, wait.path, Date.now() + naiveSkew()))
    const coming = wait && from !== undefined ? pathPart(wait.path, from, wait.path.stops.at(-2)!) : []
    const at = trainMeters(ride, path, Date.now() + naiveSkew())
    const trip = whole ? path.line : at === undefined ? [] : pathPart(path, at, at)
    const points = [...trip, ...coming]
    return map!.L.latLngBounds(points.length ? points : [[31.5, 34.9]])
  }
  const FRAME = { paddingTopLeft: [20, 20], paddingBottomRight: [20, 28] } satisfies FitBoundsOptions
  const latestFit = useRef(() => {})
  latestFit.current = () => map!.m.fitBounds(inFrame(), { ...FRAME, maxZoom: whole ? 14 : FOLLOW_ZOOM, animate: false })
  useEffect(() => {
    if (!map) return
    const { m } = map
    // Near, zooming keeps the train in the middle; in a framed view it goes to where the pointer is.
    m.options.touchZoom = m.options.doubleClickZoom = framed ? true : "center"
    // A mouse can drag the map off the train; a finger scrolls the page.
    const still = !whole && !matchMedia("(pointer: fine)").matches
    if (still) m.dragging.disable()
    // The window changed size: fit at once, then draw again so the names are placed for the new size.
    const onResize = () => {
      latestFit.current()
      setMoved(false)
      setSize(m.getSize())
    }
    if (framed) {
      // When only the waiting began or ended, a map the rider has moved stays where it is.
      if (!isMoved.current || lastFrame.current[0] !== map || lastFrame.current[1] !== path) latestFit.current()
      m.on("resize", onResize)
    }
    lastFrame.current = [map, path]
    return () => {
      m.off("resize", onResize)
      if (still) m.dragging.enable()
    }
  }, [map, view, whole, framed, path, awaitedPath])

  // As the awaited train comes near, the map closes in: in steps, once there is half a zoom level to gain.
  useEffect(() => {
    if (!map || !awaited || isMoved.current) return
    const { L, m } = map
    // One at a time: a second one started on top of the first leaves the train stuck, waiting for a zoom that is over.
    if (closing.current === m) return
    const bounds = inFrame()
    const goal = Math.min(whole ? 14 : FOLLOW_ZOOM, m.getBoundsZoom(bounds, false, L.point(40, 48)))
    if (goal - m.getZoom() < 0.5 && m.getBounds().contains(bounds)) return
    closing.current = m
    m.once("moveend", () => (closing.current = undefined))
    m.fitBounds(bounds, { ...FRAME, maxZoom: goal, animate: !matchMedia("(prefers-reduced-motion: reduce)").matches })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checked whenever the awaited train's place is worked out again
  }, [awaited])

  // The train itself: moved every frame along the track, with the map under it in the near view.
  const train = useRef<SVGSVGElement>(null)
  const drawnFor = useRef<unknown[]>([])
  const lastDrawn = useRef<{ shown?: number; on?: RidePath; target?: number; time: number; call?: Call; placed?: boolean }>({
    time: 0,
  })
  useEffect(() => {
    if (!map || !train.current) return
    const m = map.m as ZoomableMap
    const container = m.getContainer()
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches
    const svg = train.current
    const pane = m.getPane("train") ?? m.createPane("train")
    pane.style.zIndex = "620" // over the stations, under their names
    pane.appendChild(svg)
    const mapPane = m.getPane("mapPane")!
    const all = <E extends Element>(name: string) => Array.from(svg.querySelectorAll<E>(`[data-part="${name}"]`))
    const ahead = all("leg")
    const behind = all("behind")
    let legs: { line: string; walk: boolean }[] = []
    let split: string[] = []
    const [casing] = all<SVGElement>("casing")
    const cars = all<SVGElement>("car")
    const [dot] = all<SVGElement>("dot")
    const skew = naiveSkew()
    const me = all<SVGElement>("me")
    // Kept from the view before: another view shows the same train in the same place.
    let { shown, on: shownOn, target: aimed, time: before, call, placed: wasPlaced } = lastDrawn.current
    let drawn = ""
    let laid = ""
    let laidRest: LatLon[][] | undefined
    let zooming = false
    /** The map runs along with the train, until it is dragged. */
    let held = !framed && !(isMoved.current && drawnFor.current[0] === map && drawnFor.current[1] === path)
    drawnFor.current = [map, path]

    // Not latLngToLayerPoint, which rounds to whole pixels: at this pace the train would tick from one to the next.
    const pixels = (p: LatLon) => m.project(p).subtract(m.getPixelOrigin())

    const draw = (time: number, follow = held) => {
      const now = Date.now() + skew
      // The train drawn: the one the rider is on, or, while they wait, the one on its way to them.
      const wait = latestAwaited.current
      const track = wait?.path ?? path
      if (track !== shownOn || latestPlaced.current !== wasPlaced) shown = call = undefined
      wasPlaced = latestPlaced.current
      shownOn = track
      const target = trainMeters(wait?.ride ?? latest.current, track, now)
      svg.style.display = target === undefined ? "none" : ""
      if (target === undefined) {
        shown = undefined
        return
      }
      if (shown === undefined) shown = target
      else {
        const { ride: run, path: of } = wait ?? { ride: latest.current, path }
        // Ahead of its new place, it does not run on past the stop it is due at next.
        const stop = of.stops[run.train.stop + (run.status.kind === "moving" ? 1 : 0)] ?? target
        const seconds = Math.max(0, time - before) / 1000
        const eased = easeTrain(shown, target, aimed ?? target, seconds)
        const next = eased > target ? Math.max(shown, Math.min(eased, stop)) : eased
        // Not after a pause in the drawing (a tab in the background), or when it is put in its place from far off.
        if (seconds > 2 || next - shown > 1000) shown = next
        else ({ shown, call } = callAtStops(shown, next, of.stops, call, time))
      }
      aimed = target
      before = time
      lastDrawn.current = { shown, on: track, target, time, call, placed: wasPlaced }
      if (follow && drawn === "") m.setView(pathPart(track, shown, shown)[0]!, FOLLOW_ZOOM, { animate: false })

      const list = (points: LatLon[]) =>
        points
          .map(pixels)
          .map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`)
          .join(" ")
      // The line and the stations stay put on the map; only a new zoom or a map set up afresh moves them.
      const ground = `${m.getZoom()},${m.getPixelOrigin()}`
      if (ground !== laid || latestRest.current !== laidRest) {
        laid = ground
        laidRest = latestRest.current
        legs = rideLegs(latest.current).map(({ line, walk }) => ({ line: list(line), walk }))
        split = []
        all("rest").forEach((line, i) => line.setAttribute("points", list(laidRest?.[i] ?? [])))
        all<SVGElement>("station").forEach((dot, i) => {
          const p = stationPoint(latest.current.stops[i]!.place)
          dot.style.display = p ? "" : "none"
          if (!p) return
          dot.setAttribute("cx", String(pixels(p).x))
          dot.setAttribute("cy", String(pixels(p).y))
        })
      }
      // What is behind the train is drawn apart from what is ahead of it. Only the leg under the train changes as it moves.
      const at = wait ? (trainMeters(latest.current, path, now) ?? 0) : shown
      legs.forEach(({ line, walk }, i) => {
        const from = path.stops[i]!
        const to = path.stops[i + 1]!
        const state = walk || at <= from ? "ahead" : at >= to ? "behind" : at.toFixed(1)
        if (state === split[i]) return
        split[i] = state
        const under = state !== "ahead" && state !== "behind"
        ahead[i]?.setAttribute("points", under ? list(pathPart(path, at, to)) : state === "ahead" ? line : "")
        behind[i]?.setAttribute("points", under ? list(pathPart(path, from, at)) : state === "behind" ? line : "")
      })
      const rider = wait && pixels(pathPart(path, at, at)[0]!)
      me.forEach((ring) => {
        ring.style.display = rider ? "" : "none"
        if (!rider) return
        ring.setAttribute("cx", String(rider.x))
        ring.setAttribute("cy", String(rider.y))
      })
      const middle = pixels(pathPart(track, shown, shown)[0]!)
      const key = `${middle.x.toFixed(1)},${middle.y.toFixed(1)},${ground},${m.getSize()}`
      if (key === drawn) return
      drawn = key

      if (follow) {
        const off = middle.subtract(m.containerPointToLayerPoint(m.getSize().divideBy(2)))
        const step = off.round()
        if (step.x || step.y) m.panBy(step, { animate: false })
        // Leaflet moves by whole pixels; the rest is added on top.
        mapPane.style.translate = `${step.x - off.x}px ${step.y - off.y}px`
      }

      const perPixel = (40075016 * Math.cos((m.getCenter().lat * Math.PI) / 180)) / 2 ** (m.getZoom() + 8)
      const end = track.at.at(-1) ?? 0
      const size = Math.min(TRAIN_M, end)
      // Where the trip starts the train stands ahead of the station's middle: one coming in stops there, so it leaves without a jump.
      const lead = wait && latest.current.train.stop === 0 ? size / 2 : 0
      const back = Math.min(Math.max(0, shown - size / 2 + lead), end - size)
      const points = (from: number, to: number) => list(pathPart(track, from, to))
      const { stops, train: position, status } = latest.current
      // A dot in the whole trip and zoomed far out, where the train is too small to see; also on foot between stations.
      const asDot =
        whole || m.getZoom() < TRAIN_MIN_ZOOM || (!wait && status.kind === "moving" && !!stops[position.stop + 1]?.walk)
      dot!.style.opacity = asDot ? "1" : "0"
      dot!.setAttribute("cx", String(middle.x))
      dot!.setAttribute("cy", String(middle.y))
      casing!.style.opacity = asDot ? "0" : "1"
      const width = Math.max(TRAIN_WIDTH_M / perPixel, TRAIN_MIN_PX)
      // The round ends of a stroke reach half its width past the line: a pixel and a half stays between cars.
      const inset = (width / 2) * perPixel
      casing!.setAttribute("stroke-width", String(width + 4))
      casing!.setAttribute("points", points(back + inset, back + size - inset))
      cars.forEach((car, i) => {
        car.style.opacity = asDot ? "0" : "1"
        car.setAttribute("stroke-width", String(width))
        const gap = inset + 0.75 * perPixel
        car.setAttribute("points", points(back + (size * i) / CARS + gap, back + (size * (i + 1)) / CARS - gap))
      })
    }

    // The wheel: Leaflet's own handler zooms in steps and drops what is turned during a step. Here every turn adds to
    // the goal, and the map closes in on it frame by frame.
    let goal: number | undefined
    let wheeling = false
    let anchor: { at: LatLng; x: number; y: number }
    let last: WheelEvent | undefined
    let onMap = false
    // A wheel that is already scrolling the page goes on scrolling it when the map comes under it.
    const onAnyWheel = (event: WheelEvent) => {
      const { timeStamp, clientX, clientY } = event
      if (!last || timeStamp - last.timeStamp > 250 || clientX !== last.clientX || clientY !== last.clientY)
        onMap = container.contains(event.target as Node)
      last = event
    }
    const onWheel = (event: WheelEvent) => {
      if (!onMap) return
      event.preventDefault()
      // A notch of a mouse wheel is 120 in the old wheelDelta whatever the screen's scaling, which shrinks deltaY.
      // Else pixels, or lines; and a trackpad pinch, which comes as a small turn with Ctrl.
      const { wheelDeltaY = 0 } = event as WheelEvent & { wheelDeltaY?: number }
      const notches = wheelDeltaY % 120 === 0 ? Math.abs(wheelDeltaY) : 0
      const pixels = Math.abs(event.deltaY) * (event.deltaMode === 1 ? 33 : 1)
      const turned = Math.sign(event.deltaY) * Math.max(notches, pixels)
      const step = event.ctrlKey && Math.abs(turned) < 50 ? turned * 3 : turned
      goal = Math.min(m.getMaxZoom(), Math.max(m.getMinZoom(), (goal ?? m.getZoom()) - step / WHEEL_PX))
      const { x, y } = m.mouseEventToContainerPoint(event)
      setMoved(true)
      anchor = { at: m.containerPointToLatLng([x, y]), x, y }
      if (still) zoomOn(Infinity)
    }
    const zoomOn = (elapsed: number) => {
      if (goal === undefined || zooming) return
      if (!wheeling) {
        wheeling = true
        m._moveStart(true, false)
      }
      const left = (goal - m.getZoom()) * Math.exp(-elapsed / WHEEL_MS)
      const done = Math.abs(left) < 0.005
      const next = done ? goal : goal - left
      // Held on the train, around it; else around the pointer.
      const half = m.getSize().divideBy(2)
      const at = !held || shown === undefined ? anchor.at : pathPart(shownOn ?? path, shown, shown)[0]!
      const off = !held || shown === undefined ? half.subtract([anchor.x, anchor.y]) : half.multiplyBy(0)
      m._move(m.unproject(m.project(at, next).add(off), next), next, { pinch: true, round: false })
      if (done) stopWheel()
    }
    const stopWheel = () => {
      goal = undefined
      if (!wheeling) return
      m._moveEnd(true)
      wheeling = false
    }
    window.addEventListener("wheel", onAnyWheel, { capture: true, passive: true })
    container.addEventListener("wheel", onWheel, { passive: false })

    // While Leaflet runs its zoom animation the drawing is stretched along with the map, then drawn again at the new zoom.
    const onZoomStart = () => {
      if (!wheeling) zooming = true
    }
    const onZoomAnim = (event: ZoomAnimEvent) => {
      // A button pressed while the wheel's zoom is still running takes over.
      goal = undefined
      wheeling = false
      zooming = true
      if (!closing.current) setMoved(true)
      const corner = m.layerPointToLatLng([0, 0])
      const origin = m
        .project(event.center, event.zoom)
        .subtract(m.getSize().divideBy(2))
        .add(m.layerPointToContainerPoint([0, 0]))
      const at = m.project(corner, event.zoom).subtract(origin.round())
      svg.style.transform = `translate3d(${at.x}px, ${at.y}px, 0) scale(${m.getZoomScale(event.zoom)})`
    }
    // Also at every step of a pinch, which has no animation.
    const onZoom = () => {
      if (wheeling && !still) return
      svg.style.transform = ""
      draw(performance.now(), false)
    }
    const onZoomEnd = () => {
      zooming = false
      svg.style.transform = ""
      draw(performance.now())
    }
    const onDrag = () => {
      held = false
      m.options.doubleClickZoom = true
      setMoved(true)
    }
    m.on("dragstart", onDrag)
    m.on("zoomstart", onZoomStart)
    m.on("zoomanim", onZoomAnim)
    m.on("zoom", onZoom)
    m.on("zoomend", onZoomEnd)
    draw(performance.now())

    let frame = 0
    let timer: ReturnType<typeof setInterval> | undefined
    if (still) timer = setInterval(() => !zooming && draw(performance.now()), 15_000)
    else {
      const run = (time: number) => {
        zoomOn(time - before)
        if (!zooming) draw(time)
        frame = requestAnimationFrame(run)
      }
      frame = requestAnimationFrame(run)
    }
    return () => {
      cancelAnimationFrame(frame)
      clearInterval(timer)
      window.removeEventListener("wheel", onAnyWheel, { capture: true })
      container.removeEventListener("wheel", onWheel)
      // Not on a map already removed. A zoom still running would otherwise land on top of the view picked next.
      if (m.getPane("mapPane")) {
        stopWheel()
        m._onZoomTransitionEnd()
      }
      m.off("dragstart", onDrag)
      m.off("zoomstart", onZoomStart)
      m.off("zoomanim", onZoomAnim)
      m.off("zoom", onZoom)
      m.off("zoomend", onZoomEnd)
      svg.style.transform = ""
      mapPane.style.translate = ""
    }
  }, [map, view, whole, framed, path])

  useEffect(() => {
    if (!map) return
    const { L, layer, m } = map
    layer.clearLayers()
    const far = whole || m.getZoom() < TRAIN_MIN_ZOOM
    // Names only for the stations that matter to this trip: where it starts and ends, the changes, and the next stop.
    // ponytail: a name that would sit on one already drawn is left out (pixel check at this zoom; redrawn on zoom).
    const named: { x: number; y: number }[] = []
    ride.stops.forEach((s, i) => {
      const p = stationPoint(s.place)
      if (!p) return
      const big = i === 0 || i === ride.stops.length - 1 || s.isChange
      if (far && !big && i !== here + 1) return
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
      // Close to the train, stations come and go one at a time: every name fits.
      if (!far) return label("right")
      const { x, y } = m.latLngToContainerPoint(p)
      // A name at the top edge, or down on the credit line, would be cut or covered: leave it out (the fit keeps 30px free below).
      // Not while the map runs along with the train, where the edges move.
      if (framed && (y < 14 || y > m.getSize().y - 24)) return
      if (named.some((n) => Math.abs(n.y - y) < 28 && Math.abs(n.x - x) < 150)) return
      named.push({ x, y })
      label(x < m.getSize().x / 2 ? "right" : "left")
    })
  })

  if (failed) return <p className="mt-3 text-[13px] text-muted">{t("ride.mapFailed")}</p>
  return (
    <div className="mt-3">
      {/* The two views sit above the map, not on it, so they never cover a station name. */}
      <div className="mb-1.5 flex justify-end gap-1">
        {([false, true] as const).map((toWhole) => {
          const name = t(toWhole ? "ride.mapWhole" : "ride.mapNear")
          const Icon = toWhole ? MapIcon : LocateFixed
          const active = whole === toWhole && !moved
          return (
            <Tooltip key={name} label={name}>
              <button
                type="button"
                onClick={() => {
                  setView({ whole: toWhole })
                  setMoved(false)
                }}
                aria-pressed={active}
                aria-label={name}
                className={cn("icon-btn", active && "bg-brand-soft text-brand-text")}
              >
                <Icon className="size-5" />
              </button>
            </Tooltip>
          )
        })}
      </div>
      {/* Moved into the map's own layers once it is made. */}
      <div hidden>
        <svg
          ref={train}
          width="1"
          height="1"
          aria-hidden="true"
          className={cn(
            "leaflet-zoom-animated pointer-events-none absolute left-0 top-0 overflow-visible",
            dim ? "text-muted" : "text-brand-strong",
          )}
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {/* The line and the stations are in the same drawing as the train, so they move as one. */}
          {!cancelled &&
            rest.map((_, i) => <polyline key={i} data-part="rest" stroke={BEHIND} strokeWidth="3" strokeDasharray="5 8" />)}
          {rideLegs(ride).map((leg, i) => (
            <Fragment key={i}>
              <polyline
                data-part="behind"
                stroke={cancelled ? "var(--color-danger)" : BEHIND}
                strokeWidth={whole ? 5 : 3}
                strokeDasharray={cancelled ? "8 6" : undefined}
              />
              <polyline
                data-part="leg"
                stroke={`var(--color-${cancelled ? "danger" : leg.walk ? "muted" : "brand"})`}
                strokeWidth={leg.walk || !whole ? 3 : 5}
                strokeDasharray={leg.walk ? "1 7" : cancelled ? "8 6" : undefined}
              />
            </Fragment>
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
          {/* Where the rider waits. */}
          <circle data-part="me" r="14" fill="var(--color-brand)" fillOpacity="0.25" />
          <circle data-part="me" r="7" fill="#fff" stroke="var(--color-brand-strong)" strokeWidth="4" />
          <polyline data-part="casing" className="transition-opacity" stroke="#fff" />
          {Array.from({ length: CARS }, (_, i) => (
            <polyline key={i} data-part="car" className="transition-opacity" stroke="currentColor" />
          ))}
          <circle data-part="dot" className="transition-opacity" r="7" fill="currentColor" stroke="#fff" strokeWidth="3" />
        </svg>
      </div>
      <div
        ref={box}
        dir="ltr"
        data-zoom={zoom}
        className="isolate h-44 w-full overflow-hidden rounded-xl border border-line lg:h-56 [&_.leaflet-control-zoom]:pointer-coarse:hidden [&_.leaflet-tile-pane]:opacity-70 [&_.leaflet-tile-pane]:grayscale [&_.ride-map-name]:rounded-md [&_.ride-map-name]:border-0 [&_.ride-map-name]:px-1.5 [&_.ride-map-name]:py-0.5 [&_.ride-map-name]:text-[12px] [&_.ride-map-name]:font-semibold [&_.ride-map-name]:shadow-sm [&_.ride-map-name]:before:hidden"
      />
    </div>
  )
}
