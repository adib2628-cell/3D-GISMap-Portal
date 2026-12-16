import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import type { EditorTool } from '../types'

type Props = {
  activeTool: EditorTool
  onTransformDelta: (delta: {
    dLon?: number
    dLat?: number
    dExtrude?: number
    dScale?: number
    dRotate?: number
  }) => void
}

export default function Gizmo3D({ activeTool, onTransformDelta }: Props) {
  const mountRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0
  })
  const toolRef = useRef<EditorTool>(activeTool)
  const cbRef = useRef(onTransformDelta)
  toolRef.current = activeTool
  cbRef.current = onTransformDelta

  useEffect(() => {
    const el = mountRef.current
    if (!el) return

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(45, el.clientWidth / Math.max(1, el.clientHeight), 0.1, 100)
    camera.position.set(2.4, 2.2, 2.6)
    camera.lookAt(0, 0, 0)

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setSize(el.clientWidth, el.clientHeight)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    el.appendChild(renderer.domElement)

    const ambient = new THREE.AmbientLight(0xffffff, 1.1)
    const dir = new THREE.DirectionalLight(0x7dd3fc, 1.4)
    dir.position.set(3, 5, 4)
    scene.add(ambient, dir)

    const boxGeo = new THREE.BoxGeometry(1, 1, 1)
    const boxMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      roughness: 0.35,
      metalness: 0.25
    })
    const cube = new THREE.Mesh(boxGeo, boxMat)
    scene.add(cube)

    const axes = new THREE.AxesHelper(1.5)
    scene.add(axes)

    let rafId = 0
    const renderLoop = () => {
      rafId = requestAnimationFrame(renderLoop)
      renderer.render(scene, camera)
    }
    renderLoop()

    const onResize = () => {
      if (!el) return
      const w = el.clientWidth
      const h = Math.max(1, el.clientHeight)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    }
    window.addEventListener('resize', onResize)

    return () => {
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', onResize)
      boxGeo.dispose()
      boxMat.dispose()
      renderer.dispose()
      if (renderer.domElement.parentNode === el) {
        el.removeChild(renderer.domElement)
      }
    }
  }, [])

  const canManipulate =
    activeTool === 'move' ||
    activeTool === 'extrude' ||
    activeTool === 'scale' ||
    activeTool === 'rotate'

  if (!canManipulate) return null

  return (
    <div className="pointer-events-auto bg-slate-950/90 border border-slate-700/80 rounded p-2 text-[10px] text-slate-200 w-[168px] shadow-lg">
      <div className="flex items-center justify-between mb-1">
        <span className="font-semibold text-sky-300 uppercase">{activeTool} Pad</span>
        <span className="text-slate-400">Drag</span>
      </div>
      <div
        ref={mountRef}
        onPointerDown={e => {
          e.currentTarget.setPointerCapture(e.pointerId)
          dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY }
        }}
        onPointerMove={e => {
          if (!dragRef.current.active) return
          const dx = e.clientX - dragRef.current.lastX
          const dy = e.clientY - dragRef.current.lastY
          dragRef.current.lastX = e.clientX
          dragRef.current.lastY = e.clientY

          const t = toolRef.current
          if (t === 'move') {
            cbRef.current({ dLon: dx * 0.00002, dLat: -dy * 0.00002 })
          } else if (t === 'extrude') {
            cbRef.current({ dExtrude: -dy * 0.5 })
          } else if (t === 'scale') {
            cbRef.current({ dScale: (dx - dy) * 0.005 })
          } else if (t === 'rotate') {
            cbRef.current({ dRotate: dx * 0.8 })
          }
        }}
        onPointerUp={e => {
          dragRef.current.active = false
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId)
          }
        }}
        className="w-full h-[96px] rounded bg-slate-900/90 border border-slate-800 cursor-grab active:cursor-grabbing"
      />
    </div>
  )
}
