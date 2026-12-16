import { createHash } from "node:crypto"

const JWT_RE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{16,}$/

export function looksLikeJwt(value) {
  return JWT_RE.test(String(value || "").trim())
}

function cleanCookieValue(value) {
  let v = String(value || "").trim().replace(/^"|"$/g, "")
  if (/^Bearer\s+/i.test(v)) v = v.replace(/^Bearer\s+/i, "").trim()
  try {
    const decoded = decodeURIComponent(v)
    if (looksLikeJwt(decoded)) return decoded
  } catch {
    // keep raw value
  }
  return v
}

// Accepts a bare brmToken JWT, a single cookie pair, or a full Cookie header.
export function parseCookieToken(input) {
  let text = String(input || "").trim()
  if (!text) return null
  if (looksLikeJwt(text)) return text
  text = text.replace(/^cookie\s*:\s*/i, "")

  let sso = null
  for (const part of text.split(/[\n;]+/)) {
    const eq = part.indexOf("=")
    if (eq < 0) continue
    const name = part.slice(0, eq).trim()
    const value = cleanCookieValue(part.slice(eq + 1).trim())
    if (!looksLikeJwt(value)) continue
    if (name === "brmToken") return value
    if (name === "sso-brmToken") sso = value
  }
  return sso
}

export function jwtIdentity(token) {
  const parts = String(token || "").split(".")
  if (parts.length !== 3 || !parts[0].startsWith("eyJ")) return null
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    const exp = Number(payload.exp) || 0
    const userId = payload.identity?.userId ?? payload.userId ?? payload.sub ?? payload.uid ?? null
    return {
      userId,
      orgId: payload.identity?.orgId ?? payload.orgId ?? null,
      env: payload.identity?.env ?? null,
      exp,
      expired: exp > 0 && exp * 1000 < Date.now(),
    }
  } catch {
    return null
  }
}

export function fingerprint(secret) {
  return createHash("sha256").update(String(secret || "")).digest("hex").slice(0, 12)
}

export function cookieAccountId(token) {
  const id = jwtIdentity(token)
  if (id?.userId) return `bohrium-${id.userId}`
  return `bohrium-cookie-${fingerprint(token)}`
}

export function keyAccountId(key) {
  return `bohrium-key-${fingerprint(key)}`
}

export function keyLabel(key) {
  const k = String(key || "")
  if (k.length <= 8) return "API Key"
  return `Key ${k.slice(0, 4)}…${k.slice(-4)}`
}

export function authKind(auth) {
  if (!auth) return null
  if (auth.type === "oauth" && auth.kind === "cookie") return "cookie"
  if (auth.type === "api" && auth.metadata?.kind === "cookie") return "cookie"
  if (auth.type === "api" && auth.metadata?.kind === "apikey") return "apikey"
  if (auth.type === "api" && looksLikeJwt(auth.key)) return "cookie"
  if (auth.type === "api" && auth.key) return "apikey"
  return null
}

export function cookieTokenOf(auth) {
  if (!auth) return null
  if (auth.type === "oauth") {
    return parseCookieToken(auth.access) || parseCookieToken(auth.refresh)
  }
  if (auth.type === "api" && (auth.metadata?.kind === "cookie" || looksLikeJwt(auth.key))) {
    return parseCookieToken(auth.key)
  }
  return null
}

export function planKeyOf(auth) {
  if (!auth) return null
  if (auth.type === "oauth") return auth.planKey || null
  return auth.metadata?.planKey || null
}

export function inferenceKeyOf(auth) {
  const kind = authKind(auth)
  if (kind === "apikey") return auth?.key || null
  if (kind === "cookie") return planKeyOf(auth)
  return null
}

export function cookieMetaOf(auth) {
  if (!auth) return {}
  if (auth.type === "oauth") {
    return {
      userId: auth.userId ?? null,
      nickname: auth.nickname || "",
      planId: auth.planId || null,
      planExpiresAt: auth.planExpiresAt || null,
      planKey: auth.planKey || null,
    }
  }
  const m = auth.metadata || {}
  return {
    userId: m.userId ?? null,
    nickname: m.nickname || "",
    planId: m.planId || null,
    planExpiresAt: m.planExpiresAt || null,
    planKey: m.planKey || null,
  }
}

export const _internal = { JWT_RE, cleanCookieValue }
