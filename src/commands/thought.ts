import { invoke, isTauri } from '@tauri-apps/api/core'
import { DEFAULT_SETTINGS } from '../configuration/settings'
import { MODEL_CATALOG } from '../data/modelCatalog'
import type {
  AppSettings,
  LlmGenerationOptions,
  ThoughtGenerationResult,
} from '../types'

export async function processThought(
  input: string,
  cancellationId: string,
  settings: AppSettings,
  projectId: number | null,
  repositoryPath: string | null,
  recentTasks: string[],
  clarificationHistory: string[] = [],
): Promise<ThoughtGenerationResult> {
  if (!isTauri()) {
    throw new Error('Thought processing is available only in the Murmur desktop app.')
  }
  const recommendedContext = MODEL_CATALOG.find((recommendation) => {
    const model = settings.llmModel.toLowerCase()
    return model === recommendation.id
      || model === recommendation.ollamaModel.toLowerCase()
      || model.includes(recommendation.ggufFilenameToken.toLowerCase())
  })?.recommendedContext
  const contextLength = settings.llmContextLength === DEFAULT_SETTINGS.llmContextLength
    ? recommendedContext ?? settings.llmContextLength
    : settings.llmContextLength
  const options: LlmGenerationOptions = {
    temperature: settings.llmTemperature,
    topP: settings.llmTopP,
    contextLength,
  }
  return invoke<ThoughtGenerationResult>('process_thought', {
    cancellationId,
    provider: settings.llmProvider,
    endpoint: settings.llmEndpoint,
    model: settings.llmModel,
    input,
    projectId,
    repositoryPath,
    recentTasks,
    clarificationHistory,
    sequentialModelLoading: settings.sequentialModelLoading,
    modelUnloadDelaySeconds: settings.modelUnloadDelaySeconds,
    maxLlmRamPercent: settings.maxLlmRamPercent,
    options,
  })
}

export async function cancelThoughtGeneration(cancellationId: string): Promise<boolean> {
  if (!isTauri()) {
    throw new Error('Thought processing is available only in the Murmur desktop app.')
  }
  return invoke<boolean>('cancel_thought_generation', { cancellationId })
}
