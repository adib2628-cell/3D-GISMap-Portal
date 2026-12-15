import { useEffect, useRef } from 'react'
import {
  Viewer,
  Cartesian3,
  Color,
  HeadingPitchRoll,
  Transforms,
  CustomDataSource,
  PolylineDashMaterialProperty,
  Math as CesiumMath
} from 'cesium'
import type { EditorTool, FeatureSelection, GISLayer, Placed3DModel } from '../types'

type Axis = 'x' | 'y' | 'z' | 'uniform'

type Props = {
  viewer: Viewer | null
  layers: GISLayer[]
  models3D: Placed3DModel[]
  selectedFeature: FeatureSelection
  selectedModelId: string | null
  activeTool: EditorTool
  onTransformFeature: (
    layerId: string,
    featureIndex: number,
    delta: { dLon?: number; dLat?: number; dExtrude?: number; dScale?: number; dRotate?: number }
  ) => void
  onUpdate3DModel: (id: string, patch: Partial<Placed3DModel>) => void
  onDragStateChange: (dragging: boolean) => void
  onStatus: (msg: string) => void
}

function getFeatureCenter(layer: GISLayer, featureIndex: number): { lon: number; lat: number; alt: number } | null {
  const feat = layer.data.features[featureIndex]
  if (!feat?.geometry) return null
  const elev = layer.elevationOffset ?? 0
  const h =
    typeof feat.properties?.height_m === 'number'
      ? feat.properties.height_m
      : typeof feat.properties?.extrude === 'number'
        ? feat.properties.extrude
        : layer.extrusionHeight ?? 30

  if (feat.geometry.type === 'Point') {
    const [lon, lat] = feat.geometry.coordinates as [number, number]
    return { lon, lat, alt: elev + Math.max(14, h * 0.4) }
  }
  if (feat.geometry.type === 'LineString') {
    const coords = (feat.geometry.coordinates || []) as [number, number][]
    if (!coords.length) return null
    const lon = coords.reduce((s, c) => s + c[0], 0) / coords.length
    const lat = coords.reduce((s, c) => s + c[1], 0) / coords.length
    return { lon, lat, alt: elev + Math.max(10, h * 0.45) }
  }
  if (feat.geometry.type === 'Polygon') {
    const ring = (feat.geometry.coordinates?.[0] || []) as [number, number][]
    if (!ring.length) return null
    const lon = ring.reduce((s, c) => s + c[0], 0) / ring.length
    const lat = ring.reduce((s, c) => s + c[1], 0) / ring.length
    return { lon, lat, alt: elev + Math.max(1, h) }
  }
  return null
}

