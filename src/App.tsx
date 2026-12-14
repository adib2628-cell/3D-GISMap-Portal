import { useCallback, useMemo, useRef, useState } from 'react'
import { Map, Layers3, Table2, BarChart3, Upload, Search, Ruler, Eye, EyeOff, Trash2, MapPin, ChevronDown, Menu, Plane, FileUp, Globe2, Box } from 'lucide-react'
import MapCanvas from './components/MapCanvas'
import CesiumViewer from './components/CesiumViewer'
import type { GISLayer } from './types'
import type { FeatureCollection } from 'geojson'
import shp from 'shpjs'

const palette = ['#e07b39', '#2587c8', '#3b9b75', '#9a72c7', '#d3a52f']

type JsonFeature = {
  type: 'Feature'
  properties: Record<string, unknown>
  geometry: any
}

function toWgs84(x: number, y: number, wkid?: number): [number, number] {
  // GeoJSON uses longitude, latitude. Convert common Web Mercator coordinates.
  if (wkid === 3857 || wkid === 102100 || wkid === 102113) {
    const longitude = (x / 20037508.34) * 180
    const latitude = (Math.atan(Math.exp((y / 20037508.34) * Math.PI)) * 360 / Math.PI) - 90
    return [longitude, latitude]
  }
  return [x, y]
}

function arcGisGeometryToGeoJson(geometry: any, wkid?: number): any {
  if (!geometry || typeof geometry !== 'object') return null
  if (typeof geometry.x === 'number' && typeof geometry.y === 'number') {
    return { type: 'Point', coordinates: toWgs84(geometry.x, geometry.y, wkid) }
  }
  if (Array.isArray(geometry.points)) {
    return { type: 'MultiPoint', coordinates: geometry.points.map((p: number[]) => toWgs84(p[0], p[1], wkid)) }
  }
  if (Array.isArray(geometry.paths)) {
    const paths = geometry.paths.map((path: number[][]) => path.map(p => toWgs84(p[0], p[1], wkid)))
    return paths.length === 1
      ? { type: 'LineString', coordinates: paths[0] }
      : { type: 'MultiLineString', coordinates: paths }
  }
  if (Array.isArray(geometry.rings)) {
    // Preserve rings as a Polygon. For complex islands/holes, use a GIS conversion
    // service before relying on topology-sensitive analysis.
    return { type: 'Polygon', coordinates: geometry.rings.map((ring: number[][]) => ring.map(p => toWgs84(p[0], p[1], wkid))) }
  }
  return null
}

