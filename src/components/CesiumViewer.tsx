import { useEffect, useRef } from 'react'
import {
  Viewer, UrlTemplateImageryProvider, Rectangle, Cartesian3, Color,
  Geometry, GeometryAttribute, GeometryAttributes, ComponentDatatype,
  Primitive, PerInstanceColorAppearance, BoundingSphere, GeometryInstance,
  ColorGeometryInstanceAttribute, PrimitiveType,
  SingleTileImageryProvider
} from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import { fromArrayBuffer } from 'geotiff'
import proj4 from 'proj4'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'

type Props = {
  files: File[]
  onStatus: (message: string) => void
}

function projectToLonLat(x: number, y: number, epsg?: number): [number, number] {
  if (epsg === 3857 || epsg === 102100 || epsg === 102113) {
    const lon = x / 20037508.34 * 180
    const lat = Math.atan(Math.exp(y / 20037508.34 * Math.PI)) * 360 / Math.PI - 90
    return [lon, lat]
  }
  if (typeof epsg === 'number' && ((epsg >= 32601 && epsg <= 32660) || (epsg >= 32701 && epsg <= 32760))) {
    const [lon, lat] = proj4(`EPSG:${epsg}`, 'EPSG:4326', [x, y])
    return [lon, lat]
  }
  return [x, y]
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
  if (![west, south, east, north].every(Number.isFinite) || Math.abs(west) > 180 || Math.abs(east) > 180 || Math.abs(south) > 90 || Math.abs(north) > 90) {
    throw new Error('GeoTIFF CRS tidak dikenali. Versi ini memerlukan koordinat EPSG:4326 atau EPSG:3857.')
  }
  const raster = await image.readRasters({ interleave: true }) as unknown as ArrayLike<number>
  const sampleCount = Math.min(width, height, 180)
  const stepX = Math.max(1, Math.floor(width / sampleCount))
  const stepY = Math.max(1, Math.floor(height / sampleCount))
  const cols = Math.ceil(width / stepX)
  const rows = Math.ceil(height / stepY)
  const positions: number[] = []
  const indices: number[] = []
  const values: number[] = []
  const noData = image.getGDALNoData()
  let min = Infinity, max = -Infinity
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const srcX = Math.min(width - 1, col * stepX)
      const srcY = Math.min(height - 1, row * stepY)
      const value = Number(raster[srcY * width + srcX])
      const valid = Number.isFinite(value) && (noData === null || value !== noData)
      values.push(valid ? value : 0)
      if (valid) { min = Math.min(min, value); max = Math.max(max, value) }
      const lon = west + (east - west) * srcX / Math.max(1, width - 1)
      const lat = north - (north - south) * srcY / Math.max(1, height - 1)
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
  if (!Number.isFinite(min) || !Number.isFinite(max)) throw new Error('Raster tiada nilai elevasi yang sah.')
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
        color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString('#4d91c6'))
      }
    }),
    appearance: new PerInstanceColorAppearance({ flat: true, translucent: false }),
    asynchronous: true
  })
  viewer.scene.primitives.add(primitive)
  viewer.camera.flyTo({
    destination: Rectangle.fromDegrees(west, south, east, north),
    duration: 1.5
  })
  onStatus(`3D elevation surface loaded · ${width.toLocaleString()} × ${height.toLocaleString()} · range ${min.toFixed(2)}–${max.toFixed(2)} m. Display is sampled for browser performance.`)
}

async function addOrthomosaic(viewer: Viewer, file: File, onStatus: Props['onStatus']) {
  const tiff = await fromArrayBuffer(await file.arrayBuffer())
  const image = await tiff.getImage()
  const width = image.getWidth()
  const height = image.getHeight()
  const bounds = image.getBoundingBox()
  const keys = image.getGeoKeys() || {}
  const epsg = keys.ProjectedCSTypeGeoKey || keys.GeographicTypeGeoKey
  const [west, south] = projectToLonLat(bounds[0], bounds[1], epsg)
  const [east, north] = projectToLonLat(bounds[2], bounds[3], epsg)
  if (![west, south, east, north].every(Number.isFinite) || Math.abs(west) > 180 || Math.abs(east) > 180 || Math.abs(south) > 90 || Math.abs(north) > 90) {
    throw new Error('GeoTIFF CRS tidak dikenali. Versi ini memerlukan koordinat EPSG:4326 atau EPSG:3857.')
  }
  const raster = await image.readRasters({ interleave: true }) as unknown as ArrayLike<number>
  const samples = image.getSamplesPerPixel()
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 2048 / Math.max(width, height))
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas tidak dapat diwujudkan untuk orthomosaic.')
  const output = context.createImageData(canvas.width, canvas.height)
  let maxValue = 255
  if (samples > 0) {
    const sample = Number(raster[0])
    if (sample > 255) maxValue = 65535
  }
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale))
      const sy = Math.min(height - 1, Math.floor(y / scale))
      const src = (sy * width + sx) * samples
      const dst = (y * canvas.width + x) * 4
      const normalize = (v: number) => Math.max(0, Math.min(255, Math.round(v / maxValue * 255)))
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
  viewer.camera.flyTo({ destination: Rectangle.fromDegrees(west, south, east, north), duration: 1.5 })
  onStatus(`Orthomosaic loaded · ${width.toLocaleString()} × ${height.toLocaleString()} pixels · preview resampled to ${canvas.width} × ${canvas.height}.`)
}

