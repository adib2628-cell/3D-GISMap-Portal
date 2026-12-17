import { useEffect, useRef } from 'react'
import * as Cesium from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import Gizmo3D from './Gizmo3D'
import { kertauPinangToLonLat, type ProjectionCode } from '../kertauPinangGrid'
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
  projection?: ProjectionCode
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

type ParsedObjMesh = {
  positions: number[]
  normals: number[]
  colors: number[]
  indices: number[]
  vertexCount: number
  embedLon?: number
  embedLat?: number
}

type MtlInfo = {
  colors: Record<string, [number, number, number]>
  maps: Record<string, string>
}

function parseMtlInfo(mtlText?: string): MtlInfo {
  const colors: Record<string, [number, number, number]> = {}
  const maps: Record<string, string> = {}
  if (!mtlText) return { colors, maps }
  let currentMat = ''
  for (const rawLine of mtlText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    if (parts[0] === 'newmtl' && parts[1]) {
      currentMat = parts[1]
      if (!colors[currentMat]) colors[currentMat] = [0.72, 0.78, 0.86]
    } else if ((parts[0] === 'Kd' || parts[0] === 'Ka') && currentMat && parts.length >= 4) {
      const r = Math.min(1, Math.max(0, Number(parts[1]) || 0.72))
      const g = Math.min(1, Math.max(0, Number(parts[2]) || 0.78))
      const b = Math.min(1, Math.max(0, Number(parts[3]) || 0.86))
      if (parts[0] === 'Kd' || !colors[currentMat]) {
        colors[currentMat] = [r, g, b]
      }
    } else if (parts[0] === 'map_Kd' && currentMat && parts.length >= 2) {
      const texName = parts[parts.length - 1].replace(/\\/g, '/').split('/').pop() || ''
      if (texName) maps[currentMat] = texName.toLowerCase()
    }
  }
  return { colors, maps }
}

type TextureSampler = {
  sampleRgb: (texName: string | undefined, u: number, v: number) => [number, number, number] | null
  fallbackRgb: () => [number, number, number] | null
}

async function createTextureSampler(imageFiles: File[]): Promise<TextureSampler> {
  const canvasSamplers: Array<{
    key: string
    width: number
    height: number
    data: Uint8ClampedArray
  }> = []

  for (const file of imageFiles) {
    try {
      const bitmap = await createImageBitmap(file)
      const w = Math.min(512, bitmap.width)
      const h = Math.min(512, bitmap.height)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, w)
      canvas.height = Math.max(1, h)
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
        canvasSamplers.push({
          key: file.name.toLowerCase(),
          width: canvas.width,
          height: canvas.height,
          data: imgData.data
        })
      }
      bitmap.close()
    } catch {
      // Skip unreadable image file
    }
  }

  const sampleFromEntry = (
    entry: { width: number; height: number; data: Uint8ClampedArray },
    u: number,
    v: number
  ): [number, number, number] => {
    const wrappedU = ((u % 1) + 1) % 1
    const wrappedV = 1 - (((v % 1) + 1) % 1)
    const px = Math.min(entry.width - 1, Math.max(0, Math.floor(wrappedU * entry.width)))
    const py = Math.min(entry.height - 1, Math.max(0, Math.floor(wrappedV * entry.height)))
    const idx = (py * entry.width + px) * 4
    return [entry.data[idx] / 255, entry.data[idx + 1] / 255, entry.data[idx + 2] / 255]
  }

  return {
    sampleRgb(texName, u, v) {
      if (canvasSamplers.length === 0) return null
      if (texName) {
        const lower = texName.toLowerCase()
        const exact = canvasSamplers.find(s => s.key === lower || s.key.startsWith(lower))
        if (exact) return sampleFromEntry(exact, u, v)
      }
      // Distribute across available tile textures cleanly when multiple tiles exist (e.g. BlockR_0_0..BlockR_3_2)
      const tileIdx = Math.abs(Math.floor(u * 4) + Math.floor(v * 4)) % canvasSamplers.length
      return sampleFromEntry(canvasSamplers[tileIdx], u, v)
    },
    fallbackRgb() {
      if (canvasSamplers.length === 0) return null
      const first = canvasSamplers[0]
      let rSum = 0, gSum = 0, bSum = 0, count = 0
      for (let i = 0; i < first.data.length; i += 16) {
        rSum += first.data[i] / 255
        gSum += first.data[i + 1] / 255
        bSum += first.data[i + 2] / 255
        count++
      }
      if (count === 0) return null
      return [rSum / count, gSum / count, bSum / count]
    }
  }
}