function normalizeJsonToFeatureCollection(input: any): FeatureCollection {
  if (!input || typeof input !== 'object') {
    throw new Error('JSON mesti mengandungi objek spatial. Fail ini bukan GeoJSON atau ArcGIS FeatureSet.')
  }

  if (input.type === 'FeatureCollection' && Array.isArray(input.features)) {
    return input as FeatureCollection
  }

  if (input.type === 'Feature' && input.geometry) {
    return { type: 'FeatureCollection', features: [input] } as FeatureCollection
  }

  // A standalone GeoJSON geometry can be wrapped as a feature.
  const geoJsonGeometryTypes = ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon', 'GeometryCollection']
  if (geoJsonGeometryTypes.includes(input.type)) {
    return {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: input }]
    } as FeatureCollection
  }

  // ArcGIS REST FeatureSet / exported Esri JSON.
  if (Array.isArray(input.features)) {
    const wkid = input.spatialReference?.latestWkid ?? input.spatialReference?.wkid
    const features: JsonFeature[] = input.features.map((item: any) => {
      // Some exporters put GeoJSON Features inside a generic "features" array.
      if (item?.type === 'Feature') return item as JsonFeature
      const geometry = arcGisGeometryToGeoJson(item?.geometry, wkid)
      if (!geometry) return null
      return {
        type: 'Feature',
        properties: item.attributes && typeof item.attributes === 'object' ? item.attributes : (item.properties || {}),
        geometry
      }
    }).filter(Boolean) as JsonFeature[]

    if (features.length === 0) {
      throw new Error('JSON mempunyai medan "features", tetapi tiada geometri yang boleh dipaparkan. Semak geometry, x/y, paths atau rings.')
    }
    return { type: 'FeatureCollection', features } as FeatureCollection
  }

  // JSON array containing GeoJSON Features or ArcGIS feature records.
  if (Array.isArray(input)) {
    return normalizeJsonToFeatureCollection({ features: input })
  }

  // Common wrappers used by some exports.
  for (const key of ['featureCollection', 'FeatureCollection', 'geojson', 'data']) {
    if (input[key] && typeof input[key] === 'object') {
      try { return normalizeJsonToFeatureCollection(input[key]) } catch { /* try next wrapper */ }
    }
  }

  throw new Error('Format .json tidak dikenali. Sokongan: GeoJSON FeatureCollection/Feature/Geometry atau ArcGIS FeatureSet. JSON biasa tanpa koordinat/geometri tidak boleh dipaparkan pada peta.')
}
const demo: GISLayer[] = [{
  id: 'demo-flight', name: 'Demo Drone Survey', visible: true, color: palette[0],
  data: { type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { site: 'Survey Area A', flight_id: 'FL-001', date: '2026-12-10', status: 'Processed', area_ha: 12.6 }, geometry: { type: 'Polygon', coordinates: [[[101.48,3.12],[101.53,3.12],[101.53,3.16],[101.48,3.16],[101.48,3.12]]] } },
    { type: 'Feature', properties: { site: 'Control Point 01', flight_id: 'GCP-001', accuracy: '0.025 m', status: 'Verified' }, geometry: { type: 'Point', coordinates: [101.505,3.14] } },
    { type: 'Feature', properties: { site: 'Flight Path 01', flight_id: 'FP-001', date: '2026-12-10' }, geometry: { type: 'LineString', coordinates: [[101.47,3.11],[101.49,3.15],[101.52,3.13],[101.54,3.17]] } }
  ] }
}]


