import { invoke, isTauri } from '@tauri-apps/api/core'
import type { RuntimeStatus } from '../types'

export async function getRuntimeStatus(): Promise<RuntimeStatus> {
  if (!isTauri()) {
    throw new Error('Runtime status is available only in the Murmur desktop app.')
  }

  return invoke<RuntimeStatus>('get_runtime_status')
}
