import type { FeatureCollection } from 'geojson'
import shp from 'shpjs'
import { parseSlpkBuffer, type ParsedSlpkResult } from './slpkParser'
import { kertauPinangToLonLat } from './kertauPinangGrid'

type JsonFeature = {
  type: 'Feature'
  properties: Record<string, unknown>
  geometry: any
}

export type WorkerRequest =
  | {
      id: string
      type: 'parse-file'
      fileName: string
      buffer: ArrayBuffer
    }
  | {
      id: string
      type: 'transform-feature'
      geometry: any
      dLon: number
      dLat: number
      scaleFactor: number
      rotDeg: number
    }
  | {
      id: string
      type: 'export-geojson'
      name: string
      data: FeatureCollection
      pretty?: boolean
    }

export type WorkerResponse =
  | {
      id: string
      ok: true
      type: 'parse-file'
      collections: Array<{ name: string; data: FeatureCollection; sourceFormat: string }>
      slpk?: ParsedSlpkResult
    }
  | {
      id: string
      ok: true
      type: 'transform-feature'
      geometry: any
    }
  | {
      id: string
      ok: true
      type: 'export-geojson'
      fileName: string
      jsonText: string
    }
  | {
      id: string
      ok: false
      error: string
    }

function toWgs84(x: number, y: number, wkid?: number): [number, number] {
  if (wkid === 3857 || wkid === 102100 || wkid === 102113) {
    const longitude = (x / 20037508.34) * 180
    const latitude = ((Math.atan(Math.exp((y / 20037508.34) * Math.PI)) * 360) / Math.PI) - 90
    return [longitude, latitude]
  }
  if (wkid === 4395) {
    return kertauPinangToLonLat(x, y)
  }
  return [x, y]
}

function arcGisGeometryToGeoJson(geometry: any, wkid?: number): any {
  if (!geometry || typeof geometry !== 'object') return null
  if (typeof geometry.x === 'number' && typeof geometry.y === 'number') {
    return { type: 'Point', coordinates: toWgs84(geometry.x, geometry.y, wkid) }
  }
  if (Array.isArray(geometry.points)) {
    return { type: 'MultiPoint', coordinates: geometry.points.map((p: number[]) => toWgs84(p[0], p[1], wkid)) }
  }
  if (Array.isArray(geometry.paths)) {
    const paths = geometry.paths.map((path: number[][]) => path.map(p => toWgs84(p[0], p[1], wkid)))
    return paths.length === 1
      ? { type: 'LineString', coordinates: paths[0] }
      : { type: 'MultiLineString', coordinates: paths }
  }
  if (Array.isArray(geometry.rings)) {
    return {
      type: 'Polygon',
      coordinates: geometry.rings.map((ring: number[][]) => ring.map(p => toWgs84(p[0], p[1], wkid)))
    }
  }
  return null
}

function normalizeJsonToFeatureCollection(input: any): FeatureCollection {
  if (!input || typeof input !== 'object') {
    throw new Error('JSON mesti mengandungi objek spatial. Fail ini bukan GeoJSON atau ArcGIS FeatureSet.')
  }

  if (input.type === 'FeatureCollection' && Array.isArray(input.features)) {
    return input as FeatureCollection
  }

  if (input.type === 'Feature' && input.geometry) {
    return { type: 'FeatureCollection', features: [input] } as FeatureCollection
  }

  const geoJsonGeometryTypes = [
    'Point', 'MultiPoint', 'LineString', 'MultiLineString',
    'Polygon', 'MultiPolygon', 'GeometryCollection'
  ]
  if (geoJsonGeometryTypes.includes(input.type)) {
    return {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: input }]
    } as FeatureCollection
  }

  if (Array.isArray(input.features)) {
    const wkid = input.spatialReference?.latestWkid ?? input.spatialReference?.wkid
    const features: JsonFeature[] = input.features
      .map((item: any) => {
        if (item?.type === 'Feature') return item as JsonFeature
        const geometry = arcGisGeometryToGeoJson(item?.geometry, wkid)
        if (!geometry) return null
        return {
          type: 'Feature',
          properties:
            item.attributes && typeof item.attributes === 'object'
              ? item.attributes
              : item.properties || {},
          geometry
        }
      })
      .filter(Boolean) as JsonFeature[]

    if (features.length === 0) {
      throw new Error(
        'JSON mempunyai medan "features", tetapi tiada geometri yang boleh dipaparkan. Semak geometry, x/y, paths atau rings.'
      )
    }
    return { type: 'FeatureCollection', features } as FeatureCollection
  }

  if (Array.isArray(input)) {
    return normalizeJsonToFeatureCollection({ features: input })
  }

  for (const key of ['featureCollection', 'FeatureCollection', 'geojson', 'data']) {
    if (input[key] && typeof input[key] === 'object') {
      try {
        return normalizeJsonToFeatureCollection(input[key])
      } catch {
        /* try next wrapper */
      }
    }
  }

  throw new Error(
    'Format .json tidak dikenali. Sokongan: GeoJSON FeatureCollection/Feature/Geometry atau ArcGIS FeatureSet.'
  )
}