export default function App() {
  const [layers, setLayers] = useState<GISLayer[]>(demo)
  const [activeTab, setActiveTab] = useState<'layers'|'table'|'analytics'>('layers')
  const [query, setQuery] = useState('')
  const [target, setTarget] = useState<[number, number] | null>(null)
  const [message, setMessage] = useState('Ready · OpenStreetMap')
  const [selectedLayer, setSelectedLayer] = useState('demo-flight')
  const [mobileMenu, setMobileMenu] = useState(false)
  const [viewMode, setViewMode] = useState<'2d' | '3d'>('2d')
  const [assetFiles, setAssetFiles] = useState<File[]>([])
  const assetInputRef = useRef<HTMLInputElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const active = layers.find(l => l.id === selectedLayer) || layers[0]
  const features = active?.data.features || []
  const totalFeatures = layers.reduce((n, l) => n + l.data.features.length, 0)
  const geometryCounts = useMemo(() => layers.flatMap(l => l.data.features).reduce((a, f) => { const k = f.geometry?.type || 'Unknown'; a[k] = (a[k] || 0) + 1; return a }, {} as Record<string, number>), [layers])

  const addData = useCallback((name: string, data: FeatureCollection) => {
    const layer: GISLayer = { id: `${Date.now()}-${Math.random()}`, name, data, visible: true, color: palette[layers.length % palette.length] }
    setLayers(old => [...old, layer]); setSelectedLayer(layer.id); setActiveTab('layers')
    setMessage(`Loaded ${data.features.length} features from ${name}`)
  }, [layers.length])

  async function handleUpload(file?: File) {
    if (!file) return
    try {
      const lowerName = file.name.toLowerCase()

      if (lowerName.endsWith('.zip')) {
        const parsed = await shp(await file.arrayBuffer())
        const collections = Array.isArray(parsed) ? parsed : [parsed]
        let loaded = 0
        collections.forEach((fc: any, i: number) => {
          if (fc?.type === 'FeatureCollection' && Array.isArray(fc.features)) {
            addData(collections.length > 1 ? `${file.name} · ${i + 1}` : file.name, fc)
            loaded += fc.features.length
          }
        })
        if (!loaded) throw new Error('Shapefile ZIP berjaya dibaca tetapi tiada feature ditemui. Pastikan ZIP mengandungi .shp, .shx dan .dbf.')
        return
      }

      if (lowerName.endsWith('.geojson') || lowerName.endsWith('.json')) {
        const text = (await file.text()).replace(/^\uFEFF/, '').trim()
        if (!text) throw new Error('Fail JSON kosong.')
        let parsed: any
        try {
          parsed = JSON.parse(text)
        } catch {
          throw new Error('JSON tidak sah. Semak sintaks fail atau eksport semula sebagai GeoJSON / Esri JSON.')
        }
        const collection = normalizeJsonToFeatureCollection(parsed)
        addData(file.name, collection)
        return
      }

      throw new Error('Format belum disokong. Gunakan Shapefile ZIP (.zip), GeoJSON (.geojson) atau JSON spatial (.json).')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Tidak dapat membaca fail. Semak format dan kandungan fail.')
    } finally {
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  function searchCoordinates() {
    const parts = query.split(/[,\s]+/).map(Number)
    if (parts.length < 2 || parts.some(n => !Number.isFinite(n))) { setMessage('Enter coordinates as latitude, longitude (e.g. 3.1390, 101.6869).'); return }
    const [lat, lng] = parts
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) { setMessage('Coordinates are outside valid latitude/longitude ranges.'); return }
    setTarget([lat, lng]); setMessage(`Located ${lat.toFixed(5)}, ${lng.toFixed(5)}`)
  }

  return <div className="h-screen min-h-[680px] flex flex-col bg-[#f3f6f9]">
    <header className="h-[58px] bg-[#202b36] text-white flex items-center justify-between px-4 shadow z-[1000]">
      <div className="flex items-center gap-3"><button className="lg:hidden" onClick={() => setMobileMenu(!mobileMenu)}><Menu size={20}/></button><div className="w-8 h-8 rounded bg-[#2f80b7] grid place-items-center"><Plane size={18}/></div><div><div className="font-semibold text-[15px] tracking-wide">DroneOps <span className="text-sky-300">GIS</span></div><div className="text-[10px] text-slate-400 tracking-[.16em]">WEB MAPPING WORKSPACE</div></div></div>
      <div className="hidden md:flex items-center gap-2 text-xs text-slate-300"><span className="w-2 h-2 rounded-full bg-emerald-400"></span> Local workspace <span className="mx-2 text-slate-600">|</span> EPSG:4326</div>
      <button onClick={() => (viewMode === '3d' ? assetInputRef.current : inputRef.current)?.click()} className="flex items-center gap-2 bg-[#2f80b7] hover:bg-[#246b9a] px-3 py-2 rounded text-xs font-semibold"><Upload size={15}/> {viewMode === '3d' ? 'Add 3D asset' : 'Add data'}</button>
      <input ref={inputRef} type="file" accept=".zip,.geojson,.json" className="hidden" onChange={e => handleUpload(e.target.files?.[0])}/>
      <input ref={assetInputRef} type="file" accept=".tif,.tiff,.glb,.gltf,.obj,.mtl,.png,.jpg,.jpeg" multiple className="hidden" onChange={e => setAssetFiles(Array.from(e.target.files || []))}/>
    </header>
    <div className="flex flex-1 min-h-0 relative">
      <aside className={`${mobileMenu ? 'flex' : 'hidden'} lg:flex w-[270px] shrink-0 bg-white border-r border-slate-200 flex-col z-[900] absolute lg:relative inset-y-0 left-0 shadow-lg lg:shadow-none`}>
        <div className="grid grid-cols-3 border-b border-slate-200">
          {([{id:'layers',label:'Layers',icon:Layers3},{id:'table',label:'Table',icon:Table2},{id:'analytics',label:'Stats',icon:BarChart3}] as const).map(t => <button key={t.id} onClick={() => {setActiveTab(t.id);setMobileMenu(false)}} className={`py-3 text-[11px] flex flex-col items-center gap-1 ${activeTab===t.id?'text-[#287fb5] border-b-2 border-[#287fb5] font-semibold':'text-slate-500'}`}><t.icon size={17}/>{t.label}</button>)}
        </div>
        {activeTab === 'layers' && <div className="p-3 flex-1 overflow-auto">
          <div className="flex items-center justify-between mb-3"><span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Map contents</span><span className="text-[10px] bg-slate-100 px-2 py-1 rounded">{layers.length} layers</span></div>
          {layers.map(layer => <div key={layer.id} className={`p-2.5 mb-2 rounded border ${selectedLayer===layer.id?'border-sky-300 bg-sky-50':'border-slate-200'}`}>
            <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-sm" style={{background:layer.color}}/><button className="text-xs font-semibold text-slate-700 flex-1 text-left truncate" onClick={() => setSelectedLayer(layer.id)}>{layer.name}</button><button title="Toggle visibility" onClick={() => setLayers(old=>old.map(l=>l.id===layer.id?{...l,visible:!l.visible}:l))}>{layer.visible?<Eye size={15} className="text-slate-500"/>:<EyeOff size={15} className="text-slate-300"/>}</button><button title="Remove layer" onClick={() => {setLayers(old=>old.filter(l=>l.id!==layer.id));if(selectedLayer===layer.id)setSelectedLayer(layers.find(l=>l.id!==layer.id)?.id||'')}} className="ml-2 text-slate-400 hover:text-red-500"><Trash2 size={14}/></button></div>
            <div className="text-[10px] text-slate-400 pl-5 mt-1">{layer.data.features.length} features · GeoJSON</div>
          </div>)}
          <button onClick={() => inputRef.current?.click()} className="w-full border border-dashed border-slate-300 rounded p-3 text-xs text-slate-500 hover:bg-slate-50 flex items-center justify-center gap-2"><FileUp size={15}/> Upload Shapefile / GeoJSON</button>
          <div className="mt-5 p-3 rounded bg-[#f4f7f9] text-[10px] text-slate-500 leading-relaxed"><b className="text-slate-700">Supported formats</b><br/>Shapefile ZIP (.zip), GeoJSON (.geojson / .json), and ArcGIS FeatureSet JSON. Shapefile ZIP should contain .shp, .shx and .dbf files. Ordinary JSON tables without geometry are not mappable.</div>
        </div>}
        {activeTab === 'table' && <div className="flex-1 overflow-auto p-3"><div className="text-[11px] font-bold text-slate-500 uppercase mb-2">Attribute table</div><select value={active?.id||''} onChange={e=>setSelectedLayer(e.target.value)} className="w-full border rounded p-2 text-xs mb-3">{layers.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select>{features.length===0?<p className="text-xs text-slate-400">No features in this layer.</p>:features.map((f,i)=><div key={i} className="border-b py-2"><div className="text-[10px] font-bold text-sky-700 mb-1">FEATURE {i+1} · {f.geometry?.type}</div>{Object.entries(f.properties||{}).map(([k,v])=><div key={k} className="flex justify-between gap-2 text-[10px] py-0.5"><span className="text-slate-400 truncate">{k}</span><span className="text-slate-700 text-right break-all">{String(v??'')}</span></div>)}</div>)}</div>}
        {activeTab === 'analytics' && <div className="flex-1 overflow-auto p-3"><div className="text-[11px] font-bold text-slate-500 uppercase mb-3">Spatial summary</div><div className="grid grid-cols-2 gap-2"><div className="bg-sky-50 p-3 rounded"><div className="text-[10px] text-sky-700">Layers</div><div className="text-2xl font-semibold">{layers.length}</div></div><div className="bg-emerald-50 p-3 rounded"><div className="text-[10px] text-emerald-700">Features</div><div className="text-2xl font-semibold">{totalFeatures}</div></div></div><div className="mt-5 text-xs font-semibold mb-2">Geometry types</div>{Object.entries(geometryCounts).map(([k,v])=><div key={k} className="mb-3"><div className="flex justify-between text-[11px] mb-1"><span>{k}</span><b>{v}</b></div><div className="h-2 bg-slate-100 rounded overflow-hidden"><div className="h-full bg-[#3988b8]" style={{width:`${totalFeatures?100*v/totalFeatures:0}%`}}/></div></div>)}<div className="mt-5 text-[10px] text-slate-400">Statistics update when layers are added or removed. This is a feature-count summary, not a photogrammetry quality report.</div></div>}
        <div className="border-t p-3 text-[10px] text-slate-400">DroneOps GIS · Prototype 1.0</div>
      </aside>
      <main className="flex-1 min-w-0 flex flex-col">
        <div className="h-[54px] bg-white border-b border-slate-200 flex items-center justify-between px-4 gap-3 z-[500]">
          <div className="flex items-center gap-2 text-xs text-slate-500"><Map size={15} className="text-sky-700"/><span className="font-semibold text-slate-700">Map viewer</span><ChevronDown size={13}/><span className="hidden sm:inline">/ Drone survey</span></div>
          <div className="flex items-center gap-2">
            <div className="flex rounded border border-slate-200 overflow-hidden">
              <button onClick={() => setViewMode('2d')} className={`px-3 py-2 text-[11px] flex items-center gap-1 ${viewMode==='2d'?'bg-sky-700 text-white':'bg-white text-slate-600'}`}><Map size={13}/> 2D</button>
              <button onClick={() => setViewMode('3d')} className={`px-3 py-2 text-[11px] flex items-center gap-1 ${viewMode==='3d'?'bg-sky-700 text-white':'bg-white text-slate-600'}`}><Globe2 size={13}/> 3D</button>
            </div>
            {viewMode === '2d' && <>
              <div className="relative hidden sm:block"><Search size={14} className="absolute left-2.5 top-2.5 text-slate-400"/><input value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>e.key==='Enter'&&searchCoordinates()} placeholder="Latitude, longitude" className="w-[190px] sm:w-[210px] border border-slate-200 rounded pl-8 pr-2 py-2 text-[11px] outline-none focus:border-sky-400"/></div>
              <button onClick={searchCoordinates} className="bg-slate-700 text-white px-3 py-2 rounded text-[11px]">Go</button>
            </>}
            {viewMode === '3d' && <button onClick={() => assetInputRef.current?.click()} className="bg-slate-700 text-white px-3 py-2 rounded text-[11px] flex items-center gap-1"><Box size={13}/> Load asset</button>}
          </div>
        </div>
        <div className="flex-1 relative min-h-0 bg-slate-900">
          {viewMode === '2d' ? <>
            <MapCanvas layers={layers} onMeasure={setMessage} target={target}/>
            <div className="absolute top-3 left-3 z-[500] bg-white/95 border border-slate-200 shadow-sm rounded px-3 py-2 text-[10px] text-slate-600 flex items-center gap-2"><MapPin size={13} className="text-sky-700"/> OpenStreetMap <span className="text-slate-300">|</span> WGS 84</div>
            <div className="absolute bottom-4 left-3 z-[500] bg-white/95 border border-slate-200 shadow-sm rounded px-3 py-2 text-[10px] text-slate-600 flex items-center gap-2"><Ruler size={13}/> Draw line / polygon using map tools to measure</div>
            {target && <div className="absolute top-3 right-3 z-[500] bg-white rounded shadow px-3 py-2 text-[10px]">{target[0].toFixed(5)}, {target[1].toFixed(5)}</div>}
          </> : <CesiumViewer files={assetFiles} onStatus={setMessage}/>}
          {viewMode === '3d' && <div className="absolute bottom-3 left-3 z-[500] max-w-[360px] bg-slate-950/80 text-white rounded px-3 py-2 text-[10px] leading-relaxed pointer-events-none"><b>3D Viewer · CesiumJS</b><br/>Supported: single-band elevation GeoTIFF, RGB orthomosaic GeoTIFF, GLB / GLTF model. Raster preview is sampled for browser performance.</div>}
        </div>
        <footer className="h-8 bg-white border-t border-slate-200 flex items-center justify-between px-3 text-[10px] text-slate-500"><span className="truncate">{message}</span><span className="hidden sm:block">EPSG:4326 · {totalFeatures} features</span></footer>
      </main>
    </div>
  </div>
}