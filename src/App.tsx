import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Map, Layers3, Table2, BarChart3, Upload, Search, Ruler, Eye, EyeOff,
  Trash2, MapPin, ChevronDown, Menu, Plane, FileUp, Globe2, Box,
  MousePointer, Move, Maximize2, RotateCw, ArrowUpFromLine, PlusCircle,
  Sliders, Undo2, Redo2, Columns2, Compass, Lock, Unlock, Download,
  FolderPlus, CheckCircle2, X, Sparkles, Navigation, LocateFixed
} from 'lucide-react'
import MapCanvas from './components/MapCanvas'
import CesiumViewer from './components/CesiumViewer'
import type {
  BasemapStyle, EditorTool, FeatureSelection, GISLayer, OrthoOverlay, PerformanceMode, Placed3DModel, ScenePreset, StreetViewState, ViewLayoutMode
} from './types'
import type { FeatureCollection } from 'geojson'
import { useSpatialHistory } from './useSpatialHistory'
import { parseSpatialBuffer, transformGeometrySync, type WorkerResponse } from './spatialWorker'
import { parseSlpkBuffer, type ParsedSlpkResult } from './slpkParser'
import { formatCoordForProjection, kertauPinangToLonLat, lonLatToKertauPinang, type ProjectionCode } from './kertauPinangGrid'

const palette = ['#e07b39', '#0079c1', '#10b981', '#8b5cf6', '#eab308', '#ec4899']

const initialLayers: GISLayer[] = [
  {
    id: 'survey-blocks-3d',
    name: '3D Survey & Structures',
    visible: true,
    color: '#e07b39',
    opacity: 0.76,
    extrusionHeight: 45,
    elevationOffset: 0,
    scale3D: 1,
    rotationZ: 0,
    locked: false,
    category: 'Vector 3D',
    sourceFormat: 'GeoJSON',
    data: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {
            site: 'Sector A Orthomosaic Block',
            flight_id: 'FL-2026-01',
            status: 'Extruded 3D',
            height_m: 45,
            area_ha: 14.2
          },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [101.499, 3.135],
                [101.505, 3.135],
                [101.505, 3.141],
                [101.499, 3.141],
                [101.499, 3.135]
              ]
            ]
          }
        },
        {
          type: 'Feature',
          properties: {
            site: 'Telemetry Mast B',
            flight_id: 'STR-02',
            status: 'Inspection',
            height_m: 85,
            area_ha: 3.1
          },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [101.5065, 3.1365],
                [101.5115, 3.1365],
                [101.5115, 3.142],
                [101.5065, 3.142],
                [101.5065, 3.1365]
              ]
            ]
          }
        },
        {
          type: 'Feature',
          properties: {
            site: 'RTK Ground Control 01',
            flight_id: 'GCP-01',
            accuracy: '0.018 m',
            status: 'Verified',
            height_m: 20
          },
          geometry: { type: 'Point', coordinates: [101.505, 3.139] }
        },
        {
          type: 'Feature',
          properties: {
            site: 'Autonomous Corridor Alpha',
            flight_id: 'FP-101',
            altitude_agl: '95 m',
            height_m: 35
          },
          geometry: {
            type: 'LineString',
            coordinates: [
              [101.496, 3.133],
              [101.502, 3.138],
              [101.508, 3.135],
              [101.514, 3.143]
            ]
          }
        }
      ]
    }
  }
]

