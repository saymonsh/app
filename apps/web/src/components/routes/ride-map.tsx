import { useEffect, useRef } from "react"
import type { Map as LeafletMap, CircleMarker } from "leaflet"
import "leaflet/dist/leaflet.css"
import type { Ride } from "@/lib/ride"
import { legPath, stationPoint, trainOnMap, type LatLon } from "@/lib/rail-path"

// A plain test view of the ride on the map: the trip's track, its stops, and the train. The look is not decided yet.
// Leaflet touches window on import, so it loads in the browser only (the page is rendered on the server first).
export function RideMap({ ride }: { ride: Ride }) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<LeafletMap | null>(null)
  const train = useRef<CircleMarker | null>(null)
  const trip = ride.stops.map((s) => s.stationId).join(",")
  const at = useRef<LatLon | undefined>(undefined)
  at.current = trainOnMap(ride)?.at

  useEffect(() => {
    let gone = false
    void import("leaflet").then((L) => {
      if (gone || !box.current) return
      const m = L.map(box.current)
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(m)
      const ids = trip.split(",")
      const line: LatLon[] = ids.slice(1).flatMap((id, i) => legPath(ids[i]!, id) ?? [])
      const stops = ids.map((id) => stationPoint(id)).filter((p): p is LatLon => !!p)
      L.polyline(line.length ? line : stops, { color: "#2563eb", weight: 4 }).addTo(m)
      for (const p of stops) L.circleMarker(p, { radius: 5, color: "#1e3a8a", fillColor: "#fff", fillOpacity: 1 }).addTo(m)
      m.fitBounds(L.latLngBounds(line.length ? line : stops), { padding: [20, 20] })
      train.current = L.circleMarker(at.current ?? stops[0] ?? [31.5, 34.9], { radius: 8, color: "#b91c1c", fillColor: "#ef4444", fillOpacity: 1 }).addTo(m)
      map.current = m
    })
    return () => {
      gone = true
      map.current?.remove()
      map.current = train.current = null
    }
  }, [trip])

  useEffect(() => {
    if (at.current) train.current?.setLatLng(at.current)
  })

  return <div ref={box} dir="ltr" className="mt-3 h-72 w-full rounded-xl" />
}
