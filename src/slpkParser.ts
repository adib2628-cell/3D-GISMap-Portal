import type { FeatureCollection } from 'geojson'

export type ParsedSlpkResult = {
  name: string
  layerType: string
  spatialReferenceWkid?: number
  nodeCount: number
  centerLon: number
  centerLat: number
  centerHeight: number
  radiusM: number
  entriesCount: number
  featureCollection: FeatureCollection
  meshPositions: number[]
  meshNormals: number[]
  meshColors: number[]
  meshIndices: number[]
}

type ZipEntry = {
  name: string
  compressionMethod: number
  compressedData: Uint8Array
}

function readZipEntries(buffer: ArrayBuffer): ZipEntry[] {
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const entries: ZipEntry[] = []

  let eocdOffset = -1
  const minScan = Math.max(0, bytes.length - 65557)
  for (let i = bytes.length - 22; i >= minScan; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Fail .slpk tidak sah atau bukan arkib ZIP/SLPK yang lengkap.')
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const centralDirOffset = view.getUint32(eocdOffset + 16, true)

  const decoder = new TextDecoder('utf-8')
  let ptr = centralDirOffset

  for (let idx = 0; idx < totalEntries; idx++) {
    if (ptr + 46 > bytes.length) break
    const sig = view.getUint32(ptr, true)
    if (sig !== 0x02014b50) break

    const compressionMethod = view.getUint16(ptr + 10, true)
    const compressedSize = view.getUint32(ptr + 20, true)
    const fileNameLen = view.getUint16(ptr + 28, true)
    const extraLen = view.getUint16(ptr + 30, true)
    const commentLen = view.getUint16(ptr + 32, true)
    const localHeaderOffset = view.getUint32(ptr + 42, true)

    const nameStart = ptr + 46
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + fileNameLen))

    if (localHeaderOffset + 30 <= bytes.length && view.getUint32(localHeaderOffset, true) === 0x04034b50) {
      const localNameLen = view.getUint16(localHeaderOffset + 26, true)
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true)
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
      const dataEnd = Math.min(bytes.length, dataStart + compressedSize)
      entries.push({
        name,
        compressionMethod,
        compressedData: bytes.subarray(dataStart, dataEnd)
      })
    }

    ptr += 46 + fileNameLen + extraLen + commentLen
  }

  return entries
}

async function decompressEntry(entry: ZipEntry): Promise<Uint8Array> {
  if (entry.compressionMethod === 0) {
    return entry.compressedData
  }
  if (entry.compressionMethod === 8 && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw')
    const writer = ds.writable.getWriter()
    await writer.write(entry.compressedData)
    await writer.close()
    const ab = await new Response(ds.readable).arrayBuffer()
    return new Uint8Array(ab)
  }
  throw new Error(`Kaedah pemampatan ZIP (${entry.compressionMethod}) pada .slpk tidak disokong oleh browser ini.`)
}

function ecefToLonLatHeight(x: number, y: number, z: number): { lon: number; lat: number; height: number } {
  const a = 6378137.0
  const f = 1 / 298.257223563
  const e2 = f * (2 - f)

  const lon = (Math.atan2(y, x) * 180) / Math.PI
  const p = Math.sqrt(x * x + y * y)
  let lat = Math.atan2(z, p * (1 - e2))
  for (let i = 0; i < 6; i++) {
    const sinLat = Math.sin(lat)
    const N = a / Math.sqrt(1 - e2 * sinLat * sinLat)
    lat = Math.atan2(z + e2 * N * sinLat, p)
  }
  const sinLat = Math.sin(lat)
  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat)
  const height = p / Math.cos(lat) - N

  return {
    lon: Number.isFinite(lon) ? lon : 100.329,
    lat: Number.isFinite(lat) ? (lat * 180) / Math.PI : 5.414,
    height: Number.isFinite(height) ? height : 15
  }
}

