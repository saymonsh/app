import { useEffect, useRef, useState } from "react"
import type { Map as LeafletMap, LayerGroup, Point } from "leaflet"
import "leaflet/dist/leaflet.css"
import type { Ride } from "@/lib/ride"
import { mapFile } from "@/lib/map-file"
import { rideLegs, stationPoint, trainOnMap } from "@/lib/rail-path"
import { stationNameById } from "@/data/stations"
import { useLocale, useT } from "@/i18n"

// A street map under the ride, in greys so the ride's line stands out. The map is our own file (lib/map-file.ts).
// Leaflet touches window on import, so it loads in the browser only (the page is rendered on the server first).
// Default export: live-ride.tsx loads this file (and Leaflet with it) only when a ride is open.
export default function RideMap({ ride, dim, cancelled }: { ride: Ride; dim: boolean; cancelled: boolean }) {
  const t = useT()
  const locale = useLocale()
  // Near: the leg the train is on, close enough that stations a few hundred metres apart stand apart. Whole: the full trip.
  const [whole, setWhole] = useState(false)
  const [zoom, setZoom] = useState(0)
  const [, setSize] = useState<Point>()
  const [failed, setFailed] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<{ m: LeafletMap; layer: LayerGroup; L: typeof import("leaflet") } | null>(null)
  const trip = ride.stops.map((s) => s.stationId).join(",")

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
    const legs = rideLegs(ride)
    const near = [ride.stops[here], ride.stops[here + 1]]
      .flatMap((s) => (s ? [stationPoint(s.stationId)] : []))
      .filter((p) => !!p)
    const points = whole || !near.length ? legs.flatMap((leg) => leg.line) : [...near, ...(legs[here]?.line ?? [])]
    const fit = (animate?: boolean) =>
      m.fitBounds(L.latLngBounds(points.length ? points : [[31.5, 34.9]]), {
        paddingTopLeft: [20, 20],
        paddingBottomRight: [20, 28],
        maxZoom: 14,
        animate,
      })
    fit()
    // The window changed size: fit at once, then draw again so the names are placed for the new size.
    const onResize = () => {
      fit(false)
      setSize(m.getSize())
    }
    m.on("resize", onResize)
    return () => void m.off("resize", onResize)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refit when the view or the train's leg changes, not on every update
  }, [map, whole, here, trip])

  useEffect(() => {
    if (!map) return
    const { L, layer, m } = map
    const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    layer.clearLayers()
    for (const leg of rideLegs(ride)) {
      if (!leg.line.length) continue
      const color = cancelled ? css("--color-danger") : leg.walk || leg.passed ? css("--color-line-strong") : css("--color-brand")
      L.polyline(leg.line, {
        color,
        weight: leg.walk ? 3 : 5,
        dashArray: leg.walk ? "1 7" : cancelled ? "8 6" : undefined,
        lineCap: "round",
      }).addTo(layer)
    }
    // Names only for the stations that matter to this trip: where it starts and ends, the changes, and the next stop.
    // ponytail: a name that would sit on one already drawn is left out (pixel check at this zoom; redrawn on zoom).
    const named: { x: number; y: number }[] = []
    ride.stops.forEach((s, i) => {
      const p = stationPoint(s.stationId)
      if (!p) return
      const big = i === 0 || i === ride.stops.length - 1 || s.isChange
      const marker = L.circleMarker(p, {
        radius: big ? 6 : 4,
        color: css("--color-brand-strong"),
        weight: 2,
        fillColor: "#fff",
        fillOpacity: 1,
      }).addTo(layer)
      if (!big && i !== here + 1) return
      const { x, y } = m.latLngToContainerPoint(p)
      // A name at the top edge, or down on the credit line, would be cut or covered: leave it out (the fit keeps 30px free below).
      if (y < 14 || y > m.getSize().y - 24) return
      if (named.some((n) => Math.abs(n.y - y) < 28 && Math.abs(n.x - x) < 150)) return
      named.push({ x, y })
      marker.bindTooltip(stationNameById(s.stationId, locale), {
        permanent: true,
        direction: x < m.getSize().x / 2 ? "right" : "left",
        offset: [x < m.getSize().x / 2 ? 6 : -6, 0],
        className: "ride-map-name",
      })
    })
    const at = trainOnMap(ride)?.at
    if (at)
      L.circleMarker(at, {
        radius: 9,
        color: "#fff",
        weight: 3,
        fillColor: dim ? css("--color-muted") : css("--color-brand"),
        fillOpacity: 1,
        dashArray: dim ? "3 3" : undefined,
      }).addTo(layer)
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
      <div
        ref={box}
        dir="ltr"
        data-zoom={zoom}
        className="h-44 w-full overflow-hidden rounded-xl border border-line lg:h-56 [&_.leaflet-tile-pane]:opacity-70 [&_.leaflet-tile-pane]:grayscale [&_.ride-map-name]:rounded-md [&_.ride-map-name]:border-0 [&_.ride-map-name]:px-1.5 [&_.ride-map-name]:py-0.5 [&_.ride-map-name]:text-[12px] [&_.ride-map-name]:font-semibold [&_.ride-map-name]:shadow-sm [&_.ride-map-name]:before:hidden"
      />
    </div>
  )
}
