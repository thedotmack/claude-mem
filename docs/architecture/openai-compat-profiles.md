# Named `openai-compatible` Endpoint Profiles

## Overview

`CLAUDE_MEM_OPENAI_COMPAT_PROFILES` provides a declarative, file/environment-only registry of named OpenAI-compatible endpoints. Operators define each endpoint once and reference it by name across primary, failover, and per-session routing roles:

- `CLAUDE_MEM_OPENAI_COMPAT_PROFILES`: JSON string mapping profile names to endpoint definitions.
- `CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE`: optional profile name used as the primary `openai-compatible` endpoint.
- `CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE`: optional profile name used as the secondary failover endpoint.
- `CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS`: entries may optionally reference a named profile via `"profile": "<name>"`.

When `CLAUDE_MEM_OPENAI_COMPAT_PROFILES` and the profile selectors are unset, behavior is identical to the existing flat `CLAUDE_MEM_OPENAI_COMPAT_*` settings.

## Profile Schema

```json
{
  "<profile-name>": {
    "preset": "opencode-go",
    "baseUrl": "https://example.com/v1",
    "model": "kimi-k3",
    "keyIndexes": [1],
    "extraBody": { "chat_template_kwargs": { "enable_thinking": false } }
  }
}
```

- Each entry must resolve to a destination (`baseUrl` or a known `preset` with a non-empty default URL).
- `baseUrl` must use `http:` or `https:` with no embedded userinfo.
- `keyIndexes` selects 0-based positions from the configured key pool (`CLAUDE_MEM_OPENAI_COMPAT_API_KEY` at index 0, followed by `CLAUDE_MEM_OPENAI_COMPAT_API_KEYS`).
- Empty optional fields (`baseUrl`, `preset`, `model`, or a `null` `extraBody`) mean "not set"; an unknown preset with a usable `baseUrl` drops only the preset and keeps the endpoint.
- Caps: at most `MAX_NAMED_PROFILES` (32) profiles per registry; profile names are at most `MAX_PROFILE_NAME_LENGTH` (64) characters with no whitespace or control characters.

## Security Invariants

1. **Zero credential storage in profile JSON**: Profiles never carry raw API keys. Unknown fields such as `apiKey`, `api_key`, or `token` are dropped during parsing with an aggregated warning naming only the profile id (never the field name or value). The raw registry value is also masked by the unauthenticated settings GET, so a credential pasted into a profile does not leave through that route. `extraBody` is forwarded verbatim and must not contain credentials.
2. **File/environment-only surface**: `CLAUDE_MEM_OPENAI_COMPAT_PROFILES`, `CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE`, and `CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE` are registered in `FILE_ONLY_SETTING_KEYS` and cannot be written via the HTTP settings API.
3. **Multi-key pool isolation**: When the configured key pool contains two or more keys and a primary profile omits `keyIndexes`, the provider refuses to rotate unrelated keys onto that profile and logs a bounded warning. A fallback profile is stricter: without `keyIndexes` it receives no key at all, even from a one-key pool, so the primary vendor's key never reaches the fallback vendor (the flat fallback never inherits the primary key either). One `selectProfileKeys` helper in `src/shared/openai-compat-profiles.ts` does the selection for the worker, doctor and server.
4. **Gateway key lock**: `cm_pro_` keys are withheld from non-gateway hosts through `keysForEndpoint`.

## Precedence and Failover Identity

- **Primary resolution**: `resolveOpenAICompatEffectiveEndpoint` is shared by the worker (`OpenAICompatProvider`), CLI (`doctor`), and server runtime (`create-server-service`). If `CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE` names an unknown profile, it warns once and falls back cleanly to the flat settings.
- **Fallback resolution**: When `CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE` is set, it resolves from `CLAUDE_MEM_OPENAI_COMPAT_PROFILES` and feeds the existing `withFailoverPool` candidate queue. Self-failover is refused with a warning when the fallback profile resolves to the same profile name or identical normalized `(apiUrl, keyIndexes)` as the primary target.
- **Session routing**: A `CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS` entry may specify `profile` instead of (or alongside) `baseUrl`; `modelMap` and explicit `keyIndexes` on the session entry override the referenced profile where provided. The profile supplies only the destination and its key selection: its `model` and `extraBody` are not applied to session-routed requests, which keep the configured model and `CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY`. An entry that changes the destination to a different host must name its own `keyIndexes`; otherwise it is refused rather than inheriting the profile's keys.
