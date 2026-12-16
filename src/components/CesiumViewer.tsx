import { useEffect, useRef } from 'react'
import * as Cesium from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import Gizmo3D from './Gizmo3D'
import type {
  BasemapStyle,
  EditorTool,
  FeatureSelection,
  GISLayer,
  OrthoOverlay,
  PerformanceMode,
  Placed3DModel,
  ScenePreset,
  StreetViewState
} from '../types'

type Props = {
  files: File[]
  layers: GISLayer[]
  models3D: Placed3DModel[]
  selectedModelId: string | null
  onSelectModel: (id: string | null) => void
  onAdd3DModel: (model: Placed3DModel) => void
  onAddOrthoOverlay: (ortho: OrthoOverlay) => void
  onUpdate3DModel: (
    id: string,
    patch: Partial<
      Pick<
        Placed3DModel,
        'height' | 'scale' | 'headingDeg' | 'lon' | 'lat' | 'pitchDeg' | 'rollDeg' | 'visible'
      >
    >
  ) => void
  activeTool: EditorTool
  scenePreset: ScenePreset
  basemapEnabled: boolean
  basemapStyle: BasemapStyle
  performanceMode?: PerformanceMode
  streetView: StreetViewState
  onUpdateStreetView: (patch: Partial<StreetViewState>) => void
  selectedFeature: FeatureSelection
  onSelectFeature: (sel: FeatureSelection) => void
  onTransformFeature: (
    layerId: string,
    featureIndex: number,
    delta: { dLon?: number; dLat?: number; dExtrude?: number; dScale?: number; dRotate?: number }
  ) => void
  onCreateFeatureAt: (lon: number, lat: number, finishSketch?: boolean) => void
  focusTarget: { lon: number; lat: number; alt?: number; seq: number } | null
  onStatus: (msg: string) => void
}

const BASEMAP_URLS: Record<BasemapStyle, string> = {
  'world-hillshade':
    'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer',
  'world-imagery':
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer'
}

