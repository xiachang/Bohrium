import { getPortalConfig, portalLoginUrl, portalPageUrl } from "./lib/config.mjs"
import {
  authKind,
  cookieAccountId,
  cookieTokenOf,
  jwtIdentity,
  keyLabel,
  looksLikeJwt,
  parseCookieToken,
  planKeyOf,
} from "./lib/auth.mjs"
import {
  getAccessKeyBalance,
  getGatewayModels,
  getOverview,
  getPortalModels,
  refreshPlanKey,
  resolveCookieSession,
} from "./lib/portal.mjs"
import { buildModelMap, fallbackModels, markFallback } from "./lib/models.mjs"
import { actionUrl, portalErrorUsage, usageFromBalance, usageFromOverview, withActions } from "./lib/usage.mjs"
import { startBrowserLogin } from "./lib/browser-login.mjs"

const PROVIDER = "bohrium"

const COOKIE_ONLY_MESSAGE =
  "此账号仅用于查询模型、用量和余额。请在 coding-plan.dp.tech 创建 API Key 后通过「Bohrium API Key」添加账号，或确认有有效套餐后重新登录以读取套餐 Key。"

const BROWSER_INSTRUCTIONS =
  "在打开的本地页面里登录 coding-plan.dp.tech，然后按页面指引复制 Cookie 并提交。登录成功后会自动读取当前有效套餐的现有 Key。"

