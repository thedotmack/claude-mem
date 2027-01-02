// SPDX-License-Identifier: Apache-2.0

/**
 * Endpoint presets for the `openai-compatible` provider.
 *
 * WHY THIS IS NOT JUST CLAUDE_MEM_OPENROUTER_BASE_URL. That setting already
 * turns the OpenRouter client into a generic OpenAI-compatible client, and it
 * is how people reach DeepSeek and LM Studio today. But it does so by riding
 * inside the OpenRouter provider, which carries three things that belong to
 * openrouter.ai and to the cmem.ai gateway specifically:
 *
 *   1. `HTTP-Referer` / `X-Title` attribution headers, which are sent to
 *      whatever host the base URL names. Pointing that at NVIDIA means
 *      claude-mem's OpenRouter leaderboard identity is announced to NVIDIA.
 *   2. `usage: { include: true }`, gated on the URL containing `openrouter.ai`
 *      — one special case that has to keep growing per endpoint.
 *   3. The cmem-gateway tuple locking in `resolveOpenRouterConfig`: a
 *      deliberately intricate set of rules about when a persisted base URL
 *      pins a persisted key, so an account-delivered gateway credential is
 *      never sent to a host the user just repointed. Every one of those rules
 *      is correct and none of them mean anything for a self-configured
 *      endpoint — but a user reaching NVIDIA still has to reason about them,
 *      because their config shares the same three settings keys.
 *
 * So a third-party endpoint gets its own provider id and its own settings,
 * built on the same `OpenAICompatibleProvider` scaffolding. Nothing about the
 * OpenRouter path changes, and `CLAUDE_MEM_OPENROUTER_BASE_URL` keeps working
 * for anyone already using it.
 *
 * A preset is only a default base URL plus a default model — everything a
 * preset sets can be overridden by the matching setting. `custom` (or an empty
 * preset) means "I will supply the base URL myself", which is the escape hatch
 * for any endpoint not listed here.
 */

export interface OpenAICompatPreset {
  id: string;
  /** Shown in the installer and the settings UI. */
  label: string;
  /** OpenAI-compatible base URL. Empty for `custom`. */
  baseUrl: string;
  /**
   * Model used when CLAUDE_MEM_OPENAI_COMPAT_MODEL is unset. Empty when there
   * is no sensible default (a local server serves whatever the user loaded).
   */
  defaultModel: string;
  /** False for local servers that accept any bearer token, or none. */
  requiresApiKey: boolean;
  /** One line for the installer/docs. */
  hint: string;
  /**
   * Header that carries the observed session's hashed id on every request,
   * for endpoints that route or cache per conversation.
   */
  sessionHeader?: string;
  /**
   * How this endpoint is asked to skip thinking, when it ignores the
   * OpenAI-compatible `reasoning: { enabled: false }` shape. Unset means that
   * shape.
   */
  reasoningOff?: OpenAICompatReasoningOff;
}

/**
 * How an endpoint is asked to skip thinking. `reasoning-disabled` is the
 * OpenAI-compatible shape; `effort-none` is an OpenAI `reasoning_effort`,
 * which some gateways honour when they ignore the former.
 */
export type OpenAICompatReasoningOff = 'reasoning-disabled' | 'effort-none';