async function sampleTextureRgbFromBytes(
  rawBytes: Uint8Array,
  mimeType: string
): Promise<[number, number, number] | null> {
  if (typeof createImageBitmap === 'undefined' || typeof document === 'undefined') return null
  try {
    const blob = new Blob([rawBytes], { type: mimeType })
    const bitmap = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = 16
    canvas.height = 16
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      return null
    }
    ctx.drawImage(bitmap, 0, 0, 16, 16)
    const pixels = ctx.getImageData(0, 0, 16, 16).data
    bitmap.close()

    let r = 0, g = 0, b = 0, count = 0
    for (let i = 0; i < pixels.length; i += 4) {
      r += pixels[i] / 255
      g += pixels[i + 1] / 255
      b += pixels[i + 2] / 255
      count++
    }
    if (!count) return null
    return [r / count, g / count, b / count]
  } catch {
    return null
  }
}

function parseBinaryGeometryBuffer(
  binBytes: Uint8Array,
  baseColor: [number, number, number]
): {
  positions: number[]
  normals: number[]
  colors: number[]
  indices: number[]
} | null {
  if (binBytes.byteLength < 24) return null
  const view = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength)

  // I3S 1.x binary geometry header starts with uint32 vertexCount and uint32 featureCount
  const vertexCount = view.getUint32(0, true)
  if (vertexCount <= 0 || vertexCount > 250000) return null

  const posByteLen = vertexCount * 3 * 4
  const headerOffset = 8
  if (headerOffset + posByteLen > binBytes.byteLength) return null

  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  const rawPos: number[] = []

  for (let i = 0; i < vertexCount; i++) {
    const off = headerOffset + i * 12
    const x = view.getFloat32(off, true)
    const y = view.getFloat32(off + 4, true)
    const z = view.getFloat32(off + 8, true)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
    rawPos.push(x, y, z)
  }

  const cx = (minX + maxX) * 0.5
  const cy = (minY + maxY) * 0.5
  const cz = minZ

  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const indices: number[] = []

  let cursor = headerOffset + posByteLen
  let hasNormals = false
  const rawNorm: number[] = []
  if (cursor + vertexCount * 12 <= binBytes.byteLength) {
    for (let i = 0; i < vertexCount; i++) {
      const nx = view.getFloat32(cursor + i * 12, true)
      const ny = view.getFloat32(cursor + i * 12 + 4, true)
      const nz = view.getFloat32(cursor + i * 12 + 8, true)
      if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
        rawNorm.push(nx, ny, nz)
      } else {
        rawNorm.push(0, 0, 1)
      }
    }
    hasNormals = rawNorm.length === vertexCount * 3
    if (hasNormals) cursor += vertexCount * 12
  }

  // Skip uv0 (8 bytes/vertex) if remaining bytes align cleanly with RGBA (4 bytes/vertex)
  const rgbaByteLen = vertexCount * 4
  let hasRgba = false
  const rgbaOffset = cursor + vertexCount * 8 + rgbaByteLen <= binBytes.byteLength ? cursor + vertexCount * 8 : cursor
  if (rgbaOffset + rgbaByteLen <= binBytes.byteLength) {
    hasRgba = true
  }

  for (let i = 0; i < vertexCount; i++) {
    positions.push(rawPos[i * 3] - cx, rawPos[i * 3 + 1] - cy, rawPos[i * 3 + 2] - cz)
    if (hasNormals) {
      normals.push(rawNorm[i * 3], rawNorm[i * 3 + 1], rawNorm[i * 3 + 2])
    } else {
      normals.push(0, 0, 1)
    }
    if (hasRgba) {
      const pOff = rgbaOffset + i * 4
      const r = binBytes[pOff] / 255
      const g = binBytes[pOff + 1] / 255
      const b = binBytes[pOff + 2] / 255
      colors.push(r, g, b, 1.0)
    } else {
      colors.push(baseColor[0], baseColor[1], baseColor[2], 1.0)
    }
  }

  for (let i = 0; i + 2 < vertexCount; i += 3) {
    indices.push(i, i + 1, i + 2)
  }

  return { positions, normals, colors, indices }
}

