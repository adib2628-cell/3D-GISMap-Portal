# DroneOps GIS — Web Mapping Dashboard

A React + TypeScript + Tailwind CSS + Leaflet starter for a drone-mapping GIS workspace.

## Features in this prototype
- ArcGIS-inspired application layout and OpenStreetMap basemap
- Layer list with visibility toggles and remove action
- Attribute viewer for the selected layer
- Upload zipped Shapefile (`.zip`) and GeoJSON (`.geojson` / `.json`)
- Live feature-count analytics by geometry type
- Coordinate search using `latitude, longitude`
- Draw polylines and polygons with Leaflet Draw; polyline length is calculated

## Requirements
- Node.js 20 LTS or newer
- npm

## Run locally
```bash
npm install
npm run dev
```
Open the local URL printed by Vite (usually http://localhost:5173).

## Production build
```bash
npm run build
npm run preview
```

## Upload notes
For Shapefile upload, zip the related `.shp`, `.shx`, `.dbf` and preferably `.prj` files together. The prototype parses the ZIP in the browser using `shpjs`. Large datasets may require a backend or tiled services for performance.

## Important limitations / next development phase
- Shapefile uploads are converted to GeoJSON in-browser; original projection handling and large files should be validated before production use.
- The measurement toolbar provides polyline distance. Polygon drawing is enabled; for robust geodesic area measurement, add a tested area utility such as `@turf/area` and display its result.
- Coordinate search accepts WGS84 latitude/longitude, not projected Easting/Northing.
- Analytics currently counts features and geometry types. It does not calculate orthomosaic quality, GSD, flight coverage, point-cloud density, or processing accuracy.
- For production, consider PostGIS + API, role-based authentication, server-side uploads, audit logs, and tiled vector/raster services (WMTS/XYZ/COG).
- OpenStreetMap tile usage is subject to the OSM tile usage policy; use an appropriate provider for high-traffic production deployments.

## Suggested next steps
1. Add orthomosaic GeoTIFF display through a COG/WMTS service.
2. Add flight/project metadata, GCP checkpoints and survey-date filters.
3. Add area measurement and exportable measurement results.
4. Add coordinate reference system selector and reprojection workflow.
