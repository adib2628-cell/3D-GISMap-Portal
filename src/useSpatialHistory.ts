import { useCallback, useRef, useState } from 'react'
import type { GISLayer } from './types'

function getMaxUndoEntries(totalFeatures: number): number {
  if (totalFeatures > 25000) return 5
  if (totalFeatures > 5000) return 15
  return 35
}

export function useSpatialHistory(initialLayers: GISLayer[]) {
  const [layers, setLayers] = useState<GISLayer[]>(initialLayers)
  const [undoStack, setUndoStack] = useState<GISLayer[][]>([])
  const [redoStack, setRedoStack] = useState<GISLayer[][]>([])
  const pendingCheckpointRef = useRef<GISLayer[] | null>(null)

  const countFeatures = useCallback((list: GISLayer[]) => {
    return list.reduce((sum, l) => sum + (l.data?.features?.length || 0), 0)
  }, [])

  const pushUndoSnapshot = useCallback(
    (snapshot: GISLayer[]) => {
      const maxEntries = getMaxUndoEntries(countFeatures(snapshot))
      setUndoStack(prev => [...prev.slice(-(maxEntries - 1)), snapshot])
      setRedoStack([])
    },
    [countFeatures]
  )

  const commitLayers = useCallback(
    (updater: (prev: GISLayer[]) => GISLayer[]) => {
      pendingCheckpointRef.current = null
      setLayers(prev => {
        const next = updater(prev)
        if (next !== prev) {
          pushUndoSnapshot(prev)
        }
        return next
      })
    },
    [pushUndoSnapshot]
  )

  const previewLayers = useCallback((updater: (prev: GISLayer[]) => GISLayer[]) => {
    setLayers(prev => {
      if (pendingCheckpointRef.current === null) {
        pendingCheckpointRef.current = prev
      }
      return updater(prev)
    })
  }, [])

  const finalizePreview = useCallback(() => {
    const checkpoint = pendingCheckpointRef.current
    pendingCheckpointRef.current = null
    if (checkpoint) {
      pushUndoSnapshot(checkpoint)
    }
  }, [pushUndoSnapshot])

  const undo = useCallback(
    (onDone?: () => void) => {
      finalizePreview()
      setUndoStack(u => {
        if (u.length === 0) return u
        const prevState = u[u.length - 1]
        setLayers(curr => {
          setRedoStack(r => [...r.slice(-34), curr])
          return prevState
        })
        onDone?.()
        return u.slice(0, -1)
      })
    },
    [finalizePreview]
  )

  const redo = useCallback(
    (onDone?: () => void) => {
      finalizePreview()
      setRedoStack(r => {
        if (r.length === 0) return r
        const nextState = r[r.length - 1]
        setLayers(curr => {
          setUndoStack(u => [...u.slice(-34), curr])
          return nextState
        })
        onDone?.()
        return r.slice(0, -1)
      })
    },
    [finalizePreview]
  )

  return {
    layers,
    setLayers,
    commitLayers,
    previewLayers,
    finalizePreview,
    undo,
    redo,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0
  }
}
