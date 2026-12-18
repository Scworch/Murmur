export interface RecommendedModel {
  id: string
  name: string
  ggufFilenameToken: string
  vramTier: string
  parameters: string
  quantization: string
  weightBytes: number
  kvCacheGiB: number
  runtimeGiB: number
  estimatedMemoryGiB: number
  recommendedContext: number
  purpose: string
  ollamaModel: string
}

export const MODEL_CATALOG: RecommendedModel[] = [
  {
    id: 'qwen3-06b',
    name: 'Qwen3 0.6B',
    ggufFilenameToken: 'qwen3-0.6b',
    vramTier: '4 GB',
    parameters: '0.6B',
    quantization: 'Q8_0',
    weightBytes: 639_446_688,
    kvCacheGiB: 0.2,
    runtimeGiB: 0.9,
    estimatedMemoryGiB: 1.7,
    recommendedContext: 4096,
    purpose: 'Very fast, short tasks and low-memory systems.',
    ollamaModel: 'qwen3:0.6b',
  },
  {
    id: 'qwen3-17b',
    name: 'Qwen3 1.7B',
    ggufFilenameToken: 'qwen3-1.7b',
    vramTier: '6 GB',
    parameters: '1.7B',
    quantization: 'Q8_0',
    weightBytes: 1_834_426_016,
    kvCacheGiB: 0.5,
    runtimeGiB: 1.0,
    estimatedMemoryGiB: 3.3,
    recommendedContext: 8192,
    purpose: 'Lightweight multilingual everyday assistance.',
    ollamaModel: 'qwen3:1.7b',
  },
  {
    id: 'qwen3-4b',
    name: 'Qwen3 4B Instruct 2507',
    ggufFilenameToken: 'qwen3-4b-instruct-2507',
    vramTier: '8 GB',
    parameters: '4B',
    quantization: 'Q4_K_M',
    weightBytes: 2_497_281_120,
    kvCacheGiB: 1.1,
    runtimeGiB: 1.2,
    estimatedMemoryGiB: 4.7,
    recommendedContext: 8192,
    purpose: 'Balanced instruction following and quality for local work.',
    ollamaModel: 'qwen3:4b',
  },
  {
    id: 'gemma4-e2b',
    name: 'Gemma 4 E2B',
    ggufFilenameToken: 'gemma-4-e2b-it',
    vramTier: '8 GB',
    parameters: '5.1B',
    quantization: 'Q4_K_M',
    weightBytes: 3_106_738_272,
    kvCacheGiB: 1.1,
    runtimeGiB: 1.8,
    estimatedMemoryGiB: 6.0,
    recommendedContext: 8192,
    purpose: 'Compact multilingual, multimodal, reasoning and coding model for local work.',
    ollamaModel: 'gemma4:e2b',
  },
  {
    id: 'gemma4-e4b',
    name: 'Gemma 4 E4B',
    ggufFilenameToken: 'gemma-4-e4b-it',
    vramTier: '12 GB',
    parameters: '8.0B',
    quantization: 'Q4_K_M',
    weightBytes: 4_977_171_584,
    kvCacheGiB: 1.5,
    runtimeGiB: 2.0,
    estimatedMemoryGiB: 8.5,
    recommendedContext: 8192,
    purpose: 'Higher-quality multilingual, multimodal, reasoning and agentic coding assistance.',
    ollamaModel: 'gemma4:e4b',
  },
  {
    id: 'qwen3-8b',
    name: 'Qwen3 8B',
    ggufFilenameToken: 'qwen3-8b',
    vramTier: '12 GB',
    parameters: '8B',
    quantization: 'Q4_K_M',
    weightBytes: 5_027_783_488,
    kvCacheGiB: 1.1,
    runtimeGiB: 1.5,
    estimatedMemoryGiB: 7.3,
    recommendedContext: 8192,
    purpose: 'Stronger multilingual instruction following.',
    ollamaModel: 'qwen3:8b',
  },
  {
    id: 'qwen3-14b',
    name: 'Qwen3 14B',
    ggufFilenameToken: 'qwen3-14b',
    vramTier: '16 GB',
    parameters: '14B',
    quantization: 'Q4_K_M',
    weightBytes: 9_001_752_960,
    kvCacheGiB: 1.3,
    runtimeGiB: 1.7,
    estimatedMemoryGiB: 11.4,
    recommendedContext: 8192,
    purpose: 'Higher-quality general and multilingual responses.',
    ollamaModel: 'qwen3:14b',
  },
  {
    id: 'qwen3-30b',
    name: 'Qwen3 30B-A3B Instruct 2507',
    ggufFilenameToken: 'qwen3-30b-a3b-instruct-2507',
    vramTier: '24 GB+',
    parameters: '30B total · 3B active',
    quantization: 'Q4_K_M',
    weightBytes: 18_556_686_752,
    kvCacheGiB: 0.8,
    runtimeGiB: 2.0,
    estimatedMemoryGiB: 20.1,
    recommendedContext: 8192,
    purpose: 'High-quality answers on workstations with ample memory.',
    ollamaModel: 'qwen3:30b-a3b',
  },
  {
    id: 'qwen3-hybrid',
    name: 'Qwen3 8B · CPU / Hybrid',
    ggufFilenameToken: 'qwen3-8b',
    vramTier: 'CPU / Hybrid',
    parameters: '8B',
    quantization: 'Q4_K_M',
    weightBytes: 5_027_783_488,
    kvCacheGiB: 1.1,
    runtimeGiB: 2.0,
    estimatedMemoryGiB: 7.8,
    recommendedContext: 4096,
    purpose: 'Allow 16 GB system RAM; llama.cpp can offload only some layers to VRAM.',
    ollamaModel: 'qwen3:8b',
  },
]

export function getModelDisplayName(modelId: string): string {
  const path = modelId
    .replace(/^\\\\\?\\UNC\\/i, '\\\\')
    .replace(/^\\\\\?\\/, '')
  const filename = path.split(/[\\/]/).pop() ?? path
  const normalizedFilename = filename.toLowerCase()
  const catalogModel = MODEL_CATALOG.find((model) =>
    model.ollamaModel.toLowerCase() === modelId.toLowerCase()
      || normalizedFilename.includes(model.ggufFilenameToken.toLowerCase()),
  )
  if (catalogModel) return catalogModel.name

  const name = filename.replace(/\.gguf$/i, '').replace(/[-_]+/g, ' ').trim()
  return name || modelId
}