export function transformGeometrySync(
  geom: any,
  dLon: number,
  dLat: number,
  scaleFactor = 1,
  rotDeg = 0
): any {
  if (!geom || (dLon === 0 && dLat === 0 && scaleFactor === 1 && rotDeg === 0)) return geom
  const rad = (rotDeg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)

  const mapPt = (pt: number[], center?: [number, number]): number[] => {
    let x = pt[0]
    let y = pt[1]
    if (center && (scaleFactor !== 1 || rotDeg !== 0)) {
      const dx = (x - center[0]) * scaleFactor
      const dy = (y - center[1]) * scaleFactor
      x = center[0] + dx * cos - dy * sin
      y = center[1] + dx * sin + dy * cos
    }
    return [Number((x + dLon).toFixed(7)), Number((y + dLat).toFixed(7)), ...pt.slice(2)]
  }

  if (geom.type === 'Point') {
    return { ...geom, coordinates: mapPt(geom.coordinates) }
  }
  if (geom.type === 'LineString') {
    const coords = geom.coordinates || []
    const cx = coords.reduce((s: number, c: number[]) => s + c[0], 0) / Math.max(1, coords.length)
    const cy = coords.reduce((s: number, c: number[]) => s + c[1], 0) / Math.max(1, coords.length)
    return { ...geom, coordinates: coords.map((c: number[]) => mapPt(c, [cx, cy])) }
  }
  if (geom.type === 'Polygon') {
    const ring = (geom.coordinates?.[0] || []) as number[][]
    const cx = ring.reduce((s, c) => s + c[0], 0) / Math.max(1, ring.length)
    const cy = ring.reduce((s, c) => s + c[1], 0) / Math.max(1, ring.length)
    return {
      ...geom,
      coordinates: (geom.coordinates || []).map((r: number[][]) => r.map(c => mapPt(c, [cx, cy])))
    }
  }
  return geom
}

export async function parseSpatialBuffer(
  fileName: string,
  buffer: ArrayBuffer
): Promise<Array<{ name: string; data: FeatureCollection; sourceFormat: string }>> {
  const lowerName = fileName.toLowerCase()

  if (lowerName.endsWith('.zip')) {
    const parsed = await shp(buffer)
    const collections = Array.isArray(parsed) ? parsed : [parsed]
    const valid = collections
      .map((fc: any, i: number) => {
        if (fc?.type === 'FeatureCollection' && Array.isArray(fc.features)) {
          return {
            name: collections.length > 1 ? `${fileName} · ${i + 1}` : fileName,
            data: fc as FeatureCollection,
            sourceFormat: 'Shapefile ZIP'
          }
        }
        return null
      })
      .filter(Boolean) as Array<{ name: string; data: FeatureCollection; sourceFormat: string }>

    const loaded = valid.reduce((sum, item) => sum + item.data.features.length, 0)
    if (!loaded) {
      throw new Error(
        'Shapefile ZIP berjaya dibaca tetapi tiada feature ditemui. Pastikan ZIP mengandungi .shp, .shx dan .dbf.'
      )
    }
    return valid
  }

  if (lowerName.endsWith('.geojson') || lowerName.endsWith('.json')) {
    const decoder = new TextDecoder('utf-8')
    const text = decoder.decode(buffer).replace(/^\uFEFF/, '').trim()
    if (!text) throw new Error('Fail JSON kosong.')
    let parsed: any
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('JSON tidak sah. Semak sintaks fail atau eksport semula sebagai GeoJSON / Esri JSON.')
    }
    const collection = normalizeJsonToFeatureCollection(parsed)
    return [{ name: fileName, data: collection, sourceFormat: 'GeoJSON / JSON' }]
  }

  throw new Error('Format belum disokong. Gunakan Shapefile ZIP (.zip), GeoJSON (.geojson), JSON spatial (.json) atau I3S Scene Layer Package (.slpk).')
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data
  try {
    if (msg.type === 'parse-file') {
      if (msg.fileName.toLowerCase().endsWith('.slpk')) {
        const slpk = await parseSlpkBuffer(msg.fileName, msg.buffer)
        const collections =
          slpk.featureCollection.features.length > 0
            ? [{ name: `${msg.fileName} · Nodes`, data: slpk.featureCollection, sourceFormat: 'I3S SLPK' }]
            : []
        const res: WorkerResponse = { id: msg.id, ok: true, type: 'parse-file', collections, slpk }
        self.postMessage(res)
        return
      }
      const collections = await parseSpatialBuffer(msg.fileName, msg.buffer)
      const res: WorkerResponse = { id: msg.id, ok: true, type: 'parse-file', collections }
      self.postMessage(res)
      return
    }

    if (msg.type === 'transform-feature') {
      const geometry = transformGeometrySync(
        msg.geometry,
        msg.dLon,
        msg.dLat,
        msg.scaleFactor,
        msg.rotDeg
      )
      const res: WorkerResponse = { id: msg.id, ok: true, type: 'transform-feature', geometry }
      self.postMessage(res)
      return
    }

    if (msg.type === 'export-geojson') {
      const jsonText = JSON.stringify(msg.data, null, msg.pretty ? 2 : 0)
      const fileName = `${msg.name.replace(/\s+/g, '_')}.geojson`
      const res: WorkerResponse = { id: msg.id, ok: true, type: 'export-geojson', fileName, jsonText }
      self.postMessage(res)
    }
  } catch (err) {
    const res: WorkerResponse = {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Ralat pemprosesan data spatial.'
    }
    self.postMessage(res)
  }
}