export const OPENAI_COMPAT_PRESETS: readonly OpenAICompatPreset[] = [
  {
    id: 'nvidia-nim',
    label: 'NVIDIA NIM (build.nvidia.com)',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    // A small, fast model: observation extraction is a high-volume structured
    // task, not a reasoning benchmark. Override with any id from
    // build.nvidia.com — the value is passed verbatim.
    defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    requiresApiKey: true,
    hint: 'Free hosted inference across NVIDIA-served models. Key starts with nvapi- from build.nvidia.com.',
  },
  {
    id: 'orcarouter',
    label: 'OrcaRouter (orcarouter.ai)',
    baseUrl: 'https://api.orcarouter.ai/v1',
    defaultModel: 'openai/gpt-4o-mini',
    requiresApiKey: true,
    hint: 'One sk-orca- key for provider-scoped model ids such as anthropic/claude-haiku-4.5.',
  },
  {
    id: 'api-route',
    label: 'API Route (api-route.com)',
    baseUrl: 'https://global.api-route.com/v1',
    defaultModel: '',
    requiresApiKey: true,
    hint: 'API Route key; select a chat-completions model from your account catalog. Model ids are passed verbatim.',
  },
  {
    id: 'modelgo',
    label: 'ModelGo (modelgo.ai)',
    baseUrl: 'https://api.modelgo.ai/v1',
    // ModelGo keys expose the logical models enabled for that account. Do not
    // guess one here: users should choose a chat-completions model returned by
    // their authenticated GET /v1/models request.
    defaultModel: '',
    requiresApiKey: true,
    hint: 'mgk_ key from console.modelgo.ai; choose a logical chat-completions model returned by api.modelgo.ai/v1/models.',
  },
  {
    id: 'opper',
    label: 'Opper (opper.ai)',
    baseUrl: 'https://api.opper.ai/v3/compat',
    // A pooled model id: Opper picks the route per request. A small model for
    // the same reason as NVIDIA's default, extraction is high volume.
    defaultModel: 'gpt-5.4-mini',
    requiresApiKey: true,
    hint: 'EU-hosted gateway. One Opper key for pooled model ids such as claude-haiku-4-5; a provider/model id pins one route.',
  },
  {
    id: 'atlascloud',
    label: 'Atlas Cloud (atlascloud.ai)',
    baseUrl: 'https://api.atlascloud.ai/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are vendor-prefixed and passed verbatim.
    defaultModel: 'deepseek-ai/deepseek-v4-flash',
    requiresApiKey: true,
    hint: 'One Atlas Cloud key for vendor-prefixed model ids such as deepseek-ai/deepseek-v4-flash or zai-org/glm-5.3.',
  },
  {
    id: 'popnow',
    label: 'PopNow (popnow.ai)',
    baseUrl: 'https://api.popnow.ai/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids end in a task suffix and are passed verbatim.
    defaultModel: 'deepseek/v4-flash/chat',
    requiresApiKey: true,
    hint: 'One PopNow key for chat model ids such as deepseek/v4-flash/chat or moonshot/kimi-k3/chat.',
  },
  {
    id: 'runcrate',
    label: 'Runcrate (runcrate.ai)',
    baseUrl: 'https://api.runcrate.ai/v1',
    // A small, fast open model for the same reason as NVIDIA's default:
    // extraction is high volume. Ids are vendor-prefixed and passed verbatim.
    defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash',
    requiresApiKey: true,
    hint: 'rc_live_ key from runcrate.ai; vendor-prefixed open model ids such as deepseek-ai/DeepSeek-V4.1-Flash or zai-org/GLM-5.3.',
  },
  {
    id: 'cheapaimodel',
    label: 'cheapaimodel (cheapaimodel.ai)',
    baseUrl: 'https://api.cheapaimodel.ai/v1',
    // A small, fast open model for the same reason as NVIDIA's default:
    // extraction is high volume. Ids are passed verbatim.
    defaultModel: 'deepseek-v4-1-flash',
    requiresApiKey: true,
    hint: 'Key from console.cheapaimodel.ai; open model ids such as deepseek-v4-1-flash or glm-5.3.',
  },
  {
    id: 'obscurify-ai',
    label: 'Obscurify.ai (obscurify.ai)',
    baseUrl: 'https://obscurify.ai/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are vendor-prefixed and passed verbatim.
    defaultModel: 'deepseek/deepseek-v4-flash',
    requiresApiKey: true,
    hint: 'sk-obs1_ key from obscurify.ai/account; vendor-prefixed model ids such as deepseek/deepseek-v4-flash or z-ai/glm-5.3. Obscurify says prompts and responses are not stored.',
  },
  {
    id: 'standardcompute',
    label: 'Standard Compute (standardcompute.com)',
    baseUrl: 'https://api.stdcmpt.com/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are vendor-prefixed and passed verbatim.
    defaultModel: 'deepseek/deepseek-v4-flash',
    requiresApiKey: true,
    hint: 'Key from standardcompute.com/dashboard/api-keys; vendor-prefixed model ids such as deepseek/deepseek-v4-flash or z-ai/glm-5.3. US endpoint: https://us.stdcmpt.com/v1.',
  },
  {
    // The id is the service's former name, kept so saved settings still resolve.
    id: 'uberllm',
    label: 'MartLLM (martllm.com)',
    baseUrl: 'https://api.martllm.com/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are vendor-prefixed and passed verbatim.
    defaultModel: 'deepseek/deepseek-v4.1-flash',
    requiresApiKey: true,
    hint: 'Key from martllm.com/dashboard/keys; vendor-prefixed model ids such as deepseek/deepseek-v4.1-flash or z-ai/glm-5.2, listed at api.martllm.com/v1/models.',
  },
  {
    id: 'hopbase',
    label: 'HopBase (hop-base.com)',
    baseUrl: 'https://api.hop-base.com/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are passed verbatim.
    defaultModel: 'deepseek-v4.1-flash',
    requiresApiKey: true,
    hint: 'Key from the HopBase console; model ids such as deepseek-v4.1-flash or claude-haiku-5-5, as listed by GET api.hop-base.com/v1/models for your key.',
  },
  {
    id: 'trustedrouter',
    label: 'TrustedRouter (trustedrouter.com)',
    baseUrl: 'https://api.trustedrouter.com/v1',
    // A cheap, fast fixed model for the same reason as NVIDIA's default:
    // extraction is high volume. trustedrouter/auto stays opt-in, since it
    // routes each request to a model priced up to frontier rates. Ids are
    // vendor-prefixed and passed verbatim.
    defaultModel: 'deepseek/deepseek-v4-flash',
    requiresApiKey: true,
    hint: 'Key from trustedrouter.com; vendor-prefixed model ids such as deepseek/deepseek-v4-flash, or trustedrouter/auto to route per request (priced per routed model), listed at api.trustedrouter.com/v1/models.',
  },
  {
    id: 'atmorouter',
    label: 'AtmoRouter (atmorouter.dev)',
    baseUrl: 'https://atmorouter.dev/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids carry a route prefix and are passed verbatim.
    defaultModel: 'zai/glm-5.3-flash',
    requiresApiKey: true,
    hint: 'Key (ar-...) from Dashboard > API Keys at atmorouter.dev; route-prefixed model ids such as zai/glm-5.3-flash or zai/glm-5.3, listed at atmorouter.dev/v1/models.',
  },
  {
    id: 'worldrouter',
    label: 'WorldRouter (worldrouter.ai)',
    baseUrl: 'https://inference-api.worldrouter.ai/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are unprefixed and passed verbatim.
    defaultModel: 'deepseek-v4-flash',
    requiresApiKey: true,
    hint: 'Key from worldrouter.ai; model ids such as deepseek-v4-flash or claude-haiku-5-5, listed at worldrouter.ai/models and by GET inference-api.worldrouter.ai/v1/models for your key.',
  },
  {
    id: 'aigrow',
    label: 'AIGROW (aigrow.gg)',
    baseUrl: 'https://aigrow.gg/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are unprefixed and passed verbatim.
    defaultModel: 'claude-haiku-5.5',
    requiresApiKey: true,
    hint: 'Key (ag_...) from aigrow.gg; model ids such as claude-haiku-5.5 or gemini-3.8-flash, listed with prices by GET aigrow.gg/v1/models, no key needed.',
  },
  {
    id: 'straitly',
    label: 'Straitly (straitly.ai)',
    baseUrl: 'https://api.straitly.ai/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids carry a vendor prefix where the catalog has one and
    // are passed verbatim.
    defaultModel: 'deepseek/deepseek-v4-1-flash-1017',
    requiresApiKey: true,
    hint: 'Key (sk-...) from the API keys page at straitly.ai; model ids such as deepseek/deepseek-v4-1-flash-1017 or claude-haiku-5-5, listed at straitly.ai/models and by GET api.straitly.ai/v1/models, no key needed.',
  },
  {
    id: 'teamorouter',
    label: 'TeamoRouter (teamorouter.com)',
    baseUrl: 'https://api.teamorouter.com/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are unprefixed and passed verbatim.
    defaultModel: 'glm-5.3-flash',
    requiresApiKey: true,
    hint: 'Key from the API Keys page at teamorouter.com/dashboard; model ids such as glm-5.3-flash or deepseek-v4-flash, listed with prices by GET api.teamorouter.com/v1/models/pricing, no key needed.',
  },
  {
    id: 'llmtr',
    label: 'LLMTR (llmtr.com)',
    baseUrl: 'https://llmtr.com/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids carry a vendor prefix and are passed verbatim.
    defaultModel: 'qwen/qwen3.8-flash',
    requiresApiKey: true,
    hint: 'Key from the API keys page at llmtr.com/dashboard/keys; vendor-prefixed model ids such as qwen/qwen3.8-flash or qwen/qwen3.8-max, listed by GET llmtr.com/v1/models, no key needed.',
  },
  {
    id: 'synap',
    label: 'Synap (synap402.com)',
    baseUrl: 'https://synap402.com/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. It is also the model the free tier covers, so a new key
    // works before any top-up. Ids are passed verbatim.
    defaultModel: 'qwen3-coder-30b',
    requiresApiKey: true,
    hint: 'Key (sk-pool-...) from synap402.com/ai/account.html; model ids such as qwen3-coder-30b or qwen/qwen3-30b-a3b-instruct-2507, listed with prices by GET synap402.com/v1/models, no key needed.',
  },
  {
    id: 'nodecode',
    label: 'Nodecode (nodecode.ai)',
    baseUrl: 'https://api.nodecode.ai/v1',
    defaultModel: 'nodecode-cyber-v1',
    requiresApiKey: true,
    hint: 'Key (sk-nc-...) from nodecode.ai/account/keys; default model nodecode-cyber-v1 (1M context, implicit prompt caching), live catalog at GET api.nodecode.ai/v1/models, no key needed.',
  },
  {
    id: 'ruapi',
    label: 'RuAPI (ruapi.ai)',
    baseUrl: 'https://www.ruapi.ai/v1',
    // A fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are unprefixed and passed verbatim.
    defaultModel: 'deepseek-flash',
    requiresApiKey: true,
    hint: 'Key from Console > API Keys at ruapi.ai; model ids such as deepseek-flash or claude-haiku-5-5, listed at ruapi.ai/pricing and by GET www.ruapi.ai/v1/models for your key.',
  },
  {
    id: 'inference',
    label: 'Inference.net (inference.net)',
    baseUrl: 'https://api.inference.net/v1',
    // A fast, low-cost model suited for high-volume memory extraction.
    // Model ids are passed verbatim as returned by GET /v1/models.
    defaultModel: 'deepseek-v4.1-flash-1017',
    requiresApiKey: true,
    hint: 'Key from inference.net/dashboard/api-keys; default model deepseek-v4.1-flash-1017 (1.04M context, prompt caching), live catalog with prices at GET api.inference.net/v1/models, no key needed.',
  },
  {
    id: 'kitool',
    label: 'Kitool (kitool.ai)',
    baseUrl: 'https://kitool.ai/v1',
    defaultModel: 'deepseek-v4.1-flash-1214',
    requiresApiKey: true,
    hint: 'Create a key at kitool.ai/keys. Use GET /v1/models with that key to choose an available chat model.',
  },
  {
    id: 'sidehop',
    label: 'Sidehop (sidehop.com)',
    baseUrl: 'https://api.sidehop.com/v1',
    // A fast, low-cost model suited for high-volume memory extraction.
    // Model ids are passed verbatim as returned by GET /v1/models.
    defaultModel: 'minimax-m3.1-flash',
    requiresApiKey: true,
    hint: 'Key from sidehop.com/dashboard/keys; default model minimax-m3.1-flash (1M context), live catalog with prices at GET api.sidehop.com/v1/models, no key needed.',
  },
  {
    id: 'atlara',
    label: 'Atlara (atlara.ai)',
    baseUrl: 'https://api.atlara.ai/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are passed verbatim.
    defaultModel: 'DeepSeek-V4.1-Flash',
    requiresApiKey: true,
    hint: 'Key from API Keys at cloud.atlara.ai; model ids such as DeepSeek-V4.1-Flash or GLM-5.3, listed with prices by GET api.atlara.ai/v1/model-catalogue, no key needed.',
  },
  {
    id: 'flatkey',
    label: 'Flatkey (flatkey.ai)',
    baseUrl: 'https://router.flatkey.ai/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are unprefixed and passed verbatim.
    defaultModel: 'deepseek-v4-1-flash-1214',
    requiresApiKey: true,
    hint: 'Key (sk-...) from console.flatkey.ai/keys; model ids such as deepseek-v4-1-flash-1214 or glm-5.4, listed with prices at flatkey.ai/models.',
    // The default model keeps thinking on `reasoning: { enabled: false }`;
    // `reasoning_effort: "none"` turns it off there.
    reasoningOff: 'effort-none',
  },
  {
    id: 'voight',
    label: 'Voight (voight.xyz)',
    baseUrl: 'https://gateway.voight.xyz/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids carry a maker prefix and are passed verbatim.
    defaultModel: 'qwen/qwen4-35b-a3b',
    requiresApiKey: true,
    hint: 'Key from dashboard.voight.xyz/keys; default model qwen/qwen4-35b-a3b (131K context), live catalog with prices at GET gateway.voight.xyz/v1/models, no key needed.',
    // `reasoning_effort: "none"` turns thinking off on the default model.
    reasoningOff: 'effort-none',
  },
  {
    id: 'haryai',
    label: 'HaryAI (haryai.com)',
    baseUrl: 'https://api.haryai.com/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are unprefixed and passed verbatim.
    defaultModel: 'gpt-6-luna',
    requiresApiKey: true,
    hint: 'Key from haryai.com/en/dashboard; model ids such as gpt-6-luna or deepseek-flash, listed by GET api.haryai.com/v1/models with the key.',
    // OpenAI's own effort value for no reasoning, which the default model takes.
    reasoningOff: 'effort-none',
  },
  {
    id: 'builditomi',
    label: 'BuildItOmi (builditomi.com)',
    baseUrl: 'https://api.builditomi.com/v1',
    defaultModel: 'arka-1.3-max',
    requiresApiKey: true,
    hint: 'Key from arka.builditomi.com/keys; model ids arka-1.3-max or arka-1.2-max, listed by GET api.builditomi.com/v1/models with the key.',
    // `reasoning_effort: "none"` turns thinking off on both models.
    reasoningOff: 'effort-none',
  },
  {
    id: 'hips',
    label: 'HIPS (hips.com)',
    baseUrl: 'https://ai.hips.com/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are unprefixed and passed verbatim.
    defaultModel: 'qwen4-35b-a3b',
    requiresApiKey: true,
    hint: 'Key from console.hips.com; model ids such as qwen4-35b-a3b or deepseek-v4.1-flash, listed by GET ai.hips.com/v1/models with the key.',
    // `reasoning_effort: "none"` turns thinking off on the default model.
    reasoningOff: 'effort-none',
  },
  {
    id: 'cheaper-inference',
    label: 'Cheaper Inference',
    baseUrl: 'https://api.cheaperinference.com/v1',
    defaultModel: 'gpt-5.4-mini',
    requiresApiKey: true,
    hint: 'Use a Cheaper Inference key with Run inference access. GET /v1/models lists the model IDs available to that key. Observer inputs are sent to a hosted service.',
  },
  {
    id: 'gmicloud',
    label: 'GMI Cloud (gmicloud.ai)',
    baseUrl: 'https://api.gmi-serving.com/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash',
    requiresApiKey: true,
    hint: 'Create a key under Settings > API Keys at console.gmicloud.ai. Use the exact model ID, including the vendor prefix and capitalization.',
  },
  {
    id: 'wafer',
    label: 'Wafer (wafer.ai)',
    baseUrl: 'https://pass.wafer.ai/v1',
    defaultModel: 'DeepSeek-V4.1-Flash',
    requiresApiKey: true,
    hint: 'Create a key at app.wafer.ai. GET https://pass.wafer.ai/v1/models lists the model IDs and needs no key. Observer inputs are sent to a hosted service.',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    requiresApiKey: true,
    hint: 'Answers the case #2622 raised, without borrowing the OpenRouter settings keys.',
  },
  {
    id: 'qwencloud',
    label: 'QwenCloud (qwencloud.com)',
    // Singapore, the region QwenCloud's own examples use. A key works only in
    // the region it was created in; the docs list the other base URLs.
    baseUrl: 'https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1',
    // A cheap, fast model for the same reason as NVIDIA's default: extraction
    // is high volume. Ids are passed verbatim.
    defaultModel: 'qwen3.8-flash',
    requiresApiKey: true,
    hint: 'Key from home.qwencloud.com/api-keys, created in the Singapore region (set the base URL for another region); model ids such as qwen3.8-flash or qwen3.7-plus.',
    // Thinking is on by default for qwen3.8-flash, and `reasoning_effort:
    // "none"` is the documented value that turns it off.
    reasoningOff: 'effort-none',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go (opencode.ai)',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    defaultModel: 'kimi-k3',
    requiresApiKey: true,
    hint: 'OpenCode Go subscription key; model ids from opencode.ai/inference/go/openai/v1/models.',
    // Go answers 400 without it (#4581).
    sessionHeader: 'x-opencode-session',
    // Go ignores `reasoning: { enabled: false }` and keeps thinking; an OpenAI
    // `reasoning_effort` is the shape that turns it off there.
    reasoningOff: 'effort-none',
  },
  {
    id: 'opencode-zen',
    label: 'OpenCode Zen (opencode.ai)',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    defaultModel: '',
    requiresApiKey: true,
    hint: 'Zen key. Only models Zen serves on /chat/completions work here.',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: '',
    requiresApiKey: true,
    hint: 'Very fast; pick a model id from console.groq.com.',
  },
  {
    id: 'together',
    label: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    defaultModel: '',
    requiresApiKey: true,
    hint: 'Pick a model id from api.together.ai/models.',
  },
  {
    id: 'minimax',
    label: 'MiniMax (global)',
    baseUrl: 'https://api.minimax.io/v1',
    defaultModel: 'MiniMax-M3',
    requiresApiKey: true,
    hint: 'Key from platform.minimax.io; defaults to MiniMax-M3. Set MiniMax-M3.1-Flash (or any model id your account serves) to use Flash.',
  },
  {
    id: 'minimax-cn',
    label: 'MiniMax (China)',
    baseUrl: 'https://api.minimaxi.com/v1',
    defaultModel: 'MiniMax-M3',
    requiresApiKey: true,
    hint: 'Mainland-China accounts (platform.minimaxi.com).',
  },
  {
    id: 'iflytek',
    label: 'iFlytek Spark (Astron MaaS)',
    baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
    defaultModel: 'spark-x2.5',
    requiresApiKey: true,
    hint: 'Pay-as-you-go MaaS key. Token Plan keys only work on https://maas-token-api.cn-huabei-1.xf-yun.com/v2.',
  },
  {
    id: 'ollama',
    label: 'Ollama (local)',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: '',
    requiresApiKey: false,
    hint: 'Local and free. Set the model to whatever `ollama list` shows.',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: '',
    requiresApiKey: false,
    hint: 'Local and free. Ships no default model, so nothing is auto-loaded that the user did not ask for (#2393).',
  },
  {
    id: 'rapidmlx',
    label: 'Rapid-MLX (local, Apple Silicon)',
    baseUrl: 'http://localhost:8000/v1',
    defaultModel: '',
    requiresApiKey: false,
    hint: 'Local Apple Silicon server. Set the model id from /v1/models.',
  },
  {
    id: 'dory2-metal',
    label: 'dory2-metal (local, Apple Silicon)',
    baseUrl: 'http://localhost:8427/v1',
    defaultModel: 'dory2-4b',
    requiresApiKey: false,
    hint: 'Local Dory2.0-4B on Apple Silicon. dory2-4b-k1 to dory2-4b-k4 trade speed for quality.',
  },
  {
    id: 'vllm',
    label: 'vLLM (self-hosted)',
    baseUrl: 'http://localhost:8000/v1',
    defaultModel: '',
    requiresApiKey: false,
    hint: 'Self-hosted OpenAI-compatible server.',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-compatible endpoint',
    baseUrl: '',
    defaultModel: '',
    requiresApiKey: false,
    hint: 'Set CLAUDE_MEM_OPENAI_COMPAT_BASE_URL and _MODEL by hand.',
  },
] as const;

