import { useEffect, useRef, useState } from 'react'
import {
  Viewer,
  UrlTemplateImageryProvider,
  ImageryLayer,
  Rectangle,
  Cartesian3,
  Color,
  Geometry,
  GeometryAttribute,
  GeometryAttributes,
  ComponentDatatype,
  Primitive,
  PerInstanceColorAppearance,
  BoundingSphere,
  GeometryInstance,
  ColorGeometryInstanceAttribute,
  PrimitiveType,
  SingleTileImageryProvider,
  PolygonHierarchy,
  HeightReference,
  Math as CesiumMath,
  CustomDataSource,
  Matrix4,
  Quaternion,
  HeadingPitchRoll,
  Transforms
} from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import { fromArrayBuffer } from 'geotiff'
import proj4 from 'proj4'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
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

const ARCGIS_HILLSHADE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}'
const ARCGIS_IMAGERY_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'

type Props = {
  files: File[]
  layers: GISLayer[]
  models3D: Placed3DModel[]
  selectedModelId: string | null
  onSelectModel: (id: string | null) => void
  onAdd3DModel: (model: Placed3DModel) => void
  onAddOrthoOverlay?: (overlay: OrthoOverlay) => void
  onUpdate3DModel: (id: string, patch: Partial<Placed3DModel>) => void
  activeTool: EditorTool
  scenePreset: ScenePreset
  performanceMode?: PerformanceMode
  basemapEnabled: boolean
  basemapStyle: BasemapStyle
  streetView: StreetViewState
  onUpdateStreetView: (patch: Partial<StreetViewState>) => void
  selectedFeature: FeatureSelection
  onSelectFeature: (selection: FeatureSelection) => void
  onTransformFeature: (
    layerId: string,
    featureIndex: number,
    delta: { dLon?: number; dLat?: number; dExtrude?: number; dScale?: number; dRotate?: number }
  ) => void
  onCreateFeatureAt: (lon: number, lat: number, finishLineOrPoly?: boolean) => void
  focusTarget: { lon: number; lat: number; alt?: number; seq: number } | null
  onStatus: (message: string) => void
}

function projectToLonLat(x: number, y: number, epsg?: number): [number, number] {
  if (epsg === 3857 || epsg === 102100 || epsg === 102113) {
    const lon = (x / 20037508.34) * 180
    const lat = (Math.atan(Math.exp((y / 20037508.34) * Math.PI)) * 360) / Math.PI - 90
    return [lon, lat]
  }
  if (typeof epsg === 'number' && ((epsg >= 32601 && epsg <= 32660) || (epsg >= 32701 && epsg <= 32760))) {
    const [lon, lat] = proj4(`EPSG:${epsg}`, 'EPSG:4326', [x, y])
    return [lon, lat]
  }
  return [x, y]
}

function extractVertexColorHexFromObj(objText: string): string | null {
  const lines = objText.split(/\r?\n/)
  let rSum = 0
  let gSum = 0
  let bSum = 0
  let count = 0
  for (let i = 0; i < lines.length && count < 2000; i++) {
    const line = lines[i].trim()
    if (!line.startsWith('v ')) continue
    const parts = line.split(/\s+/)
    if (parts.length >= 7) {
      const r = Number(parts[4])
      const g = Number(parts[5])
      const b = Number(parts[6])
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        const scale = r <= 1 && g <= 1 && b <= 1 ? 255 : 1
        rSum += Math.max(0, Math.min(255, r * scale))
        gSum += Math.max(0, Math.min(255, g * scale))
        bSum += Math.max(0, Math.min(255, b * scale))
        count++
      }
    }
  }
  if (count === 0) return null
  const rAvg = Math.round(rSum / count)
  const gAvg = Math.round(gSum / count)
  const bAvg = Math.round(bSum / count)
  return `#${rAvg.toString(16).padStart(2, '0')}${gAvg.toString(16).padStart(2, '0')}${bAvg.toString(16).padStart(2, '0')}`
}

async function sampleTextureAverageColorHex(imageFile: File): Promise<string | null> {
  try {
    const url = URL.createObjectURL(imageFile)
    const img = new Image()
    img.src = url
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('Image load failed'))
    })
    const canvas = document.createElement('canvas')
    canvas.width = 16
    canvas.height = 16
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      URL.revokeObjectURL(url)
      return null
    }
    ctx.drawImage(img, 0, 0, 16, 16)
    const data = ctx.getImageData(0, 0, 16, 16).data
    URL.revokeObjectURL(url)
    let rSum = 0
    let gSum = 0
    let bSum = 0
    let px = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 20) continue
      rSum += data[i]
      gSum += data[i + 1]
      bSum += data[i + 2]
      px++
    }
    if (px === 0) return null
    const r = Math.round(rSum / px)
    const g = Math.round(gSum / px)
    const b = Math.round(bSum / px)
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
  } catch {
    return null
  }
}

