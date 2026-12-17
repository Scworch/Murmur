import { invoke, isTauri } from '@tauri-apps/api/core'
import type { LocalGgufModel, ProjectIndexResult } from '../types'

function assertDesktopApp(): void {
  if (!isTauri()) throw new Error('Project indexing is available only in the Murmur desktop app.')
}

export async function scanProjectIndex(rootPath: string): Promise<ProjectIndexResult> {
  assertDesktopApp()
  return invoke<ProjectIndexResult>('scan_project_index', { rootPath })
}

export async function scanGgufModels(directories: string[]): Promise<LocalGgufModel[]> {
  assertDesktopApp()
  return invoke<LocalGgufModel[]>('scan_gguf_models', { directories })
}