function parseObjGeometry(
  objText: string,
  mtlText?: string,
  sampler?: TextureSampler
): ParsedObjMesh {
  const rawVerts: Array<[number, number, number, [number, number, number]?]> = []
  const rawUvs: Array<[number, number]> = []
  const rawNormals: Array<[number, number, number]> = []
  const mtlInfo = parseMtlInfo(mtlText)
  let activeColor: [number, number, number] = [0.72, 0.78, 0.86]
  let activeMap: string | undefined

  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

  for (const rawLine of objText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    if (parts[0] === 'v' && parts.length >= 4) {
      const x = Number(parts[1])
      const y = Number(parts[2])
      const z = Number(parts[3])
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        if (x < minX) minX = x; if (x > maxX) maxX = x
        if (y < minY) minY = y; if (y > maxY) maxY = y
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
        let rgb: [number, number, number] | undefined
        if (parts.length >= 7) {
          const rRaw = Number(parts[4])
          const gRaw = Number(parts[5])
          const bRaw = Number(parts[6])
          if (Number.isFinite(rRaw) && Number.isFinite(gRaw) && Number.isFinite(bRaw)) {
            const norm = rRaw > 1 || gRaw > 1 || bRaw > 1 ? 255 : 1
            rgb = [
              Math.min(1, Math.max(0, rRaw / norm)),
              Math.min(1, Math.max(0, gRaw / norm)),
              Math.min(1, Math.max(0, bRaw / norm))
            ]
          }
        }
        rawVerts.push([x, y, z, rgb])
      }
    } else if (parts[0] === 'vt' && parts.length >= 3) {
      const u = Number(parts[1])
      const v = Number(parts[2])
      if (Number.isFinite(u) && Number.isFinite(v)) {
        rawUvs.push([u, v])
      }
    } else if (parts[0] === 'vn' && parts.length >= 4) {
      const nx = Number(parts[1])
      const ny = Number(parts[2])
      const nz = Number(parts[3])
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
        rawNormals.push([nx, ny, nz])
      }
    }
  }

  // Detect if raw X/Y look like Kertau Pinang Grid (EPSG:4395) Easting/Northing in meters (e.g. Easting ~ -100000..+100000, Northing ~ -100000..+100000)
  let embedLon: number | undefined
  let embedLat: number | undefined
  const midX = Number.isFinite(minX) && Number.isFinite(maxX) ? (minX + maxX) * 0.5 : 0
  const midY = Number.isFinite(minY) && Number.isFinite(maxY) ? (minY + maxY) * 0.5 : 0

  if (Math.abs(midX) > 200 && Math.abs(midX) < 250000 && Math.abs(midY) > 200 && Math.abs(midY) < 250000) {
    try {
      const [convLon, convLat] = kertauPinangToLonLat(midX, midY)
      if (convLon >= 99 && convLon <= 105 && convLat >= 1 && convLat <= 7) {
        embedLon = convLon
        embedLat = convLat
      }
    } catch {
      // Fallback to default center
    }
  }

  const centerX = embedLon !== undefined ? midX : Number.isFinite(minX) && Number.isFinite(maxX) ? (minX + maxX) * 0.5 : 0
  const centerY = embedLat !== undefined ? midY : Number.isFinite(minY) && Number.isFinite(maxY) ? (minY + maxY) * 0.5 : 0
  const centerZ = Number.isFinite(minZ) && Number.isFinite(maxZ) ? (minZ + maxZ) * 0.5 : 0

  const spanX = Math.max(0.001, maxX - minX)
  const spanY = Math.max(0.001, maxY - minY)
  const spanZ = Math.max(0.001, maxZ - minZ)
  const maxSpan = Math.max(spanX, spanY, spanZ)
  const normFactor = maxSpan > 50000 ? 5000 / maxSpan : maxSpan < 0.25 ? 20 / maxSpan : 1

  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const indices: number[] = []

  const vertexKeyToIndex = new Map<string, number>()

  const getOrAddVertex = (
    vIdx: number,
    vtIdx: number,
    nIdx: number,
    col: [number, number, number],
    mapName: string | undefined
  ): number => {
    const key = `${vIdx}/${vtIdx}/${nIdx}/${mapName || ''}/${col[0].toFixed(3)},${col[1].toFixed(3)},${col[2].toFixed(3)}`
    const existing = vertexKeyToIndex.get(key)
    if (existing !== undefined) return existing

    const v = rawVerts[vIdx] || [0, 0, 0]
    const dx = v[0] - centerX
    const dy = v[1] - centerY
    const dz = v[2] - centerZ

    let east = dx
    let north = dy
    let up = v[2] - (Number.isFinite(minZ) ? minZ : 0)

    if (spanY < spanX && spanY < spanZ) {
      east = dx
      north = -dz
      up = v[1] - (Number.isFinite(minY) ? minY : 0)
    } else if (spanX < spanY && spanX < spanZ) {
      east = dy
      north = dz
      up = v[0] - (Number.isFinite(minX) ? minX : 0)
    }

    positions.push(east * normFactor, north * normFactor, up * normFactor)

    if (nIdx >= 0 && rawNormals[nIdx]) {
      const n = rawNormals[nIdx]
      normals.push(n[0], n[1], n[2])
    } else {
      normals.push(0, 0, 1)
    }

    let finalRgb: [number, number, number] = v[3] || col
    if (!v[3] && sampler) {
      if (vtIdx >= 0 && rawUvs[vtIdx]) {
        const sampled = sampler.sampleRgb(mapName, rawUvs[vtIdx][0], rawUvs[vtIdx][1])
        if (sampled) finalRgb = sampled
      } else {
        const fb = sampler.fallbackRgb()
        if (fb) finalRgb = fb
      }
    }

    colors.push(finalRgb[0], finalRgb[1], finalRgb[2], 1.0)

    const nextIdx = positions.length / 3 - 1
    vertexKeyToIndex.set(key, nextIdx)
    return nextIdx
  }

  for (const rawLine of objText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    const tag = parts[0]

    if (tag === 'usemtl' && parts[1]) {
      activeColor = mtlInfo.colors[parts[1]] || [0.72, 0.78, 0.86]
      activeMap = mtlInfo.maps[parts[1]]
    } else if (tag === 'f' && parts.length >= 4) {
      const faceVerts: number[] = []
      for (let i = 1; i < parts.length; i++) {
        const token = parts[i]
        const segs = token.split('/')
        const vRaw = parseInt(segs[0], 10)
        if (!Number.isFinite(vRaw) || vRaw === 0) continue
        const vIdx = vRaw > 0 ? vRaw - 1 : rawVerts.length + vRaw

        let vtIdx = -1
        if (segs.length >= 2 && segs[1]) {
          const vtRaw = parseInt(segs[1], 10)
          if (Number.isFinite(vtRaw) && vtRaw !== 0) {
            vtIdx = vtRaw > 0 ? vtRaw - 1 : rawUvs.length + vtRaw
          }
        }

        let nIdx = -1
        if (segs.length >= 3 && segs[2]) {
          const nRaw = parseInt(segs[2], 10)
          if (Number.isFinite(nRaw) && nRaw !== 0) {
            nIdx = nRaw > 0 ? nRaw - 1 : rawNormals.length + nRaw
          }
        }
        faceVerts.push(getOrAddVertex(vIdx, vtIdx, nIdx, activeColor, activeMap))
      }

      for (let i = 1; i + 1 < faceVerts.length; i++) {
        indices.push(faceVerts[0], faceVerts[i], faceVerts[i + 1])
      }
    }
  }

  return {
    positions,
    normals,
    colors,
    indices,
    vertexCount: rawVerts.length,
    embedLon,
    embedLat
  }
}

