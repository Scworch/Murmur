import { invoke, isTauri } from '@tauri-apps/api/core'
import type { AsrBackend, AsrCapabilities, AsrProviderKind, AsrStatus } from '../types'

function assertDesktopApp(): void {
  if (!isTauri()) {
    throw new Error('Local ASR inference is available only in the Murmur desktop app.')
  }
}

export async function getAsrStatus(): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('get_asr_status')
}

export async function getAsrCapabilities(): Promise<AsrCapabilities> {
  assertDesktopApp()
  return invoke<AsrCapabilities>('get_asr_capabilities')
}

export async function selectAsrProvider(provider: AsrProviderKind): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('select_asr_provider', { provider })
}

export async function downloadAsrModel(): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('download_asr_model')
}

export async function loadAsrModel(backend: AsrBackend): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('load_asr_model', { backend })
}

export async function unloadAsrModel(): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('unload_asr_model')
}

export async function cancelAsrModelDownload(): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('cancel_asr_model_download')
}