export default function App() {
  const {
    layers,
    commitLayers,
    previewLayers,
    finalizePreview,
    undo,
    redo,
    canUndo,
    canRedo
  } = useSpatialHistory(initialLayers)

  const [models3D, setModels3D] = useState<Placed3DModel[]>([])
  const [orthoOverlays, setOrthoOverlays] = useState<OrthoOverlay[]>([])
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null)

  const [activeTab, setActiveTab] = useState<'layers' | 'table' | 'analytics'>('layers')
  const [rightPaneOpen, setRightPaneOpen] = useState(true)
  const [rightTab, setRightTab] = useState<'modify' | 'symbology'>('modify')
  const [activeTool, setActiveTool] = useState<EditorTool>('select')
  const [viewMode, setViewMode] = useState<ViewLayoutMode>('3d')
  const [scenePreset, setScenePreset] = useState<ScenePreset>('3d-scene')
  const [basemapEnabled, setBasemapEnabled] = useState<boolean>(true)
  const [basemapStyle, setBasemapStyle] = useState<BasemapStyle>('world-hillshade')
  const [performanceMode, setPerformanceMode] = useState<PerformanceMode>('balanced')
  const [projection, setProjection] = useState<ProjectionCode>('EPSG:4395')
  const [streetView, setStreetView] = useState<StreetViewState>({
    enabled: false,
    lon: 101.505,
    lat: 3.138,
    altitudeM: 12,
    headingDeg: 45,
    pitchDeg: -5
  })
  const [selectedFeature, setSelectedFeature] = useState<FeatureSelection>({
    layerId: 'survey-blocks-3d',
    featureIndex: 0
  })

  const [draftCoords, setDraftCoords] = useState<[number, number][]>([])
  const [newAttrKey, setNewAttrKey] = useState('')
  const [newAttrVal, setNewAttrVal] = useState('')

  const [query, setQuery] = useState('')
  const [target, setTarget] = useState<[number, number] | null>(null)
  const [focusTarget, setFocusTarget] = useState<{ lon: number; lat: number; alt?: number; seq: number } | null>(null)
  const [message, setMessage] = useState('Ready · ArcGIS Pro 3D Scene & Layer Editor')
  const [selectedLayer, setSelectedLayer] = useState('survey-blocks-3d')
  const [mobileMenu, setMobileMenu] = useState(false)
  const [assetFiles, setAssetFiles] = useState<File[]>([])
  const [isBusy, setIsBusy] = useState(false)

  const assetInputRef = useRef<HTMLInputElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const workerRef = useRef<Worker | null>(null)
  type WorkerPendingEntry = { resolve: (v: WorkerResponse) => void; reject: (e: Error) => void }
  const pendingWorkerRef = useRef(new globalThis.Map<string, WorkerPendingEntry>())

  useEffect(() => {
    try {
      const worker = new Worker(new URL('./spatialWorker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const res = ev.data
        const entry = pendingWorkerRef.current.get(res.id)
        if (!entry) return
        pendingWorkerRef.current.delete(res.id)
        if (res.ok) entry.resolve(res)
        else entry.reject(new Error(res.error))
      }
      worker.onerror = () => {
        pendingWorkerRef.current.forEach(({ reject }) => reject(new Error('Spatial worker error')))
        pendingWorkerRef.current.clear()
      }
      workerRef.current = worker
    } catch {
      workerRef.current = null
    }

    return () => {
      workerRef.current?.terminate()
      workerRef.current = null
      pendingWorkerRef.current.clear()
    }
  }, [])

  const runWorker = useCallback(<T extends WorkerResponse>(payload: Record<string, unknown>): Promise<T> => {
    const worker = workerRef.current
    if (!worker) {
      return Promise.reject(new Error('Worker unavailable'))
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return new Promise<T>((resolve, reject) => {
      pendingWorkerRef.current.set(id, {
        resolve: (v: WorkerResponse) => resolve(v as T),
        reject
      })
      worker.postMessage({ ...payload, id })
    })
  }, [])

  const handleUndo = useCallback(() => {
    undo(() => setMessage('Undo applied'))
  }, [undo])

  const handleRedo = useCallback(() => {
    redo(() => setMessage('Redo applied'))
  }, [redo])

  const active = layers.find(l => l.id === selectedLayer) || layers[0]
  const features = active?.data.features || []
  const totalFeatures = useMemo(
    () => layers.reduce((n, l) => n + l.data.features.length, 0),
    [layers]
  )

  const geometryCounts = useMemo(
    () =>
      layers
        .flatMap(l => l.data.features)
        .reduce((acc, f) => {
          const k = f.geometry?.type || 'Unknown'
          acc[k] = (acc[k] || 0) + 1
          return acc
        }, {} as Record<string, number>),
    [layers]
  )

  const selectedFeatObj = useMemo(() => {
    if (!selectedFeature) return null
    const lyr = layers.find(l => l.id === selectedFeature.layerId)
    if (!lyr) return null
    const feat = lyr.data.features[selectedFeature.featureIndex]
    if (!feat) return null
    return { layer: lyr, feature: feat, index: selectedFeature.featureIndex }
  }, [layers, selectedFeature])

  const selectedModel = useMemo(
    () => models3D.find(m => m.id === selectedModelId) || null,
    [models3D, selectedModelId]
  )

  const applyFeatureTransform = useCallback(
    (
      layerId: string,
      featureIndex: number,
      delta: { dLon?: number; dLat?: number; dExtrude?: number; dScale?: number; dRotate?: number },
      mode: 'commit' | 'preview' = 'commit'
    ) => {
      const updater = (prev: GISLayer[]) =>
        prev.map(lyr => {
          if (lyr.id !== layerId || lyr.locked) return lyr
          const nextFeatures = lyr.data.features.map((feat, idx) => {
            if (idx !== featureIndex) return feat
            const props = { ...(feat.properties || {}) }
            const currH =
              typeof props.height_m === 'number'
                ? props.height_m
                : typeof props.extrude === 'number'
                  ? props.extrude
                  : lyr.extrusionHeight ?? 30
            const nextH = Math.max(1, Number((currH + (delta.dExtrude || 0)).toFixed(1)))
            if (typeof delta.dExtrude === 'number') {
              props.height_m = nextH
            }
            const nextGeom = transformGeometrySync(
              feat.geometry,
              delta.dLon || 0,
              delta.dLat || 0,
              1 + (delta.dScale || 0),
              delta.dRotate || 0
            )
            return { ...feat, properties: props, geometry: nextGeom }
          })
          return { ...lyr, data: { ...lyr.data, features: nextFeatures } }
        })

      if (mode === 'preview') previewLayers(updater)
      else commitLayers(updater)
    },
    [commitLayers, previewLayers]
  )

  const handleTransformFeature = useCallback(
    (
      layerId: string,
      featureIndex: number,
      delta: { dLon?: number; dLat?: number; dExtrude?: number; dScale?: number; dRotate?: number }
    ) => {
      applyFeatureTransform(layerId, featureIndex, delta, 'commit')
    },
    [applyFeatureTransform]
  )

  const handleCreateFeature = useCallback(
    (geometry: any) => {
      const targetLayerId = selectedLayer || layers[0]?.id
      if (!targetLayerId) return
      commitLayers(prev =>
        prev.map(lyr => {
          if (lyr.id !== targetLayerId || lyr.locked) return lyr
          const newFeat = {
            type: 'Feature' as const,
            properties: {
              site: `${geometry.type} #${lyr.data.features.length + 1}`,
              height_m: lyr.extrusionHeight ?? 35,
              status: 'Created in Editor'
            },
            geometry
          }
          const nextFeatures = [...lyr.data.features, newFeat]
          setSelectedFeature({ layerId: lyr.id, featureIndex: nextFeatures.length - 1 })
          return { ...lyr, data: { ...lyr.data, features: nextFeatures } }
        })
      )
    },
    [commitLayers, layers, selectedLayer]
  )

  const handleCreateFeatureAt3D = useCallback(
    (lon: number, lat: number, finishSketch = false) => {
      if (activeTool === 'create-point') {
        handleCreateFeature({ type: 'Point', coordinates: [lon, lat] })
        setMessage(`Placed 3D Point at ${lat.toFixed(5)}, ${lon.toFixed(5)}`)
        return
      }

      if (activeTool === 'create-line') {
        setDraftCoords(prev => {
          const next = [...prev, [lon, lat] as [number, number]]
          if (finishSketch && next.length >= 2) {
            handleCreateFeature({ type: 'LineString', coordinates: next })
            setMessage(`Created 3D LineString with ${next.length} vertices`)
            return []
          }
          setMessage(`Line sketch: ${next.length} pts (click "Finish Sketch" or double-click)`)
          return next
        })
        return
      }

      if (activeTool === 'create-polygon') {
        setDraftCoords(prev => {
          const next = [...prev, [lon, lat] as [number, number]]
          if (finishSketch && next.length >= 3) {
            const ring = [...next, next[0]]
            handleCreateFeature({ type: 'Polygon', coordinates: [ring] })
            setMessage(`Created 3D Polygon with ${next.length} vertices`)
            return []
          }
          setMessage(`Polygon sketch: ${next.length} pts (need ≥3, click "Finish Sketch" or double-click)`)
          return next
        })
      }
    },
    [activeTool, handleCreateFeature]
  )

  const finishDraftSketch = useCallback(() => {
    if (activeTool === 'create-line' && draftCoords.length >= 2) {
      handleCreateFeature({ type: 'LineString', coordinates: draftCoords })
      setDraftCoords([])
      setMessage('Finished 3D LineString sketch')
    } else if (activeTool === 'create-polygon' && draftCoords.length >= 3) {
      const ring = [...draftCoords, draftCoords[0]]
      handleCreateFeature({ type: 'Polygon', coordinates: [ring] })
      setDraftCoords([])
      setMessage('Finished 3D Polygon sketch')
    }
  }, [activeTool, draftCoords, handleCreateFeature])

  const zoomToLayer = useCallback(
    (layer: GISLayer) => {
      setSelectedLayer(layer.id)
      const coords: [number, number][] = []
      for (const feat of layer.data.features || []) {
        const g = feat.geometry
        if (!g) continue
        if (g.type === 'Point' && Array.isArray(g.coordinates)) {
          coords.push([Number(g.coordinates[0]), Number(g.coordinates[1])])
        } else if (g.type === 'LineString' && Array.isArray(g.coordinates)) {
          for (const pt of g.coordinates) coords.push([Number(pt[0]), Number(pt[1])])
        } else if (g.type === 'Polygon' && Array.isArray(g.coordinates?.[0])) {
          for (const pt of g.coordinates[0]) coords.push([Number(pt[0]), Number(pt[1])])
        }
      }

      if (coords.length > 0) {
        let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity
        for (const [lon, lat] of coords) {
          if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue
          if (lon < minLon) minLon = lon
          if (lat < minLat) minLat = lat
          if (lon > maxLon) maxLon = lon
          if (lat > maxLat) maxLat = lat
        }
        const cLon = Number(((minLon + maxLon) / 2).toFixed(6))
        const cLat = Number(((minLat + maxLat) / 2).toFixed(6))
        const spanDeg = Math.max(maxLon - minLon, maxLat - minLat)
        const spanMetres = spanDeg * 111320
        const alt = Math.max(250, Math.min(8000, Math.round(spanMetres * 1.8 + 250)))
        setTarget([cLat, cLon])
        setFocusTarget({ lon: cLon, lat: cLat, alt, seq: Date.now() })
        setMessage(`Zoomed to layer: ${layer.name} (${layer.data.features.length} features)`)
        return
      }

      const matchingOrtho = orthoOverlays.find(o => o.name === layer.name)
      if (matchingOrtho) {
        const cLon = Number(((matchingOrtho.west + matchingOrtho.east) / 2).toFixed(6))
        const cLat = Number(((matchingOrtho.south + matchingOrtho.north) / 2).toFixed(6))
        setTarget([cLat, cLon])
        setFocusTarget({ lon: cLon, lat: cLat, alt: 1200, seq: Date.now() })
        setMessage(`Zoomed to orthomosaic layer: ${layer.name}`)
        return
      }

      setMessage(`Layer "${layer.name}" has no spatial extent to zoom to yet`)
    },
    [orthoOverlays]
  )

  const addNewLayer = useCallback(() => {
    const idx = layers.length + 1
    const newLayer: GISLayer = {
      id: `layer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: `3D Feature Layer ${idx}`,
      visible: true,
      color: palette[layers.length % palette.length],
      opacity: 0.75,
      extrusionHeight: 40,
      elevationOffset: 0,
      scale3D: 1,
      rotationZ: 0,
      locked: false,
      category: 'Vector 3D',
      sourceFormat: 'Editable Layer',
      data: { type: 'FeatureCollection', features: [] }
    }
    commitLayers(prev => [...prev, newLayer])
    setSelectedLayer(newLayer.id)
    setActiveTab('layers')
    setMessage(`Created new layer: ${newLayer.name}`)
  }, [commitLayers, layers.length])

  const addData = useCallback(
    (name: string, data: FeatureCollection, sourceFormat = 'GeoJSON') => {
      const layer: GISLayer = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        data,
        visible: true,
        color: palette[layers.length % palette.length],
        opacity: 0.75,
        extrusionHeight: 40,
        elevationOffset: 0,
        scale3D: 1,
        rotationZ: 0,
        locked: false,
        category: 'Vector 3D',
        sourceFormat
      }
      commitLayers(old => [...old, layer])
      setSelectedLayer(layer.id)
      setActiveTab('layers')
      setMessage(`Loaded ${data.features.length} features from ${name}`)
    },
    [commitLayers, layers.length]
  )

  const registerSlpkResult = useCallback(
    (slpk: ParsedSlpkResult) => {
      if (slpk.featureCollection.features.length > 0) {
        addData(`${slpk.name} (${slpk.layerType})`, slpk.featureCollection, 'I3S SLPK')
      }
      const modelId = `slpk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const placed: Placed3DModel = {
        id: modelId,
        name: slpk.name,
        sourceName: slpk.name,
        format: 'SLPK',
        lon: slpk.centerLon,
        lat: slpk.centerLat,
        height: slpk.centerHeight,
        scale: 1,
        headingDeg: 0,
        pitchDeg: 0,
        rollDeg: 0,
        visible: true,
        vertexCount: Math.floor(slpk.meshPositions.length / 3),
        meshPositions: slpk.meshPositions,
        meshNormals: slpk.meshNormals,
        meshColors: slpk.meshColors,
        meshIndices: slpk.meshIndices
      }
      setModels3D(prev => [...prev, placed])
      setSelectedModelId(modelId)
      setSelectedFeature(null)
      setViewMode(prev => (prev === '2d' ? '3d' : prev))
      setTarget([slpk.centerLat, slpk.centerLon])
      setFocusTarget({
        lon: slpk.centerLon,
        lat: slpk.centerLat,
        alt: Math.max(250, Math.round(slpk.radiusM * 3.5)),
        seq: Date.now()
      })
      setMessage(
        `Loaded SLPK (${slpk.layerType}) · ${slpk.nodeCount} nodes · ${slpk.entriesCount} entries at ${slpk.centerLat.toFixed(5)}, ${slpk.centerLon.toFixed(5)}`
      )
    },
    [addData]
  )

  async function handleUpload(file?: File) {
    if (!file) return
    setIsBusy(true)
    setMessage(`Processing ${file.name}...`)
    try {
      const buffer = await file.arrayBuffer()
      if (file.name.toLowerCase().endsWith('.slpk')) {
        try {
          const res = await runWorker<Extract<WorkerResponse, { type: 'parse-file'; ok: true }>>({
            type: 'parse-file',
            fileName: file.name,
            buffer
          })
          if (res.slpk) {
            registerSlpkResult(res.slpk)
            return
          }
        } catch {
          // Fallback to main thread parser
        }
        const slpkDirect = await parseSlpkBuffer(file.name, buffer)
        registerSlpkResult(slpkDirect)
        return
      }

      let items: Array<{ name: string; data: FeatureCollection; sourceFormat: string }>
      try {
        const res = await runWorker<Extract<WorkerResponse, { type: 'parse-file'; ok: true }>>({
          type: 'parse-file',
          fileName: file.name,
          buffer
        })
        items = res.collections
      } catch {
        items = await parseSpatialBuffer(file.name, buffer)
      }
      items.forEach(item => addData(item.name, item.data, item.sourceFormat))
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Tidak dapat membaca fail.')
    } finally {
      setIsBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  async function exportGeoJson() {
    if (!active) return
    const pretty = active.data.features.length <= 2000
    try {
      const res = await runWorker<Extract<WorkerResponse, { type: 'export-geojson'; ok: true }>>({
        type: 'export-geojson',
        name: active.name,
        data: active.data,
        pretty
      })
      const blob = new Blob([res.jsonText], { type: 'application/geo+json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = res.fileName
      a.click()
      URL.revokeObjectURL(url)
      setMessage(`Exported ${res.fileName}`)
      return
    } catch {
      const blob = new Blob([JSON.stringify(active.data, null, pretty ? 2 : 0)], {
        type: 'application/geo+json'
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${active.name.replace(/\s+/g, '_')}.geojson`
      a.click()
      URL.revokeObjectURL(url)
      setMessage(`Exported ${active.name} (.geojson)`)
    }
  }

  function downloadModelObj(model: Placed3DModel) {
    if (!model.objText) return
    const blob = new Blob([model.objText], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = model.name.toLowerCase().endsWith('.obj') ? model.name : `${model.name}.obj`
    a.click()
    URL.revokeObjectURL(url)
    setMessage(`Exported ${model.name} (OBJ)`)
  }

  function searchCoordinates() {
    const parts = query.split(/[,\s]+/).filter(Boolean).map(Number)
    if (parts.length < 2 || parts.some(n => !Number.isFinite(n))) {
      setMessage(
        projection === 'EPSG:4395'
          ? 'Masukkan Easting, Northing (m) atau Lat, Lon (cth: 5.414, 100.329).'
          : 'Enter latitude, longitude (e.g. 5.4140, 100.3290).'
      )
      return
    }
    const [a, b] = parts
    if (projection === 'EPSG:4395' && (Math.abs(a) > 180 || Math.abs(b) > 90)) {
      const [lng, lat] = kertauPinangToLonLat(a, b)
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        setMessage('Koordinat Kertau Pinang Grid di luar julat sah.')
        return
      }
      setTarget([lat, lng])
      setFocusTarget({ lon: lng, lat, alt: 900, seq: Date.now() })
      setMessage(`Located E ${a.toFixed(2)}m, N ${b.toFixed(2)}m (${lat.toFixed(5)}, ${lng.toFixed(5)})`)
      return
    }

    const [lat, lng] = [a, b]
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      setMessage('Coordinates are outside valid latitude/longitude ranges.')
      return
    }
    setTarget([lat, lng])
    setFocusTarget({ lon: lng, lat, alt: 900, seq: Date.now() })
    setMessage(`Located ${formatCoordForProjection(lat, lng, projection)}`)
  }

  const editTools: { id: EditorTool; label: string; icon: any }[] = [
    { id: 'explore', label: 'Explore', icon: Compass },
    { id: 'select', label: 'Select', icon: MousePointer },
    { id: 'move', label: 'Move', icon: Move },
    { id: 'extrude', label: 'Extrude', icon: ArrowUpFromLine },
    { id: 'scale', label: 'Scale', icon: Maximize2 },
    { id: 'rotate', label: 'Rotate', icon: RotateCw },
    { id: 'create-point', label: '+ Point', icon: PlusCircle },
    { id: 'create-line', label: '+ Line', icon: PlusCircle },
    { id: 'create-polygon', label: '+ Polygon', icon: PlusCircle }
  ]

  return (
    <div className="h-screen min-h-[680px] flex flex-col bg-[#e2e8f0] select-none">
      <header className="bg-[#161e29] text-white border-b border-slate-700/80 z-[1000]">
        <div className="h-[46px] flex items-center justify-between px-3">
          <div className="flex items-center gap-2.5">
            <button
              className="lg:hidden p-1 text-slate-300 hover:text-white"
              onClick={() => setMobileMenu(!mobileMenu)}
            >
              <Menu size={18} />
            </button>
            <div className="w-7 h-7 rounded bg-[#0079c1] grid place-items-center shadow-xs">
              <Plane size={16} />
            </div>
            <div>
              <div className="font-semibold text-[13px] tracking-wide leading-tight flex items-center gap-1.5">
                <span>Setcom</span>
                <span className="text-sky-300">GIS Portal</span>
                <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  <Sparkles size={9} /> Native OBJ
                </span>
              </div>
              <div className="text-[9px] text-slate-400 tracking-[.12em] uppercase">
                2D/3D Mapping &amp; Mesh Editor
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={handleUndo}
              disabled={!canUndo}
              title="Undo"
              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-slate-200"
            >
              <Undo2 size={14} />
            </button>
            <button
              onClick={handleRedo}
              disabled={!canRedo}
              title="Redo"
              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-slate-200"
            >
              <Redo2 size={14} />
            </button>

            <div className="h-4 w-[1px] bg-slate-700 mx-1" />

            <div className="flex rounded bg-slate-800 p-0.5 border border-slate-700">
              <button
                onClick={() => setViewMode('2d')}
                className={`px-2.5 py-1 rounded text-[11px] flex items-center gap-1 ${
                  viewMode === '2d' ? 'bg-[#0079c1] text-white font-medium' : 'text-slate-300 hover:text-white'
                }`}
              >
                <Map size={12} /> 2D
              </button>
              <button
                onClick={() => setViewMode('3d')}
                className={`px-2.5 py-1 rounded text-[11px] flex items-center gap-1 ${
                  viewMode === '3d' ? 'bg-[#0079c1] text-white font-medium' : 'text-slate-300 hover:text-white'
                }`}
              >
                <Globe2 size={12} /> 3D Scene
              </button>
              <button
                onClick={() => setViewMode('split')}
                className={`px-2.5 py-1 rounded text-[11px] flex items-center gap-1 ${
                  viewMode === 'split' ? 'bg-[#0079c1] text-white font-medium' : 'text-slate-300 hover:text-white'
                }`}
              >
                <Columns2 size={12} /> Split
              </button>
            </div>

            <button
              disabled={isBusy}
              onClick={() => (viewMode === '2d' ? inputRef.current : assetInputRef.current)?.click()}
              className="ml-1 flex items-center gap-1.5 bg-[#0079c1] hover:bg-[#00639e] disabled:opacity-50 px-2.5 py-1.5 rounded text-[11px] font-semibold"
            >
              <Upload size={13} />
              {viewMode === '2d' ? 'Add Data / SLPK' : 'Add OBJ / SLPK / 3D'}
            </button>
            <input
              ref={inputRef}
              type="file"
              accept=".zip,.geojson,.json,.slpk"
              className="hidden"
              onChange={e => handleUpload(e.target.files?.[0])}
            />
            <input
              ref={assetInputRef}
              type="file"
              accept=".tif,.tiff,.glb,.gltf,.obj,.mtl,.slpk,.png,.jpg,.jpeg"
              multiple
              className="hidden"
              onChange={e => {
                const picked = Array.from(e.target.files || [])
                if (picked.length > 0) {
                  const slpkFile = picked.find(f => f.name.toLowerCase().endsWith('.slpk'))
                  const otherFiles = picked.filter(f => !f.name.toLowerCase().endsWith('.slpk'))
                  if (slpkFile) {
                    void handleUpload(slpkFile)
                  }
                  if (otherFiles.length > 0) {
                    setAssetFiles(otherFiles)
                  }
                }
                if (assetInputRef.current) assetInputRef.current.value = ''
              }}
            />
          </div>
        </div>

        <div className="h-[38px] bg-[#222d3b] border-t border-slate-700/70 px-3 flex items-center justify-between gap-2 overflow-x-auto">
          <div className="flex items-center gap-1">
            <span className="text-[10px] uppercase tracking-wider text-slate-400 mr-1 font-semibold">Edit:</span>
            {editTools.map(tool => {
              const Icon = tool.icon
              const isActive = activeTool === tool.id
              return (
                <button
                  key={tool.id}
                  onClick={() => {
                    setActiveTool(tool.id)
                    if (tool.id !== 'create-line' && tool.id !== 'create-polygon') {
                      setDraftCoords([])
                    }
                    setMessage(`Tool: ${tool.label}`)
                  }}
                  className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 transition ${
                    isActive
                      ? 'bg-sky-500/25 text-sky-200 border border-sky-400/60 font-semibold'
                      : 'text-slate-300 hover:bg-slate-700/70 border border-transparent'
                  }`}
                >
                  <Icon size={12} />
                  {tool.label}
                </button>
              )
            })}

            {draftCoords.length > 0 && (
              <button
                onClick={finishDraftSketch}
                className="ml-1.5 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-semibold flex items-center gap-1"
              >
                <CheckCircle2 size={11} /> Finish Sketch ({draftCoords.length} pts)
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                const next: PerformanceMode = performanceMode === 'balanced' ? 'performance' : 'balanced'
                setPerformanceMode(next)
                setMessage(
                  next === 'performance'
                    ? '3D Fast Mode ON · Lower render scale & FXAA off for heavy 3D layers'
                    : '3D Balanced Mode ON · Full render resolution & FXAA'
                )
              }}
              className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 border ${
                performanceMode === 'performance'
                  ? 'bg-amber-700/80 text-white border-amber-400/60 font-semibold'
                  : 'bg-slate-800 text-slate-300 border-slate-600 hover:bg-slate-700'
              }`}
              title="Toggle 3D Fast Mode for heavy 3D layers"
            >
              {performanceMode === 'performance' ? '3D Fast' : '3D Quality'}
            </button>

            <button
              type="button"
              onClick={() => {
                const next: ProjectionCode = projection === 'EPSG:4395' ? 'EPSG:4326' : 'EPSG:4395'
                setProjection(next)
                setMessage(
                  next === 'EPSG:4395'
                    ? 'Projection switched to Kertau Pinang Grid (EPSG:4395)'
                    : 'Projection switched to WGS 84 (EPSG:4326)'
                )
              }}
              className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 border ${
                projection === 'EPSG:4395'
                  ? 'bg-sky-700/80 text-white border-sky-400/60 font-semibold'
                  : 'bg-slate-800 text-slate-300 border-slate-600 hover:bg-slate-700'
              }`}
              title="Toggle Kertau Pinang Grid (EPSG:4395) / WGS 84 (EPSG:4326)"
            >
              {projection === 'EPSG:4395' ? 'Kertau Pinang (4395)' : 'WGS 84 (4326)'}
            </button>

            <button
              onClick={() => setBasemapEnabled(prev => !prev)}
              className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 border ${
                basemapEnabled
                  ? 'bg-emerald-700/80 text-white border-emerald-500/60 font-medium'
                  : 'bg-slate-800 text-slate-400 border-slate-600'
              }`}
              title="Toggle Basemap On / Off"
            >
              {basemapEnabled ? <Eye size={12} /> : <EyeOff size={12} />}
              Basemap {basemapEnabled ? 'ON' : 'OFF'}
            </button>

            {basemapEnabled && (
              <select
                value={basemapStyle}
                onChange={e => setBasemapStyle(e.target.value as BasemapStyle)}
                className="bg-slate-800 text-slate-100 border border-slate-600 rounded px-2 py-1 text-[11px] outline-none"
              >
                <option value="world-hillshade">World Hillshade</option>
                <option value="world-imagery">World Imagery</option>
              </select>
            )}

            <button
              onClick={() =>
                setStreetView(prev => {
                  const nextEnabled = !prev.enabled
                  const anchorLon = selectedModel ? selectedModel.lon : 101.505
                  const anchorLat = selectedModel ? selectedModel.lat : 3.138
                  setMessage(
                    nextEnabled
                      ? 'Street View 3D ON · Shift+Click 3D scene to move camera'
                      : 'Street View 3D OFF'
                  )
                  return {
                    ...prev,
                    enabled: nextEnabled,
                    lon: nextEnabled ? anchorLon : prev.lon,
                    lat: nextEnabled ? anchorLat : prev.lat
                  }
                })
              }
              className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 border ${
                streetView.enabled
                  ? 'bg-amber-600 text-white border-amber-400 font-semibold'
                  : 'bg-slate-800 text-slate-200 border-slate-600 hover:bg-slate-700'
              }`}
              title="Earth Pro 3D Street View"
            >
              <Navigation size={12} /> Street View 3D
            </button>

            <select
              value={scenePreset}
              onChange={e => setScenePreset(e.target.value as ScenePreset)}
              className="bg-slate-800 text-slate-100 border border-slate-600 rounded px-2 py-1 text-[11px] outline-none"
            >
              <option value="3d-scene">3D Scene</option>
              <option value="orthomosaic">Orthomosaic</option>
              <option value="terrain-dtm">Terrain DTM (1.75×)</option>
            </select>

            <button
              onClick={exportGeoJson}
              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] text-slate-200 flex items-center gap-1"
            >
              <Download size={12} /> GeoJSON
            </button>

            <button
              onClick={() => setRightPaneOpen(v => !v)}
              className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 border ${
                rightPaneOpen
                  ? 'bg-[#0079c1] text-white border-sky-400'
                  : 'bg-slate-800 text-slate-300 border-slate-600'
              }`}
            >
              <Sliders size={12} /> Inspector
            </button>
          </div>
        </div>
      </header>

      <div className="flex flex-1 min-h-0 relative">
        <aside
          className={`${
            mobileMenu ? 'flex' : 'hidden'
          } lg:flex w-[285px] shrink-0 bg-[#f8fafc] border-r border-slate-300 flex-col z-[900] absolute lg:relative inset-y-0 left-0 shadow-lg lg:shadow-none`}
        >
          <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
            <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">Contents</span>
            <button
              onClick={addNewLayer}
              className="text-[10px] bg-white hover:bg-sky-50 border border-slate-300 text-sky-800 font-semibold px-2 py-0.5 rounded flex items-center gap-1"
            >
              <FolderPlus size={11} /> New Layer
            </button>
          </div>

          <div className="grid grid-cols-3 border-b border-slate-200 bg-white">
            {(
              [
                { id: 'layers', label: 'Layers', icon: Layers3 },
                { id: 'table', label: 'Table', icon: Table2 },
                { id: 'analytics', label: 'Stats', icon: BarChart3 }
              ] as const
            ).map(t => (
              <button
                key={t.id}
                onClick={() => {
                  setActiveTab(t.id)
                  setMobileMenu(false)
                }}
                className={`py-2 text-[11px] flex items-center justify-center gap-1 border-b-2 ${
                  activeTab === t.id
                    ? 'text-[#0079c1] border-[#0079c1] font-semibold bg-sky-50/40'
                    : 'text-slate-500 border-transparent hover:text-slate-700'
                }`}
              >
                <t.icon size={13} />
                {t.label}
              </button>
            ))}
          </div>

          {activeTab === 'layers' && (
            <div className="p-2.5 flex-1 overflow-auto space-y-2">
              {layers.map(layer => {
                const isSelected = selectedLayer === layer.id
                return (
                  <div
                    key={layer.id}
                    className={`p-2 rounded border transition ${
                      isSelected
                        ? 'border-sky-500 bg-sky-50/70'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className="w-3 h-3 rounded-xs shrink-0 border border-black/20"
                        style={{ background: layer.color }}
                      />
                      <button
                        className="text-xs font-semibold text-slate-800 flex-1 text-left truncate"
                        onClick={() => {
                          setSelectedLayer(layer.id)
                          setRightPaneOpen(true)
                          setRightTab('symbology')
                        }}
                      >
                        {layer.name}
                      </button>
                      <button
                        type="button"
                        title="Zoom to layer"
                        onClick={() => zoomToLayer(layer)}
                        className="text-sky-700 hover:text-sky-900 p-0.5"
                      >
                        <LocateFixed size={12} />
                      </button>
                      <button
                        title={layer.locked ? 'Unlock layer' : 'Lock layer'}
                        onClick={() =>
                          commitLayers(old =>
                            old.map(l => (l.id === layer.id ? { ...l, locked: !l.locked } : l))
                          )
                        }
                        className="text-slate-400 hover:text-slate-700 p-0.5"
                      >
                        {layer.locked ? (
                          <Lock size={12} className="text-amber-600" />
                        ) : (
                          <Unlock size={12} />
                        )}
                      </button>
                      <button
                        title="Toggle visibility"
                        onClick={() =>
                          commitLayers(old =>
                            old.map(l => (l.id === layer.id ? { ...l, visible: !l.visible } : l))
                          )
                        }
                        className="p-0.5"
                      >
                        {layer.visible ? (
                          <Eye size={14} className="text-sky-700" />
                        ) : (
                          <EyeOff size={14} className="text-slate-300" />
                        )}
                      </button>
                      <button
                        title="Remove layer"
                        onClick={() => {
                          commitLayers(old => old.filter(l => l.id !== layer.id))
                          if (selectedLayer === layer.id) {
                            setSelectedLayer(layers.find(l => l.id !== layer.id)?.id || '')
                          }
                        }}
                        className="text-slate-400 hover:text-red-600 p-0.5"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-slate-500 pl-4 mt-1">
                      <span>{layer.data.features.length} features</span>
                      <span>Extrude {layer.extrusionHeight}m</span>
                    </div>
                  </div>
                )
              })}

              {models3D.length > 0 && (
                <div className="pt-2 border-t border-slate-200 space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-bold uppercase text-slate-500 tracking-wider">
                      3D Models ({models3D.length})
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          const anyVisible = models3D.some(item => item.visible)
                          const nextVis = !anyVisible
                          setModels3D(prev => prev.map(item => ({ ...item, visible: nextVis })))
                          setMessage(
                            nextVis
                              ? `Shown all ${models3D.length} 3D model(s)`
                              : `Hidden all ${models3D.length} 3D model(s)`
                          )
                        }}
                        className="text-[9px] px-1.5 py-0.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 font-medium flex items-center gap-0.5"
                      >
                        {models3D.some(item => item.visible) ? (
                          <>
                            <EyeOff size={10} /> Hide All
                          </>
                        ) : (
                          <>
                            <Eye size={10} /> Show All
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const count = models3D.length
                          setModels3D([])
                          setSelectedModelId(null)
                          setMessage(`Cleared all ${count} 3D model(s) from scene`)
                        }}
                        className="text-[9px] px-1.5 py-0.5 rounded bg-white hover:bg-red-50 border border-red-200 text-red-600 font-medium flex items-center gap-0.5"
                      >
                        <Trash2 size={10} /> Clear All
                      </button>
                    </div>
                  </div>
                  {models3D.map(m => (
                    <div
                      key={m.id}
                      onClick={() => {
                        setSelectedModelId(m.id)
                        setSelectedFeature(null)
                        setRightPaneOpen(true)
                        setRightTab('modify')
                        setFocusTarget({ lon: m.lon, lat: m.lat, alt: 450, seq: Date.now() })
                      }}
                      className={`p-2 rounded border cursor-pointer ${
                        selectedModelId === m.id
                          ? 'border-amber-500 bg-amber-50/70'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold text-slate-800 truncate">{m.name}</span>
                        {m.format === 'OBJ' && (
                          <span className="text-[9px] px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 font-semibold">
                            OBJ
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        Scale {m.scale.toFixed(2)}× · Elev {m.height.toFixed(0)}m
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {orthoOverlays.length > 0 && (
                <div className="pt-2 border-t border-slate-200 space-y-1.5">
                  <div className="text-[10px] font-bold uppercase text-slate-500 tracking-wider">
                    Orthomosaics ({orthoOverlays.length})
                  </div>
                  {orthoOverlays.map(o => (
                    <div key={o.id} className="p-2 rounded border border-slate-200 bg-white flex items-center justify-between gap-1.5">
                      <span className="text-xs font-semibold text-slate-800 truncate">{o.name}</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setOrthoOverlays(prev =>
                              prev.map(item => (item.id === o.id ? { ...item, visible: !item.visible } : item))
                            )
                          }
                          className="p-0.5"
                        >
                          {o.visible ? <Eye size={13} className="text-sky-700" /> : <EyeOff size={13} className="text-slate-300" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => setOrthoOverlays(prev => prev.filter(item => item.id !== o.id))}
                          className="text-slate-400 hover:text-red-600 p-0.5"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <button
                disabled={isBusy}
                onClick={() => inputRef.current?.click()}
                className="w-full border border-dashed border-slate-300 bg-white rounded p-2.5 text-[11px] text-slate-600 hover:bg-sky-50/50 hover:border-sky-400 disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                <FileUp size={14} /> {isBusy ? 'Importing...' : 'Import Shapefile ZIP / GeoJSON / SLPK'}
              </button>
            </div>
          )}

          {activeTab === 'table' && (
            <div className="flex-1 overflow-auto p-2.5">
              <div className="text-[10px] font-bold text-slate-500 uppercase mb-1.5">Attribute Table</div>
              <select
                value={active?.id || ''}
                onChange={e => setSelectedLayer(e.target.value)}
                className="w-full border border-slate-300 bg-white rounded p-1.5 text-xs mb-2.5"
              >
                {layers.map(l => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
              {features.length === 0 ? (
                <p className="text-xs text-slate-400">No features in this layer.</p>
              ) : (
                features.map((f, i) => {
                  const isSel = selectedFeature?.layerId === active?.id && selectedFeature?.featureIndex === i
                  return (
                    <div
                      key={i}
                      onClick={() => {
                        if (!active) return
                        setSelectedFeature({ layerId: active.id, featureIndex: i })
                        setSelectedModelId(null)
                      }}
                      className={`border rounded p-2 mb-1.5 cursor-pointer ${
                        isSel ? 'border-amber-500 bg-amber-50/60' : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-[10px] font-bold text-sky-800 mb-1">
                        FEATURE #{i + 1} · {f.geometry?.type}
                      </div>
                      {Object.entries(f.properties || {}).map(([k, v]) => (
                        <div
                          key={k}
                          className="flex justify-between gap-2 text-[10px] py-0.5 border-t border-slate-100"
                        >
                          <span className="text-slate-500 truncate">{k}</span>
                          <span className="text-slate-800 font-medium text-right break-all">
                            {String(v ?? '')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )
                })
              )}
            </div>
          )}

          {activeTab === 'analytics' && (
            <div className="flex-1 overflow-auto p-2.5">
              <div className="text-[10px] font-bold text-slate-500 uppercase mb-2">Workspace Metrics</div>
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-sky-50 border border-sky-200 p-2.5 rounded">
                  <div className="text-[10px] text-sky-800">Layers</div>
                  <div className="text-xl font-bold text-slate-800">{layers.length}</div>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 p-2.5 rounded">
                  <div className="text-[10px] text-emerald-800">Features</div>
                  <div className="text-xl font-bold text-slate-800">{totalFeatures}</div>
                </div>
              </div>
              <div className="mt-4 text-[11px] font-semibold text-slate-700 mb-2">Geometry Types</div>
              {Object.entries(geometryCounts).map(([k, v]) => (
                <div key={k} className="mb-2.5">
                  <div className="flex justify-between text-[11px] mb-1">
                    <span>{k}</span>
                    <b>{v}</b>
                  </div>
                  <div className="h-2 bg-slate-200 rounded overflow-hidden">
                    <div
                      className="h-full bg-[#0079c1]"
                      style={{ width: `${totalFeatures ? (100 * v) / totalFeatures : 0}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="border-t border-slate-200 bg-slate-100 px-3 py-1.5 text-[10px] text-slate-500 flex justify-between">
            <span>DroneOps Pro</span>
            <span>{projection === 'EPSG:4395' ? 'Kertau Pinang · EPSG:4395' : 'EPSG:4326'}</span>
          </div>
        </aside>

        <main className="flex-1 min-w-0 flex flex-col">
          <div className="h-[40px] bg-white border-b border-slate-300 flex items-center justify-between px-3 gap-2 z-[500]">
            <div className="flex items-center gap-1.5 text-xs text-slate-600 truncate">
              <Globe2 size={14} className="text-[#0079c1] shrink-0" />
              <span className="font-semibold text-slate-800">
                {viewMode === '3d' ? '3D Scene' : viewMode === '2d' ? '2D Map' : 'Split View'}
              </span>
              <ChevronDown size={12} className="text-slate-400" />
              <span className="hidden sm:inline text-slate-400 truncate">{active?.name || 'No Layer'}</span>
            </div>

            <div className="flex items-center gap-1.5">
              <div className="relative hidden sm:block">
                <Search size={13} className="absolute left-2 top-2 text-slate-400" />
                <input
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && searchCoordinates()}
                  placeholder="Lat, Lon (e.g. 3.138, 101.505)"
                  className="w-[180px] md:w-[205px] border border-slate-300 rounded pl-7 pr-2 py-1 text-[11px] outline-none focus:border-[#0079c1]"
                />
              </div>
              <button
                onClick={searchCoordinates}
                className="bg-slate-700 hover:bg-slate-800 text-white px-2.5 py-1 rounded text-[11px] font-medium"
              >
                Go
              </button>
              {viewMode !== '2d' && (
                <button
                  onClick={() => assetInputRef.current?.click()}
                  className="bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-700 px-2.5 py-1 rounded text-[11px] flex items-center gap-1"
                >
                  <Box size={12} /> OBJ / SLPK / GLB / TIFF
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 relative min-h-0 bg-slate-900 flex">
            <div
              className={`${
                viewMode === '2d'
                  ? 'w-full h-full block'
                  : viewMode === 'split'
                    ? 'w-1/2 h-full border-r border-slate-700 block'
                    : 'hidden'
              } relative`}
            >
              <MapCanvas
                layers={layers}
                orthoOverlays={orthoOverlays}
                onMeasure={setMessage}
                target={target}
                activeTool={activeTool}
                selectedFeature={selectedFeature}
                onSelectFeature={sel => {
                  setSelectedFeature(sel)
                  setSelectedModelId(null)
                }}
                onCreateFeature={handleCreateFeature}
                basemapEnabled={basemapEnabled}
                basemapStyle={basemapStyle}
                performanceMode={performanceMode}
                projection={projection}
              />
              <div className="absolute top-3 left-3 z-[500] bg-white/95 border border-slate-300 rounded px-2.5 py-1.5 text-[10px] text-slate-700 flex items-center gap-1.5">
                <MapPin size={12} className="text-[#0079c1]" />{' '}
                {basemapEnabled
                  ? basemapStyle === 'world-imagery'
                    ? 'Esri World Imagery'
                    : 'ArcGIS World Hillshade'
                  : 'Basemap OFF'}{' '}
                <span className="text-slate-300">|</span> {projection === 'EPSG:4395' ? 'Kertau Pinang Grid (EPSG:4395)' : 'WGS 84 (EPSG:4326)'}
              </div>
              {viewMode === 'split' && (
                <div className="absolute top-2 right-2 z-[500] bg-slate-900/85 text-white text-[10px] px-2 py-0.5 rounded">
                  2D Map
                </div>
              )}
              <div className="absolute bottom-3 left-3 z-[500] bg-white/95 border border-slate-300 rounded px-2.5 py-1.5 text-[10px] text-slate-700 flex items-center gap-1.5">
                <Ruler size={12} /> Draw polyline / polygon / point to measure &amp; create features
              </div>
            </div>

            <div
              className={`${
                viewMode === '3d'
                  ? 'w-full h-full block'
                  : viewMode === 'split'
                    ? 'w-1/2 h-full block'
                    : 'hidden'
              } relative`}
            >
              <CesiumViewer
                files={assetFiles}
                layers={layers}
                models3D={models3D}
                selectedModelId={selectedModelId}
                onSelectModel={id => {
                  setSelectedModelId(id)
                  if (id) setSelectedFeature(null)
                }}
                onAdd3DModel={m => setModels3D(prev => [...prev, m])}
                onAddOrthoOverlay={o => setOrthoOverlays(prev => [...prev, o])}
                onUpdate3DModel={(id, patch) =>
                  setModels3D(prev =>
                    prev.map(m => {
                      if (m.id !== id) return m
                      return {
                        ...m,
                        height:
                          patch.height !== undefined
                            ? Math.max(0, Number((m.height + patch.height).toFixed(1)))
                            : m.height,
                        scale:
                          patch.scale !== undefined
                            ? Math.max(0.05, Number((m.scale + patch.scale).toFixed(2)))
                            : m.scale,
                        headingDeg:
                          patch.headingDeg !== undefined
                            ? Number(((m.headingDeg + patch.headingDeg) % 360).toFixed(1))
                            : m.headingDeg,
                        lon: patch.lon ?? m.lon,
                        lat: patch.lat ?? m.lat,
                        pitchDeg: patch.pitchDeg ?? m.pitchDeg,
                        rollDeg: patch.rollDeg ?? m.rollDeg,
                        visible: patch.visible ?? m.visible
                      }
                    })
                  )
                }
                activeTool={activeTool}
                scenePreset={scenePreset}
                basemapEnabled={basemapEnabled}
                basemapStyle={basemapStyle}
                performanceMode={performanceMode}
                projection={projection}
                streetView={streetView}
                onUpdateStreetView={patch => setStreetView(prev => ({ ...prev, ...patch }))}
                selectedFeature={selectedFeature}
                onSelectFeature={sel => {
                  setSelectedFeature(sel)
                  if (sel) setSelectedModelId(null)
                }}
                onTransformFeature={handleTransformFeature}
                onCreateFeatureAt={handleCreateFeatureAt3D}
                focusTarget={focusTarget}
                onStatus={setMessage}
              />
              {viewMode === 'split' && (
                <div className="absolute top-2 left-2 z-[500] bg-slate-900/85 text-white text-[10px] px-2 py-0.5 rounded">
                  3D Scene
                </div>
              )}
              <div className="absolute bottom-3 left-3 z-[500] max-w-[390px] bg-slate-950/85 border border-slate-700/70 text-slate-100 rounded px-3 py-2 text-[10px] leading-relaxed pointer-events-none">
                <b className="text-sky-300">3D Editor</b> · Active:{' '}
                <span className="uppercase font-semibold">{activeTool}</span>
                <br />
                Select 3D features/models and drag to <b>Move</b>, <b>Extrude</b>, <b>Scale</b>, or{' '}
                <b>Rotate</b>, or click globe to place <b>+ Point / + Line / + Polygon</b>.
              </div>
            </div>

            {streetView.enabled && (
              <div className="absolute top-3 right-3 z-[600] w-[245px] bg-slate-950/90 text-slate-100 border border-amber-500/50 rounded-md p-2.5 shadow-lg text-[10px] space-y-2">
                <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
                  <span className="font-semibold text-amber-300 flex items-center gap-1">
                    <Navigation size={12} /> Street View 3D (Earth Pro)
                  </span>
                  <button
                    onClick={() => setStreetView(prev => ({ ...prev, enabled: false }))}
                    className="text-slate-400 hover:text-white"
                  >
                    <X size={12} />
                  </button>
                </div>
                <div className="text-[9px] text-slate-400 font-mono">
                  {streetView.lat.toFixed(5)}, {streetView.lon.toFixed(5)} · Alt {streetView.altitudeM}m
                </div>
                <div>
                  <div className="flex justify-between">
                    <span>Heading</span>
                    <span className="font-mono">{streetView.headingDeg}°</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={360}
                    step={5}
                    value={streetView.headingDeg}
                    onChange={e =>
                      setStreetView(prev => ({ ...prev, headingDeg: Number(e.target.value) }))
                    }
                    className="w-full accent-amber-500"
                  />
                </div>
                <div>
                  <div className="flex justify-between">
                    <span>Pitch</span>
                    <span className="font-mono">{streetView.pitchDeg}°</span>
                  </div>
                  <input
                    type="range"
                    min={-85}
                    max={45}
                    step={2}
                    value={streetView.pitchDeg}
                    onChange={e =>
                      setStreetView(prev => ({ ...prev, pitchDeg: Number(e.target.value) }))
                    }
                    className="w-full accent-amber-500"
                  />
                </div>
                <div>
                  <div className="flex justify-between">
                    <span>Camera Height</span>
                    <span className="font-mono">{streetView.altitudeM}m</span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={150}
                    step={2}
                    value={streetView.altitudeM}
                    onChange={e =>
                      setStreetView(prev => ({ ...prev, altitudeM: Number(e.target.value) }))
                    }
                    className="w-full accent-amber-500"
                  />
                </div>
                <div className="grid grid-cols-3 gap-1 pt-0.5">
                  <button
                    onClick={() => {
                      const rad = (streetView.headingDeg * Math.PI) / 180
                      setStreetView(prev => ({
                        ...prev,
                        lon: Number((prev.lon + Math.sin(rad) * 0.00025).toFixed(6)),
                        lat: Number((prev.lat + Math.cos(rad) * 0.00025).toFixed(6))
                      }))
                    }}
                    className="py-1 rounded bg-slate-800 hover:bg-slate-700 font-medium"
                  >
                    Step +
                  </button>
                  <button
                    onClick={() => {
                      const rad = (streetView.headingDeg * Math.PI) / 180
                      setStreetView(prev => ({
                        ...prev,
                        lon: Number((prev.lon - Math.sin(rad) * 0.00025).toFixed(6)),
                        lat: Number((prev.lat - Math.cos(rad) * 0.00025).toFixed(6))
                      }))
                    }}
                    className="py-1 rounded bg-slate-800 hover:bg-slate-700 font-medium"
                  >
                    Step -
                  </button>
                  <button
                    onClick={() =>
                      setFocusTarget({
                        lon: streetView.lon,
                        lat: streetView.lat,
                        alt: 900,
                        seq: Date.now()
                      })
                    }
                    className="py-1 rounded bg-sky-700 hover:bg-sky-600 font-medium"
                  >
                    Overview
                  </button>
                </div>
                <div className="text-[9px] text-slate-400">
                  Tip: <b>Shift + Click</b> on 3D globe to move Street View point.
                </div>
              </div>
            )}

            {target && (
              <div className="absolute top-3 right-3 z-[500] bg-white border border-slate-300 rounded shadow px-2.5 py-1.5 text-[10px] font-mono">
                {formatCoordForProjection(target[0], target[1], projection)}
              </div>
            )}
          </div>

          <footer className="h-7 bg-[#161e29] text-slate-300 border-t border-slate-700 flex items-center justify-between px-3 text-[10px]">
            <span className="truncate">{message}</span>
            <span className="hidden sm:block text-slate-400">
              {activeTool.toUpperCase()} · {totalFeatures} features · {models3D.length} 3D models
            </span>
          </footer>
        </main>

        {rightPaneOpen && (
          <aside className="w-[300px] shrink-0 bg-[#f8fafc] border-l border-slate-300 flex flex-col z-[850] overflow-y-auto">
            <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">Properties</span>
              <button
                onClick={() => setRightPaneOpen(false)}
                className="text-slate-500 hover:text-slate-800 p-0.5"
              >
                <X size={13} />
              </button>
            </div>

            <div className="grid grid-cols-2 border-b border-slate-200 bg-white">
              <button
                onClick={() => setRightTab('modify')}
                className={`py-2 text-[11px] border-b-2 ${
                  rightTab === 'modify'
                    ? 'border-[#0079c1] text-[#0079c1] font-semibold bg-sky-50/40'
                    : 'border-transparent text-slate-500'
                }`}
              >
                Modify Feature
              </button>
              <button
                onClick={() => setRightTab('symbology')}
                className={`py-2 text-[11px] border-b-2 ${
                  rightTab === 'symbology'
                    ? 'border-[#0079c1] text-[#0079c1] font-semibold bg-sky-50/40'
                    : 'border-transparent text-slate-500'
                }`}
              >
                Layer Editor
              </button>
            </div>

            {rightTab === 'modify' && (
              <div className="p-3 space-y-3 text-xs">
                {selectedModel && (
                  <div className="p-2.5 rounded bg-white border border-amber-300 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase text-amber-800">3D Mesh (Native OBJ)</span>
                      <button
                        onClick={() => downloadModelObj(selectedModel)}
                        className="text-[10px] bg-sky-700 text-white px-2 py-0.5 rounded flex items-center gap-1"
                      >
                        <Download size={10} /> OBJ
                      </button>
                    </div>
                    <div className="font-semibold text-slate-800">{selectedModel.name}</div>
                    {selectedModel.vertexCount !== undefined && (
                      <div className="text-[10px] text-slate-500">
                        Vertices: {selectedModel.vertexCount.toLocaleString()}
                      </div>
                    )}
                    <div className="text-[10px] font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded p-1.5">
                      {(() => {
                        const [e, n] = lonLatToKertauPinang(selectedModel.lon, selectedModel.lat)
                        return `E ${e.toFixed(2)}m · N ${n.toFixed(2)}m · Z ${selectedModel.height.toFixed(1)}m`
                      })()}
                    </div>

                    <div>
                      <div className="flex justify-between text-[10px]">
                        <span>Scale</span>
                        <span className="font-mono">{selectedModel.scale.toFixed(2)}×</span>
                      </div>
                      <input
                        type="range"
                        min={0.1}
                        max={20}
                        step={0.1}
                        value={selectedModel.scale}
                        onChange={e => {
                          const val = Number(e.target.value)
                          setModels3D(prev => prev.map(m => (m.id === selectedModel.id ? { ...m, scale: val } : m)))
                        }}
                        className="w-full accent-[#0079c1]"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[10px]">
                        <span>Elevation (m)</span>
                        <span className="font-mono">{selectedModel.height.toFixed(0)} m</span>
                      </div>
                      <input
                        type="range"
                        min={-100}
                        max={500}
                        step={5}
                        value={selectedModel.height}
                        onChange={e => {
                          const val = Number(e.target.value)
                          setModels3D(prev => prev.map(m => (m.id === selectedModel.id ? { ...m, height: val } : m)))
                        }}
                        className="w-full accent-[#0079c1]"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between text-[10px]">
                        <span>Heading (°)</span>
                        <span className="font-mono">{selectedModel.headingDeg.toFixed(0)}°</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={360}
                        step={5}
                        value={selectedModel.headingDeg}
                        onChange={e => {
                          const val = Number(e.target.value)
                          setModels3D(prev => prev.map(m => (m.id === selectedModel.id ? { ...m, headingDeg: val } : m)))
                        }}
                        className="w-full accent-[#0079c1]"
                      />
                    </div>
                  </div>
                )}

                {selectedFeatObj ? (
                  <>
                    <div className="p-2.5 rounded bg-white border border-slate-200 flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[10px] font-bold uppercase text-sky-800">Selected Feature</div>
                        <div className="font-semibold text-slate-800 mt-0.5">
                          {String(
                            selectedFeatObj.feature.properties?.site ||
                              `Feature #${selectedFeatObj.index + 1}`
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {selectedFeatObj.layer.name} · {selectedFeatObj.feature.geometry?.type}
                        </div>
                      </div>
                      <button
                        title="Delete feature"
                        onClick={() => {
                          commitLayers(prev =>
                            prev.map(l => {
                              if (l.id !== selectedFeatObj.layer.id) return l
                              return {
                                ...l,
                                data: {
                                  ...l.data,
                                  features: l.data.features.filter((_, i) => i !== selectedFeatObj.index)
                                }
                              }
                            })
                          )
                          setSelectedFeature(null)
                        }}
                        className="text-slate-400 hover:text-red-600 p-1"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>

                    <div className="p-2.5 rounded bg-white border border-slate-200 space-y-2">
                      <div className="flex justify-between text-[11px]">
                        <span className="font-medium text-slate-700">Extrusion Height</span>
                        <span className="font-mono text-sky-800">
                          {Number(
                            selectedFeatObj.feature.properties?.height_m ??
                              selectedFeatObj.layer.extrusionHeight ??
                              30
                          ).toFixed(1)}{' '}
                          m
                        </span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={250}
                        step={1}
                        value={Number(
                          selectedFeatObj.feature.properties?.height_m ??
                            selectedFeatObj.layer.extrusionHeight ??
                            30
                        )}
                        onChange={e => {
                          const targetH = Number(e.target.value)
                          const currH = Number(
                            selectedFeatObj.feature.properties?.height_m ??
                              selectedFeatObj.layer.extrusionHeight ??
                              30
                          )
                          applyFeatureTransform(
                            selectedFeatObj.layer.id,
                            selectedFeatObj.index,
                            { dExtrude: targetH - currH },
                            'preview'
                          )
                        }}
                        onPointerUp={finalizePreview}
                        className="w-full accent-[#0079c1]"
                      />
                    </div>

                    <div className="p-2.5 rounded bg-white border border-slate-200 space-y-2">
                      <div className="text-[11px] font-semibold text-slate-700">Transform</div>
                      <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                        <button
                          onClick={() =>
                            handleTransformFeature(selectedFeatObj.layer.id, selectedFeatObj.index, {
                              dLat: 0.0005
                            })
                          }
                          className="py-1.5 rounded bg-slate-100 hover:bg-slate-200 font-medium"
                        >
                          North +
                        </button>
                        <button
                          onClick={() =>
                            handleTransformFeature(selectedFeatObj.layer.id, selectedFeatObj.index, {
                              dExtrude: 10
                            })
                          }
                          className="py-1.5 rounded bg-sky-100 hover:bg-sky-200 text-sky-900 font-medium"
                        >
                          Extrude +10m
                        </button>
                        <button
                          onClick={() =>
                            handleTransformFeature(selectedFeatObj.layer.id, selectedFeatObj.index, {
                              dRotate: 15
                            })
                          }
                          className="py-1.5 rounded bg-slate-100 hover:bg-slate-200 font-medium"
                        >
                          Rotate +15°
                        </button>
                        <button
                          onClick={() =>
                            handleTransformFeature(selectedFeatObj.layer.id, selectedFeatObj.index, {
                              dLon: -0.0005
                            })
                          }
                          className="py-1.5 rounded bg-slate-100 hover:bg-slate-200 font-medium"
                        >
                          West -
                        </button>
                        <button
                          onClick={() =>
                            handleTransformFeature(selectedFeatObj.layer.id, selectedFeatObj.index, {
                              dLat: -0.0005
                            })
                          }
                          className="py-1.5 rounded bg-slate-100 hover:bg-slate-200 font-medium"
                        >
                          South -
                        </button>
                        <button
                          onClick={() =>
                            handleTransformFeature(selectedFeatObj.layer.id, selectedFeatObj.index, {
                              dLon: 0.0005
                            })
                          }
                          className="py-1.5 rounded bg-slate-100 hover:bg-slate-200 font-medium"
                        >
                          East +
                        </button>
                      </div>
                    </div>

                    <div className="p-2.5 rounded bg-white border border-slate-200 space-y-2">
                      <div className="text-[11px] font-semibold text-slate-700">Attributes</div>
                      {Object.entries(selectedFeatObj.feature.properties || {}).map(([k, v]) => (
                        <div key={k} className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-slate-500">{k}</span>
                          <input
                            value={String(v ?? '')}
                            onChange={e => {
                              const val = e.target.value
                              previewLayers(prev =>
                                prev.map(l => {
                                  if (l.id !== selectedFeatObj.layer.id) return l
                                  const nf = l.data.features.map((f, idx) =>
                                    idx === selectedFeatObj.index
                                      ? { ...f, properties: { ...(f.properties || {}), [k]: val } }
                                      : f
                                  )
                                  return { ...l, data: { ...l.data, features: nf } }
                                })
                              )
                            }}
                            onBlur={finalizePreview}
                            className="w-[135px] border border-slate-200 rounded px-1.5 py-0.5 text-slate-800"
                          />
                        </div>
                      ))}

                      <div className="pt-2 border-t border-slate-100 flex gap-1">
                        <input
                          value={newAttrKey}
                          onChange={e => setNewAttrKey(e.target.value)}
                          placeholder="field"
                          className="w-[75px] border border-slate-200 rounded px-1.5 py-0.5 text-[10px]"
                        />
                        <input
                          value={newAttrVal}
                          onChange={e => setNewAttrVal(e.target.value)}
                          placeholder="value"
                          className="flex-1 border border-slate-200 rounded px-1.5 py-0.5 text-[10px]"
                        />
                        <button
                          onClick={() => {
                            const key = newAttrKey.trim()
                            if (!key) return
                            commitLayers(prev =>
                              prev.map(l => {
                                if (l.id !== selectedFeatObj.layer.id) return l
                                const nf = l.data.features.map((f, idx) =>
                                  idx === selectedFeatObj.index
                                    ? {
                                        ...f,
                                        properties: { ...(f.properties || {}), [key]: newAttrVal }
                                      }
                                    : f
                                )
                                return { ...l, data: { ...l.data, features: nf } }
                              })
                            )
                            setNewAttrKey('')
                            setNewAttrVal('')
                          }}
                          className="px-2 py-0.5 rounded bg-sky-700 text-white text-[10px] font-semibold"
                        >
                          Add
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  !selectedModel && (
                    <div className="p-3 rounded bg-white border border-slate-200 text-[11px] text-slate-500">
                      Click any feature or 3D model on the scene or map to edit extrusion, transform, or attributes.
                    </div>
                  )
                )}
              </div>
            )}

            {rightTab === 'symbology' && active && (
              <div className="p-3 space-y-3 text-xs">
                <button
                  type="button"
                  onClick={() => zoomToLayer(active)}
                  className="w-full py-1.5 px-2.5 rounded bg-sky-700 hover:bg-sky-600 text-white text-[11px] font-semibold flex items-center justify-center gap-1.5"
                >
                  <LocateFixed size={13} /> Zoom to Layer
                </button>
                <div className="p-2.5 rounded bg-white border border-slate-200 space-y-2">
                  <label className="block text-[10px] font-bold uppercase text-slate-500">Layer Name</label>
                  <input
                    value={active.name}
                    onChange={e => {
                      const nextName = e.target.value
                      previewLayers(old => old.map(l => (l.id === active.id ? { ...l, name: nextName } : l)))
                    }}
                    onBlur={finalizePreview}
                    className="w-full border border-slate-300 rounded px-2 py-1 text-xs text-slate-800"
                  />
                </div>

                <div className="p-2.5 rounded bg-white border border-slate-200 space-y-2">
                  <label className="block text-[10px] font-bold uppercase text-slate-500">Symbology Color</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={active.color}
                      onChange={e => {
                        const c = e.target.value
                        commitLayers(old => old.map(l => (l.id === active.id ? { ...l, color: c } : l)))
                      }}
                      className="w-8 h-7 rounded cursor-pointer border-0"
                    />
                    <div className="flex gap-1 flex-wrap">
                      {palette.map(hex => (
                        <button
                          key={hex}
                          onClick={() =>
                            commitLayers(old => old.map(l => (l.id === active.id ? { ...l, color: hex } : l)))
                          }
                          className="w-5 h-5 rounded-xs border border-black/20"
                          style={{ background: hex }}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                <div className="p-2.5 rounded bg-white border border-slate-200 space-y-2.5">
                  <div>
                    <div className="flex justify-between text-[11px]">
                      <span className="font-medium text-slate-700">Opacity</span>
                      <span className="font-mono text-slate-600">{Math.round(active.opacity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.12}
                      max={1}
                      step={0.04}
                      value={active.opacity}
                      onChange={e => {
                        const op = Number(e.target.value)
                        previewLayers(old => old.map(l => (l.id === active.id ? { ...l, opacity: op } : l)))
                      }}
                      onPointerUp={finalizePreview}
                      className="w-full accent-[#0079c1]"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between text-[11px]">
                      <span className="font-medium text-slate-700">Default Extrusion</span>
                      <span className="font-mono text-slate-600">{active.extrusionHeight} m</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={200}
                      step={5}
                      value={active.extrusionHeight}
                      onChange={e => {
                        const ex = Number(e.target.value)
                        previewLayers(old =>
                          old.map(l => (l.id === active.id ? { ...l, extrusionHeight: ex } : l))
                        )
                      }}
                      onPointerUp={finalizePreview}
                      className="w-full accent-[#0079c1]"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between text-[11px]">
                      <span className="font-medium text-slate-700">Elevation Offset</span>
                      <span className="font-mono text-slate-600">{active.elevationOffset} m</span>
                    </div>
                    <input
                      type="range"
                      min={-100}
                      max={300}
                      step={5}
                      value={active.elevationOffset}
                      onChange={e => {
                        const el = Number(e.target.value)
                        previewLayers(old =>
                          old.map(l => (l.id === active.id ? { ...l, elevationOffset: el } : l))
                        )
                      }}
                      onPointerUp={finalizePreview}
                      className="w-full accent-[#0079c1]"
                    />
                  </div>
                </div>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  )
}
