export const PORTAL_ORIGIN = "https://coding-plan.dp.tech"
export const PORTAL_CONFIG_URL = `${PORTAL_ORIGIN}/portal-config`
export const DEFAULT_CONFIG = Object.freeze({
  portalOrigin: PORTAL_ORIGIN,
  apiBase: "/portal-api",
  cookieName: "brmToken",
  inferenceBaseUrl: "https://open.bohrium.com/openapi/model-gateway/v1",
  loginUrl: "https://platform.bohrium.com/login",
  balanceUrl: "https://open.bohrium.com/openapi/v1/billing/balance",
})

const ALLOWED_HOSTS = new Set([
  "coding-plan.dp.tech",
  "open.bohrium.com",
  "platform.bohrium.com",
  "www.bohrium.com",
  "bohrium.com",
])

const TTL_MS = 10 * 60_000
let cache = null

function parseHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || ""))
    if (u.protocol !== "https:" || !ALLOWED_HOSTS.has(u.hostname)) return null
    return u
  } catch {
    return null
  }
}

function normalizeConfig(raw) {
  const out = { ...DEFAULT_CONFIG }
  if (!raw || typeof raw !== "object") return out
  if (typeof raw.api_base === "string") {
    if (raw.api_base.startsWith("/") && !raw.api_base.startsWith("//")) {
      out.apiBase = raw.api_base.replace(/\/+$/, "") || "/portal-api"
    } else {
      const u = parseHttpsUrl(raw.api_base)
      if (u) out.apiBase = u.toString().replace(/\/+$/, "")
    }
  }
  if (typeof raw.cookie_name === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(raw.cookie_name)) {
    out.cookieName = raw.cookie_name
  }
  const inference = parseHttpsUrl(raw.inference_base_url)
  if (inference) out.inferenceBaseUrl = inference.toString().replace(/\/+$/, "")
  const login = parseHttpsUrl(raw.login_url)
  if (login) out.loginUrl = login.toString()
  return out
}

export function clearConfigCache() {
  cache = null
}

export async function getPortalConfig({ fetchImpl = fetch, signal, force = false } = {}) {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.value
  try {
    const res = await fetchImpl(PORTAL_CONFIG_URL, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const value = normalizeConfig(await res.json())
    cache = { at: Date.now(), value }
    return value
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

export function portalUrl(cfg, path) {
  const base = cfg.apiBase.startsWith("/")
    ? `${cfg.portalOrigin}${cfg.apiBase}`
    : cfg.apiBase
  return `${base.replace(/\/+$/, "")}/${String(path || "").replace(/^\/+/, "")}`
}

export function portalPageUrl(cfg, hash = "") {
  return `${cfg.portalOrigin}/${hash ? `#${String(hash).replace(/^#/, "")}` : ""}`
}

export function portalLoginUrl(cfg) {
  try {
    const u = new URL(cfg.loginUrl)
    u.searchParams.set("business", "Bohrium")
    u.searchParams.set("lang", "zh-CN")
    u.searchParams.set("redirect", `${cfg.portalOrigin}/`)
    return u.toString()
  } catch {
    return cfg.loginUrl
  }
}

export const _internal = { normalizeConfig, parseHttpsUrl, ALLOWED_HOSTS, TTL_MS }
