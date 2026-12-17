import { useCallback, useEffect, useState } from 'react'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  getAudioStatus,
  listAudioDevices,
  startAudioCapture,
  stopAudioCapture,
} from '../commands/audio'
import type { AppSettings, AudioDevice, AudioMeter, AudioSegment, AudioStatus, LoadStatus } from '../types'

const STOPPED_STATUS: AudioStatus = {
  state: 'stopped',
  deviceName: null,
  detail: 'Capture stopped',
  inputSampleRate: null,
  channels: null,
}

export function useAudioEngine(isDesktopApp: boolean, settings: AppSettings) {
  const [devices, setDevices] = useState<AudioDevice[]>([])
  const [deviceStatus, setDeviceStatus] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [status, setStatus] = useState<AudioStatus>(STOPPED_STATUS)
  const [meter, setMeter] = useState<AudioMeter | null>(null)
  const [segments, setSegments] = useState<AudioSegment[]>([])
  const [error, setError] = useState<string | null>(null)

  const loadDevices = useCallback(async () => {
    if (!isDesktopApp) return
    try {
      const availableDevices = await listAudioDevices()
      setDevices(availableDevices)
      setDeviceStatus('ready')
      setError(null)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setDeviceStatus('error')
      setError(message)
      throw reason
    }
  }, [isDesktopApp])
  const refreshDevices = useCallback(async () => {
    if (!isDesktopApp) return
    setDeviceStatus('loading')
    return loadDevices()
  }, [isDesktopApp, loadDevices])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    let unlistenFunctions: UnlistenFn[] = []

    void Promise.all([
      listen<AudioStatus>('audio-status', (event) => {
        if (active) setStatus(event.payload)
      }),
      listen<AudioMeter>('audio-meter', (event) => {
        if (active) setMeter(event.payload)
      }),
      listen<AudioSegment>('audio-segment', (event) => {
        if (active) setSegments((current) => [event.payload, ...current].slice(0, 24))
      }),
      listen<string>('audio-error', (event) => {
        if (active) setError(event.payload)
      }),
    ])
      .then((unlisteners) => {
        if (active) {
          unlistenFunctions = unlisteners
        } else {
          unlisteners.forEach((unlistenEvent) => unlistenEvent())
        }
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Could not subscribe to audio events.')
      })

    void getAudioStatus()
      .then((currentStatus) => {
        if (active) setStatus(currentStatus)
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : 'Could not read audio capture status.')
      })

    void listAudioDevices()
      .then((availableDevices) => {
        if (!active) return
        setDevices(availableDevices)
        setDeviceStatus('ready')
      })
      .catch((reason: unknown) => {
        if (!active) return
        setDeviceStatus('error')
        setError(reason instanceof Error ? reason.message : String(reason))
      })

    return () => {
      active = false
      unlistenFunctions.forEach((unlistenEvent) => unlistenEvent())
    }
  }, [isDesktopApp])

  const start = useCallback(async () => {
    setError(null)
    setMeter(null)
    setSegments([])
    try {
      setStatus(await startAudioCapture(settings))
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(message)
      throw reason
    }
  }, [settings])

  const stop = useCallback(async () => {
    setError(null)
    try {
      setStatus(await stopAudioCapture())
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(message)
      throw reason
    }
  }, [])

  return {
    devices,
    deviceStatus,
    status,
    meter,
    segments,
    error,
    refreshDevices,
    start,
    stop,
  }
}
