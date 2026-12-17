import { invoke, isTauri } from '@tauri-apps/api/core'
import type {
  LlmModelInfo,
  LlmProviderKind,
  LlmStatus,
  ThoughtPromptResult,
} from '../types'

function assertDesktopApp(): void {
  if (!isTauri()) {
    throw new Error('Local LLM providers are available only in the Murmur desktop app.')
  }
}

export async function getLlmStatus(
  provider: LlmProviderKind,
  baseUrl: string,
): Promise<LlmStatus> {
  assertDesktopApp()
  return invoke<LlmStatus>('get_llm_status', { provider, baseUrl })
}

export async function listLlmModels(
  provider: LlmProviderKind,
  baseUrl: string,
): Promise<LlmModelInfo[]> {
  assertDesktopApp()
  return invoke<LlmModelInfo[]>('list_llm_models', { provider, baseUrl })
}

export async function generateThoughtPrompt(request: {
  provider: LlmProviderKind
  baseUrl?: string
  model: string
  transcript: string
  projectSummary?: string
  projectTerms?: string
  temperature?: number
  maxContextTokens?: number
}): Promise<ThoughtPromptResult> {
  assertDesktopApp()
  return invoke<ThoughtPromptResult>('generate_thought_prompt', { request })
}