export default function CesiumViewer({ files, onStatus }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<Viewer | null>(null)
  const objectUrlsRef = useRef<string[]>([])

  useEffect(() => {
    if (!hostRef.current) return
    const viewer = new Viewer(hostRef.current, {
      animation: false,
      timeline: false,
      geocoder: false,
      homeButton: true,
      sceneModePicker: true,
      navigationHelpButton: true,
      baseLayerPicker: false,
      fullscreenButton: true,
      infoBox: true,
      selectionIndicator: true,
    })
    viewer.imageryLayers.addImageryProvider(new UrlTemplateImageryProvider({
      url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      subdomains: ['a', 'b', 'c'],
      credit: '© OpenStreetMap contributors',
      maximumLevel: 19
    }))
    viewer.scene.globe.depthTestAgainstTerrain = false
    viewer.camera.setView({
      destination: Cartesian3.fromDegrees(101.9758, 4.2105, 900000)
    })
    viewerRef.current = viewer
    onStatus('3D globe ready · OpenStreetMap imagery')
    return () => {
      viewer.destroy()
      viewerRef.current = null
      objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
      objectUrlsRef.current = []
    }
  }, [onStatus])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || files.length === 0) return
    const file = files.find((item) => item.name.toLowerCase().endsWith('.obj')) || files[0]
    let cancelled = false
    const run = async () => {
      try {
        onStatus(`Loading ${file.name}…`)
        const name = file.name.toLowerCase()
        if (name.endsWith('.tif') || name.endsWith('.tiff')) {
          // A multiband GeoTIFF is treated as an orthomosaic preview; single-band as elevation.
          const tiff = await fromArrayBuffer(await file.arrayBuffer())
          const image = await tiff.getImage()
          const samples = image.getSamplesPerPixel()
          if (cancelled) return
          if (samples >= 3) await addOrthomosaic(viewer, file, onStatus)
          else await addElevationGeoTiff(viewer, file, onStatus)
        } else if (name.endsWith('.glb') || name.endsWith('.gltf')) {
          const url = URL.createObjectURL(file)
          objectUrlsRef.current.push(url)
          if (cancelled) return
          viewer.entities.add({
            name: file.name,
            position: Cartesian3.fromDegrees(101.9758, 4.2105, 0),
            model: { uri: url, scale: 1 }
          })
          viewer.camera.flyTo({ destination: Cartesian3.fromDegrees(101.9758, 4.2105, 1500), duration: 1.5 })
          onStatus(`3D model loaded: ${file.name}. For GLTF with external texture files, upload as GLB instead.`)
        } else if (name.endsWith('.json') && file.size < 5_000_000) {
          const text = await file.text()
          const parsed = JSON.parse(text)
          if (parsed.asset && parsed.root) {
            throw new Error('3D Tileset JSON perlu dihoskan bersama folder assets dan dimuatkan melalui URL. Upload fail JSON sahaja tidak mencukupi.')
          }
          throw new Error('Untuk model 3D gunakan .glb atau .gltf. Untuk 3D Tiles, gunakan URL tileset yang dihoskan.')
        } else if (name.endsWith('.obj')) {
          onStatus(`Converting ${file.name} to GLB…`)
          const object = new OBJLoader().parse(await file.text())
          const exporter = new GLTFExporter()
          const glb = await exporter.parseAsync(object, { binary: true, onlyVisible: true }) as ArrayBuffer
          const convertedBlob = new Blob([glb], { type: 'model/gltf-binary' })
          const convertedUrl = URL.createObjectURL(convertedBlob)
          objectUrlsRef.current.push(convertedUrl)
          if (cancelled) return
          viewer.entities.add({
            name: `${file.name.replace(/\.obj$/i, '')} (converted GLB)`,
            position: Cartesian3.fromDegrees(101.9758, 4.2105, 0),
            model: { uri: convertedUrl, scale: 1 }
          })
          viewer.camera.flyTo({ destination: Cartesian3.fromDegrees(101.9758, 4.2105, 1500), duration: 1.5 })
          onStatus(`OBJ converted to GLB and loaded: ${file.name}. Geometry is converted in-browser; external MTL materials/textures are not currently applied.`)
        } else {
          throw new Error('Format 3D belum disokong. Gunakan .tif/.tiff atau .glb/.gltf. UTM EPSG:326xx/327xx, EPSG:3857 dan EPSG:4326 disokong untuk raster.')
        }
      } catch (error) {
        if (!cancelled) onStatus(error instanceof Error ? error.message : 'Failed to load 3D asset.')
      }
    }
    void run()
    return () => { cancelled = true }
  }, [files, onStatus])

  return <div ref={hostRef} className="h-full w-full" />
}
