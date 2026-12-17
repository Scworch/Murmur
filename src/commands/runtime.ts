import { invoke, isTauri } from '@tauri-apps/api/core'
import type { BuildInfo, RuntimeStatus } from '../types'

export async function getBuildInfo(): Promise<BuildInfo> {
  if (!isTauri()) {
    throw new Error('Build information is available only in the Murmur desktop app.')
  }

  return invoke<BuildInfo>('get_build_info')
}

export async function getRuntimeStatus(): Promise<RuntimeStatus> {
  if (!isTauri()) {
    throw new Error('Runtime status is available only in the Murmur desktop app.')
  }

  return invoke<RuntimeStatus>('get_runtime_status')
}
