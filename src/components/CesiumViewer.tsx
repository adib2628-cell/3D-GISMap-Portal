import { useEffect, useRef, useState } from 'react'
import { Viewer, UrlTemplateImageryProvider, Cartesian3, ScreenSpaceEventHandler, ScreenSpaceEventType, Cartographic, Math as CesiumMath, HeadingPitchRoll, Transforms, Entity, ConstantPositionProperty, ConstantProperty } from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { LoadingManager } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'

type Props = { files: File[]; onStatus: (message: string) => void }
type ModelItem = { id: string; name: string; entity: Entity; visible: boolean; heading: number; scale: number; url: string }
type Mode = 'move' | 'rotate' | 'scale'

export default function CesiumViewer({ files, onStatus }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<Viewer | null>(null)
  const modelsRef = useRef<ModelItem[]>([])
  const urlsRef = useRef<string[]>([])
  const [models, setModels] = useState<ModelItem[]>([])
  const [selected, setSelected] = useState('')
  const [mode, setMode] = useState<Mode>('move')
  const [dragging, setDragging] = useState(false)
  const selectedRef = useRef('')
  const modeRef = useRef<Mode>('move')
  const dragRef = useRef<{x:number;y:number;lon:number;lat:number;heading:number;scale:number}|null>(null)
  const sync = () => setModels([...modelsRef.current])

  useEffect(() => {
    if (!hostRef.current) return
    const viewer = new Viewer(hostRef.current, { animation:false, timeline:false, geocoder:false, homeButton:true, sceneModePicker:true, navigationHelpButton:true, baseLayerPicker:false, fullscreenButton:true, infoBox:false, selectionIndicator:false })
    viewer.imageryLayers.addImageryProvider(new UrlTemplateImageryProvider({ url:'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', subdomains:['a','b','c'], credit:'© OpenStreetMap contributors', maximumLevel:19 }))
    viewer.camera.setView({ destination:Cartesian3.fromDegrees(101.9758,4.2105,900000) })
    viewerRef.current = viewer
    const handler = new ScreenSpaceEventHandler(viewer.scene.canvas)
    handler.setInputAction((event:any) => {
      const picked = viewer.scene.pick(event.position)
      const id = picked?.id?.id || picked?.id
      const found = modelsRef.current.find(m => m.id === id)
      if (found) { selectedRef.current = found.id; setSelected(found.id); onStatus(`Selected ${found.name} · ${modeRef.current.toUpperCase()} mode`) }
    }, ScreenSpaceEventType.LEFT_CLICK)
    handler.setInputAction((event:any) => {
      const item = modelsRef.current.find(m=>m.id===selectedRef.current)
      if (!item) return
      const carto = viewer.camera.pickEllipsoid(event.position, viewer.scene.globe.ellipsoid)
      if (!carto) return
      const ll = Cartographic.fromCartesian(carto)
      dragRef.current = { x:event.position.x, y:event.position.y, lon:CesiumMath.toDegrees(ll.longitude), lat:CesiumMath.toDegrees(ll.latitude), heading:item.heading, scale:item.scale }
      setDragging(true)
    }, ScreenSpaceEventType.LEFT_DOWN)
    handler.setInputAction((event:any) => {
      const item = modelsRef.current.find(m=>m.id===selectedRef.current)
      const start = dragRef.current
      if (!item || !start) return
      if (modeRef.current === 'move') {
        const cart = viewer.camera.pickEllipsoid(event.endPosition, viewer.scene.globe.ellipsoid)
        if (cart) {
          const p = Cartographic.fromCartesian(cart)
          item.entity.position = new ConstantPositionProperty(Cartesian3.fromRadians(p.longitude,p.latitude,0))
        }
      } else if (modeRef.current === 'rotate') {
        item.heading = start.heading + (event.endPosition.x-start.x)*0.01
        const pos = item.entity.position?.getValue(viewer.clock.currentTime)
        if (pos) item.entity.orientation = new ConstantProperty(Transforms.headingPitchRollQuaternion(pos,new HeadingPitchRoll(item.heading,0,0)))
      } else {
        item.scale = Math.max(0.01,Math.min(100,start.scale + (event.endPosition.y-start.y)*-0.01))
        if (item.entity.model) item.entity.model.scale = item.scale
      }
      sync()
    }, ScreenSpaceEventType.MOUSE_MOVE)
    const end = () => { dragRef.current=null; setDragging(false) }
    handler.setInputAction(end,ScreenSpaceEventType.LEFT_UP)
    return () => { handler.destroy(); viewer.destroy(); viewerRef.current=null; urlsRef.current.forEach(URL.revokeObjectURL); urlsRef.current=[] }
  }, [onStatus])

  useEffect(()=>{ modeRef.current=mode },[mode])
  useEffect(()=>{ selectedRef.current=selected },[selected])

  useEffect(() => {
    const viewer=viewerRef.current
    if (!viewer || !files.length) return
    let cancelled=false
    const load=async()=>{
      for (const file of files) {
        const ext=file.name.toLowerCase().split('.').pop()
        if (!['glb','gltf','obj'].includes(ext||'')) continue
        if (modelsRef.current.some(m=>m.name===file.name)) continue
        try {
          let url=''
          if (ext==='obj') {
            const objText=await file.text()
            const base=file.name.replace(/\.obj$/i,'').toLowerCase()
            const mtlFile=files.find(f=>f.name.toLowerCase()===`${base}.mtl`)
            const manager=new LoadingManager()
            const textureFiles=files.filter(f=>/\.(jpg|jpeg|png|webp)$/i.test(f.name))
            const textureUrls=new Map<string,string>()
            textureFiles.forEach(texture=>{const textureUrl=URL.createObjectURL(texture);urlsRef.current.push(textureUrl);textureUrls.set(texture.name.toLowerCase(),textureUrl)})
            manager.setURLModifier((requested: string)=>{const key=requested.split(/[\\/]/).pop()?.toLowerCase()||'';return textureUrls.get(key)||requested})
            let loader=new OBJLoader(manager)
            if (mtlFile) {
              const materials=new MTLLoader(manager).parse(await mtlFile.text(),'')
              materials.preload()
              loader.setMaterials(materials)
            }
            const object=loader.parse(objText)
            const exporter=new GLTFExporter()
            const gltf=await exporter.parseAsync(object,{binary:true,onlyVisible:true,embedImages:true})
            if (!(gltf instanceof ArrayBuffer)) throw new Error('OBJ conversion did not produce binary GLB.')
            const result=gltf
            url=URL.createObjectURL(new Blob([result],{type:'model/gltf-binary'}))
          } else url=URL.createObjectURL(file)
          if (cancelled) { URL.revokeObjectURL(url); return }
          urlsRef.current.push(url)
          const id=`model-${Date.now()}-${Math.random().toString(36).slice(2,7)}`
          const entity=viewer.entities.add({ id, name:file.name, position:Cartesian3.fromDegrees(101.9758,4.2105,0), model:{uri:url,scale:1, minimumPixelSize:48, maximumScale:10000} })
          const item:ModelItem={id,name:file.name,entity,visible:true,heading:0,scale:1,url}
          modelsRef.current.push(item); sync()
          viewer.camera.flyTo({destination:Cartesian3.fromDegrees(101.9758,4.2105,1800),duration:1.2})
          onStatus(`3D model added: ${file.name}. Select it in Map Contents, then drag on the globe to edit.`)
        } catch(err) { onStatus(err instanceof Error?err.message:`Unable to load ${file.name}`) }
      }
    }
    void load()
    return ()=>{cancelled=true}
  },[files,onStatus])

  const update=()=>sync()
  const toggle=(id:string)=>{ const m=modelsRef.current.find(x=>x.id===id); if(m){m.visible=!m.visible;m.entity.show=m.visible;update()} }
  const remove=(id:string)=>{const i=modelsRef.current.findIndex(x=>x.id===id);if(i>=0){const m=modelsRef.current[i];viewerRef.current?.entities.remove(m.entity);URL.revokeObjectURL(m.url);urlsRef.current=urlsRef.current.filter(u=>u!==m.url);modelsRef.current.splice(i,1);if(selectedRef.current===id){selectedRef.current='';setSelected('')}update();onStatus(`Removed ${m.name}`)}}
  const rename=(id:string)=>{const m=modelsRef.current.find(x=>x.id===id);if(!m)return;const name=window.prompt('New model name',m.name);if(name?.trim()){m.name=name.trim();m.entity.name=m.name;update()}}
  const focus=(m:ModelItem)=>{const p=m.entity.position?.getValue(viewerRef.current!.clock.currentTime);if(p){const destination=Cartesian3.add(p,new Cartesian3(1200,1200,1200),new Cartesian3());viewerRef.current?.camera.flyTo({destination,duration:0.8})}}

  return <div className="relative h-full w-full">
    <div ref={hostRef} className="absolute inset-0" />
    <div className="absolute top-3 left-3 z-[600] w-[270px] max-h-[55%] overflow-auto rounded-xl border border-slate-600 bg-slate-950/90 p-3 text-white shadow-xl backdrop-blur">
      <div className="mb-3 flex items-center justify-between"><div><div className="text-xs font-bold tracking-wide">3D MODEL CONTENTS</div><div className="text-[10px] text-slate-400">{models.length} model(s)</div></div><span className="rounded bg-sky-500/20 px-2 py-1 text-[9px] text-sky-200">EDITOR</span></div>
      {models.length===0?<div className="rounded-lg border border-dashed border-slate-600 p-4 text-center text-[11px] text-slate-400">Upload GLB / GLTF / OBJ to add a 3D model.</div>:models.map(m=><div key={m.id} className={`mb-2 rounded-lg border p-2 ${selected===m.id?'border-sky-400 bg-sky-900/40':'border-slate-700 bg-slate-900/60'}`}><div className="flex items-center gap-2"><button onClick={()=>toggle(m.id)} className="text-slate-300">{m.visible?'◉':'○'}</button><button onClick={()=>{setSelected(m.id);selectedRef.current=m.id;focus(m)}} className="min-w-0 flex-1 truncate text-left text-[11px] font-semibold">{m.name}</button><button title="Rename" onClick={()=>rename(m.id)} className="text-slate-400">✎</button><button title="Delete" onClick={()=>remove(m.id)} className="text-rose-300">×</button></div><div className="mt-1 pl-6 text-[9px] text-slate-500">{selected===m.id?'Selected':'Click name to select'}</div></div>)}
      <div className="mt-3 border-t border-slate-700 pt-3"><div className="mb-2 text-[10px] font-semibold text-slate-300">TRANSFORM TOOL</div><div className="grid grid-cols-3 gap-1">{(['move','rotate','scale'] as Mode[]).map(v=><button key={v} onClick={()=>setMode(v)} className={`rounded-md px-2 py-2 text-[10px] font-semibold capitalize ${mode===v?'bg-sky-600 text-white':'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}>{v}</button>)}</div><div className="mt-2 text-[9px] leading-relaxed text-slate-400">{mode==='move'?'Drag on the globe to reposition selected model.':mode==='rotate'?'Drag horizontally to rotate selected model.':'Drag vertically to change model scale.'}</div><button onClick={()=>{const m=modelsRef.current.find(x=>x.id===selected);if(!m)return; m.heading=0;m.scale=1;const resetPosition=Cartesian3.fromDegrees(101.9758,4.2105,0);m.entity.position=new ConstantPositionProperty(resetPosition);m.entity.orientation=new ConstantProperty(Transforms.headingPitchRollQuaternion(resetPosition,new HeadingPitchRoll(0,0,0)));if(m.entity.model)m.entity.model.scale=1;sync()}} disabled={!selected} className="mt-2 w-full rounded-md border border-slate-600 px-2 py-2 text-[10px] text-slate-300 disabled:opacity-40">Reset transform</button></div>
    </div>
    <div className="absolute bottom-3 right-3 z-[600] rounded-lg bg-slate-950/85 px-3 py-2 text-[10px] text-white shadow">{dragging?'Editing model…':selected?'Model selected · drag to edit':'Select a model to start editing'}</div>
  </div>
}
