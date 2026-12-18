import { invoke, isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type {
  LlmDiscovery,
  LlmDownloadProgress,
  LlmModelRuntimeStatus,
  LlmProviderKind,
  LlmGenerationOptions,
  ModelStorageStatus,
  RuntimeInstallStatus,
} from '../types'

function assertDesktopApp(): void {
  if (!isTauri()) {
    throw new Error('Local LLM providers are available only in the Murmur desktop app.')
  }
}

export async function discoverLlmModels(
  provider: LlmProviderKind,
  endpoint: string,
  directories: string[],
): Promise<LlmDiscovery> {
  assertDesktopApp()
  return invoke<LlmDiscovery>('discover_llm_models', { provider, endpoint, directories })
}

export async function getLlmModelDetails(
  provider: LlmProviderKind,
  endpoint: string,
  model: string,
): Promise<unknown> {
  assertDesktopApp()
  return invoke('get_llm_model_details', { provider, endpoint, model })
}

export async function generateLlmText(
  provider: LlmProviderKind,
  endpoint: string,
  model: string,
  prompt: string,
  options: LlmGenerationOptions,
): Promise<string> {
  assertDesktopApp()
  return invoke<string>('generate_llm_text', { provider, endpoint, model, prompt, options })
}

export async function getLlmModelRuntimeStatus(
  provider: LlmProviderKind,
  endpoint: string,
  model: string,
): Promise<LlmModelRuntimeStatus> {
  assertDesktopApp()
  return invoke<LlmModelRuntimeStatus>('get_llm_model_runtime_status', { provider, endpoint, model })
}

export async function loadLlmModel(
  provider: LlmProviderKind,
  endpoint: string,
  model: string,
): Promise<void> {
  assertDesktopApp()
  return invoke('load_llm_model', { provider, endpoint, model })
}

export async function unloadLlmModel(
  provider: LlmProviderKind,
  endpoint: string,
  model: string,
): Promise<void> {
  assertDesktopApp()
  return invoke('unload_llm_model', { provider, endpoint, model })
}

export async function pullLlmModel(
  provider: LlmProviderKind,
  endpoint: string,
  model: string,
): Promise<void> {
  assertDesktopApp()
  return invoke('pull_llm_model', { provider, endpoint, model })
}

export async function downloadGgufModel(modelId: string, directory: string): Promise<string> {
  assertDesktopApp()
  return invoke<string>('download_gguf_model', { modelId, directory })
}

export async function deleteLlmModel(
  provider: LlmProviderKind,
  endpoint: string,
  model: string,
): Promise<void> {
  assertDesktopApp()
  return invoke('delete_llm_model', { provider, endpoint, model })
}

export async function getModelStorageStatus(directory: string): Promise<ModelStorageStatus> {
  assertDesktopApp()
  return invoke<ModelStorageStatus>('get_model_storage_status', { directory })
}

export async function getLlmRuntimeStatus(
  provider: LlmProviderKind,
  endpoint: string,
): Promise<RuntimeInstallStatus> {
  assertDesktopApp()
  return invoke<RuntimeInstallStatus>('get_llm_runtime_status', { provider, endpoint })
}

export async function installLlmRuntime(provider: LlmProviderKind): Promise<RuntimeInstallStatus> {
  assertDesktopApp()
  return invoke<RuntimeInstallStatus>('install_llm_runtime', { provider })
}

export async function startLlmRuntime(
  provider: LlmProviderKind,
  endpoint: string,
  directories: string[],
): Promise<RuntimeInstallStatus> {
  assertDesktopApp()
  return invoke<RuntimeInstallStatus>('start_llm_runtime', { provider, endpoint, directories })
}

export async function getModelManagerStatus(): Promise<import('../types').ModelManagerStatus> {
  assertDesktopApp()
  return invoke<import('../types').ModelManagerStatus>('get_model_manager_status')
}

export async function clearModelOperationQueue(): Promise<void> {
  assertDesktopApp()
  await invoke('clear_model_operation_queue')
}

export async function setModelManagerActive(activeModel: import('../types').ManagedModelKind): Promise<void> {
  assertDesktopApp()
  await invoke('set_model_manager_active', { activeModel })
}

export async function chooseModelDirectory(): Promise<string | null> {
  assertDesktopApp()
  const selected = await open({
    directory: true,
    multiple: false,
    title: 'Choose a local model directory',
  })
  return typeof selected === 'string' ? selected : null
}

export type LlmProgressPayload = {
  provider: LlmDownloadProgress['provider']
  model: string
  progress: LlmDownloadProgress['progress']
}

export type { RuntimeInstallProgress, RuntimeInstallStatus } from '../types'
