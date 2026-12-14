declare module 'shpjs' {
  import type { FeatureCollection, Geometry } from 'geojson'

  type ShpResult =
    | FeatureCollection<Geometry, Record<string, unknown>>
    | Array<FeatureCollection<Geometry, Record<string, unknown>>>

  function shp(input: ArrayBuffer | Blob | File | string): Promise<ShpResult>
  export default shp
}