function jsonError(status, message, type = "bohrium_error") {
  return new Response(JSON.stringify({ error: { message, type, code: type } }), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function cookieOnlyResponse() {
  return jsonError(403, COOKIE_ONLY_MESSAGE, "bohrium_cookie_only")
}

function accountIdForSession(session, token) {
  const userId = session?.userId ?? jwtIdentity(token)?.userId ?? null
  return {
    userId,
    accountId: userId ? `bohrium-${userId}` : cookieAccountId(token),
  }
}

function oauthCookieResult(session, token) {
  const { userId, accountId } = accountIdForSession(session, token)
  return {
    type: "success",
    refresh: token,
    access: token,
    expires: 0,
    accountId,
    kind: "cookie",
    ...(userId != null ? { userId } : {}),
    ...(session.nickname ? { nickname: session.nickname } : {}),
    ...(session.planKey
      ? {
          planKey: session.planKey,
          planId: session.planId,
          planExpiresAt: session.planExpiresAt,
        }
      : {}),
  }
}

function apiCookieResult(session, token) {
  const { userId, accountId } = accountIdForSession(session, token)
  return {
    type: "success",
    key: token,
    accountId,
    metadata: {
      kind: "cookie",
      ...(userId != null ? { userId } : {}),
      ...(session.nickname ? { nickname: session.nickname } : {}),
      ...(session.planKey
        ? {
            planKey: session.planKey,
            planId: session.planId,
            planExpiresAt: session.planExpiresAt,
          }
        : {}),
    },
  }
}

async function persistPlanKey(client, auth, fresh) {
  if (!client?.auth?.set || !auth || !fresh?.planKey) return
  const body =
    auth.type === "oauth"
      ? {
          ...auth,
          planKey: fresh.planKey,
          planId: fresh.planId,
          planExpiresAt: fresh.planExpiresAt,
        }
      : {
          ...auth,
          metadata: {
            ...(auth.metadata || {}),
            planKey: fresh.planKey,
            planId: fresh.planId,
            planExpiresAt: fresh.planExpiresAt,
          },
        }
  try {
    await client.auth.set({ path: { id: PROVIDER }, body })
  } catch {
    // Updating the stored key is best effort; the retried request still works.
  }
}

export function makeGatewayFetch({ cfg, key, kind, auth, token, client, fetchImpl = fetch }) {
  return async function gatewayFetch(input, init = {}) {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input?.url
    const requestInit = { ...init }
    if (input && typeof input === "object" && !(typeof input === "string")) {
      if (requestInit.method == null && input.method) requestInit.method = input.method
      if (requestInit.body == null && input.body) requestInit.body = input.body
      if (requestInit.headers == null && input.headers) requestInit.headers = input.headers
    }
    const send = (bearer) => {
      const headers = new Headers(requestInit.headers || undefined)
      headers.set("authorization", `Bearer ${bearer}`)
      headers.delete("x-api-key")
      headers.delete("x-goog-api-key")
      return fetchImpl(url, { ...requestInit, headers })
    }
    let res = await send(key)
    if (res.status === 401 && kind === "cookie" && token) {
      const fresh = await refreshPlanKey(cfg, token, { fetchImpl }).catch(() => null)
      if (fresh?.ok && fresh.planKey && fresh.planKey !== key) {
        await persistPlanKey(client, auth, fresh)
        res = await send(fresh.planKey)
      }
    }
    return res
  }
}

export function makePlugin({ client, magpie } = {}, { fetchImpl = fetch } = {}) {
  async function browserAuthorize(_inputs, { signal } = {}) {
    const cfg = await getPortalConfig({ fetchImpl, signal })
    let flow
    try {
      flow = await startBrowserLogin({
        portalPageUrl: portalPageUrl(cfg),
        loginUrl: portalLoginUrl(cfg),
        signal,
        validate: async (text) => {
          const token = parseCookieToken(text)
          if (!token) return { ok: false, error: "没有找到 brmToken——需要 eyJ 开头的 JWT、brmToken=… 或整行 Cookie" }
          const id = jwtIdentity(token)
          if (id?.expired) return { ok: false, error: "这个 brmToken 已过期，请重新登录 Bohrium 后复制新的 Cookie" }
          const session = await resolveCookieSession(cfg, token, { wantPlanKey: true, fetchImpl })
          if (!session.ok) {
            if (session.status === 401) {
              return { ok: false, error: "Cookie 无效或已过期，请重新登录 Bohrium 后复制新的 Cookie" }
            }
            return { ok: false, error: session.error || "登录态验证失败" }
          }
          const value = oauthCookieResult(session, token)
          return {
            ok: true,
            value,
            accountId: value.accountId,
            message: session.planKey ? "登录成功，已读取套餐 Key" : "登录成功（当前没有有效套餐，仅可查询）",
          }
        },
      })
    } catch (err) {
      return { type: "failed", error: `本地登录页启动失败：${err?.reason ?? err?.message ?? err}` }
    }
    return {
      url: flow.url,
      instructions: BROWSER_INSTRUCTIONS,
      method: "auto",
      async callback() {
        const result = await flow.done
        if (!result.ok) {
          const msg =
            result.reason === "timeout"
              ? "等待超时——请在 5 分钟内完成登录与提交"
              : result.reason === "aborted"
                ? "登录已取消"
                : `登录失败：${result.reason}`
          return { type: "failed", error: msg }
        }
        return result.value
      },
    }
  }

  async function cookieAuthorize(inputs = {}) {
    const raw =
      typeof inputs === "string"
        ? inputs
        : inputs?.key ?? inputs?.cookie ?? inputs?.value ?? inputs?.token ?? ""
    const token = parseCookieToken(raw)
    if (!token) {
      return { type: "failed", error: "没有找到 brmToken——需要 eyJ 开头的 JWT、brmToken=… 或整行 Cookie" }
    }
    const id = jwtIdentity(token)
    if (id?.expired) return { type: "failed", error: "这个 brmToken 已过期，请重新登录 Bohrium 后复制新的 Cookie" }
    const cfg = await getPortalConfig({ fetchImpl })
    const session = await resolveCookieSession(cfg, token, { wantPlanKey: true, fetchImpl })
    if (!session.ok) {
      if (session.status === 401) {
        return { type: "failed", error: "Cookie 无效或已过期，请重新登录 Bohrium 后复制新的 Cookie" }
      }
      return { type: "failed", error: `登录态验证失败：${session.error || "未知错误"}` }
    }
    return apiCookieResult(session, token)
  }

  async function apiKeyAuthorize(inputs = {}) {
    const raw = typeof inputs === "string" ? inputs : inputs?.key ?? inputs?.value ?? ""
    const key = String(raw || "").trim()
    if (!key) return { type: "failed", error: "请填写 Bohrium API Key" }
    if (looksLikeJwt(key) || parseCookieToken(key)) {
      return { type: "failed", error: "这看起来是 brmToken / Cookie，请使用「粘贴 Cookie / brmToken」登录方式" }
    }
    const cfg = await getPortalConfig({ fetchImpl })
    const result = await getGatewayModels(cfg, key, { fetchImpl })
    if (!result.ok) {
      if (result.status === 401 || result.status === 403) {
        return { type: "failed", error: "Bohrium API Key 无效、已过期或没有模型权限" }
      }
      return { type: "failed", error: `API Key 验证失败：${result.error}` }
    }
    return {
      type: "success",
      key,
      metadata: { kind: "apikey", label: keyLabel(key) },
    }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "Bohrium 模型网关",
        npm: "@ai-sdk/openai-compatible",
        models: fallbackModels(),
      }
    },

    auth: {
      provider: PROVIDER,
      maxConcurrency: 4,
      methods: [
        {
          type: "oauth",
          label: "浏览器登录 Bohrium（获取 Cookie）",
          authorize: browserAuthorize,
        },
        {
          type: "api",
          label: "粘贴 Cookie / brmToken",
          placeholder: "brmToken=eyJ… 或整行 Cookie",
          authorize: cookieAuthorize,
        },
        {
          type: "api",
          label: "Bohrium API Key（AccessKey）",
          placeholder: "AccessKey（在 coding-plan.dp.tech 创建）",
          authorize: apiKeyAuthorize,
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth()
        const kind = authKind(auth)
        const cfg = await getPortalConfig({ fetchImpl })
        if (kind === "apikey" && auth?.key) {
          const key = auth.key
          return {
            baseURL: cfg.inferenceBaseUrl,
            apiKey: key,
            fetch: makeGatewayFetch({ cfg, key, kind: "apikey", auth, token: null, client, fetchImpl }),
          }
        }
        if (kind === "cookie") {
          const token = cookieTokenOf(auth)
          const planKey = planKeyOf(auth)
          if (!token) return {}
          if (!planKey) {
            return {
              baseURL: cfg.inferenceBaseUrl,
              apiKey: "cookie-only",
              fetch: async () => cookieOnlyResponse(),
            }
          }
          return {
            baseURL: cfg.inferenceBaseUrl,
            apiKey: planKey,
            fetch: makeGatewayFetch({ cfg, key: planKey, kind: "cookie", auth, token, client, fetchImpl }),
          }
        }
        return {}
      },

      async usage(getAuth) {
        const auth = await getAuth()
        const kind = authKind(auth)
        if (!auth) return { plan: "Bohrium 模型网关", error: "尚未登录", windows: [] }
        const cfg = await getPortalConfig({ fetchImpl })
        if (kind === "cookie") {
          const token = cookieTokenOf(auth)
          if (!token) return { plan: "Bohrium 模型网关", error: "登录信息中没有 Cookie", windows: [] }
          const r = await getOverview(cfg, token, { fetchImpl })
          if (!r.ok) return withActions(portalErrorUsage(r), magpie)
          return withActions(usageFromOverview(r.data), magpie)
        }
        if (kind === "apikey") {
          const r = await getAccessKeyBalance(cfg, auth.key, { fetchImpl })
          if (!r.ok) {
            return withActions(
              { plan: "Bohrium API Key", error: `无法读取余额：${r.error}`, windows: [] },
              magpie,
            )
          }
          return withActions(usageFromBalance(r.data), magpie)
        }
        return { plan: "Bohrium 模型网关", error: "未知的登录类型", windows: [] }
      },

      async action(_getAuth, _provider, { id } = {}) {
        const url = actionUrl(id)
        if (!url) throw new Error(`未知操作：${id}`)
        return { url }
      },
    },

    provider: {
      id: PROVIDER,
      async models(_providerModels, { auth, signal } = {}) {
        const kind = authKind(auth)
        const cfg = await getPortalConfig({ fetchImpl, signal })

        if (kind === "cookie") {
          const token = cookieTokenOf(auth)
          if (!token) return markFallback(fallbackModels(), "尚未登录，无法获取模型目录")
          const planKey = planKeyOf(auth)
          const [portal, gateway] = await Promise.all([
            getPortalModels(cfg, token, { signal, fetchImpl }),
            planKey ? getGatewayModels(cfg, planKey, { signal, fetchImpl }) : Promise.resolve(null),
          ])
          if (portal.ok && gateway?.ok) {
            return buildModelMap({
              portalModels: portal.models,
              gatewayModels: gateway.models,
              baseUrl: cfg.inferenceBaseUrl,
            })
          }
          if (portal.ok) {
            const map = buildModelMap({ portalModels: portal.models, baseUrl: cfg.inferenceBaseUrl })
            return markFallback(
              map,
              gateway && !gateway.ok
                ? `网关模型列表不可用，展示门户目录：${gateway.error}`
                : "未取得套餐 Key，展示门户目录",
            )
          }
          if (gateway?.ok) {
            return markFallback(
              buildModelMap({ gatewayModels: gateway.models, baseUrl: cfg.inferenceBaseUrl }),
              `门户模型目录不可用，展示网关可用模型：${portal.error}`,
            )
          }
          if (portal.status === 401) {
            throw Object.assign(new Error("Bohrium 登录已过期，请重新登录。"), { signIn: "expired" })
          }
          return markFallback(fallbackModels(), `无法获取模型目录：${portal.error}`)
        }

        if (kind === "apikey" && auth?.key) {
          const r = await getGatewayModels(cfg, auth.key, { signal, fetchImpl })
          if (r.ok) return buildModelMap({ gatewayModels: r.models, baseUrl: cfg.inferenceBaseUrl })
          if (r.status === 401 || r.status === 403) {
            throw Object.assign(new Error("Bohrium API Key 无效或已过期。"), { signIn: "expired" })
          }
          return markFallback(fallbackModels(), `无法获取网关模型：${r.error}`)
        }

        return fallbackModels()
      },
    },
  }
}

export const BohriumPlugin = async (input, options) => makePlugin(input, options)

export const _internal = {
  PROVIDER,
  COOKIE_ONLY_MESSAGE,
  jsonError,
  cookieOnlyResponse,
  oauthCookieResult,
  apiCookieResult,
  persistPlanKey,
  makePlugin,
}
