import { useEffect, useRef } from 'react'
import L from 'leaflet'
import type {
  BasemapStyle,
  EditorTool,
  FeatureSelection,
  GISLayer,
  OrthoOverlay,
  PerformanceMode
} from '../types'

type Props = {
  layers: GISLayer[]
  orthoOverlays: OrthoOverlay[]
  onMeasure: (msg: string) => void
  target: [number, number] | null
  activeTool: EditorTool
  selectedFeature: FeatureSelection
  onSelectFeature: (sel: FeatureSelection) => void
  onCreateFeature: (geometry: any) => void
  basemapEnabled: boolean
  basemapStyle: BasemapStyle
  performanceMode?: PerformanceMode
}

const TILE_URLS: Record<BasemapStyle, string> = {
  'world-hillshade':
    'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
  'world-imagery':
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
}

export default function MapCanvas({
  layers,
  orthoOverlays,
  onMeasure,
  target,
  activeTool,
  selectedFeature,
  onSelectFeature,
  onCreateFeature,
  basemapEnabled,
  basemapStyle,
  performanceMode = 'balanced'
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const basemapLayerRef = useRef<L.TileLayer | null>(null)
  const dataGroupRef = useRef<L.LayerGroup | null>(null)
  const orthoGroupRef = useRef<L.LayerGroup | null>(null)

  const activeToolRef = useRef<EditorTool>(activeTool)
  const onCreateFeatureRef = useRef(onCreateFeature)
  const onSelectFeatureRef = useRef(onSelectFeature)
  const onMeasureRef = useRef(onMeasure)

  activeToolRef.current = activeTool
  onCreateFeatureRef.current = onCreateFeature
  onSelectFeatureRef.current = onSelectFeature
  onMeasureRef.current = onMeasure

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return

    const map = L.map(containerRef.current, {
      center: [3.138, 101.505],
      zoom: 15,
      preferCanvas: true,
      updateWhenZooming: performanceMode !== 'performance',
      updateWhenIdle: performanceMode === 'performance'
    })

    const dataGroup = L.layerGroup().addTo(map)
    const orthoGroup = L.layerGroup().addTo(map)

    map.on('click', (e: L.LeafletMouseEvent) => {
      const tool = activeToolRef.current
      if (tool === 'create-point') {
        const lon = Number(e.latlng.lng.toFixed(7))
        const lat = Number(e.latlng.lat.toFixed(7))
        onCreateFeatureRef.current({ type: 'Point', coordinates: [lon, lat] })
        onMeasureRef.current(`2D Point placed at ${lat.toFixed(5)}, ${lon.toFixed(5)}`)
      }
    })

    mapRef.current = map
    dataGroupRef.current = dataGroup
    orthoGroupRef.current = orthoGroup

    const observer = new ResizeObserver(() => {
      map.invalidateSize({ debounceMoveend: true })
    })
    observer.observe(containerRef.current)

    return () => {
      observer.disconnect()
      map.remove()
      mapRef.current = null
      basemapLayerRef.current = null
      dataGroupRef.current = null
      orthoGroupRef.current = null
    }
  }, [performanceMode])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    if (basemapLayerRef.current) {
      map.removeLayer(basemapLayerRef.current)
      basemapLayerRef.current = null
    }

    if (basemapEnabled) {
      const tile = L.tileLayer(TILE_URLS[basemapStyle], {
        maxZoom: 19,
        keepBuffer: performanceMode === 'performance' ? 1 : 2,
        updateWhenIdle: performanceMode === 'performance'
      })
      tile.addTo(map)
      basemapLayerRef.current = tile
    }
  }, [basemapEnabled, basemapStyle, performanceMode])

  useEffect(() => {
    const map = mapRef.current
    const group = dataGroupRef.current
    if (!map || !group) return

    group.clearLayers()

    layers.forEach(layer => {
      if (!layer.visible || !layer.data) return

      const geoJsonLayer = L.geoJSON<any>(layer.data as any, {
        style: feature => {
          const idx = layer.data.features.indexOf(feature as any)
          const isSel =
            selectedFeature?.layerId === layer.id && selectedFeature?.featureIndex === idx
          return {
            color: isSel ? '#f59e0b' : layer.color,
            weight: isSel ? 3 : 1.75,
            fillColor: layer.color,
            fillOpacity: Math.max(0.08, Math.min(0.85, layer.opacity * 0.45))
          }
        },
        pointToLayer: (feature, latlng) => {
          const idx = layer.data.features.indexOf(feature as any)
          const isSel =
            selectedFeature?.layerId === layer.id && selectedFeature?.featureIndex === idx
          return L.circleMarker(latlng, {
            radius: isSel ? 7 : 5,
            color: isSel ? '#f59e0b' : '#ffffff',
            weight: 1.5,
            fillColor: layer.color,
            fillOpacity: 0.92
          })
        },
        onEachFeature: (feature, leafletLayer) => {
          const idx = layer.data.features.indexOf(feature as any)
          leafletLayer.on('click', ev => {
            L.DomEvent.stopPropagation(ev)
            onSelectFeatureRef.current({ layerId: layer.id, featureIndex: idx })
          })
        }
      })

      geoJsonLayer.addTo(group)
    })
  }, [layers, selectedFeature])

  useEffect(() => {
    const group = orthoGroupRef.current
    if (!group) return
    group.clearLayers()

    orthoOverlays.forEach(ortho => {
      if (!ortho.visible || !ortho.imageUrl) return
      const bounds: L.LatLngBoundsExpression = [
        [ortho.south, ortho.west],
        [ortho.north, ortho.east]
      ]
      L.imageOverlay(ortho.imageUrl, bounds, { opacity: 0.85 }).addTo(group)
    })
  }, [orthoOverlays])

  useEffect(() => {
    if (!target || !mapRef.current) return
    mapRef.current.setView(target, Math.max(mapRef.current.getZoom(), 16), { animate: true })
  }, [target])

  return <div ref={containerRef} className="w-full h-full" />
}