export async function parseSlpkBuffer(fileName: string, buffer: ArrayBuffer): Promise<ParsedSlpkResult> {
  const entries = readZipEntries(buffer)
  if (entries.length === 0) {
    throw new Error('Fail .slpk kosong atau tidak mengandungi entri I3S.')
  }

  const decoder = new TextDecoder('utf-8')
  let layerType = '3DObject / IntegratedMesh'
  let spatialReferenceWkid: number | undefined
  let nodeCount = 0
  let centerLon = 100.329
  let centerLat = 5.414
  let centerHeight = 15
  let radiusM = 35
  let foundBounds = false

  const features: FeatureCollection['features'] = []
  const nodeCentersLocal: Array<{ x: number; y: number; z: number; r: number }> = []

  const jsonEntries = entries.filter(e => !e.name.endsWith('/') && e.name.toLowerCase().endsWith('.json'))
  const imageEntries = entries.filter(e => {
    const n = e.name.toLowerCase()
    return !e.name.endsWith('/') && (n.endsWith('.jpg') || n.endsWith('.jpeg') || n.endsWith('.png'))
  })
  const binEntries = entries.filter(e => {
    const n = e.name.toLowerCase()
    return !e.name.endsWith('/') && (n.endsWith('.bin') || n.endsWith('.bin.gz'))
  })

  let sampledTextureRgb: [number, number, number] | null = null
  if (imageEntries.length > 0) {
    const firstImg = imageEntries[0]
    const imgBytes = await decompressEntry(firstImg)
    const mime = firstImg.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
    sampledTextureRgb = await sampleTextureRgbFromBytes(imgBytes, mime)
  }

  for (const je of jsonEntries) {
    const lower = je.name.toLowerCase()
    if (
      lower.endsWith('3dnodeindexdocument.json') ||
      lower.endsWith('scene.json') ||
      lower.includes('nodepages/') ||
      lower.includes('nodes/')
    ) {
      try {
        const rawBytes = await decompressEntry(je)
        const text = decoder.decode(rawBytes).replace(/^\uFEFF/, '')
        const json = JSON.parse(text)

        if (!spatialReferenceWkid) {
          spatialReferenceWkid =
            json?.spatialReference?.latestWkid ??
            json?.spatialReference?.wkid ??
            json?.store?.spatialReference?.latestWkid ??
            json?.store?.spatialReference?.wkid
        }

        if (typeof json?.layerType === 'string') {
          layerType = json.layerType
        }

        const nodesArr: any[] = Array.isArray(json?.nodes)
          ? json.nodes
          : Array.isArray(json?.nodePages)
            ? []
            : json?.id !== undefined
              ? [json]
              : []

        if (nodesArr.length > 0) {
          nodeCount = Math.max(nodeCount, nodesArr.length)
          for (const nd of nodesArr) {
            const mbs = nd?.mbs || nd?.obb?.center
            if (Array.isArray(mbs) && mbs.length >= 4) {
              const b0 = Number(mbs[0])
              const b1 = Number(mbs[1])
              const b2 = Number(mbs[2])
              const b3 = Number(mbs[3])
              if (Number.isFinite(b0) && Number.isFinite(b1) && Number.isFinite(b2) && Number.isFinite(b3)) {
                let llh = { lon: b0, lat: b1, height: b2 }
                if (Math.abs(b0) > 180 || Math.abs(b1) > 90) {
                  llh = ecefToLonLatHeight(b0, b1, b2)
                }
                if (!foundBounds) {
                  centerLon = Number(llh.lon.toFixed(7))
                  centerLat = Number(llh.lat.toFixed(7))
                  centerHeight = Number(Math.max(0, llh.height).toFixed(2))
                  radiusM = Math.max(8, Math.min(2500, b3))
                  foundBounds = true
                }
                nodeCentersLocal.push({
                  x: (llh.lon - centerLon) * 111320,
                  y: (llh.lat - centerLat) * 110540,
                  z: Math.max(0, llh.height - centerHeight),
                  r: Math.max(4, Math.min(250, b3 * 0.25))
                })
                features.push({
                  type: 'Feature',
                  properties: {
                    name: nd?.id ? `I3S Node ${nd.id}` : `I3S Node #${features.length + 1}`,
                    radius_m: Number(b3.toFixed(2)),
                    source: fileName
                  },
                  geometry: {
                    type: 'Point',
                    coordinates: [Number(llh.lon.toFixed(7)), Number(llh.lat.toFixed(7))]
                  }
                })
              }
            }
          }
        }
      } catch {
        // Ignore non-UTF8 or ancillary JSON files
      }
    }
  }

  const baseMeshColor: [number, number, number] = sampledTextureRgb || [0.26, 0.66, 0.92]

  // Try parsing I3S binary geometry first when available
  for (const be of binEntries.slice(0, 12)) {
    try {
      const binBytes = await decompressEntry(be)
      const parsedBin = parseBinaryGeometryBuffer(binBytes, baseMeshColor)
      if (parsedBin && parsedBin.positions.length >= 9 && parsedBin.indices.length >= 3) {
        return {
          name: fileName,
          layerType,
          spatialReferenceWkid,
          nodeCount: Math.max(nodeCount, features.length, binEntries.length),
          centerLon,
          centerLat,
          centerHeight,
          radiusM,
          entriesCount: entries.length,
          featureCollection: {
            type: 'FeatureCollection',
            features
          },
          meshPositions: parsedBin.positions,
          meshNormals: parsedBin.normals,
          meshColors: parsedBin.colors,
          meshIndices: parsedBin.indices
        }
      }
    } catch {
      // Fallback to node bounding volumes below
    }
  }

  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const indices: number[] = []

  const boxesToBuild =
    nodeCentersLocal.length > 0
      ? nodeCentersLocal.slice(0, 120)
      : [{ x: 0, y: 0, z: 0, r: Math.min(60, Math.max(12, radiusM * 0.4)) }]

  const unitVerts = [
    [-1, -1, 0],
    [1, -1, 0],
    [1, 1, 0],
    [-1, 1, 0],
    [-1, -1, 2],
    [1, -1, 2],
    [1, 1, 2],
    [-1, 1, 2]
  ]
  const unitTris = [
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7
  ]

  boxesToBuild.forEach((box, bIdx) => {
    const baseVertexIndex = positions.length / 3
    const half = Math.max(4, box.r * 0.5)
    const h = Math.max(8, box.r * 0.6)
    const shade = 0.82 + ((bIdx % 5) / 5) * 0.18

    for (const [ux, uy, uz] of unitVerts) {
      positions.push(box.x + ux * half, box.y + uy * half, box.z + uz * (h * 0.5))
      normals.push(0, 0, 1)
      colors.push(
        Math.min(1, baseMeshColor[0] * shade),
        Math.min(1, baseMeshColor[1] * shade),
        Math.min(1, baseMeshColor[2] * shade),
        1.0
      )
    }

    for (const t of unitTris) {
      indices.push(baseVertexIndex + t)
    }
  })

  return {
    name: fileName,
    layerType,
    spatialReferenceWkid,
    nodeCount: Math.max(nodeCount, features.length, 1),
    centerLon,
    centerLat,
    centerHeight,
    radiusM,
    entriesCount: entries.length,
    featureCollection: {
      type: 'FeatureCollection',
      features
    },
    meshPositions: positions,
    meshNormals: normals,
    meshColors: colors,
    meshIndices: indices
  }
}