function parseObjStatsAndPositions(objText: string, mtlText?: string, textureHexOverride?: string): {
  vertexCount: number
  localPositions: number[]
  indices: number[]
  colorHex: string
} {
  const loader = new OBJLoader()
  let colorHex = textureHexOverride || extractVertexColorHexFromObj(objText) || '#94a3b8'

  if (!textureHexOverride && mtlText) {
    const colorMatch = mtlText.match(/Kd\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)/i)
    if (colorMatch) {
      const r = Math.max(0, Math.min(255, Math.round(parseFloat(colorMatch[1]) * 255)))
      const g = Math.max(0, Math.min(255, Math.round(parseFloat(colorMatch[2]) * 255)))
      const b = Math.max(0, Math.min(255, Math.round(parseFloat(colorMatch[3]) * 255)))
      const kdHex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
      if (kdHex !== '#000000' || !extractVertexColorHexFromObj(objText)) {
        colorHex = kdHex
      }
    }
  }

  const group = loader.parse(objText)
  const localPositions: number[] = []
  const indices: number[] = []
  let vertexCount = 0
  let minY = Infinity

  const MAX_RENDER_VERTICES = 60000

  group.traverse((child: any) => {
    if (child.isMesh && child.geometry?.attributes?.position) {
      const posAttr = child.geometry.attributes.position
      const count = posAttr.count || 0
      vertexCount += count
      const scanStep = Math.max(1, Math.floor(count / 5000))
      for (let i = 0; i < count; i += scanStep) {
        const y = posAttr.getY(i)
        if (Number.isFinite(y) && y < minY) minY = y
      }
    }
  })

  const baseY = Number.isFinite(minY) ? minY : 0

  group.traverse((child: any) => {
    if (child.isMesh && child.geometry?.attributes?.position) {
      const currentTotalVerts = localPositions.length / 3
      if (currentTotalVerts >= MAX_RENDER_VERTICES) return

      const posAttr = child.geometry.attributes.position
      const idxAttr = child.geometry.index
      const rawCount = posAttr.count || 0
      if (rawCount < 3) return

      const remainingVerts = Math.max(3, MAX_RENDER_VERTICES - currentTotalVerts)
      const stride = Math.max(1, Math.ceil(rawCount / remainingVerts))
      const baseVertexOffset = localPositions.length / 3
      const addedCount = Math.ceil(rawCount / stride)

      for (let i = 0; i < rawCount; i += stride) {
        const vx = Number(posAttr.getX(i))
        const vy = Number(posAttr.getY(i)) - baseY
        const vz = Number(posAttr.getZ(i))
        if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) {
          localPositions.push(0, 0, 0)
        } else {
          localPositions.push(vx, -vz, vy)
        }
      }

      if (idxAttr && idxAttr.count >= 3) {
        for (let i = 0; i + 2 < idxAttr.count; i += 3) {
          const i0 = Math.floor(Number(idxAttr.getX(i)) / stride)
          const i1 = Math.floor(Number(idxAttr.getX(i + 1)) / stride)
          const i2 = Math.floor(Number(idxAttr.getX(i + 2)) / stride)
          if (i0 < addedCount && i1 < addedCount && i2 < addedCount && i0 !== i1 && i1 !== i2 && i0 !== i2) {
            indices.push(baseVertexOffset + i0, baseVertexOffset + i1, baseVertexOffset + i2)
          }
        }
      } else {
        for (let i = 0; i + 2 < addedCount; i += 3) {
          indices.push(baseVertexOffset + i, baseVertexOffset + i + 1, baseVertexOffset + i + 2)
        }
      }
    }
  })

  return { vertexCount, localPositions, indices, colorHex }
}

async function addElevationGeoTiff(viewer: Viewer, file: File, onStatus: Props['onStatus']) {
  const tiff = await fromArrayBuffer(await file.arrayBuffer())
  const image = await tiff.getImage()
  const width = image.getWidth()
  const height = image.getHeight()
  const bounds = image.getBoundingBox()
  const keys = image.getGeoKeys() || {}
  const epsg = keys.ProjectedCSTypeGeoKey || keys.GeographicTypeGeoKey
  const [west, south] = projectToLonLat(bounds[0], bounds[1], epsg)
  const [east, north] = projectToLonLat(bounds[2], bounds[3], epsg)
  if (
    ![west, south, east, north].every(Number.isFinite) ||
    Math.abs(west) > 180 ||
    Math.abs(east) > 180 ||
    Math.abs(south) > 90 ||
    Math.abs(north) > 90
  ) {
    throw new Error('GeoTIFF CRS tidak dikenali. Versi ini memerlukan koordinat EPSG:4326, EPSG:3857 atau UTM EPSG:326xx/327xx.')
  }
  const raster = (await image.readRasters({ interleave: true })) as unknown as ArrayLike<number>
  const sampleCount = Math.min(width, height, 180)
  const stepX = Math.max(1, Math.floor(width / sampleCount))
  const stepY = Math.max(1, Math.floor(height / sampleCount))
  const cols = Math.ceil(width / stepX)
  const rows = Math.ceil(height / stepY)
  const positions: number[] = []
  const indices: number[] = []
  const noData = image.getGDALNoData()
  let min = Infinity
  let max = -Infinity

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const srcX = Math.min(width - 1, col * stepX)
      const srcY = Math.min(height - 1, row * stepY)
      const value = Number(raster[srcY * width + srcX])
      const valid = Number.isFinite(value) && (noData === null || value !== noData)
      if (valid) {
        min = Math.min(min, value)
        max = Math.max(max, value)
      }
      const lon = west + ((east - west) * srcX) / Math.max(1, width - 1)
      const lat = north - ((north - south) * srcY) / Math.max(1, height - 1)
      positions.push(lon, lat, valid ? value : 0)
    }
  }

  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const a = row * cols + col
      const b = a + 1
      const c = a + cols
      const d = c + 1
      indices.push(a, c, b, b, c, d)
    }
  }

  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    throw new Error('Raster tiada nilai elevasi yang sah.')
  }

  const positionArray: number[] = []
  for (let i = 0; i < positions.length; i += 3) {
    const cart = Cartesian3.fromDegrees(positions[i], positions[i + 1], positions[i + 2])
    positionArray.push(cart.x, cart.y, cart.z)
  }

  const geometryAttributes = new GeometryAttributes()
  geometryAttributes.position = new GeometryAttribute({
    componentDatatype: ComponentDatatype.DOUBLE,
    componentsPerAttribute: 3,
    values: new Float64Array(positionArray)
  })

  const geometry = new Geometry({
    attributes: geometryAttributes,
    indices: new Uint32Array(indices),
    primitiveType: PrimitiveType.TRIANGLES,
    boundingSphere: BoundingSphere.fromVertices(positionArray)
  })

  const primitive = new Primitive({
    geometryInstances: new GeometryInstance({
      geometry,
      attributes: {
        color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#38bdf8').withAlpha(0.88))
      }
    }),
    appearance: new PerInstanceColorAppearance({ flat: true, translucent: true }),
    asynchronous: true
  })

  viewer.scene.primitives.add(primitive)
  viewer.camera.flyTo({
    destination: Rectangle.fromDegrees(west, south, east, north),
    duration: 1.2
  })
  onStatus(
    `DTM Elevation loaded · ${width.toLocaleString()} × ${height.toLocaleString()} · ${min.toFixed(2)}–${max.toFixed(2)} m`
  )
}

