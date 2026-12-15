import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Viewer, UrlTemplateImageryProvider, Cartesian3, ScreenSpaceEventHandler, ScreenSpaceEventType, Cartographic, Math as CesiumMath, HeadingPitchRoll, Transforms, Entity, ConstantPositionProperty, ConstantProperty } from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { LoadingManager } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'

type Props = { files: File[]; onStatus: (message: string) => void }
type ModelItem = { id: string; name: string; entity: Entity; visible: boolean; heading: number; pitch: number; roll: number; scale: number; url: string }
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
  const [gizmoPoint, setGizmoPoint] = useState<{x:number;y:number}|null>(null)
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
    const updateGizmo = () => {
      const item = modelsRef.current.find(m => m.id === selectedRef.current)
      if (!item || !item.visible) { setGizmoPoint(null); return }
      const pos = item.entity.position?.getValue(viewer.clock.currentTime)
      if (!pos) { setGizmoPoint(null); return }
      const win = viewer.scene.cartesianToCanvasCoordinates(pos)
      if (win) setGizmoPoint({ x: win.x, y: win.y }); else setGizmoPoint(null)
    }
    const postRenderRemove = viewer.scene.postRender.addEventListener(updateGizmo)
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
        if (item.entity.model) item.entity.model.scale = new ConstantProperty(item.scale)
      }
      sync()
    }, ScreenSpaceEventType.MOUSE_MOVE)
    const end = () => { dragRef.current=null; setDragging(false) }
    handler.setInputAction(end,ScreenSpaceEventType.LEFT_UP)
    return () => { postRenderRemove(); handler.destroy(); viewer.destroy(); viewerRef.current=null; urlsRef.current.forEach(URL.revokeObjectURL); urlsRef.current=[] }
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
            let loader=new OBJLoader()
            if (mtlFile) {
              const materials=new MTLLoader(manager).parse(await mtlFile.text(),'')
              materials.preload()
              ;(loader as unknown as { setMaterials: (value: typeof materials) => void }).setMaterials(materials)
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
          const entity=viewer.entities.add({ id, name:file.name, position:new ConstantPositionProperty(Cartesian3.fromDegrees(101.9758,4.2105,0)), orientation:new ConstantProperty(Transforms.headingPitchRollQuaternion(Cartesian3.fromDegrees(101.9758,4.2105,0),new HeadingPitchRoll(0,0,0))), model:{uri:url,scale:new ConstantProperty(1), minimumPixelSize:48, maximumScale:10000} })
          const item:ModelItem={id,name:file.name,entity,visible:true,heading:0,pitch:0,roll:0,scale:1,url}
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
  const beginGizmoDrag = (event: ReactPointerEvent<HTMLButtonElement>, axis: 'x'|'y'|'z'|'rx'|'ry'|'rz'|'scale') => {
    event.preventDefault(); event.stopPropagation()
    const item = modelsRef.current.find(m => m.id === selectedRef.current)
    if (!item) return
    const startX = event.clientX, startY = event.clientY, startHeading = item.heading, startPitch = item.pitch, startRoll = item.roll, startScale = item.scale
    const startPos = item.entity.position?.getValue(viewerRef.current!.clock.currentTime)
    const startCarto = startPos ? Cartographic.fromCartesian(startPos) : null
    const move = (e: globalThis.PointerEvent) => {
      const dx = e.clientX-startX, dy = e.clientY-startY
      if (axis === 'rz' || axis === 'rx' || axis === 'ry') {
        const amount = (axis === 'rx' ? dy : dx) * 0.01
        item.heading = startHeading + (axis === 'rz' ? amount : 0)
        item.pitch = startPitch + (axis === 'rx' ? amount : 0)
        item.roll = startRoll + (axis === 'ry' ? amount : 0)
        const pos = item.entity.position?.getValue(viewerRef.current!.clock.currentTime)
        if (pos) item.entity.orientation = new ConstantProperty(Transforms.headingPitchRollQuaternion(pos,new HeadingPitchRoll(item.heading,item.pitch,item.roll)))
      } else if (axis === 'scale') {
        item.scale = Math.max(0.01, Math.min(100, startScale * Math.exp(-dy*0.01)))
        if (item.entity.model) item.entity.model.scale = new ConstantProperty(item.scale)
      } else if (startPos) {
        const metres = (axis === 'x' ? dx : axis === 'y' ? -dy : -dy) * 2
        const offset = axis === 'x' ? new Cartesian3(metres,0,0) : axis === 'y' ? new Cartesian3(0,metres,0) : new Cartesian3(0,0,metres)
        item.entity.position = new ConstantPositionProperty(Cartesian3.add(startPos, offset, new Cartesian3()))
      }
      sync()
    }
    const up = () => { window.removeEventListener('pointermove',move); window.removeEventListener('pointerup',up); setDragging(false) }
    setDragging(true); window.addEventListener('pointermove',move); window.addEventListener('pointerup',up,{once:true})
  }

  return <div className="relative h-full w-full">
    <div ref={hostRef} className="absolute inset-0" />
    {selected && gizmoPoint && <div className="pointer-events-none absolute z-[550]" style={{left:gizmoPoint.x,top:gizmoPoint.y,transform:'translate(-50%,-50%)'}}>
      <div className="relative h-48 w-48 rounded-full border border-white/25 bg-slate-900/10 shadow-[0_0_28px_rgba(56,189,248,.24)]">
        <div className="absolute inset-5 rounded-full border-2 border-sky-300/70" />
        <div className="absolute inset-10 rounded-full border-2 border-violet-300/70 rotate-45" />
        <div className="absolute left-1/2 top-1/2 h-20 w-20 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/70 bg-slate-900/70" />
        <button title="Move X" onPointerDown={e=>beginGizmoDrag(e,'x')} className="pointer-events-auto absolute left-1/2 top-1/2 h-1 w-[88px] origin-left -translate-y-1/2 bg-red-500 after:absolute after:-right-1 after:-top-[5px] after:border-y-[6px] after:border-y-transparent after:border-l-[10px] after:border-l-red-500" />
        <button title="Move Y" onPointerDown={e=>beginGizmoDrag(e,'y')} className="pointer-events-auto absolute left-1/2 top-1/2 h-[88px] w-1 origin-top -translate-x-1/2 bg-green-500 after:absolute after:-left-[5px] after:-top-1 after:border-x-[6px] after:border-x-transparent after:border-b-[10px] after:border-b-green-500" />
        <button title="Move Z" onPointerDown={e=>beginGizmoDrag(e,'z')} className="pointer-events-auto absolute left-[72%] top-[72%] h-1 w-14 rotate-[-45deg] bg-blue-500" />
        <button title="Rotate X" onPointerDown={e=>beginGizmoDrag(e,'rx')} className="pointer-events-auto absolute left-1/2 -top-2 h-5 w-5 -translate-x-1/2 rounded-full border-2 border-white bg-red-500 shadow-lg" />
        <button title="Rotate Y" onPointerDown={e=>beginGizmoDrag(e,'ry')} className="pointer-events-auto absolute -right-2 top-1/2 h-5 w-5 -translate-y-1/2 rounded-full border-2 border-white bg-green-500 shadow-lg" />
        <button title="Rotate Z" onPointerDown={e=>beginGizmoDrag(e,'rz')} className="pointer-events-auto absolute left-1/2 -bottom-2 h-5 w-5 -translate-x-1/2 rounded-full border-2 border-white bg-sky-500 shadow-lg" />
        <button title="Uniform scale" onPointerDown={e=>beginGizmoDrag(e,'scale')} className="pointer-events-auto absolute -left-2 top-1/2 h-5 w-5 -translate-y-1/2 rounded-full border-2 border-white bg-amber-400 shadow-lg" />
      </div>
      <div className="pointer-events-none absolute left-1/2 top-full mt-2 -translate-x-1/2 whitespace-nowrap rounded bg-slate-950/90 px-2 py-1 text-[9px] text-white">Move XYZ · Rotate XYZ · Uniform Scale</div>
    </div>}
    <div className="absolute top-3 left-3 z-[600] w-[270px] max-h-[55%] overflow-auto rounded-xl border border-slate-600 bg-slate-950/90 p-3 text-white shadow-xl backdrop-blur">
      <div className="mb-3 flex items-center justify-between"><div><div className="text-xs font-bold tracking-wide">3D MODEL CONTENTS</div><div className="text-[10px] text-slate-400">{models.length} model(s)</div></div><span className="rounded bg-sky-500/20 px-2 py-1 text-[9px] text-sky-200">EDITOR</span></div>
      {models.length===0?<div className="rounded-lg border border-dashed border-slate-600 p-4 text-center text-[11px] text-slate-400">Upload GLB / GLTF / OBJ to add a 3D model.</div>:models.map(m=><div key={m.id} className={`mb-2 rounded-lg border p-2 ${selected===m.id?'border-sky-400 bg-sky-900/40':'border-slate-700 bg-slate-900/60'}`}><div className="flex items-center gap-2"><button onClick={()=>toggle(m.id)} className="text-slate-300">{m.visible?'◉':'○'}</button><button onClick={()=>{setSelected(m.id);selectedRef.current=m.id;focus(m)}} className="min-w-0 flex-1 truncate text-left text-[11px] font-semibold">{m.name}</button><button title="Rename" onClick={()=>rename(m.id)} className="text-slate-400">✎</button><button title="Delete" onClick={()=>remove(m.id)} className="text-rose-300">×</button></div><div className="mt-1 pl-6 text-[9px] text-slate-500">{selected===m.id?'Selected':'Click name to select'}</div></div>)}
      <div className="mt-3 border-t border-slate-700 pt-3"><div className="mb-2 text-[10px] font-semibold text-slate-300">TRANSFORM TOOL</div><div className="grid grid-cols-3 gap-1">{(['move','rotate','scale'] as Mode[]).map(v=><button key={v} onClick={()=>setMode(v)} className={`rounded-md px-2 py-2 text-[10px] font-semibold capitalize ${mode===v?'bg-sky-600 text-white':'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}>{v}</button>)}</div><div className="mt-2 text-[9px] leading-relaxed text-slate-400">{mode==='move'?'Drag on the globe to reposition selected model.':mode==='rotate'?'Drag X/Y/Z handles to rotate around each axis.':'Drag the scale handle to resize uniformly.'}</div><button onClick={()=>{const m=modelsRef.current.find(x=>x.id===selected);if(!m)return; m.heading=0;m.pitch=0;m.roll=0;m.scale=1;const resetPosition=Cartesian3.fromDegrees(101.9758,4.2105,0);m.entity.position=new ConstantPositionProperty(resetPosition);m.entity.orientation=new ConstantProperty(Transforms.headingPitchRollQuaternion(resetPosition,new HeadingPitchRoll(0,0,0)));if(m.entity.model)m.entity.model.scale=new ConstantProperty(1);sync()}} disabled={!selected} className="mt-2 w-full rounded-md border border-slate-600 px-2 py-2 text-[10px] text-slate-300 disabled:opacity-40">Reset transform</button></div>
    </div>
    <div className="absolute bottom-3 right-3 z-[600] rounded-lg bg-slate-950/85 px-3 py-2 text-[10px] text-white shadow">{dragging?'Editing model…':selected?'Model selected · drag to edit':'Select a model to start editing'}</div>
  </div>
}
