import proj4 from 'proj4'

export const KERTAU_PINANG_EPSG = 'EPSG:4395'
export const KERTAU_PINANG_PROJ4 =
  '+proj=cass +lat_0=5.421325 +lon_0=100.345869444444 +x_0=0 +y_0=0 +ellps=evrst48 +towgs84=-11,851,5,0,0,0,0 +units=m +no_defs +type=crs'

proj4.defs(KERTAU_PINANG_EPSG, KERTAU_PINANG_PROJ4)

export type ProjectionCode = 'EPSG:4326' | 'EPSG:4395'

export function lonLatToKertauPinang(lon: number, lat: number): [number, number] {
  const [east, north] = proj4('EPSG:4326', KERTAU_PINANG_EPSG, [lon, lat])
  return [Number(east.toFixed(3)), Number(north.toFixed(3))]
}

export function kertauPinangToLonLat(east: number, north: number): [number, number] {
  const [lon, lat] = proj4(KERTAU_PINANG_EPSG, 'EPSG:4326', [east, north])
  return [Number(lon.toFixed(7)), Number(lat.toFixed(7))]
}

export function formatCoordForProjection(
  lat: number,
  lon: number,
  projection: ProjectionCode
): string {
  if (projection === 'EPSG:4395') {
    const [e, n] = lonLatToKertauPinang(lon, lat)
    return `E ${e.toFixed(2)} m, N ${n.toFixed(2)} m (Kertau Pinang Grid · EPSG:4395)`
  }
  return `${lat.toFixed(5)}, ${lon.toFixed(5)} (EPSG:4326)`
}