async function addOrthomosaic(
  viewer: Viewer,
  file: File,
  onStatus: Props['onStatus'],
  onAddOrthoOverlay?: (overlay: OrthoOverlay) => void
) {
  const tiff = await fromArrayBuffer(await file.arrayBuffer())
  const image = await tiff.getImage()
  const width = image.getWidth()
  const height = image.getHeight()
  const bounds = image.getBoundingBox()
  const keys = image.getGeoKeys() || {}
  const epsg = keys.ProjectedCSTypeGeoKey || keys.GeographicTypeGeoKey
  const [west, south] = projectToLonLat(bounds[0], bounds[1], epsg)
  const [east, north] = projectToLonLat(bounds[2], bounds[3], epsg)
  if (
    ![west, south, east, north].every(Number.isFinite) ||
    Math.abs(west) > 180 ||
    Math.abs(east) > 180 ||
    Math.abs(south) > 90 ||
    Math.abs(north) > 90
  ) {
    throw new Error('GeoTIFF CRS tidak dikenali. Versi ini memerlukan koordinat EPSG:4326, EPSG:3857 atau UTM EPSG:326xx/327xx.')
  }
  const raster = (await image.readRasters({ interleave: true })) as unknown as ArrayLike<number>
  const samples = image.getSamplesPerPixel()
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 2048 / Math.max(width, height))
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas tidak dapat diwujudkan untuk orthomosaic.')
  const output = context.createImageData(canvas.width, canvas.height)
  let maxValue = 255
  if (samples > 0 && Number(raster[0]) > 255) {
    maxValue = 65535
  }
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale))
      const sy = Math.min(height - 1, Math.floor(y / scale))
      const src = (sy * width + sx) * samples
      const dst = (y * canvas.width + x) * 4
      const normalize = (v: number) => Math.max(0, Math.min(255, Math.round((v / maxValue) * 255)))
      output.data[dst] = normalize(Number(raster[src] ?? 0))
      output.data[dst + 1] = normalize(Number(raster[src + Math.min(1, samples - 1)] ?? raster[src] ?? 0))
      output.data[dst + 2] = normalize(Number(raster[src + Math.min(2, samples - 1)] ?? raster[src] ?? 0))
      output.data[dst + 3] = 255
    }
  }
  context.putImageData(output, 0, 0)
  const imageUrl = canvas.toDataURL('image/png')
  const provider = await SingleTileImageryProvider.fromUrl(imageUrl, {
    rectangle: Rectangle.fromDegrees(west, south, east, north)
  })
  viewer.imageryLayers.addImageryProvider(provider)
  if (onAddOrthoOverlay) {
    onAddOrthoOverlay({
      id: `ortho-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      imageUrl,
      west,
      south,
      east,
      north,
      visible: true
    })
  }
  viewer.camera.flyTo({ destination: Rectangle.fromDegrees(west, south, east, north), duration: 1.2 })
  onStatus(`Orthomosaic loaded · ${width.toLocaleString()} × ${height.toLocaleString()} px`)
}

export default function CesiumViewer({
  files,
  layers,
  models3D,
  selectedModelId,
  onSelectModel,
  onAdd3DModel,
  onUpdate3DModel,
  activeTool,
  scenePreset,
  basemapEnabled,
  basemapStyle,
  streetView,
  onUpdateStreetView,
  selectedFeature,
  onSelectFeature,
  onTransformFeature,
  onCreateFeatureAt,
  focusTarget,
  performanceMode = 'balanced',
  onAddOrthoOverlay,
  onStatus
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<Viewer | null>(null)
  const basemapLayerRef = useRef<ImageryLayer | null>(null)
  const [viewerInstance, setViewerInstance] = useState<Viewer | null>(null)
  const vectorDataSourceRef = useRef<CustomDataSource | null>(null)
  const modelDataSourceRef = useRef<CustomDataSource | null>(null)
  const streetMarkerDsRef = useRef<CustomDataSource | null>(null)
  const objPrimitivesRef = useRef<Map<string, Primitive>>(new Map())
  const textureHexMapRef = useRef<Map<string, string>>(new Map())
  const parsedObjCacheRef = useRef<
    Map<string, { vertexCount: number; localPositions: number[]; indices: number[]; colorHex: string }>
  >(new Map())
  const objectUrlsRef = useRef<string[]>([])
  const gizmoDraggingRef = useRef(false)

  const dragRef = useRef<{
    active: boolean
    lastX: number
    lastY: number
    targetType: 'feature' | 'model'
    layerId?: string
    featureIndex?: number
    modelId?: string
  } | null>(null)

  const activeToolRef = useRef(activeTool)
  const streetViewRef = useRef(streetView)
  const onSelectFeatureRef = useRef(onSelectFeature)
  const onSelectModelRef = useRef(onSelectModel)
  const onTransformFeatureRef = useRef(onTransformFeature)
  const onUpdate3DModelRef = useRef(onUpdate3DModel)
  const onCreateFeatureAtRef = useRef(onCreateFeatureAt)
  const onUpdateStreetViewRef = useRef(onUpdateStreetView)

  activeToolRef.current = activeTool
  streetViewRef.current = streetView
  onSelectFeatureRef.current = onSelectFeature
  onSelectModelRef.current = onSelectModel
  onTransformFeatureRef.current = onTransformFeature
  onUpdate3DModelRef.current = onUpdate3DModel
  onCreateFeatureAtRef.current = onCreateFeatureAt
  onUpdateStreetViewRef.current = onUpdateStreetView

  useEffect(() => {
    if (!hostRef.current) return
    const viewer = new Viewer(hostRef.current, {
      animation: false,
      timeline: false,
      geocoder: false,
      homeButton: true,
      sceneModePicker: true,
      navigationHelpButton: false,
      baseLayerPicker: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: true
    })

    // Remove default imagery layer and mount ArcGIS World Hillshade as default basemap
    viewer.imageryLayers.removeAll()
    const hillshadeLayer = viewer.imageryLayers.addImageryProvider(
      new UrlTemplateImageryProvider({
        url: ARCGIS_HILLSHADE_URL,
        credit: 'Esri World Hillshade',
        maximumLevel: 19
      })
    )
    basemapLayerRef.current = hillshadeLayer

    viewer.scene.globe.depthTestAgainstTerrain = false
    viewer.scene.globe.baseColor = Color.fromCssColorString('#1e293b')
    viewer.camera.setView({
      destination: Cartesian3.fromDegrees(101.505, 3.136, 2200),
      orientation: {
        heading: CesiumMath.toRadians(15),
        pitch: CesiumMath.toRadians(-38),
        roll: 0
      }
    })

    const vectorDs = new CustomDataSource('arcgis-pro-3d-vectors')
    const modelDs = new CustomDataSource('arcgis-pro-3d-models')
    const streetDs = new CustomDataSource('earth-pro-streetview-marker')
    viewer.dataSources.add(vectorDs)
    viewer.dataSources.add(modelDs)
    viewer.dataSources.add(streetDs)
    vectorDataSourceRef.current = vectorDs
    modelDataSourceRef.current = modelDs
    streetMarkerDsRef.current = streetDs

    const canvas = viewer.scene.canvas

    const pickLonLatAtScreen = (x: number, y: number): { lon: number; lat: number } | null => {
      const ray = viewer.camera.getPickRay({ x, y } as any)
      if (!ray) return null
      const hit = viewer.scene.globe.pick(ray, viewer.scene)
      if (!hit) return null
      const carto = viewer.scene.globe.ellipsoid.cartesianToCartographic(hit)
      if (!carto) return null
      return {
        lon: Number(CesiumMath.toDegrees(carto.longitude).toFixed(6)),
        lat: Number(CesiumMath.toDegrees(carto.latitude).toFixed(6))
      }
    }

    const handleMouseDown = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      const picked = viewer.scene.pick({ x, y } as any)

      if (picked?.id?._gizmoMeta) return

      // When Street View is active and Shift+Click is used, drop Street View camera at clicked ground location
      if (streetViewRef.current.enabled && e.shiftKey) {
        const hit = pickLonLatAtScreen(x, y)
        if (hit) {
          onUpdateStreetViewRef.current({ lon: hit.lon, lat: hit.lat })
        }
        return
      }

      const tool = activeToolRef.current

      if (tool === 'create-point' || tool === 'create-line' || tool === 'create-polygon') {
        const hitPt = pickLonLatAtScreen(x, y)
        if (hitPt) {
          onCreateFeatureAtRef.current(hitPt.lon, hitPt.lat, e.detail >= 2)
        }
        return
      }

      const featMeta = picked?.id?._gisMeta
      const modelMeta = picked?.id?._modelMeta || picked?.primitive?._modelMeta

      if (modelMeta && typeof modelMeta.modelId === 'string') {
        onSelectModelRef.current(modelMeta.modelId)
        onSelectFeatureRef.current(null)
        if (tool === 'move' || tool === 'scale' || tool === 'rotate' || tool === 'extrude') {
          dragRef.current = {
            active: true,
            lastX: x,
            lastY: y,
            targetType: 'model',
            modelId: modelMeta.modelId
          }
          viewer.scene.screenSpaceCameraController.enableRotate = false
          viewer.scene.screenSpaceCameraController.enableTranslate = false
        }
        return
      }

      if (featMeta && typeof featMeta.layerId === 'string' && typeof featMeta.featureIndex === 'number') {
        onSelectFeatureRef.current({ layerId: featMeta.layerId, featureIndex: featMeta.featureIndex })
        onSelectModelRef.current(null)
        if (tool === 'move' || tool === 'extrude' || tool === 'scale' || tool === 'rotate') {
          dragRef.current = {
            active: true,
            lastX: x,
            lastY: y,
            targetType: 'feature',
            layerId: featMeta.layerId,
            featureIndex: featMeta.featureIndex
          }
          viewer.scene.screenSpaceCameraController.enableRotate = false
          viewer.scene.screenSpaceCameraController.enableTranslate = false
        }
      } else if (tool === 'select') {
        onSelectFeatureRef.current(null)
        onSelectModelRef.current(null)
      }
    }

    const handleMouseMove = (e: MouseEvent) => {
      if (gizmoDraggingRef.current) return
      const drag = dragRef.current
      if (!drag || !drag.active) return
      const rect = canvas.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      const dx = x - drag.lastX
      const dy = y - drag.lastY
      drag.lastX = x
      drag.lastY = y
      const tool = activeToolRef.current

      if (drag.targetType === 'feature' && drag.layerId !== undefined && drag.featureIndex !== undefined) {
        if (tool === 'move') {
          onTransformFeatureRef.current(drag.layerId, drag.featureIndex, {
            dLon: dx * 0.000025,
            dLat: -dy * 0.000025
          })
        } else if (tool === 'extrude') {
          onTransformFeatureRef.current(drag.layerId, drag.featureIndex, {
            dExtrude: -dy * 1.4
          })
        } else if (tool === 'scale') {
          onTransformFeatureRef.current(drag.layerId, drag.featureIndex, {
            dScale: (dx - dy) * 0.004
          })
        } else if (tool === 'rotate') {
          onTransformFeatureRef.current(drag.layerId, drag.featureIndex, {
            dRotate: dx * 0.85
          })
        }
      } else if (drag.targetType === 'model' && drag.modelId) {
        const camH = Math.max(25, viewer.camera.positionCartographic?.height || 500)
        const mPerPx = Math.max(0.15, camH * 0.0022)
        if (tool === 'move') {
          const curM = models3D.find(item => item.id === drag.modelId)
          const latR = curM?.lat ?? 3.138
          const dLonM = (dx * mPerPx) / (111320 * Math.max(0.2, Math.cos(CesiumMath.toRadians(latR))))
          const dLatM = (-dy * mPerPx) / 111320
          onUpdate3DModelRef.current(drag.modelId, {
            lon: Number(((curM?.lon ?? 101.505) + dLonM).toFixed(7)),
            lat: Number(((curM?.lat ?? 3.138) + dLatM).toFixed(7))
          })
        } else if (tool === 'extrude') {
          onUpdate3DModelRef.current(drag.modelId, { height: -dy * Math.max(0.5, mPerPx * 0.45) })
        } else if (tool === 'scale') {
          onUpdate3DModelRef.current(drag.modelId, { scale: (dx - dy) * 0.006 })
        } else if (tool === 'rotate') {
          onUpdate3DModelRef.current(drag.modelId, { headingDeg: dx * 0.9 })
        }
      }
    }

    const handleMouseUp = () => {
      if (dragRef.current?.active) {
        dragRef.current = null
        viewer.scene.screenSpaceCameraController.enableRotate = true
        viewer.scene.screenSpaceCameraController.enableTranslate = true
      }
    }

    canvas.addEventListener('mousedown', handleMouseDown)
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)

    viewerRef.current = viewer
    setViewerInstance(viewer)
    onStatus('3D Scene ready · ArcGIS World Hillshade & Street View 3D enabled')

    return () => {
      canvas.removeEventListener('mousedown', handleMouseDown)
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
      objPrimitivesRef.current.forEach((p) => {
        if (!viewer.isDestroyed()) viewer.scene.primitives.remove(p)
      })
      objPrimitivesRef.current.clear()
      viewer.destroy()
      viewerRef.current = null
      setViewerInstance(null)
      objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
      objectUrlsRef.current = []
    }
  }, [onStatus])

  // Switch basemap style (World Hillshade / World Imagery) & toggle On/Off cleanly
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || viewer.isDestroyed()) return

    if (basemapLayerRef.current) {
      viewer.imageryLayers.remove(basemapLayerRef.current, true)
      basemapLayerRef.current = null
    }

    if (!basemapEnabled) {
      onStatus('Basemap OFF · Vector 3D, OBJ & DTM layers only')
      return
    }

    const url = basemapStyle === 'world-imagery' ? ARCGIS_IMAGERY_URL : ARCGIS_HILLSHADE_URL
    const credit = basemapStyle === 'world-imagery' ? 'Esri World Imagery' : 'Esri World Hillshade'
    const layer = viewer.imageryLayers.addImageryProvider(
      new UrlTemplateImageryProvider({
        url,
        credit,
        maximumLevel: 19
      }),
      0
    )
    basemapLayerRef.current = layer
    onStatus(`Basemap ON · ${credit}`)
  }, [basemapEnabled, basemapStyle, onStatus])

  // Apply Earth Pro-style 3D Street View camera position & orientation
  useEffect(() => {
    const viewer = viewerRef.current
    const streetDs = streetMarkerDsRef.current
    if (!viewer || viewer.isDestroyed() || !streetDs) return

    streetDs.entities.removeAll()

    if (!streetView.enabled) return

    const pos = Cartesian3.fromDegrees(streetView.lon, streetView.lat, streetView.altitudeM)
    viewer.camera.setView({
      destination: pos,
      orientation: {
        heading: CesiumMath.toRadians(streetView.headingDeg),
        pitch: CesiumMath.toRadians(streetView.pitchDeg),
        roll: 0
      }
    })

    streetDs.entities.add({
      name: 'Street View Ground Anchor',
      position: Cartesian3.fromDegrees(streetView.lon, streetView.lat, 2),
      point: {
        pixelSize: 12,
        color: Color.fromCssColorString('#f97316'),
        outlineColor: Color.WHITE,
        outlineWidth: 2
      }
    })
  }, [streetView])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || !focusTarget) return
    viewer.camera.flyTo({
      destination: Cartesian3.fromDegrees(focusTarget.lon, focusTarget.lat, focusTarget.alt ?? 900),
      duration: 1.0
    })
  }, [focusTarget])

  // Apply 3D performance tuning so heavy 3D layers run smoother
  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || viewer.isDestroyed()) return
    if (performanceMode === 'performance') {
      viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, 0.75)
      viewer.scene.fog.enabled = false
      if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = false
    } else {
      viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, 1.0)
      viewer.scene.fog.enabled = true
      if (viewer.scene.skyAtmosphere) viewer.scene.skyAtmosphere.show = true
    }
  }, [performanceMode])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    viewer.scene.verticalExaggeration = scenePreset === 'terrain-dtm' ? 1.75 : 1.0
  }, [scenePreset])

  useEffect(() => {
    const ds = vectorDataSourceRef.current
    if (!ds) return
    ds.entities.removeAll()

    layers.forEach((layer) => {
      if (!layer.visible) return
      const alpha = Math.max(0.12, Math.min(1, layer.opacity ?? 0.75))
      const baseColor = Color.fromCssColorString(layer.color || '#2587c8').withAlpha(alpha)
      const outlineColor = Color.fromCssColorString(layer.color || '#2587c8').withAlpha(0.98)
      const defaultExtrude = layer.extrusionHeight ?? 30
      const elevOffset = layer.elevationOffset ?? 0

      layer.data.features.forEach((feature, fIdx) => {
        const geom = feature.geometry
        if (!geom) return
        const isSelected =
          selectedFeature?.layerId === layer.id && selectedFeature?.featureIndex === fIdx
        const props = feature.properties || {}
        const rawHeight =
          typeof props.height_m === 'number'
            ? props.height_m
            : typeof props.extrude === 'number'
              ? props.extrude
              : defaultExtrude
        const effectiveExtrude = Math.max(1, rawHeight)

        if (geom.type === 'Polygon') {
          const ring = (geom.coordinates?.[0] || []) as [number, number][]
          if (ring.length >= 3) {
            const positions = ring.map(([lon, lat]) => Cartesian3.fromDegrees(lon, lat, elevOffset))
            const ent = ds.entities.add({
              name: String(props.site || props.name || `${layer.name} #${fIdx + 1}`),
              polygon: {
                hierarchy: new PolygonHierarchy(positions),
                material: isSelected
                  ? Color.fromCssColorString('#f59e0b').withAlpha(0.88)
                  : baseColor,
                extrudedHeight: elevOffset + effectiveExtrude,
                height: elevOffset,
                outline: true,
                outlineColor: isSelected ? Color.WHITE : outlineColor
              }
            })
            ;(ent as any)._gisMeta = { layerId: layer.id, featureIndex: fIdx }
          }
        } else if (geom.type === 'LineString') {
          const coords = (geom.coordinates || []) as [number, number][]
          if (coords.length >= 2) {
            const positions = coords.map(([lon, lat]) =>
              Cartesian3.fromDegrees(lon, lat, elevOffset + Math.max(10, effectiveExtrude * 0.45))
            )
            const ent = ds.entities.add({
              name: String(props.site || props.name || `Line #${fIdx + 1}`),
              polyline: {
                positions,
                width: isSelected ? 5 : 3.5,
                material: isSelected ? Color.fromCssColorString('#f59e0b') : outlineColor
              }
            })
            ;(ent as any)._gisMeta = { layerId: layer.id, featureIndex: fIdx }
          }
        } else if (geom.type === 'Point') {
          const [lon, lat] = (geom.coordinates || [101.505, 3.14]) as [number, number]
          const ent = ds.entities.add({
            name: String(props.site || props.name || `Point #${fIdx + 1}`),
            position: Cartesian3.fromDegrees(lon, lat, elevOffset + 14),
            point: {
              pixelSize: isSelected ? 16 : 12,
              color: isSelected ? Color.fromCssColorString('#f59e0b') : outlineColor,
              outlineColor: Color.WHITE,
              outlineWidth: 2,
              heightReference: HeightReference.NONE
            }
          })
          ;(ent as any)._gisMeta = { layerId: layer.id, featureIndex: fIdx }
        }
      })
    })
  }, [layers, selectedFeature])

  useEffect(() => {
    const viewer = viewerRef.current
    const ds = modelDataSourceRef.current
    if (!viewer || !ds) return

    objPrimitivesRef.current.forEach((prim) => {
      if (!viewer.isDestroyed()) viewer.scene.primitives.remove(prim)
    })
    objPrimitivesRef.current.clear()
    ds.entities.removeAll()

    models3D.forEach((m) => {
      if (!m.visible) return
      const originCart = Cartesian3.fromDegrees(m.lon, m.lat, m.height)
      const enuMatrix = Transforms.eastNorthUpToFixedFrame(originCart)
      const hpr = new HeadingPitchRoll(
        CesiumMath.toRadians(m.headingDeg),
        CesiumMath.toRadians(m.pitchDeg),
        CesiumMath.toRadians(m.rollDeg)
      )
      const rotQuat = Quaternion.fromHeadingPitchRoll(hpr)
      const scaleVec = new Cartesian3(m.scale, m.scale, m.scale)
      const localTransform = Matrix4.fromTranslationQuaternionRotationScale(
        Cartesian3.ZERO,
        rotQuat,
        scaleVec
      )
      const modelMatrix = Matrix4.multiply(enuMatrix, localTransform, new Matrix4())

      if (m.format === 'OBJ' && m.objText) {
        try {
          const cacheKey = `${m.id}:${m.objText.length}:${m.mtlText?.length ?? 0}`
          let parsed = parsedObjCacheRef.current.get(cacheKey)
          if (!parsed) {
            parsed = parseObjStatsAndPositions(m.objText, m.mtlText)
            parsedObjCacheRef.current.set(cacheKey, parsed)
          }
          if (parsed.localPositions.length >= 9 && parsed.indices.length >= 3) {
            const isSel = selectedModelId === m.id
            const objAttrs = new GeometryAttributes()
            objAttrs.position = new GeometryAttribute({
              componentDatatype: ComponentDatatype.DOUBLE,
              componentsPerAttribute: 3,
              values: new Float64Array(parsed.localPositions)
            })
            const geom = new Geometry({
              attributes: objAttrs,
              indices: new Uint32Array(parsed.indices),
              primitiveType: PrimitiveType.TRIANGLES,
              boundingSphere: BoundingSphere.fromVertices(parsed.localPositions)
            })

            const prim = new Primitive({
              geometryInstances: new GeometryInstance({
                geometry: geom,
                modelMatrix,
                attributes: {
                  color: ColorGeometryInstanceAttribute.fromColor(
                    Color.fromCssColorString(isSel ? '#f59e0b' : parsed.colorHex).withAlpha(0.9)
                  )
                }
              }),
              appearance: new PerInstanceColorAppearance({ flat: true, translucent: true }),
              asynchronous: true
            })
            ;(prim as any)._modelMeta = { modelId: m.id }
            viewer.scene.primitives.add(prim)
            objPrimitivesRef.current.set(m.id, prim)
          }
        } catch {
          // Fallback to anchor marker if OBJ mesh exceeds WebGL buffer limits
        }
      }

      if (performanceMode !== 'performance') {
        const anchorEnt = ds.entities.add({
          name: m.name,
          position: originCart,
          point: {
            pixelSize: selectedModelId === m.id ? 14 : 10,
            color: selectedModelId === m.id ? Color.fromCssColorString('#f59e0b') : Color.fromCssColorString('#38bdf8'),
            outlineColor: Color.WHITE,
            outlineWidth: 2
          }
        })
        ;(anchorEnt as any)._modelMeta = { modelId: m.id }
      }
    })
  }, [models3D, selectedModelId, performanceMode])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || files.length === 0) return

    let cancelled = false

    const run = async () => {
      try {
        const objFiles = files.filter((item) => item.name.toLowerCase().endsWith('.obj'))
        const mtlFiles = files.filter((item) => item.name.toLowerCase().endsWith('.mtl'))
        const otherFiles = files.filter(
          (item) =>
            !item.name.toLowerCase().endsWith('.obj') && !item.name.toLowerCase().endsWith('.mtl')
        )

        if (objFiles.length > 0) {
          const imgFiles = files.filter((item) => {
            const n = item.name.toLowerCase()
            return (
              /\.(png|jpg|jpeg|webp)$/i.test(n) ||
              (!n.endsWith('.obj') &&
                !n.endsWith('.mtl') &&
                !n.endsWith('.tif') &&
                !n.endsWith('.tiff') &&
                !n.endsWith('.json') &&
                item.type.startsWith('image/')) ||
              (!n.includes('.') && n.length > 0)
            )
          })
          let totalVertices = 0
          let lastId: string | null = null
          let firstLon = 101.505
          let firstLat = 3.138

          for (let i = 0; i < objFiles.length; i++) {
            if (cancelled) return
            const objFile = objFiles[i]
            const baseStem = objFile.name.replace(/\.obj$/i, '').toLowerCase()
            const matchedMtl =
              mtlFiles.find((m) => m.name.replace(/\.mtl$/i, '').toLowerCase() === baseStem) ||
              (objFiles.length === 1 ? mtlFiles[0] : undefined)

            onStatus(`Loading OBJ (${i + 1}/${objFiles.length}): ${objFile.name}…`)
            const objText = await objFile.text()
            const mtlText = matchedMtl ? await matchedMtl.text() : undefined
            let texHex: string | undefined
            if (mtlText && imgFiles.length > 0) {
              const mapMatch = mtlText.match(/map_Kd\s+(.+)/i)
              const refTexName = mapMatch ? mapMatch[1].trim().split(/[/\\]/).pop()?.toLowerCase() : undefined
              const matchedImg =
                (refTexName ? imgFiles.find((im) => im.name.toLowerCase() === refTexName) : undefined) ||
                imgFiles[i % imgFiles.length]
              if (matchedImg) {
                texHex = (await sampleTextureAverageColorHex(matchedImg)) || undefined
              }
            }
            const stats = parseObjStatsAndPositions(objText, mtlText, texHex)
            if (cancelled) return

            const cols = Math.max(1, Math.ceil(Math.sqrt(objFiles.length)))
            const row = Math.floor(i / cols)
            const col = i % cols
            const lon = Number((101.505 + col * 0.0012).toFixed(6))
            const lat = Number((3.138 - row * 0.0012).toFixed(6))
            if (i === 0) {
              firstLon = lon
              firstLat = lat
            }

            const id = `obj-native-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`
            onAdd3DModel({
              id,
              name: objFile.name,
              sourceName: objFile.name,
              format: 'OBJ',
              objText,
              mtlText,
              lon,
              lat,
              height: 0,
              scale: 1,
              headingDeg: 0,
              pitchDeg: 0,
              rollDeg: 0,
              visible: true,
              vertexCount: stats.vertexCount
            })
            totalVertices += stats.vertexCount
            lastId = id
            await new Promise(resolve => setTimeout(resolve, 25))
          }

          if (lastId && !cancelled) {
            onSelectModel(lastId)
            const viewAlt = objFiles.length > 1 ? Math.min(3500, 550 + objFiles.length * 140) : 450
            viewer.camera.flyTo({
              destination: Cartesian3.fromDegrees(firstLon, firstLat, viewAlt),
              duration: 1.0
            })
            const hasMapKd = models3D.some((x) => x.mtlText && /map_Kd/i.test(x.mtlText))
            onStatus(
              `Loaded ${objFiles.length} OBJ (${totalVertices.toLocaleString()} vtx)${
                hasMapKd && imgFiles.length === 0
                  ? ' · DJI Terra OBJ guna tekstur imej luar (.jpg/.png) & .mtl; pilih sekali imej tekstur jika mahu warna foto'
                  : ''
              }`
            )
          }
          return
        }

        const file = otherFiles[0]
        if (!file) return

        onStatus(`Loading ${file.name}…`)
        const name = file.name.toLowerCase()

        if (name.endsWith('.tif') || name.endsWith('.tiff')) {
          const tiff = await fromArrayBuffer(await file.arrayBuffer())
          const image = await tiff.getImage()
          const samples = image.getSamplesPerPixel()
          if (cancelled) return
          if (samples >= 3) await addOrthomosaic(viewer, file, onStatus, onAddOrthoOverlay)
          else await addElevationGeoTiff(viewer, file, onStatus)
        } else if (name.endsWith('.json') && file.size < 5_000_000) {
          const text = await file.text()
          const parsed = JSON.parse(text)
          if (parsed.asset && parsed.root) {
            throw new Error(
              '3D Tileset JSON perlu dihoskan bersama folder assets dan dimuatkan melalui URL.'
            )
          }
          throw new Error('Gunakan format .obj (native) atau .tif/.tiff untuk 3D.')
        } else {
          throw new Error(
            'Format 3D belum disokong. Gunakan .obj (format OBJ dikekalkan) atau .tif/.tiff.'
          )
        }
      } catch (error) {
        if (!cancelled) {
          onStatus(error instanceof Error ? error.message : 'Failed to load 3D asset.')
        }
      }
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [files, onAdd3DModel, onSelectModel, onStatus])

  return (
    <div ref={hostRef} className="h-full w-full">
      <Gizmo3D
        viewer={viewerInstance}
        layers={layers}
        models3D={models3D}
        selectedFeature={selectedFeature}
        selectedModelId={selectedModelId}
        activeTool={activeTool}
        onTransformFeature={onTransformFeature}
        onUpdate3DModel={onUpdate3DModel}
        onDragStateChange={dragging => {
          gizmoDraggingRef.current = dragging
        }}
        onStatus={onStatus}
      />
    </div>
  )
}
