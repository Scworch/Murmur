import { invoke, isTauri } from '@tauri-apps/api/core'
import type { AppSettings, AudioDevice, AudioStatus } from '../types'

function assertDesktopApp(): void {
  if (!isTauri()) {
    throw new Error('Audio capture is available only in the Murmur desktop app.')
  }
}

export async function listAudioDevices(): Promise<AudioDevice[]> {
  assertDesktopApp()
  return invoke<AudioDevice[]>('list_audio_devices')
}

export async function getAudioStatus(): Promise<AudioStatus> {
  assertDesktopApp()
  return invoke<AudioStatus>('get_audio_status')
}

export async function startAudioCapture(settings: AppSettings): Promise<AudioStatus> {
  assertDesktopApp()
  return invoke<AudioStatus>('start_audio_capture', {
    settings: {
      deviceId: settings.microphone || 'default',
      vadEnabled: settings.vadEnabled,
      vadThreshold: settings.vadThreshold,
      vadSilenceDurationMs: settings.vadSilenceDurationMs,
      vadPreRollMs: settings.vadPreRollMs,
      vadPostRollMs: settings.vadPostRollMs,
    },
  })
}

export async function stopAudioCapture(): Promise<AudioStatus> {
  assertDesktopApp()
  return invoke<AudioStatus>('stop_audio_capture')
}

export async function configureRecordingHotkey(settings: AppSettings): Promise<void> {
  assertDesktopApp()
  await invoke('configure_recording_hotkey', {
    deviceId: settings.microphone || 'default',
    vadEnabled: settings.vadEnabled,
    vadThreshold: settings.vadThreshold,
    vadSilenceDurationMs: settings.vadSilenceDurationMs,
    vadPreRollMs: settings.vadPreRollMs,
    vadPostRollMs: settings.vadPostRollMs,
    toggleMode: settings.pushToTalkToggle,
  })
}