function buildModelTransformMatrix(model: Placed3DModel): Cesium.Matrix4 {
  const origin = Cesium.Cartesian3.fromDegrees(model.lon, model.lat, model.height)
  const hpr = new Cesium.HeadingPitchRoll(
    Cesium.Math.toRadians(model.headingDeg || 0),
    Cesium.Math.toRadians(model.pitchDeg || 0),
    Cesium.Math.toRadians(model.rollDeg || 0)
  )
  const enuMatrix = Cesium.Transforms.headingPitchRollToFixedFrame(origin, hpr)
  const s = Math.max(0.01, model.scale || 1)
  return Cesium.Matrix4.multiplyByScale(
    enuMatrix,
    new Cesium.Cartesian3(s, s, s),
    new Cesium.Matrix4()
  )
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
  projection = 'EPSG:4395',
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
  const meshPrimitivesMapRef = useRef<Map<string, Cesium.Primitive>>(new Map())
  const processedBatchKeysRef = useRef<Set<string>>(new Set())

  const toolRef = useRef<EditorTool>(activeTool)
  const projectionRef = useRef<ProjectionCode>(projection)
  const streetViewRef = useRef<StreetViewState>(streetView)
  const onSelectFeatureRef = useRef(onSelectFeature)
  const onSelectModelRef = useRef(onSelectModel)
  const onCreateAtRef = useRef(onCreateFeatureAt)
  const onUpdateStreetViewRef = useRef(onUpdateStreetView)
  const onAdd3DModelRef = useRef(onAdd3DModel)
  const onAddOrthoOverlayRef = useRef(onAddOrthoOverlay)
  const onStatusRef = useRef(onStatus)

  toolRef.current = activeTool
  projectionRef.current = projection
  streetViewRef.current = streetView
  onSelectFeatureRef.current = onSelectFeature
  onSelectModelRef.current = onSelectModel
  onCreateAtRef.current = onCreateFeatureAt
  onUpdateStreetViewRef.current = onUpdateStreetView
  onAdd3DModelRef.current = onAdd3DModel
  onAddOrthoOverlayRef.current = onAddOrthoOverlay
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
    viewer.dataSources.add(vectorDs)

    const initialLon = projectionRef.current === 'EPSG:4395' ? 100.329 : 101.505
    const initialLat = projectionRef.current === 'EPSG:4395' ? 5.414 : 3.138
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(initialLon, initialLat, 1400)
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
      if (picked) {
        const idObj = picked.id
        if (typeof idObj === 'string' && idObj.startsWith('mesh-model:')) {
          onSelectModelRef.current(idObj.replace('mesh-model:', ''))
          return
        }
        const entity = idObj as Cesium.Entity | undefined
        const meta = (entity as any)?._gisMeta
        if (meta?.kind === 'feature') {
          onSelectFeatureRef.current({ layerId: meta.layerId, featureIndex: meta.featureIndex })
        } else if (meta?.kind === 'model') {
          onSelectModelRef.current(meta.modelId)
        }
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

    const resizeObserver = new ResizeObserver(() => {
      if (!viewer.isDestroyed() && !viewer.scene.isDestroyed()) {
        viewer.resize()
        viewer.scene.requestRender()
      }
    })
    resizeObserver.observe(el)

    return () => {
      resizeObserver.disconnect()
      handler.destroy()
      meshPrimitivesMapRef.current.forEach(prim => {
        if (!viewer.scene.isDestroyed()) {
          viewer.scene.primitives.remove(prim)
        }
      })
      meshPrimitivesMapRef.current.clear()
      viewer.destroy()
      viewerRef.current = null
      imageryRef.current = null
      vectorCollectionRef.current = null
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
              material: isSel
                ? Cesium.Color.fromCssColorString('#f59e0b').withAlpha(0.75)
                : baseColor,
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

  // Render real 3D mesh geometry (XYZ vertices + RGB texture/vertex colors) in Cesium Scene primitives
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || viewer.scene.isDestroyed()) return

    const activeIds = new Set(models3D.map(m => m.id))
    meshPrimitivesMapRef.current.forEach((prim, id) => {
      if (!activeIds.has(id)) {
        viewer.scene.primitives.remove(prim)
        meshPrimitivesMapRef.current.delete(id)
      }
    })

    models3D.forEach(model => {
      let prim = meshPrimitivesMapRef.current.get(model.id)

      if (!model.visible) {
        if (prim) prim.show = false
        return
      }

      const posArr =
        model.meshPositions && model.meshPositions.length >= 9
          ? new Float64Array(model.meshPositions)
          : new Float64Array([
              -15, -15, 0, 15, -15, 0, 15, 15, 0, -15, 15, 0,
              -15, -15, 25, 15, -15, 25, 15, 15, 25, -15, 15, 25
            ])

      const idxArr =
        model.meshIndices && model.meshIndices.length >= 3
          ? new Uint32Array(model.meshIndices)
          : new Uint32Array([
              0, 1, 2, 0, 2, 3,
              4, 5, 6, 4, 6, 7,
              0, 1, 5, 0, 5, 4,
              1, 2, 6, 1, 6, 5,
              2, 3, 7, 2, 7, 6,
              3, 0, 4, 3, 4, 7
            ])

      if (!prim) {
        const vertCount = Math.floor(posArr.length / 3)
        const normArr =
          model.meshNormals && model.meshNormals.length === posArr.length
            ? new Float32Array(model.meshNormals)
            : new Float32Array(posArr.length)

        let normMagSum = 0
        for (let i = 0; i < normArr.length; i += 3) {
          normMagSum += Math.abs(normArr[i]) + Math.abs(normArr[i + 1]) + Math.abs(normArr[i + 2])
        }
        if (normMagSum < 0.001) {
          for (let i = 0; i < normArr.length; i += 3) {
            normArr[i] = 0
            normArr[i + 1] = 0
            normArr[i + 2] = 1
          }
        }

        const stArr = new Float32Array(vertCount * 2)
        const tangentArr = new Float32Array(posArr.length)
        const bitangentArr = new Float32Array(posArr.length)

        let minUp = Infinity, maxUp = -Infinity
        for (let v = 0; v < vertCount; v++) {
          const zVal = posArr[v * 3 + 2]
          if (zVal < minUp) minUp = zVal
          if (zVal > maxUp) maxUp = zVal
        }
        const spanUp = Math.max(0.001, maxUp - minUp)

        const perVertexColorArr = new Uint8Array(vertCount * 4)
        const hasVertexColorArray = Boolean(model.meshColors && model.meshColors.length >= vertCount * 4)

        for (let v = 0; v < vertCount; v++) {
          let r = 0.28, g = 0.68, b = 0.94
          if (hasVertexColorArray && model.meshColors) {
            r = model.meshColors[v * 4] ?? r
            g = model.meshColors[v * 4 + 1] ?? g
            b = model.meshColors[v * 4 + 2] ?? b
          } else {
            const t = Math.min(1, Math.max(0, (posArr[v * 3 + 2] - minUp) / spanUp))
            r = 0.22 + t * 0.45
            g = 0.58 + t * 0.28
            b = 0.88 - t * 0.15
          }
          perVertexColorArr[v * 4] = Math.round(Math.min(1, Math.max(0, r)) * 255)
          perVertexColorArr[v * 4 + 1] = Math.round(Math.min(1, Math.max(0, g)) * 255)
          perVertexColorArr[v * 4 + 2] = Math.round(Math.min(1, Math.max(0, b)) * 255)
          perVertexColorArr[v * 4 + 3] = 255
        }

        const geom = new Cesium.Geometry({
          attributes: {
            position: new Cesium.GeometryAttribute({
              componentDatatype: Cesium.ComponentDatatype.DOUBLE,
              componentsPerAttribute: 3,
              values: posArr
            }),
            normal: new Cesium.GeometryAttribute({
              componentDatatype: Cesium.ComponentDatatype.FLOAT,
              componentsPerAttribute: 3,
              values: normArr
            }),
            st: new Cesium.GeometryAttribute({
              componentDatatype: Cesium.ComponentDatatype.FLOAT,
              componentsPerAttribute: 2,
              values: stArr
            }),
            tangent: new Cesium.GeometryAttribute({
              componentDatatype: Cesium.ComponentDatatype.FLOAT,
              componentsPerAttribute: 3,
              values: tangentArr
            }),
            bitangent: new Cesium.GeometryAttribute({
              componentDatatype: Cesium.ComponentDatatype.FLOAT,
              componentsPerAttribute: 3,
              values: bitangentArr
            }),
            color: new Cesium.GeometryAttribute({
              componentDatatype: Cesium.ComponentDatatype.UNSIGNED_BYTE,
              componentsPerAttribute: 4,
              normalize: true,
              values: perVertexColorArr
            })
          },
          indices: idxArr,
          primitiveType: Cesium.PrimitiveType.TRIANGLES,
          boundingSphere: Cesium.BoundingSphere.fromVertices(
            Array.from(posArr) as number[],
            new Cesium.Cartesian3(0, 0, 0),
            3
          )
        })

        // Preserve true RGB vertex/texture colors; apply subtle warm tint only when selected
        const isSel = selectedModelId === model.id
        const instanceTint = isSel
          ? new Cesium.Color(1.0, 0.9, 0.72, 1.0)
          : Cesium.Color.WHITE

        prim = new Cesium.Primitive({
          geometryInstances: new Cesium.GeometryInstance({
            id: `mesh-model:${model.id}`,
            geometry: geom,
            modelMatrix: buildModelTransformMatrix(model),
            attributes: {
              color: Cesium.ColorGeometryInstanceAttribute.fromColor(instanceTint)
            }
          }),
          appearance: new Cesium.PerInstanceColorAppearance({
            flat: true,
            translucent: false,
            closed: false,
            faceForward: true
          }),
          asynchronous: false
        })

        viewer.scene.primitives.add(prim)
        meshPrimitivesMapRef.current.set(model.id, prim)
      } else {
        prim.show = true
        prim.modelMatrix = buildModelTransformMatrix(model)
      }
    })

    viewer.scene.requestRender()
  }, [models3D, selectedModelId])

  // Process uploaded files once per batch signature without duplicating OBJ entries
  useEffect(() => {
    if (!files || files.length === 0) return

    const batchKey = files
      .map(f => `${f.name}:${f.size}:${f.lastModified}`)
      .sort()
      .join('|')

    if (processedBatchKeysRef.current.has(batchKey)) return
    processedBatchKeysRef.current.add(batchKey)

    const objFiles = files.filter(f => f.name.toLowerCase().endsWith('.obj'))
    const mtlFiles = files.filter(f => f.name.toLowerCase().endsWith('.mtl'))
    const glbGltfFiles = files.filter(f => {
      const n = f.name.toLowerCase()
      return n.endsWith('.glb') || n.endsWith('.gltf')
    })
    const imageFiles = files.filter(f => {
      const n = f.name.toLowerCase()
      return n.endsWith('.png') || n.endsWith('.jpg') || n.endsWith('.jpeg')
    })

    const textureUrls: Record<string, string> = {}
    imageFiles.forEach(img => {
      textureUrls[img.name] = URL.createObjectURL(img)
    })

    const defaultLon = projectionRef.current === 'EPSG:4395' ? 100.329 : 101.505
    const defaultLat = projectionRef.current === 'EPSG:4395' ? 5.414 : 3.138

    const loadMtlText = async (): Promise<string | undefined> => {
      if (mtlFiles.length === 0) return undefined
      const texts = await Promise.all(mtlFiles.map(m => m.text()))
      return texts.join('\n')
    }

    ;(async () => {
      const mtlText = await loadMtlText()
      const sampler = await createTextureSampler(imageFiles)

      for (const objFile of objFiles) {
        const objText = await objFile.text()
        const parsed = parseObjGeometry(objText, mtlText, sampler)
        const targetLon = parsed.embedLon ?? defaultLon
        const targetLat = parsed.embedLat ?? defaultLat

        const model: Placed3DModel = {
          id: `model-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: objFile.name,
          sourceName: objFile.name,
          format: 'OBJ',
          objText,
          mtlText,
          textureFiles: imageFiles,
          textureUrls,
          lon: targetLon,
          lat: targetLat,
          height: 15,
          scale: 1,
          headingDeg: 0,
          pitchDeg: 0,
          rollDeg: 0,
          visible: true,
          vertexCount: parsed.vertexCount,
          meshPositions: parsed.positions,
          meshNormals: parsed.normals,
          meshColors: parsed.colors,
          meshIndices: parsed.indices
        }
        onAdd3DModelRef.current(model)
        onSelectModelRef.current(model.id)
        if (viewerRef.current && !viewerRef.current.scene.isDestroyed()) {
          let maxR = 40
          for (let i = 0; i < parsed.positions.length; i += 3) {
            const px = parsed.positions[i]
            const py = parsed.positions[i + 1]
            const pz = parsed.positions[i + 2]
            const dist = Math.sqrt(px * px + py * py + pz * pz)
            if (dist > maxR && dist < 5000) maxR = dist
          }
          const flyAlt = Math.max(140, Math.min(4000, Math.round(model.height + maxR * 2.2)))
          viewerRef.current.camera.flyTo({
            destination: Cesium.Cartesian3.fromDegrees(model.lon, model.lat, flyAlt),
            duration: 0.9
          })
        }
        onStatusRef.current(
          `Loaded ${objFile.name} at (${model.lat.toFixed(5)}, ${model.lon.toFixed(5)}, ${model.height}m) · ${parsed.vertexCount.toLocaleString()} XYZ vertices · ${imageFiles.length} RGB textures`
        )
      }

      for (const gFile of glbGltfFiles) {
        const lower = gFile.name.toLowerCase()
        const modelUrl = URL.createObjectURL(gFile)
        onAdd3DModelRef.current({
          id: `model-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: gFile.name,
          sourceName: gFile.name,
          format: lower.endsWith('.glb') ? 'GLB' : 'GLTF',
          modelUrl,
          lon: defaultLon,
          lat: defaultLat,
          height: 15,
          scale: 1,
          headingDeg: 0,
          pitchDeg: 0,
          rollDeg: 0,
          visible: true
        })
      }

      if (objFiles.length === 0 && glbGltfFiles.length === 0 && imageFiles.length > 0) {
        imageFiles.forEach(img => {
          const url = textureUrls[img.name] || URL.createObjectURL(img)
          const overlay: OrthoOverlay = {
            id: `ortho-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: img.name,
            imageUrl: url,
            west: defaultLon - 0.007,
            south: defaultLat - 0.004,
            east: defaultLon + 0.007,
            north: defaultLat + 0.004,
            visible: true
          }
          onAddOrthoOverlayRef.current(overlay)
        })
      }
    })()
  }, [files])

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
