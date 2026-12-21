import { useEffect, useRef, useState } from "react"
import type { Map as LeafletMap, CircleMarker } from "leaflet"
import "leaflet/dist/leaflet.css"
import type { Ride } from "@/lib/ride"
import { rideLeg, stationPoint, trainOnMap, type LatLon } from "@/lib/rail-path"
import { useT } from "@/i18n"

// A plain test view of the ride on the map: the trip's track, its stops, and the train. The look is not decided yet.
// Leaflet touches window on import, so it loads in the browser only (the page is rendered on the server first).
// Default export: live-ride.tsx loads this file (and Leaflet with it) only when a ride is open.
export default function RideMap({ ride }: { ride: Ride }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<LeafletMap | null>(null)
  const train = useRef<CircleMarker | null>(null)
  // A walk between stations is drawn straight, so whether a stop is reached on foot is part of what the line is built from.
  const trip = ride.stops.map((s) => `${s.stationId}:${s.walk ? 1 : 0}`).join(",")
  const at = useRef<LatLon | undefined>(undefined)
  at.current = trainOnMap(ride)?.at

  useEffect(() => {
    let gone = false
    import("leaflet").then(
      (L) => {
        if (gone || !box.current) return
        const m = L.map(box.current)
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        }).addTo(m)
        const legs = trip.split(",").map((s) => {
          const [stationId, walk] = s.split(":")
          return { stationId: stationId!, walk: walk === "1" }
        })
        const line: LatLon[] = legs.slice(1).flatMap((leg, i) => rideLeg(legs[i]!, leg) ?? [])
        const stops = legs.map((leg) => stationPoint(leg.stationId)).filter((p): p is LatLon => !!p)
        L.polyline(line.length ? line : stops, { color: "#2563eb", weight: 4 }).addTo(m)
        for (const p of stops) L.circleMarker(p, { radius: 5, color: "#1e3a8a", fillColor: "#fff", fillOpacity: 1 }).addTo(m)
        m.fitBounds(L.latLngBounds(line.length ? line : stops), { padding: [20, 20] })
        train.current = L.circleMarker(at.current ?? stops[0] ?? [31.5, 34.9], {
          radius: 8,
          color: "#b91c1c",
          fillColor: "#ef4444",
          fillOpacity: 1,
        }).addTo(m)
        train.current.setStyle(at.current ? {} : { opacity: 0, fillOpacity: 0 })
        map.current = m
      },
      () => !gone && setFailed(true),
    )
    return () => {
      gone = true
      map.current?.remove()
      map.current = train.current = null
    }
  }, [trip])

  useEffect(() => {
    // A station missing from the track data: no train on the map rather than one in the wrong place.
    if (at.current) train.current?.setLatLng(at.current).setStyle({ opacity: 1, fillOpacity: 1 })
    else train.current?.setStyle({ opacity: 0, fillOpacity: 0 })
  })

  if (failed) return <p className="mt-3 text-[13px] text-muted">{t("ride.mapFailed")}</p>
  return <div ref={box} dir="ltr" className="mt-3 h-72 w-full rounded-xl" />
}