export const DEFAULT_OPENAI_COMPAT_PRESET_ID = 'custom';

/**
 * Operator override of the implicit default chain (last served model, then the
 * preset default): empty keeps it, `none` removes both, any other id replaces
 * both verbatim.
 * Shared with `npx claude-mem doctor` so a disabled default is never reported
 * as available.
 */
export function resolvePresetDefaultModel(rawOverride: unknown, presetDefault: string): string {
  const override = typeof rawOverride === 'string' ? rawOverride.trim() : '';
  if (override.toLowerCase() === 'none') return '';
  return override || presetDefault;
}

/**
 * Look up a preset by id. An unknown or empty id resolves to `custom` rather
 * than throwing: a typo in settings.json should degrade to "configure it by
 * hand", which then fails with a message naming the base URL, not to a crash
 * on a settings read that happens during status polling.
 */
export function resolveOpenAICompatPreset(id: unknown): OpenAICompatPreset {
  const wanted = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (!wanted) return getPreset(DEFAULT_OPENAI_COMPAT_PRESET_ID);
  return OPENAI_COMPAT_PRESETS.find(preset => preset.id === wanted)
    ?? getPreset(DEFAULT_OPENAI_COMPAT_PRESET_ID);
}

function getPreset(id: string): OpenAICompatPreset {
  const preset = OPENAI_COMPAT_PRESETS.find(entry => entry.id === id);
  if (!preset) throw new Error(`Unknown openai-compatible preset "${id}"`);
  return preset;
}
