# Setcom GIS Portal — 2D/3D Mapping & Mesh Editor

Aplikasi web GIS 2D/3D dengan penyunting mesh yang dibina menggunakan **Vite**, **React + TypeScript**, **Tailwind CSS**, **Leaflet**, **CesiumJS**, **Three.js**, dan sokongan **Shapefile / GeoJSON / ArcGIS JSON**.

## Peningkatan Prestasi & Struktur
- **Web Worker (`src/spatialWorker.ts`):** Memindahkan parsing `.zip` (`shpjs`), `.json`/`.geojson`, transformasi geometri, dan eksport GeoJSON keluar daripada *main thread*.
- **Sejarah Undo/Redo Dinamik (`src/useSpatialHistory.ts`):** Menyesuaikan had *snapshot* berdasarkan jumlah *feature* dan mengasingkan *live preview* *slider* daripada *undo commit*.
- **Prop `performanceMode` (`balanced` / `performance`):** Disambungkan ke `MapCanvas` dan `CesiumViewer` untuk mengurangkan beban *render* bagi lapisan/dataset berat.

## Pembangunan & Build
```bash
npm install
npm run dev
npm run build
```
