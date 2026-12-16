import { portalUrl } from "./config.mjs"

function extractError(payload, status) {
  const msg =
    payload?.error?.message ||
    payload?.message ||
    payload?.error_description ||
    (typeof payload?.error === "string" ? payload.error : "")
  if (msg) return String(msg)
  if (status === 401) return "登录已过期或凭据无效"
  if (status === 403) return "当前账号无权访问"
  if (status >= 500) return `Bohrium 服务暂时不可用（HTTP ${status}）`
  return `Bohrium 请求失败（HTTP ${status}）`
}

async function readJson(res) {
  const text = await res.text().catch(() => "")
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function unwrapObject(payload) {
  if (payload && typeof payload === "object" && payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)) {
    return payload.data
  }
  return payload
}

function unwrapList(payload, key) {
  if (Array.isArray(payload)) return payload
  if (Array.isArray(payload?.data)) return payload.data
  if (Array.isArray(payload?.[key])) return payload[key]
  if (Array.isArray(payload?.models)) return payload.models
  return []
}

export async function portalRequest(cfg, path, { token, method = "GET", body, signal, fetchImpl = fetch } = {}) {
  const headers = { Accept: "application/json" }
  if (token) headers["X-Bohrium-Token"] = token
  if (body !== undefined) headers["Content-Type"] = "application/json"
  let res
  try {
    res = await fetchImpl(portalUrl(cfg, path), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal,
    })
  } catch (err) {
    if (err?.name === "AbortError") throw err
    return { ok: false, status: 0, network: true, error: `网络错误：${err?.message ?? err}` }
  }
  const payload = await readJson(res)
  if (!res.ok) {
    return { ok: false, status: res.status, error: extractError(payload, res.status), data: payload }
  }
  return { ok: true, status: res.status, data: payload }
}

export async function getOverview(cfg, token, opts = {}) {
  const r = await portalRequest(cfg, "overview", { ...opts, token })
  if (!r.ok) return r
  return { ...r, data: unwrapObject(r.data) || {} }
}

export async function getPortalModels(cfg, token, opts = {}) {
  const r = await portalRequest(cfg, "models", { ...opts, token })
  if (!r.ok) return r
  return { ...r, models: unwrapList(r.data, "models") }
}

export async function revealPlanKey(cfg, token, planId, opts = {}) {
  if (!planId) return { ok: false, status: 0, error: "没有有效套餐" }
  const r = await portalRequest(cfg, `plans/${encodeURIComponent(planId)}/key/reveal`, {
    ...opts,
    token,
    method: "POST",
    body: {},
  })
  if (!r.ok) return r
  const key = r.data?.key
  if (typeof key !== "string" || !key) return { ok: false, status: r.status, error: "门户未返回套餐 Key" }
  return { ok: true, status: r.status, key }
}

export async function getGatewayModels(cfg, key, { signal, fetchImpl = fetch } = {}) {
  let res
  try {
    res = await fetchImpl(`${cfg.inferenceBaseUrl}/models`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
      cache: "no-store",
      redirect: "error",
      signal,
    })
  } catch (err) {
    if (err?.name === "AbortError") throw err
    return { ok: false, status: 0, network: true, error: `网络错误：${err?.message ?? err}` }
  }
  const payload = await readJson(res)
  if (!res.ok) {
    return { ok: false, status: res.status, error: extractError(payload, res.status) }
  }
  const models = unwrapList(payload, "models")
  if (!models.length) return { ok: false, status: res.status, error: "网关未返回可用模型" }
  return { ok: true, status: res.status, models }
}

export async function getAccessKeyBalance(cfg, key, { signal, fetchImpl = fetch } = {}) {
  let res
  try {
    res = await fetchImpl(cfg.balanceUrl, {
      headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
      cache: "no-store",
      redirect: "error",
      signal,
    })
  } catch (err) {
    if (err?.name === "AbortError") throw err
    return { ok: false, status: 0, network: true, error: `网络错误：${err?.message ?? err}` }
  }
  const payload = await readJson(res)
  if (!res.ok) return { ok: false, status: res.status, error: extractError(payload, res.status) }
  return { ok: true, status: res.status, data: unwrapObject(payload) || {} }
}

function timeValue(v) {
  if (v == null || v === "") return null
  const n = typeof v === "number" ? v : Date.parse(v)
  if (!Number.isFinite(n)) return null
  return n < 1e12 ? n * 1000 : n
}

export function pickActivePlan(overview, now = Date.now()) {
  const plans = Array.isArray(overview?.plans) ? overview.plans : []
  const usable = plans.filter((p) => {
    if (!p || p.status !== "active") return false
    const exp = timeValue(p.expires_at ?? p.expiresAt)
    if (exp != null && exp <= now) return false
    const remaining = Number(p.remaining)
    if (Number.isFinite(remaining) && remaining <= 0) return false
    return true
  })
  if (!usable.length) return null
  return usable.sort((a, b) => {
    const ta = timeValue(a.expires_at ?? a.expiresAt) ?? Number.MAX_SAFE_INTEGER
    const tb = timeValue(b.expires_at ?? b.expiresAt) ?? Number.MAX_SAFE_INTEGER
    return tb - ta
  })[0]
}

export async function refreshPlanKey(cfg, token, opts = {}) {
  const overview = await getOverview(cfg, token, opts)
  if (!overview.ok) return overview
  const plan = pickActivePlan(overview.data)
  if (!plan) return { ok: false, status: 0, error: "当前账号没有有效套餐" }
  const revealed = await revealPlanKey(cfg, token, plan.id, opts)
  if (!revealed.ok) return revealed
  return {
    ok: true,
    planKey: revealed.key,
    planId: plan.id,
    planExpiresAt: plan.expires_at ?? plan.expiresAt ?? null,
    plan,
  }
}

export async function resolveCookieSession(cfg, token, { wantPlanKey = true, signal, fetchImpl = fetch } = {}) {
  const overview = await getOverview(cfg, token, { signal, fetchImpl })
  if (!overview.ok) return overview
  const data = overview.data
  const userId = data.user_id ?? data.userId ?? null
  const nickname = typeof data.nickname === "string" ? data.nickname.trim() : ""
  const plan = pickActivePlan(data)
  let planKey = null
  let revealError = ""
  if (wantPlanKey && plan) {
    const revealed = await revealPlanKey(cfg, token, plan.id, { signal, fetchImpl })
    if (revealed.ok) planKey = revealed.key
    else revealError = revealed.error || "读取套餐 Key 失败"
  }
  return {
    ok: true,
    overview: data,
    userId,
    nickname,
    plan,
    planKey,
    planId: plan?.id ?? null,
    planExpiresAt: plan?.expires_at ?? plan?.expiresAt ?? null,
    revealError,
  }
}

export const _internal = { extractError, unwrapList, unwrapObject, timeValue }
