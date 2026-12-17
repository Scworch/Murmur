import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import type { ResourceMetrics } from '../types'

export function useResourceMetrics(isDesktopApp: boolean) {
  const [metrics, setMetrics] = useState<ResourceMetrics | null>(null)

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    let unlisten: (() => void) | undefined

    void listen<ResourceMetrics>('resource-metrics', (event) => {
      if (active) setMetrics(event.payload)
    })
      .then((stopListening) => {
        if (active) {
          unlisten = stopListening
        } else {
          stopListening()
        }
      })
      .catch((reason: unknown) => {
        console.error('Could not subscribe to resource metrics.', reason)
      })

    return () => {
      active = false
      unlisten?.()
    }
  }, [isDesktopApp])

  return metrics
}