export default function Gizmo3D({
  viewer,
  layers,
  models3D,
  selectedFeature,
  selectedModelId,
  activeTool,
  onTransformFeature,
  onUpdate3DModel,
  onDragStateChange,
  onStatus
}: Props) {
  const gizmoDsRef = useRef<CustomDataSource | null>(null)
  const dragRef = useRef<{
    active: boolean
    axis: Axis
    lastX: number
    lastY: number
    targetType: 'feature' | 'model'
    layerId?: string
    featureIndex?: number
    modelId?: string
  } | null>(null)

  const activeToolRef = useRef(activeTool)
  const onTransformFeatureRef = useRef(onTransformFeature)
  const onUpdate3DModelRef = useRef(onUpdate3DModel)
  const onDragStateChangeRef = useRef(onDragStateChange)
  const onStatusRef = useRef(onStatus)

  activeToolRef.current = activeTool
  onTransformFeatureRef.current = onTransformFeature
  onUpdate3DModelRef.current = onUpdate3DModel
  onDragStateChangeRef.current = onDragStateChange
  onStatusRef.current = onStatus

  // Create gizmo data source once per viewer
  useEffect(() => {
    if (!viewer) return
    const ds = new CustomDataSource('arcgis-pro-3d-gizmo-xyz')
    viewer.dataSources.add(ds)
    gizmoDsRef.current = ds

    const canvas = viewer.scene.canvas

    const onMouseDown = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      const picked = viewer.scene.pick({ x, y } as any)
      const gizmoMeta = picked?.id?._gizmoMeta
      if (!gizmoMeta) return

      dragRef.current = {
        active: true,
        axis: gizmoMeta.axis as Axis,
        lastX: x,
        lastY: y,
        targetType: gizmoMeta.targetType,
        layerId: gizmoMeta.layerId,
        featureIndex: gizmoMeta.featureIndex,
        modelId: gizmoMeta.modelId
      }
      viewer.scene.screenSpaceCameraController.enableRotate = false
      viewer.scene.screenSpaceCameraController.enableTranslate = false
      onDragStateChangeRef.current(true)
      onStatusRef.current(`Gizmo ${String(gizmoMeta.axis).toUpperCase()} active (${activeToolRef.current.toUpperCase()})`)
    }

    const onMouseMove = (e: MouseEvent) => {
      const d = dragRef.current
      if (!d || !d.active) return
      const rect = canvas.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      const dx = x - d.lastX
      const dy = y - d.lastY
      d.lastX = x
      d.lastY = y

      const tool = activeToolRef.current
      const primaryDelta = Math.abs(dx) > Math.abs(dy) ? dx : -dy
      const camHeight = Math.max(25, viewer.camera.positionCartographic?.height || 500)
      // Scale movement sensitivity proportionally to camera altitude so XYZ drag stays accurate at any zoom
      const metresPerPx = Math.max(0.15, camHeight * 0.0022)
      const eastM = dx * metresPerPx
      const northM = -dy * metresPerPx

      if (d.targetType === 'feature' && d.layerId !== undefined && d.featureIndex !== undefined) {
        const lyr = layers.find(item => item.id === d.layerId)
        const center = lyr ? getFeatureCenter(lyr, d.featureIndex) : null
        const latRef = center?.lat ?? 3.138
        const dLonFromM = eastM / (111320 * Math.max(0.2, Math.cos(CesiumMath.toRadians(latRef))))
        const dLatFromM = northM / 111320

        if (tool === 'extrude' || d.axis === 'z') {
          onTransformFeatureRef.current(d.layerId, d.featureIndex, { dExtrude: -dy * Math.max(0.5, metresPerPx * 0.4) })
        } else if (tool === 'scale' || d.axis === 'uniform') {
          onTransformFeatureRef.current(d.layerId, d.featureIndex, { dScale: primaryDelta * 0.004 })
        } else if (tool === 'rotate') {
          onTransformFeatureRef.current(d.layerId, d.featureIndex, { dRotate: dx * 0.8 })
        } else {
          if (d.axis === 'x') {
            onTransformFeatureRef.current(d.layerId, d.featureIndex, { dLon: dLonFromM })
          } else if (d.axis === 'y') {
            onTransformFeatureRef.current(d.layerId, d.featureIndex, { dLat: dLatFromM })
          } else {
            onTransformFeatureRef.current(d.layerId, d.featureIndex, { dLon: dLonFromM, dLat: dLatFromM })
          }
        }
      } else if (d.targetType === 'model' && d.modelId) {
        const mdl = models3D.find(item => item.id === d.modelId)
        const latRef = mdl?.lat ?? 3.138
        const dLonFromM = eastM / (111320 * Math.max(0.2, Math.cos(CesiumMath.toRadians(latRef))))
        const dLatFromM = northM / 111320

        if (tool === 'extrude' || d.axis === 'z') {
          onUpdate3DModelRef.current(d.modelId, { height: -dy * Math.max(0.5, metresPerPx * 0.45) })
        } else if (tool === 'scale' || d.axis === 'uniform') {
          onUpdate3DModelRef.current(d.modelId, { scale: primaryDelta * 0.006 })
        } else if (tool === 'rotate') {
          onUpdate3DModelRef.current(d.modelId, { headingDeg: dx * 0.9 })
        } else {
          if (d.axis === 'x') {
            onUpdate3DModelRef.current(d.modelId, {
              lon: Number(((mdl?.lon ?? 101.505) + dLonFromM).toFixed(7))
            })
          } else if (d.axis === 'y') {
            onUpdate3DModelRef.current(d.modelId, {
              lat: Number(((mdl?.lat ?? 3.138) + dLatFromM).toFixed(7))
            })
          } else {
            onUpdate3DModelRef.current(d.modelId, {
              lon: Number(((mdl?.lon ?? 101.505) + dLonFromM).toFixed(7)),
              lat: Number(((mdl?.lat ?? 3.138) + dLatFromM).toFixed(7))
            })
          }
        }
      }
    }

    const onMouseUp = () => {
      if (dragRef.current?.active) {
        dragRef.current = null
        viewer.scene.screenSpaceCameraController.enableRotate = true
        viewer.scene.screenSpaceCameraController.enableTranslate = true
        onDragStateChangeRef.current(false)
      }
    }

    canvas.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)

    return () => {
      canvas.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      if (!viewer.isDestroyed()) {
        viewer.dataSources.remove(ds, true)
      }
      gizmoDsRef.current = null
    }
  }, [viewer])

  // Render X (Red), Y (Green), Z (Blue) axis arrows + center origin handle on selected feature or 3D model
  useEffect(() => {
    const ds = gizmoDsRef.current
    if (!ds) return
    ds.entities.removeAll()

    let anchor: { lon: number; lat: number; alt: number } | null = null
    let metaBase: {
      targetType: 'feature' | 'model'
      layerId?: string
      featureIndex?: number
      modelId?: string
    } | null = null

    if (selectedModelId) {
      const m = models3D.find(item => item.id === selectedModelId && item.visible)
      if (m) {
        anchor = { lon: m.lon, lat: m.lat, alt: m.height + 12 }
        metaBase = { targetType: 'model', modelId: m.id }
      }
    } else if (selectedFeature) {
      const lyr = layers.find(l => l.id === selectedFeature.layerId && l.visible && !l.locked)
      if (lyr) {
        anchor = getFeatureCenter(lyr, selectedFeature.featureIndex)
        if (anchor) {
          metaBase = {
            targetType: 'feature',
            layerId: lyr.id,
            featureIndex: selectedFeature.featureIndex
          }
        }
      }
    }

    if (!anchor || !metaBase) return

    const camAlt = viewer?.camera.positionCartographic?.height || 500
    const armDeg = Math.max(0.0004, Math.min(0.006, camAlt * 0.0000028))
    const zHeight = Math.max(20, Math.min(220, camAlt * 0.12))

    const originPos = Cartesian3.fromDegrees(anchor.lon, anchor.lat, anchor.alt)
    const xEndPos = Cartesian3.fromDegrees(anchor.lon + armDeg, anchor.lat, anchor.alt)
    const yEndPos = Cartesian3.fromDegrees(anchor.lon, anchor.lat + armDeg, anchor.alt)
    const zEndPos = Cartesian3.fromDegrees(anchor.lon, anchor.lat, anchor.alt + zHeight)

    // X Axis (Red - East/Lon)
    const xLine = ds.entities.add({
      polyline: {
        positions: [originPos, xEndPos],
        width: 5,
        material: Color.fromCssColorString('#ef4444')
      }
    })
    ;(xLine as any)._gizmoMeta = { ...metaBase, axis: 'x' as Axis }

    const xTip = ds.entities.add({
      position: xEndPos,
      point: {
        pixelSize: 13,
        color: Color.fromCssColorString('#ef4444'),
        outlineColor: Color.WHITE,
        outlineWidth: 2
      },
      label: {
        text: 'X',
        font: 'bold 11px sans-serif',
        fillColor: Color.fromCssColorString('#fca5a5'),
        outlineColor: Color.BLACK,
        outlineWidth: 3,
        pixelOffset: new (window as any).Cesium.Cartesian2(10, 0)
      }
    })
    ;(xTip as any)._gizmoMeta = { ...metaBase, axis: 'x' as Axis }

    // Y Axis (Green - North/Lat)
    const yLine = ds.entities.add({
      polyline: {
        positions: [originPos, yEndPos],
        width: 5,
        material: Color.fromCssColorString('#22c55e')
      }
    })
    ;(yLine as any)._gizmoMeta = { ...metaBase, axis: 'y' as Axis }

    const yTip = ds.entities.add({
      position: yEndPos,
      point: {
        pixelSize: 13,
        color: Color.fromCssColorString('#22c55e'),
        outlineColor: Color.WHITE,
        outlineWidth: 2
      },
      label: {
        text: 'Y',
        font: 'bold 11px sans-serif',
        fillColor: Color.fromCssColorString('#86efac'),
        outlineColor: Color.BLACK,
        outlineWidth: 3,
        pixelOffset: new (window as any).Cesium.Cartesian2(0, -12)
      }
    })
    ;(yTip as any)._gizmoMeta = { ...metaBase, axis: 'y' as Axis }

    // Z Axis (Blue - Elevation / Extrude)
    const zLine = ds.entities.add({
      polyline: {
        positions: [originPos, zEndPos],
        width: 5,
        material: Color.fromCssColorString('#3b82f6')
      }
    })
    ;(zLine as any)._gizmoMeta = { ...metaBase, axis: 'z' as Axis }

    const zTip = ds.entities.add({
      position: zEndPos,
      point: {
        pixelSize: 13,
        color: Color.fromCssColorString('#3b82f6'),
        outlineColor: Color.WHITE,
        outlineWidth: 2
      },
      label: {
        text: 'Z',
        font: 'bold 11px sans-serif',
        fillColor: Color.fromCssColorString('#93c5fd'),
        outlineColor: Color.BLACK,
        outlineWidth: 3,
        pixelOffset: new (window as any).Cesium.Cartesian2(0, -12)
      }
    })
    ;(zTip as any)._gizmoMeta = { ...metaBase, axis: 'z' as Axis }

    // Center Uniform / Free Handle (Amber/White)
    const centerHandle = ds.entities.add({
      position: originPos,
      point: {
        pixelSize: 14,
        color: Color.fromCssColorString('#f59e0b'),
        outlineColor: Color.WHITE,
        outlineWidth: 2.5
      }
    })
    ;(centerHandle as any)._gizmoMeta = { ...metaBase, axis: 'uniform' as Axis }

    // Subtle ground ring / dashed guide for rotation/scale context
    const ringPts: Cartesian3[] = []
    const rDeg = armDeg * 0.72
    for (let i = 0; i <= 36; i++) {
      const ang = CesiumMath.toRadians(i * 10)
      ringPts.push(
        Cartesian3.fromDegrees(
          anchor.lon + Math.cos(ang) * rDeg,
          anchor.lat + Math.sin(ang) * rDeg,
          anchor.alt
        )
      )
    }
    const ringEnt = ds.entities.add({
      polyline: {
        positions: ringPts,
        width: 2,
        material: new PolylineDashMaterialProperty({
          color: Color.fromCssColorString('#f8fafc').withAlpha(0.75),
          dashLength: 8
        })
      }
    })
    ;(ringEnt as any)._gizmoMeta = { ...metaBase, axis: 'uniform' as Axis }

    void HeadingPitchRoll
    void Transforms
  }, [viewer, layers, models3D, selectedFeature, selectedModelId, activeTool])

  return null
}
