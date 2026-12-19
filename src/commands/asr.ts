import { invoke, isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type {
  AsrBackend,
  AsrCapabilities,
  AsrProviderKind,
  AsrStatus,
  AsrStorageStatus,
} from '../types'

function assertDesktopApp(): void {
  if (!isTauri()) {
    throw new Error('Local ASR inference is available only in the Murmur desktop app.')
  }
}

export async function getAsrStatus(): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('get_asr_status')
}

export async function waitForAsrIdle(): Promise<void> {
  assertDesktopApp()
  return invoke<void>('wait_for_asr_idle')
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

export async function getAsrStorageStatus(): Promise<AsrStorageStatus> {
  assertDesktopApp()
  return invoke<AsrStorageStatus>('get_asr_storage_status')
}

export async function chooseAsrModelDirectory(): Promise<string | null> {
  assertDesktopApp()
  const selected = await open({
    directory: true,
    multiple: false,
    title: 'Choose a directory for speech models',
  })
  return typeof selected === 'string' ? selected : null
}

export async function setAsrModelDirectory(directory: string | null): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('set_asr_model_directory', { directory })
}

export async function verifyAsrModel(): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('verify_asr_model')
}

export async function deleteAsrModel(): Promise<AsrStatus> {
  assertDesktopApp()
  return invoke<AsrStatus>('delete_asr_model')
}
