/**
 * The openai-compatible endpoint presets, as the settings modal lists them.
 *
 * The viewer bundle cannot import src/shared/openai-compat-presets.ts (the
 * viewer compiles on its own root), so this is a copy of the fields the form
 * needs. tests/shared/openrouter-settings-surface.test.ts keeps the two in
 * step: add a preset there and here together.
 */
export interface OpenAICompatPresetOption {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  /** Shown under the preset select when the preset needs a setting the defaults cannot cover. */
  note?: string;
}

export const OPENAI_COMPAT_PRESET_OPTIONS: readonly OpenAICompatPresetOption[] = [
  { id: 'nvidia-nim', label: 'NVIDIA NIM (build.nvidia.com)', baseUrl: 'https://integrate.api.nvidia.com/v1', defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
  { id: 'orcarouter', label: 'OrcaRouter (orcarouter.ai)', baseUrl: 'https://api.orcarouter.ai/v1', defaultModel: 'openai/gpt-4o-mini' },
  { id: 'api-route', label: 'API Route (api-route.com)', baseUrl: 'https://global.api-route.com/v1', defaultModel: '' },
  { id: 'modelgo', label: 'ModelGo (modelgo.ai)', baseUrl: 'https://api.modelgo.ai/v1', defaultModel: '' },
  { id: 'opper', label: 'Opper (opper.ai)', baseUrl: 'https://api.opper.ai/v3/compat', defaultModel: 'gpt-5.4-mini' },
  { id: 'atlascloud', label: 'Atlas Cloud (atlascloud.ai)', baseUrl: 'https://api.atlascloud.ai/v1', defaultModel: 'deepseek-ai/deepseek-v4-flash' },
  { id: 'popnow', label: 'PopNow (popnow.ai)', baseUrl: 'https://api.popnow.ai/v1', defaultModel: 'deepseek/v4-flash/chat' },
  { id: 'runcrate', label: 'Runcrate (runcrate.ai)', baseUrl: 'https://api.runcrate.ai/v1', defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash' },
  { id: 'cheapaimodel', label: 'cheapaimodel (cheapaimodel.ai)', baseUrl: 'https://api.cheapaimodel.ai/v1', defaultModel: 'deepseek-v4-1-flash' },
  { id: 'obscurify-ai', label: 'Obscurify.ai (obscurify.ai)', baseUrl: 'https://obscurify.ai/v1', defaultModel: 'deepseek/deepseek-v4-flash' },
  { id: 'standardcompute', label: 'Standard Compute (standardcompute.com)', baseUrl: 'https://api.stdcmpt.com/v1', defaultModel: 'deepseek/deepseek-v4-flash' },
  { id: 'uberllm', label: 'MartLLM (martllm.com)', baseUrl: 'https://api.martllm.com/v1', defaultModel: 'deepseek/deepseek-v4.1-flash' },
  { id: 'hopbase', label: 'HopBase (hop-base.com)', baseUrl: 'https://api.hop-base.com/v1', defaultModel: 'deepseek-v4.1-flash' },
  { id: 'trustedrouter', label: 'TrustedRouter (trustedrouter.com)', baseUrl: 'https://api.trustedrouter.com/v1', defaultModel: 'deepseek/deepseek-v4-flash' },
  { id: 'atmorouter', label: 'AtmoRouter (atmorouter.dev)', baseUrl: 'https://atmorouter.dev/v1', defaultModel: 'zai/glm-5.3-flash' },
  { id: 'worldrouter', label: 'WorldRouter (worldrouter.ai)', baseUrl: 'https://inference-api.worldrouter.ai/v1', defaultModel: 'deepseek-v4-flash' },
  { id: 'aigrow', label: 'AIGROW (aigrow.gg)', baseUrl: 'https://aigrow.gg/v1', defaultModel: 'claude-haiku-5.5' },
  { id: 'straitly', label: 'Straitly (straitly.ai)', baseUrl: 'https://api.straitly.ai/v1', defaultModel: 'deepseek/deepseek-v4-1-flash-1017' },
  { id: 'teamorouter', label: 'TeamoRouter (teamorouter.com)', baseUrl: 'https://api.teamorouter.com/v1', defaultModel: 'glm-5.3-flash' },
  { id: 'llmtr', label: 'LLMTR (llmtr.com)', baseUrl: 'https://llmtr.com/v1', defaultModel: 'qwen/qwen3.8-flash' },
  { id: 'synap', label: 'Synap (synap402.com)', baseUrl: 'https://synap402.com/v1', defaultModel: 'qwen3-coder-30b' },
  { id: 'nodecode', label: 'Nodecode (nodecode.ai)', baseUrl: 'https://api.nodecode.ai/v1', defaultModel: 'nodecode-cyber-v1' },
  { id: 'ruapi', label: 'RuAPI (ruapi.ai)', baseUrl: 'https://www.ruapi.ai/v1', defaultModel: 'deepseek-flash' },
  { id: 'inference', label: 'Inference.net (inference.net)', baseUrl: 'https://api.inference.net/v1', defaultModel: 'deepseek-v4.1-flash-1017' },
  { id: 'kitool', label: 'Kitool (kitool.ai)', baseUrl: 'https://kitool.ai/v1', defaultModel: 'deepseek-v4.1-flash-1214' },
  { id: 'sidehop', label: 'Sidehop (sidehop.com)', baseUrl: 'https://api.sidehop.com/v1', defaultModel: 'minimax-m3.1-flash' },
  { id: 'atlara', label: 'Atlara (atlara.ai)', baseUrl: 'https://api.atlara.ai/v1', defaultModel: 'DeepSeek-V4.1-Flash' },
  { id: 'flatkey', label: 'Flatkey (flatkey.ai)', baseUrl: 'https://router.flatkey.ai/v1', defaultModel: 'deepseek-v4-1-flash-1214' },
  { id: 'voight', label: 'Voight (voight.xyz)', baseUrl: 'https://gateway.voight.xyz/v1', defaultModel: 'qwen/qwen4-35b-a3b' },
  { id: 'haryai', label: 'HaryAI (haryai.com)', baseUrl: 'https://api.haryai.com/v1', defaultModel: 'gpt-6-luna' },
  { id: 'builditomi', label: 'BuildItOmi (builditomi.com)', baseUrl: 'https://api.builditomi.com/v1', defaultModel: 'arka-1.3-max' },
  { id: 'infron', label: 'Infron (infron.ai)', baseUrl: 'https://llm.onerouter.pro/v1', defaultModel: 'openai/gpt-4o-mini' },
  { id: 'cheaper-inference', label: 'Cheaper Inference', baseUrl: 'https://api.cheaperinference.com/v1', defaultModel: 'gpt-5.4-mini' },
  { id: 'gmicloud', label: 'GMI Cloud (gmicloud.ai)', baseUrl: 'https://api.gmi-serving.com/v1', defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash' },
  { id: 'wafer', label: 'Wafer (wafer.ai)', baseUrl: 'https://pass.wafer.ai/v1', defaultModel: 'DeepSeek-V4.1-Flash' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat' },
  { id: 'qwencloud', label: 'QwenCloud (qwencloud.com)', baseUrl: 'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1', defaultModel: 'qwen3.8-flash', note: 'A key works only in the region it was created in. The default endpoint is Singapore; keys from another region need that region\'s Base URL.' },
  { id: 'opencode-go', label: 'OpenCode Go (opencode.ai)', baseUrl: 'https://opencode.ai/inference/go/openai/v1', defaultModel: 'kimi-k3' },
  { id: 'opencode-zen', label: 'OpenCode Zen (opencode.ai)', baseUrl: 'https://opencode.ai/inference/openai/v1', defaultModel: '' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', defaultModel: '' },
  { id: 'together', label: 'Together AI', baseUrl: 'https://api.together.xyz/v1', defaultModel: '' },
  { id: 'minimax', label: 'MiniMax (global)', baseUrl: 'https://api.minimax.io/v1', defaultModel: 'MiniMax-M3' },
  { id: 'minimax-cn', label: 'MiniMax (China)', baseUrl: 'https://api.minimaxi.com/v1', defaultModel: 'MiniMax-M3' },
  { id: 'iflytek', label: 'iFlytek Spark (Astron MaaS)', baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2', defaultModel: 'spark-x2.5', note: 'Token Plan keys need Base URL https://maas-token-api.cn-huabei-1.xf-yun.com/v2; the default endpoint is pay-as-you-go and answers them with 403.' },
  { id: 'ollama', label: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', defaultModel: '' },
  { id: 'lmstudio', label: 'LM Studio (local)', baseUrl: 'http://localhost:1234/v1', defaultModel: '' },
  { id: 'rapidmlx', label: 'Rapid-MLX (local, Apple Silicon)', baseUrl: 'http://localhost:8000/v1', defaultModel: '' },
  { id: 'dory2-metal', label: 'dory2-metal (local, Apple Silicon)', baseUrl: 'http://localhost:8427/v1', defaultModel: 'dory2-4b' },
  { id: 'vllm', label: 'vLLM (self-hosted)', baseUrl: 'http://localhost:8000/v1', defaultModel: '' },
  { id: 'custom', label: 'Custom OpenAI-compatible endpoint', baseUrl: '', defaultModel: '' },
];

/** The preset a stored id selects: unknown or blank ids mean `custom`, as on the worker. */
export function openAICompatPresetOption(id: string | undefined): OpenAICompatPresetOption {
  const wanted = (id ?? '').trim().toLowerCase() || 'custom';
  return OPENAI_COMPAT_PRESET_OPTIONS.find(preset => preset.id === wanted)
    ?? OPENAI_COMPAT_PRESET_OPTIONS.find(preset => preset.id === 'custom')!;
}
