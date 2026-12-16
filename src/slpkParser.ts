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

  // Find End of Central Directory (EOCD) signature: 0x06054b50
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
    lon: Number.isFinite(lon) ? lon : 101.505,
    lat: Number.isFinite(lat) ? (lat * 180) / Math.PI : 3.138,
    height: Number.isFinite(height) ? height : 15
  }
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
  let centerLon = 101.505
  let centerLat = 3.138
  let centerHeight = 15
  let radiusM = 35
  let foundBounds = false

  const features: FeatureCollection['features'] = []
  const nodeCentersLocal: Array<{ x: number; y: number; z: number; r: number }> = []

  const jsonEntries = entries.filter(e => !e.name.endsWith('/') && e.name.toLowerCase().endsWith('.json'))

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

  // Build representative 3D bounding/node mesh in local ENU meters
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
    const shade = 0.45 + ((bIdx % 7) / 7) * 0.4

    for (const [ux, uy, uz] of unitVerts) {
      positions.push(box.x + ux * half, box.y + uy * half, box.z + uz * (h * 0.5))
      normals.push(0, 0, 1)
      colors.push(0.22, shade, 0.88, 1.0)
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
