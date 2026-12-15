import { useEffect } from 'react'
import { MapContainer, TileLayer, GeoJSON, ImageOverlay, useMap, Marker } from 'react-leaflet'
import L from 'leaflet'
import type { BasemapStyle, EditorTool, FeatureSelection, GISLayer, OrthoOverlay } from '../types'

const ARCGIS_HILLSHADE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}'
const ARCGIS_IMAGERY_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'

function MapTools({
  onMeasure,
  activeTool,
  onCreateFeature
}: {
  onMeasure: (message: string) => void
  activeTool: EditorTool
  onCreateFeature: (geometry: any) => void
}) {
  const map = useMap()

  useEffect(() => {
    const drawn = new L.FeatureGroup()
    map.addLayer(drawn)

    const drawOptions = {
      position: 'topright',
      draw: {
        polygon: { allowIntersection: false },
        polyline: true,
        marker: activeTool === 'create-point',
        rectangle: false,
        circle: false,
        circlemarker: false
      },
      edit: { featureGroup: drawn }
    }

    const control = new (L.Control as any).Draw(drawOptions)
    map.addControl(control)

    const created = (event: any) => {
      drawn.addLayer(event.layer)
      const layer = event.layer as L.Polyline

      if (event.layerType === 'marker') {
        const latlng = (event.layer as L.Marker).getLatLng()
        onCreateFeature({
          type: 'Point',
          coordinates: [Number(latlng.lng.toFixed(6)), Number(latlng.lat.toFixed(6))]
        })
        onMeasure(`Created Point feature (${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)})`)
        return
      }

      const latlngs = layer.getLatLngs() as L.LatLng[] | L.LatLng[][]

      if (event.layerType === 'polyline') {
        const points = latlngs as L.LatLng[]
        let metres = 0
        for (let i = 1; i < points.length; i++) {
          metres += points[i - 1].distanceTo(points[i])
        }
        onCreateFeature({
          type: 'LineString',
          coordinates: points.map(p => [Number(p.lng.toFixed(6)), Number(p.lat.toFixed(6))])
        })
        onMeasure(
          `Created LineString · ${metres >= 1000 ? (metres / 1000).toFixed(3) + ' km' : metres.toFixed(1) + ' m'}`
        )
      } else if (event.layerType === 'polygon') {
        const points = (latlngs as L.LatLng[][])[0]
        const toRad = (value: number) => (value * Math.PI) / 180
        let sum = 0
        for (let i = 0; i < points.length; i++) {
          const a = points[i]
          const b = points[(i + 1) % points.length]
          sum += toRad(b.lng - a.lng) * (2 + Math.sin(toRad(a.lat)) + Math.sin(toRad(b.lat)))
        }
        const area = Math.abs((sum * 6378137 * 6378137) / 2)
        const ring = points.map(p => [Number(p.lng.toFixed(6)), Number(p.lat.toFixed(6))])
        if (ring.length > 0) ring.push(ring[0])
        onCreateFeature({
          type: 'Polygon',
          coordinates: [ring]
        })
        onMeasure(`Created Polygon · ${(area / 10000).toFixed(3)} ha (${Math.round(area).toLocaleString()} m²)`)
      }
    }

    map.on(L.Draw.Event.CREATED, created as L.LeafletEventHandlerFn)

    return () => {
      map.off(L.Draw.Event.CREATED, created as L.LeafletEventHandlerFn)
      map.removeControl(control)
      map.removeLayer(drawn)
    }
  }, [map, onMeasure, activeTool, onCreateFeature])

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
  target,
  selectedFeature,
  onSelectFeature,
  onCreateFeature,
  activeTool,
  basemapEnabled,
  basemapStyle,
  orthoOverlays = []
}: {
  layers: GISLayer[]
  onMeasure: (message: string) => void
  target: [number, number] | null
  selectedFeature: FeatureSelection
  onSelectFeature: (selection: FeatureSelection) => void
  onCreateFeature: (geometry: any) => void
  activeTool: EditorTool
  basemapEnabled: boolean
  basemapStyle: BasemapStyle
  orthoOverlays?: OrthoOverlay[]
}) {
  const center: [number, number] = [3.138, 101.505]
  const tileUrl = basemapStyle === 'world-imagery' ? ARCGIS_IMAGERY_URL : ARCGIS_HILLSHADE_URL

  return (
    <MapContainer center={center} zoom={14} scrollWheelZoom>
      <FlyTo target={target} />
      {target && <Marker position={target} />}
      {basemapEnabled && (
        <TileLayer
          key={`2d-${basemapStyle}`}
          attribution="Esri, Airbus, USGS, NGA, CGIAR, Robinson, NCEAS, NLS, OS, NMA, Geodatastyrelsen, Rijkswaterstaat, GSA, Geoland, FEMA, Intermap"
          url={tileUrl}
          maxZoom={19}
        />
      )}
      {orthoOverlays
        .filter(o => o.visible)
        .map(o => (
          <ImageOverlay
            key={o.id}
            url={o.imageUrl}
            bounds={[
              [o.south, o.west],
              [o.north, o.east]
            ]}
            opacity={0.92}
          />
        ))}
      {layers
        .filter(layer => layer.visible)
        .map(layer => (
          <GeoJSON
            key={`${layer.id}-${layer.color}-${layer.opacity}-${JSON.stringify(layer.data.features.map(f => f.geometry))}`}
            data={layer.data}
            style={feature => {
              const idx = layer.data.features.indexOf(feature as any)
              const isSel = selectedFeature?.layerId === layer.id && selectedFeature?.featureIndex === idx
              return {
                color: isSel ? '#f59e0b' : layer.color,
                weight: isSel ? 4 : 2.5,
                fillOpacity: isSel ? 0.35 : Math.min(0.65, (layer.opacity ?? 0.72) * 0.35)
              }
            }}
            onEachFeature={(feature, leafletLayer) => {
              const idx = layer.data.features.indexOf(feature as any)
              leafletLayer.on('click', () => {
                onSelectFeature({ layerId: layer.id, featureIndex: idx })
              })
              const props = feature.properties || {}
              const rows = Object.entries(props)
                .slice(0, 12)
                .map(([key, value]) => `<div><b>${key}:</b> ${String(value ?? '')}</div>`)
                .join('')
              leafletLayer.bindPopup(`<div style="max-height:220px;overflow:auto">${rows || 'No attributes'}</div>`)
            }}
          />
        ))}
      <MapTools onMeasure={onMeasure} activeTool={activeTool} onCreateFeature={onCreateFeature} />
    </MapContainer>
  )
}
