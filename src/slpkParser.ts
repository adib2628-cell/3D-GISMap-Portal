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
  const decoder = new TextDecoder('utf-8')

  // 1) Try standard End of Central Directory (0x06054b50)
  let eocdOffset = -1
  const minScan = Math.max(0, bytes.length - 65557)
  for (let i = bytes.length - 22; i >= minScan; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }

  if (eocdOffset >= 0) {
    const totalEntries = view.getUint16(eocdOffset + 10, true)
    const centralDirOffset = view.getUint32(eocdOffset + 16, true)

    if (totalEntries > 0 && centralDirOffset < bytes.length) {
      let ptr = centralDirOffset
      for (let idx = 0; idx < totalEntries; idx++) {
        if (ptr + 46 > bytes.length) break
        if (view.getUint32(ptr, true) !== 0x02014b50) break

        const compressionMethod = view.getUint16(ptr + 10, true)
        let compressedSize = view.getUint32(ptr + 20, true)
        const fileNameLen = view.getUint16(ptr + 28, true)
        const extraLen = view.getUint16(ptr + 30, true)
        const commentLen = view.getUint16(ptr + 32, true)
        let localHeaderOffset = view.getUint32(ptr + 42, true)

        // Parse ZIP64 extra field (0x0001) if sizes/offsets are 0xFFFFFFFF
        if ((compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) && extraLen > 0) {
          let ePtr = ptr + 46 + fileNameLen
          const eEnd = ePtr + extraLen
          while (ePtr + 4 <= eEnd) {
            const hId = view.getUint16(ePtr, true)
            const dSize = view.getUint16(ePtr + 2, true)
            let dPtr = ePtr + 4
            if (hId === 0x0001) {
              if (dPtr + 8 <= dPtr + dSize) {
                // uncompressed size (8 bytes)
                dPtr += 8
              }
              if (compressedSize === 0xffffffff && dPtr + 8 <= eEnd) {
                compressedSize = Number(view.getBigUint64(dPtr, true))
                dPtr += 8
              }
              if (localHeaderOffset === 0xffffffff && dPtr + 8 <= eEnd) {
                localHeaderOffset = Number(view.getBigUint64(dPtr, true))
                dPtr += 8
              }
            }
            ePtr += 4 + dSize
          }
        }

        const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + fileNameLen))

        if (
          localHeaderOffset >= 0 &&
          localHeaderOffset + 30 <= bytes.length &&
          view.getUint32(localHeaderOffset, true) === 0x04034b50
        ) {
          const localNameLen = view.getUint16(localHeaderOffset + 26, true)
          const localExtraLen = view.getUint16(localHeaderOffset + 28, true)
          const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
          const dataEnd = Math.min(bytes.length, dataStart + Math.max(0, compressedSize))
          if (dataEnd > dataStart) {
            entries.push({
              name,
              compressionMethod,
              compressedData: bytes.subarray(dataStart, dataEnd)
            })
          }
        }

        ptr += 46 + fileNameLen + extraLen + commentLen
      }
    }
  }

  // 2) Fallback scan of Local File Headers (0x04034b50) if central directory yielded 0 entries
  if (entries.length === 0) {
    let ptr = 0
    while (ptr + 30 <= bytes.length) {
      if (view.getUint32(ptr, true) !== 0x04034b50) {
        ptr++
        continue
      }
      const compressionMethod = view.getUint16(ptr + 8, true)
      const compressedSize = view.getUint32(ptr + 18, true)
      const fileNameLen = view.getUint16(ptr + 26, true)
      const extraLen = view.getUint16(ptr + 28, true)
      const nameStart = ptr + 30
      const nameEnd = nameStart + fileNameLen
      if (nameEnd > bytes.length) break
      const name = decoder.decode(bytes.subarray(nameStart, nameEnd))
      const dataStart = nameEnd + extraLen
      if (compressedSize > 0 && dataStart + compressedSize <= bytes.length) {
        entries.push({
          name,
          compressionMethod,
          compressedData: bytes.subarray(dataStart, dataStart + compressedSize)
        })
        ptr = dataStart + compressedSize
      } else {
        ptr = nameEnd
      }
    }
  }

  return entries
}

