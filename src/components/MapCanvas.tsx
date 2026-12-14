import { useEffect } from 'react'
import { MapContainer, TileLayer, GeoJSON, useMap, Marker } from 'react-leaflet'
import L from 'leaflet'
import type { GISLayer } from '../types'

function MapTools({ onMeasure }: { onMeasure: (message: string) => void }) {
  const map = useMap()

  useEffect(() => {
    const drawn = new L.FeatureGroup()
    map.addLayer(drawn)

    // leaflet-draw's community type definitions do not fully match its runtime API.
    const drawOptions = {
      position: 'topright',
      draw: {
        polygon: { allowIntersection: false },
        polyline: true,
        rectangle: false,
        circle: false,
        circlemarker: false,
        marker: false
      },
      edit: { featureGroup: drawn }
    }

    const control = new (L.Control as any).Draw(drawOptions)
    map.addControl(control)

    const created = (event: any) => {
      drawn.addLayer(event.layer)
      const layer = event.layer as L.Polyline
      const latlngs = layer.getLatLngs() as L.LatLng[] | L.LatLng[][]

      if (event.layerType === 'polyline') {
        const points = latlngs as L.LatLng[]
        let metres = 0
        for (let i = 1; i < points.length; i++) {
          metres += points[i - 1].distanceTo(points[i])
        }
        onMeasure(`Distance: ${metres >= 1000 ? (metres / 1000).toFixed(3) + ' km' : metres.toFixed(1) + ' m'}`)
      } else if (event.layerType === 'polygon') {
        const points = (latlngs as L.LatLng[][])[0]
        const toRad = (value: number) => value * Math.PI / 180
        let sum = 0
        for (let i = 0; i < points.length; i++) {
          const a = points[i]
          const b = points[(i + 1) % points.length]
          sum += toRad(b.lng - a.lng) * (2 + Math.sin(toRad(a.lat)) + Math.sin(toRad(b.lat)))
        }
        const area = Math.abs(sum * 6378137 * 6378137 / 2)
        onMeasure(`Area: ${(area / 10000).toFixed(3)} ha (${Math.round(area).toLocaleString()} m²)`)
      }
    }

    map.on(L.Draw.Event.CREATED, created as L.LeafletEventHandlerFn)

    return () => {
      map.off(L.Draw.Event.CREATED, created as L.LeafletEventHandlerFn)
      map.removeControl(control)
      map.removeLayer(drawn)
    }
  }, [map, onMeasure])

  return null
}

function FlyTo({ target }: { target: [number, number] | null }) {
  const map = useMap()
  useEffect(() => {
    if (target) map.flyTo(target, 16)
  }, [map, target])
  return null
}

export default function MapCanvas({
  layers,
  onMeasure,
  target
}: {
  layers: GISLayer[]
  onMeasure: (message: string) => void
  target: [number, number] | null
}) {
  const center: [number, number] = [4.2105, 101.9758]

  return (
    <MapContainer center={center} zoom={6} scrollWheelZoom>
      <FlyTo target={target} />
      {target && <Marker position={target} />}
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {layers.filter(layer => layer.visible).map(layer => (
        <GeoJSON
          key={layer.id}
          data={layer.data}
          style={() => ({ color: layer.color, weight: 2.5, fillOpacity: 0.16 })}
          onEachFeature={(feature, leafletLayer) => {
            const props = feature.properties || {}
            const rows = Object.entries(props)
              .slice(0, 12)
              .map(([key, value]) => `<div><b>${key}:</b> ${String(value ?? '')}</div>`)
              .join('')
            leafletLayer.bindPopup(`<div style="max-height:220px;overflow:auto">${rows || 'No attributes'}</div>`)
          }}
        />
      ))}
      <MapTools onMeasure={onMeasure} />
    </MapContainer>
  )
}
