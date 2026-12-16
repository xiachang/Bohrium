const DEFAULT_CONTEXT = 131072
const DEFAULT_OUTPUT = 32768
const CHAT_PROTOCOLS = new Set(["chat", "responses", "messages"])

function num(v) {
  if (v == null || v === "") return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function formatNumber(n) {
  if (!Number.isFinite(n)) return ""
  return String(Math.round(n * 1e6) / 1e6)
}

export function protocolsOf(raw) {
  const p = raw?.protocols ?? raw?.protocol ?? raw?.supported_protocols ?? raw?.api_protocols
  if (Array.isArray(p) && p.length) return p.map((x) => String(x).toLowerCase())
  if (typeof p === "string" && p.trim()) return p.split(/[,\s]+/).filter(Boolean).map((x) => x.toLowerCase())
  const t = String(raw?.type || "").toLowerCase()
  if (CHAT_PROTOCOLS.has(t)) return [t]
  return ["chat"]
}

export function pickNpm(protocols) {
  const p = new Set(protocols)
  if (p.has("chat")) return "@ai-sdk/openai-compatible"
  if (p.has("responses")) return "@ai-sdk/openai"
  if (p.has("messages")) return "@ai-sdk/anthropic"
  return null
}

export function priceOf(raw) {
  let row = null
  if (Array.isArray(raw?.prices) && raw.prices.length) {
    row = raw.prices.find((r) => num(r?.min_input_tokens) === 0 || num(r?.min_input_tokens) == null) || raw.prices[0]
  }
  const pricing = raw?.pricing && typeof raw.pricing === "object" ? raw.pricing : null
  const pick = (k) => num(row?.[k]) ?? num(pricing?.[k]) ?? null
  const input = pick("input")
  const output = pick("output")
  const cacheRead = pick("cache_read")
  const cacheWrite = pick("cache_write")
  if (input == null && output == null && cacheRead == null && cacheWrite == null) return null
  return { input, output, cacheRead, cacheWrite }
}

export function priceTag(price) {
  if (!price || price.input == null) return ""
  return `¥${formatNumber(price.input)}/M`.slice(0, 16)
}

export function priceDescription(price) {
  if (!price) return ""
  const parts = []
  if (price.input != null) parts.push(`输入 ¥${formatNumber(price.input)}`)
  if (price.output != null) parts.push(`输出 ¥${formatNumber(price.output)}`)
  if (price.cacheRead != null) parts.push(`缓存读 ¥${formatNumber(price.cacheRead)}`)
  if (price.cacheWrite != null) parts.push(`缓存写 ¥${formatNumber(price.cacheWrite)}`)
  return parts.length ? `${parts.join(" / ")}（每百万 token）` : ""
}

function inputModalities(raw) {
  const candidates = [
    raw?.input,
    raw?.modalities?.input,
    raw?.architecture?.input_modalities,
    raw?.input_modalities,
  ]
  const out = new Set(["text"])
  for (const c of candidates) {
    if (Array.isArray(c)) for (const x of c) out.add(String(x).toLowerCase())
  }
  if (raw?.vision === true || raw?.supports_vision === true) out.add("image")
  return [...out]
}

function hasExplicitLimit(raw) {
  return [
    raw?.context_window,
    raw?.context_length,
    raw?.max_context_length,
    raw?.context,
    raw?.limit?.context,
    raw?.max_output_tokens,
    raw?.max_output,
    raw?.limit?.output,
  ].some((v) => num(v) != null)
}

function mapModel(raw, { portal = false, baseUrl = "" } = {}) {
  const id = typeof raw?.id === "string" ? raw.id : typeof raw?.model === "string" ? raw.model : ""
  if (!id) return null
  const protocols = protocolsOf(raw)
  if (!protocols.some((p) => CHAT_PROTOCOLS.has(p))) return null
  const npm = pickNpm(protocols)
  if (!npm) return null

  const name = raw.display_name || raw.name || id
  const context =
    num(raw.context_window) ??
    num(raw.context_length) ??
    num(raw.max_context_length) ??
    num(raw.context) ??
    num(raw.limit?.context) ??
    DEFAULT_CONTEXT
  const output =
    num(raw.max_output_tokens) ??
    num(raw.max_output) ??
    num(raw.limit?.output) ??
    DEFAULT_OUTPUT
  const image = inputModalities(raw).includes("image")
  const reasoning =
    raw.reasoning === true ||
    raw.supports_reasoning === true ||
    raw.capabilities?.reasoning === true ||
    /reasoner|thinking|reasoning|\br1\b/i.test(`${id} ${name}`)
  const toolCall =
    raw.tool_call !== false &&
    raw.toolcall !== false &&
    raw.capabilities?.toolcall !== false

  const price = priceOf(raw)
  const priceText = priceDescription(price)
  const descParts = []
  if (raw.description) descParts.push(String(raw.description))
  if (priceText) descParts.push(priceText)
  if (portal && !hasExplicitLimit(raw)) descParts.push("上下文上限按保守默认值估算")

  const model = {
    id,
    name,
    api: { id, npm, ...(baseUrl ? { url: baseUrl } : {}) },
    limit: { context, output },
    reasoning,
    tool_call: toolCall,
    modalities: { input: image ? ["text", "image"] : ["text"], output: ["text"] },
    capabilities: {
      reasoning,
      toolcall: toolCall,
      attachment: image,
      input: { text: true, ...(image ? { image: true } : {}) },
    },
  }
  if (image) model.attachment = true
  const tag = priceTag(price)
  if (tag) model.tag = tag
  if (descParts.length) model.description = descParts.join("；")
  return model
}

function mergeModels(portalRaw, gatewayRaw, baseUrl = "") {
  const base = portalRaw ? mapModel(portalRaw, { portal: true, baseUrl }) : null
  const gw = gatewayRaw ? mapModel(gatewayRaw, { baseUrl }) : null
  if (!base) return gw
  if (!gw) return base
  const merged = { ...base, ...gw }
  merged.id = base.id
  merged.name = base.name || gw.name
  merged.api = base.api
  merged.limit = hasExplicitLimit(gatewayRaw) ? gw.limit : base.limit
  merged.reasoning = base.reasoning || gw.reasoning
  merged.tool_call = base.tool_call || gw.tool_call
  const inputs = new Set([...(base.modalities?.input || ["text"]), ...(gw.modalities?.input || ["text"])])
  merged.modalities = { input: [...inputs], output: ["text"] }
  const image = inputs.has("image")
  if (image) merged.attachment = true
  merged.capabilities = {
    ...(gw.capabilities || {}),
    ...(base.capabilities || {}),
    reasoning: merged.reasoning,
    toolcall: merged.tool_call,
    attachment: image,
    input: { text: true, ...(image ? { image: true } : {}) },
  }
  const desc = [base.description, gw.description].filter(Boolean).join("；")
  if (desc) merged.description = desc
  if (base.tag) merged.tag = base.tag
  else if (gw.tag) merged.tag = gw.tag
  return merged
}

export function buildModelMap({ portalModels = [], gatewayModels = [], baseUrl = "" } = {}) {
  const out = {}
  const portalById = new Map()
  for (const m of portalModels) {
    if (m && typeof m.id === "string") portalById.set(m.id, m)
  }
  if (gatewayModels.length) {
    for (const gw of gatewayModels) {
      const id = typeof gw?.id === "string" ? gw.id : typeof gw?.model === "string" ? gw.model : ""
      if (!id) continue
      const model = mergeModels(portalById.get(id), gw, baseUrl)
      if (model) out[id] = model
    }
    return out
  }
  for (const p of portalModels) {
    const model = mapModel(p, { portal: true, baseUrl })
    if (model) out[model.id] = model
  }
  return out
}

// The catalog is live. The config hook needs at least one model for magpie to
// register the provider; this placeholder stays hidden and is replaced by the
// account-scoped provider.models hook.
export function fallbackModels() {
  return {
    "dp-auto": {
      id: "dp-auto",
      name: "Bohrium 模型（登录后刷新目录）",
      api: { id: "dp-auto", npm: "@ai-sdk/openai-compatible" },
      limit: { context: DEFAULT_CONTEXT, output: DEFAULT_OUTPUT },
      reasoning: false,
      tool_call: true,
      disabled: true,
    },
  }
}

export function markFallback(models, why) {
  models[Symbol.for("magpie.fellBack")] = true
  models[Symbol.for("magpie.fellBackWhy")] = String(why || "无法从 Bohrium 获取模型目录")
  return models
}

export const _internal = {
  mapModel,
  mergeModels,
  num,
  hasExplicitLimit,
  DEFAULT_CONTEXT,
  DEFAULT_OUTPUT,
}
