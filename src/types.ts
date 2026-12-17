import type { Feature, FeatureCollection, Geometry } from 'geojson'

export type GISFeature = Feature<Geometry, Record<string, unknown>>

export type LayerCategory = 'Vector 3D' | 'Raster / DTM' | '3D Mesh (OBJ/GLB)' | 'I3S / SLPK'

export type GISLayer = {
  id: string
  name: string
  data: FeatureCollection
  visible: boolean
  color: string
  opacity: number
  extrusionHeight: number
  elevationOffset: number
  scale3D: number
  rotationZ: number
  locked: boolean
  category: LayerCategory
  sourceFormat?: string
}

export type EditorTool =
  | 'explore'
  | 'select'
  | 'move'
  | 'extrude'
  | 'scale'
  | 'rotate'
  | 'create-point'
  | 'create-line'
  | 'create-polygon'

export type ViewLayoutMode = '2d' | '3d' | 'split'

export type ScenePreset = '3d-scene' | 'orthomosaic' | 'terrain-dtm'

export type BasemapStyle = 'world-hillshade' | 'world-imagery'

export type StreetViewState = {
  enabled: boolean
  lon: number
  lat: number
  altitudeM: number
  headingDeg: number
  pitchDeg: number
}

export type FeatureSelection = {
  layerId: string
  featureIndex: number
} | null

export type Placed3DModel = {
  id: string
  name: string
  sourceName: string
  format: 'OBJ' | 'GLB' | 'GLTF' | 'SLPK'
  objText?: string
  mtlText?: string
  textureFiles?: File[]
  textureUrls?: Record<string, string>
  modelUrl?: string
  lon: number
  lat: number
  height: number
  scale: number
  headingDeg: number
  pitchDeg: number
  rollDeg: number
  visible: boolean
  vertexCount?: number
  meshPositions?: number[]
  meshNormals?: number[]
  meshColors?: number[]
  meshIndices?: number[]
}

export type OrthoOverlay = {
  id: string
  name: string
  imageUrl: string
  west: number
  south: number
  east: number
  north: number
  visible: boolean
}

export type PerformanceMode = 'balanced' | 'performance'

export type ProjectionCode = 'EPSG:4326' | 'EPSG:4395'

export type SlpkSummary = {
  id: string
  name: string
  layerType: string
  spatialReferenceWkid?: number
  nodeCount: number
  centerLon: number
  centerLat: number
  centerHeight: number
  radiusM: number
  entriesCount: number
  meshPositions: number[]
  meshNormals: number[]
  meshColors: number[]
  meshIndices: number[]
}