export default function CesiumViewer({
  files,
  layers,
  models3D,
  selectedModelId,
  onSelectModel,
  onAdd3DModel,
  onAddOrthoOverlay,
  onUpdate3DModel,
  activeTool,
  scenePreset,
  basemapEnabled,
  basemapStyle,
  performanceMode = 'balanced',
  streetView,
  onUpdateStreetView,
  selectedFeature,
  onSelectFeature,
  onTransformFeature,
  onCreateFeatureAt,
  focusTarget,
  onStatus
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<Cesium.Viewer | null>(null)
  const imageryRef = useRef<Cesium.ImageryLayer | null>(null)
  const vectorCollectionRef = useRef<Cesium.CustomDataSource | null>(null)
  const modelCollectionRef = useRef<Cesium.CustomDataSource | null>(null)

  const toolRef = useRef<EditorTool>(activeTool)
  const streetViewRef = useRef<StreetViewState>(streetView)
  const onSelectFeatureRef = useRef(onSelectFeature)
  const onSelectModelRef = useRef(onSelectModel)
  const onCreateAtRef = useRef(onCreateFeatureAt)
  const onUpdateStreetViewRef = useRef(onUpdateStreetView)
  const onStatusRef = useRef(onStatus)

  toolRef.current = activeTool
  streetViewRef.current = streetView
  onSelectFeatureRef.current = onSelectFeature
  onSelectModelRef.current = onSelectModel
  onCreateAtRef.current = onCreateFeatureAt
  onUpdateStreetViewRef.current = onUpdateStreetView
  onStatusRef.current = onStatus

  useEffect(() => {
    const el = hostRef.current
    if (!el || viewerRef.current) return

    const viewer = new Cesium.Viewer(el, {
      animation: false,
      timeline: false,
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      vrButton: false,
      infoBox: false,
      selectionIndicator: false,
      baseLayer: false
    })

    const vectorDs = new Cesium.CustomDataSource('gis-vectors')
    const modelDs = new Cesium.CustomDataSource('gis-models-3d')
    viewer.dataSources.add(vectorDs)
    viewer.dataSources.add(modelDs)

    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(101.505, 3.138, 1400)
    })

    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)

    handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      const ray = viewer.camera.getPickRay(movement.position)
      const cart = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined
      if (!cart) return

      const deg = Cesium.Cartographic.fromCartesian(cart)
      const lon = Number(Cesium.Math.toDegrees(deg.longitude).toFixed(7))
      const lat = Number(Cesium.Math.toDegrees(deg.latitude).toFixed(7))

      if (movement.position && streetViewRef.current.enabled) {
        onUpdateStreetViewRef.current({ lon, lat })
        onStatusRef.current(`Street View moved to ${lat.toFixed(5)}, ${lon.toFixed(5)}`)
      }

      const currentTool = toolRef.current
      if (
        currentTool === 'create-point' ||
        currentTool === 'create-line' ||
        currentTool === 'create-polygon'
      ) {
        onCreateAtRef.current(lon, lat, false)
        return
      }

      const picked = viewer.scene.pick(movement.position)
      const entity = picked?.id as Cesium.Entity | undefined
      const meta = (entity as any)?._gisMeta
      if (meta?.kind === 'feature') {
        onSelectFeatureRef.current({ layerId: meta.layerId, featureIndex: meta.featureIndex })
      } else if (meta?.kind === 'model') {
        onSelectModelRef.current(meta.modelId)
      }
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK)

    handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      const currentTool = toolRef.current
      if (currentTool !== 'create-line' && currentTool !== 'create-polygon') return
      const ray = viewer.camera.getPickRay(movement.position)
      const cart = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined
      if (!cart) return
      const deg = Cesium.Cartographic.fromCartesian(cart)
      const lon = Number(Cesium.Math.toDegrees(deg.longitude).toFixed(7))
      const lat = Number(Cesium.Math.toDegrees(deg.latitude).toFixed(7))
      onCreateAtRef.current(lon, lat, true)
    }, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK)

    viewerRef.current = viewer
    vectorCollectionRef.current = vectorDs
    modelCollectionRef.current = modelDs

    return () => {
      handler.destroy()
      viewer.destroy()
      viewerRef.current = null
      imageryRef.current = null
      vectorCollectionRef.current = null
      modelCollectionRef.current = null
    }
  }, [])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return

    const isFast = performanceMode === 'performance'
    viewer.resolutionScale = isFast ? 0.75 : Math.min(window.devicePixelRatio || 1, 1.5)
    viewer.scene.postProcessStages.fxaa.enabled = !isFast
    viewer.scene.verticalExaggeration = scenePreset === 'terrain-dtm' ? 1.75 : 1.0
    viewer.scene.requestRenderMode = isFast
  }, [performanceMode, scenePreset])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return

    if (imageryRef.current) {
      viewer.imageryLayers.remove(imageryRef.current, true)
      imageryRef.current = null
    }

    if (basemapEnabled) {
      Cesium.ArcGisMapServerImageryProvider.fromUrl(BASEMAP_URLS[basemapStyle])
        .then(provider => {
          if (!viewerRef.current || viewerRef.current.isDestroyed()) return
          imageryRef.current = viewerRef.current.imageryLayers.addImageryProvider(provider)
        })
        .catch(() => {
          onStatusRef.current('Basemap tile unreachable in current network environment')
        })
    }
  }, [basemapEnabled, basemapStyle])

  useEffect(() => {
    const ds = vectorCollectionRef.current
    if (!ds) return

    ds.entities.suspendEvents()
    ds.entities.removeAll()

    layers.forEach(layer => {
      if (!layer.visible || !layer.data) return
      const baseColor = Cesium.Color.fromCssColorString(layer.color).withAlpha(
        Math.max(0.15, Math.min(0.95, layer.opacity))
      )
      const elevOffset = layer.elevationOffset || 0

      layer.data.features.forEach((feat, idx) => {
        const g = feat.geometry as any
        if (!g) return
        const isSel =
          selectedFeature?.layerId === layer.id && selectedFeature?.featureIndex === idx
        const props = feat.properties || {}
        const heightVal =
          typeof props.height_m === 'number'
            ? props.height_m
            : typeof props.extrude === 'number'
              ? props.extrude
              : layer.extrusionHeight || 30

        if (g.type === 'Point' && Array.isArray(g.coordinates)) {
          const [lon, lat] = g.coordinates
          const ent = ds.entities.add({
            position: Cesium.Cartesian3.fromDegrees(Number(lon), Number(lat), elevOffset + 4),
            point: {
              pixelSize: isSel ? 12 : 9,
              color: isSel ? Cesium.Color.fromCssColorString('#f59e0b') : baseColor,
              outlineColor: Cesium.Color.WHITE,
              outlineWidth: 1.5
            }
          })
          ;(ent as any)._gisMeta = { kind: 'feature', layerId: layer.id, featureIndex: idx }
        } else if (g.type === 'LineString' && Array.isArray(g.coordinates)) {
          const positions = g.coordinates.map((pt: number[]) =>
            Cesium.Cartesian3.fromDegrees(Number(pt[0]), Number(pt[1]), elevOffset + 2)
          )
          const ent = ds.entities.add({
            polyline: {
              positions,
              width: isSel ? 5 : 3,
              material: isSel ? Cesium.Color.fromCssColorString('#f59e0b') : baseColor
            }
          })
          ;(ent as any)._gisMeta = { kind: 'feature', layerId: layer.id, featureIndex: idx }
        } else if (g.type === 'Polygon' && Array.isArray(g.coordinates?.[0])) {
          const ring = g.coordinates[0]
          const degrees: number[] = []
          ring.forEach((pt: number[]) => {
            degrees.push(Number(pt[0]), Number(pt[1]))
          })
          const ent = ds.entities.add({
            polygon: {
              hierarchy: new Cesium.PolygonHierarchy(Cesium.Cartesian3.fromDegreesArray(degrees)),
              height: elevOffset,
              extrudedHeight: elevOffset + Math.max(1, Number(heightVal)),
              material: isSel ? Cesium.Color.fromCssColorString('#f59e0b').withAlpha(0.75) : baseColor,
              outline: true,
              outlineColor: isSel ? Cesium.Color.WHITE : Cesium.Color.SLATEGRAY
            }
          })
          ;(ent as any)._gisMeta = { kind: 'feature', layerId: layer.id, featureIndex: idx }
        }
      })
    })

    ds.entities.resumeEvents()
  }, [layers, selectedFeature])

  useEffect(() => {
    const ds = modelCollectionRef.current
    if (!ds) return

    ds.entities.suspendEvents()
    ds.entities.removeAll()

    models3D.forEach(model => {
      if (!model.visible) return
      const isSel = selectedModelId === model.id
      const radius = Math.max(4, 10 * model.scale)
      const ent = ds.entities.add({
        position: Cesium.Cartesian3.fromDegrees(model.lon, model.lat, model.height),
        box: {
          dimensions: new Cesium.Cartesian3(radius, radius, radius),
          material: isSel
            ? Cesium.Color.fromCssColorString('#f59e0b').withAlpha(0.85)
            : Cesium.Color.SKYBLUE.withAlpha(0.75),
          outline: true,
          outlineColor: Cesium.Color.WHITE
        }
      })
      ;(ent as any)._gisMeta = { kind: 'model', modelId: model.id }
    })

    ds.entities.resumeEvents()
  }, [models3D, selectedModelId])

  useEffect(() => {
    if (!files || files.length === 0) return
    files.forEach(f => {
      const lower = f.name.toLowerCase()
      if (lower.endsWith('.obj') || lower.endsWith('.glb') || lower.endsWith('.gltf')) {
        const format: Placed3DModel['format'] = lower.endsWith('.glb')
          ? 'GLB'
          : lower.endsWith('.gltf')
            ? 'GLTF'
            : 'OBJ'
        const newModel: Placed3DModel = {
          id: `model-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: f.name,
          sourceName: f.name,
          format,
          lon: 101.505,
          lat: 3.138,
          height: 15,
          scale: 1,
          headingDeg: 0,
          pitchDeg: 0,
          rollDeg: 0,
          visible: true
        }
        if (format === 'OBJ') {
          f.text().then(txt => {
            onAdd3DModel({ ...newModel, objText: txt })
          })
        } else {
          const modelUrl = URL.createObjectURL(f)
          onAdd3DModel({ ...newModel, modelUrl })
        }
      } else if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
        const imageUrl = URL.createObjectURL(f)
        const overlay: OrthoOverlay = {
          id: `ortho-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: f.name,
          imageUrl,
          west: 101.498,
          south: 3.134,
          east: 101.512,
          north: 3.142,
          visible: true
        }
        onAddOrthoOverlay(overlay)
      }
    })
  }, [files, onAdd3DModel, onAddOrthoOverlay])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !focusTarget) return
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(
        focusTarget.lon,
        focusTarget.lat,
        focusTarget.alt ?? 900
      ),
      duration: 1.1
    })
  }, [focusTarget])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !streetView.enabled) return
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(
        streetView.lon,
        streetView.lat,
        streetView.altitudeM
      ),
      orientation: {
        heading: Cesium.Math.toRadians(streetView.headingDeg),
        pitch: Cesium.Math.toRadians(streetView.pitchDeg),
        roll: 0
      }
    })
  }, [streetView])

  return (
    <div className="relative w-full h-full">
      <div ref={hostRef} className="w-full h-full" />
      <div className="pointer-events-none absolute top-3 right-3 z-[550]">
        <Gizmo3D
          activeTool={activeTool}
          onTransformDelta={delta => {
            if (selectedFeature) {
              onTransformFeature(selectedFeature.layerId, selectedFeature.featureIndex, delta)
            } else if (selectedModelId) {
              onUpdate3DModel(selectedModelId, {
                height: delta.dExtrude,
                scale: delta.dScale,
                headingDeg: delta.dRotate
              })
            }
          }}
        />
      </div>
    </div>
  )
}
