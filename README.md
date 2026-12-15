# DroneOps GIS Web Dashboard

React + TypeScript + Tailwind CSS + Leaflet 2D mapping workspace with a CesiumJS 3D viewer.

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## 2D formats
- GeoJSON (`.geojson`, `.json`) spatial data
- Shapefile ZIP (`.zip` containing `.shp`, `.shx`, `.dbf`)

## 3D viewer formats
- Single-band GeoTIFF (`.tif`, `.tiff`) for a sampled elevation surface preview
- RGB/multiband GeoTIFF (`.tif`, `.tiff`) for an orthomosaic image overlay
- GLB / GLTF (`.glb`, `.gltf`) 3D model

### Important 3D data notes
- Raster previews are resampled in the browser to keep memory use manageable; they are not a full-resolution photogrammetry processing workflow.
- GeoTIFF support currently handles EPSG:4326, EPSG:3857, and UTM north/south EPSG:326xx / EPSG:327xx bounding boxes. Confirm the source CRS and vertical units before using elevation values for measurement.
- Single-band raster is interpreted as elevation values in metres and rendered as a sampled 3D surface. This is a visualization prototype, not a terrain-analysis engine.
- RGB orthomosaic is rendered as a single-image overlay. Large rasters may take time and memory to load.
- GLB/GLTF models should be georeferenced for Cesium/ECEF display. GLTF files that reference external textures or buffers should be packaged as GLB or have their companion files hosted at reachable URLs.
- OBJ is not supported directly. Convert OBJ to GLB before upload.
- 3D Tilesets are not uploaded as a single JSON file; they must be hosted with their referenced content and loaded by URL in a future iteration.
- OpenStreetMap imagery is used as the 3D globe imagery source. No Cesium ion terrain token is configured, so global terrain is the default ellipsoid unless terrain data is added separately.

## Deployment
Push the project to GitHub and connect the repository to Vercel. Vercel should run `npm run build` and publish the `dist` directory.


## ArcGIS Pro 3D & Layer Editor
- **3D Scene & Layer Editor (`src/App.tsx`, `src/components/CesiumViewer.tsx`, `src/components/MapCanvas.tsx`, `src/types.ts`)**: Docked ArcGIS Pro-inspired ribbon and panes (`Contents`, `Modify 3D Feature`, `Layer Editor`), `2D Map` / `3D Scene` / `Split` modes, interactive 3D selection and transformation (`Explore`, `Select`, `Move 3D`, `Extrude`, `Scale`, `Rotate`, `Create`), Undo/Redo history, and GeoJSON export.