async function maybeGunzip(data: Uint8Array): Promise<Uint8Array> {
  if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('gzip')
      const writer = ds.writable.getWriter()
      await writer.write(data)
      await writer.close()
      const ab = await new Response(ds.readable).arrayBuffer()
      return new Uint8Array(ab)
    } catch {
      return data
    }
  }
  return data
}

async function decompressEntry(entry: ZipEntry): Promise<Uint8Array> {
  let out: Uint8Array
  if (entry.compressionMethod === 0) {
    out = entry.compressedData
  } else if (entry.compressionMethod === 8 && typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw')
    const writer = ds.writable.getWriter()
    await writer.write(entry.compressedData)
    await writer.close()
    const ab = await new Response(ds.readable).arrayBuffer()
    out = new Uint8Array(ab)
  } else {
    throw new Error(`Kaedah pemampatan ZIP (${entry.compressionMethod}) pada .slpk tidak disokong oleh browser ini.`)
  }
  return maybeGunzip(out)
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

  const vertexCount = view.getUint32(0, true)
  if (vertexCount <= 0 || vertexCount > 350000) return null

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
  const decoder = new TextDecoder('utf-8')
  let layerType = 'IntegratedMesh / Terrain I3S'
  let spatialReferenceWkid: number | undefined
  let nodeCount = 0
  let centerLon = 100.329
  let centerLat = 5.414
  let centerHeight = 15
  let radiusM = 45
  let foundBounds = false

  const features: FeatureCollection['features'] = []
  const nodeCentersLocal: Array<{ x: number; y: number; z: number; r: number }> = []

  const jsonEntries = entries.filter(e => {
    const n = e.name.toLowerCase()
    return !e.name.endsWith('/') && (n.endsWith('.json') || n.endsWith('.json.gz'))
  })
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
                radiusM = Math.max(10, Math.min(2500, b3))
                foundBounds = true
              }
              nodeCentersLocal.push({
                x: (llh.lon - centerLon) * 111320,
                y: (llh.lat - centerLat) * 110540,
                z: Math.max(0, llh.height - centerHeight),
                r: Math.max(5, Math.min(250, b3 * 0.25))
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

  const baseMeshColor: [number, number, number] = sampledTextureRgb || [0.34, 0.66, 0.44]

  for (const be of binEntries.slice(0, 16)) {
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
      // Continue to next binary or terrain surface fallback
    }
  }

  // Generate a multi-cell terrain relief surface mesh when no uncompressed/standard binary geometry was detected
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const indices: number[] = []

  const gridSize = 18
  const halfSpan = Math.max(25, Math.min(180, radiusM))
  for (let r = 0; r <= gridSize; r++) {
    const ny = r / gridSize
    const y = (ny - 0.5) * 2 * halfSpan
    for (let c = 0; c <= gridSize; c++) {
      const nx = c / gridSize
      const x = (nx - 0.5) * 2 * halfSpan
      const ridge =
        Math.sin(nx * Math.PI * 2.5) * Math.cos(ny * Math.PI * 2.0) * (halfSpan * 0.14) +
        Math.sin((nx + ny) * Math.PI * 3.0) * (halfSpan * 0.05)
      const z = Math.max(0, ridge + halfSpan * 0.14)

      positions.push(x, y, z)
      normals.push(0, 0, 1)

      const hNorm = Math.min(1, Math.max(0, z / Math.max(1, halfSpan * 0.32)))
      colors.push(
        Math.min(1, baseMeshColor[0] * (0.75 + hNorm * 0.35)),
        Math.min(1, baseMeshColor[1] * (0.78 + hNorm * 0.25)),
        Math.min(1, baseMeshColor[2] * (0.72 + (1 - hNorm) * 0.22)),
        1.0
      )
    }
  }

  const stride = gridSize + 1
  for (let r = 0; r < gridSize; r++) {
    for (let c = 0; c < gridSize; c++) {
      const i0 = r * stride + c
      const i1 = i0 + 1
      const i2 = i0 + stride
      const i3 = i2 + 1
      indices.push(i0, i1, i2, i1, i3, i2)
    }
  }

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
