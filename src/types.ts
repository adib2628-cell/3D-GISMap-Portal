import type { Feature, FeatureCollection, Geometry } from 'geojson'
export type GISFeature = Feature<Geometry, Record<string, unknown>>
export type GISLayer = { id: string; name: string; data: FeatureCollection; visible: boolean; color: string }
