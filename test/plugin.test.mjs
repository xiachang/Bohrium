import test from "node:test"
import assert from "node:assert/strict"
import { clearConfigCache } from "../lib/config.mjs"
import { makePlugin } from "../index.mjs"
import { makeJwt } from "./helpers.mjs"

const TOKEN = makeJwt({ identity: { userId: 42 }, exp: Math.floor(Date.now() / 1000) + 3600 })
const CONFIG = {
  api_base: "/portal-api",
  cookie_name: "brmToken",
  inference_base_url: "https://open.bohrium.com/openapi/model-gateway/v1",
  login_url: "https://platform.bohrium.com/login",
}
const OVERVIEW = {
  user_id: 42,
  nickname: "Ada",
  balances: { photon: 500, balance_cny: 12.5 },
  plans: [
    {
      id: "p1",
      name: "Coding Pro",
      status: "active",
      credits: 1000,
      remaining: 700,
      remaining_percent: 70,
      expires_at: "2027-01-01T00:00:00Z",
    },
  ],
}
const PORTAL_MODELS = [
  { id: "dp-a", display_name: "DP A", protocols: ["chat", "responses"], prices: [{ input: 2, output: 8 }] },
  { id: "dp-b", display_name: "DP B", protocols: ["chat"] },
  { id: "dp-img", display_name: "Image", protocols: ["images"] },
]
const GATEWAY_MODELS = [
  { id: "dp-a", context_window: 200000, max_output_tokens: 64000, reasoning: true },
  { id: "dp-c", display_name: "DP C", protocols: ["responses"], max_output_tokens: 16000 },
]

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } })
}

function makeMock({ chatHandler, revealKey = "plan-key-1" } = {}) {
  const calls = []
  let revealCount = 0
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url))
    const method = String(init.method || "GET").toUpperCase()
    const headers = new Headers(init.headers || undefined)
    calls.push({ url: u.toString(), path: u.pathname, method, headers, body: init.body })
    if (u.origin === "https://coding-plan.dp.tech" && u.pathname === "/portal-config") return json(CONFIG)
    if (u.pathname === "/portal-api/overview") {
      if (headers.get("x-bohrium-token") !== TOKEN) return json({ error: { message: "invalid token" } }, 401)
      return json(OVERVIEW)
    }
    if (u.pathname === "/portal-api/models") return json({ data: PORTAL_MODELS })
    if (/^\/portal-api\/plans\/[^/]+\/key\/reveal$/.test(u.pathname) && method === "POST") {
      revealCount++
      return json({ key: revealCount > 1 ? `${revealKey}-new` : revealKey })
    }
    if (u.pathname === "/openapi/model-gateway/v1/models") {
      if (headers.get("authorization") === "Bearer bad-key") return json({ error: { message: "invalid key" } }, 401)
      return json({ data: GATEWAY_MODELS })
    }
    if (u.pathname === "/openapi/model-gateway/v1/chat/completions") {
      if (chatHandler) return chatHandler(calls.length, headers)
      return json({ ok: true })
    }
    if (u.pathname === "/openapi/v1/billing/balance") {
      return json({ balance: { amount: 9.9, currency: "CNY" }, photon: 42, plan: "standard" })
    }
    return json({ error: { message: "not found" } }, 404)
  }
  return { fetchImpl, calls }
}

function setup(options) {
  clearConfigCache()
  const mock = makeMock(options)
  const saved = []
  const client = { auth: { set: async (payload) => saved.push(payload) } }
  const plugin = makePlugin({ client, magpie: { cardActions: true } }, { fetchImpl: mock.fetchImpl })
  return { plugin, mock, saved }
}

test("config declares bohrium and three login methods", async () => {
  const { plugin } = setup()
  const cfg = {}
  await plugin.config(cfg)
  assert.equal(cfg.provider.bohrium.name, "Bohrium 模型网关")
  assert.equal(plugin.auth.provider, "bohrium")
  assert.deepEqual(
    plugin.auth.methods.map((m) => m.type),
    ["oauth", "api", "api"],
  )
})

test("pasted cookie login validates and auto-reads the active plan key", async () => {
  const { plugin, mock } = setup()
  const result = await plugin.auth.methods[1].authorize({ key: `foo=1; brmToken=${TOKEN}; bar=2` })
  assert.equal(result.type, "success")
  assert.equal(result.key, TOKEN)
  assert.equal(result.accountId, "bohrium-42")
  assert.equal(result.metadata.kind, "cookie")
  assert.equal(result.metadata.planKey, "plan-key-1")
  assert.equal(result.metadata.planId, "p1")
  assert.equal(result.metadata.nickname, "Ada")
  assert.ok(mock.calls.some((c) => c.path === "/portal-api/plans/p1/key/reveal" && c.method === "POST"))
})

test("browser login helper posts back the cookie and resolves the oauth account", async () => {
  const { plugin } = setup()
  const auth = await plugin.auth.methods[0].authorize()
  assert.equal(auth.method, "auto")
  assert.match(auth.url, /^http:\/\/127\.0\.0\.1:\d+\/$/)

  const page = await fetch(auth.url)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /Bohrium 模型网关/)
  assert.match(html, /business=Bohrium/)

  const origin = new URL(auth.url).origin
  const res = await fetch(`${auth.url}submit`, {
    method: "POST",
    headers: { origin, "content-type": "text/plain" },
    body: `brmToken=${TOKEN}`,
  })
  assert.equal((await res.json()).ok, true)

  const result = await auth.callback()
  assert.equal(result.type, "success")
  assert.equal(result.access, TOKEN)
  assert.equal(result.expires, 0)
  assert.equal(result.kind, "cookie")
  assert.equal(result.accountId, "bohrium-42")
  assert.equal(result.planKey, "plan-key-1")
})

test("api key login validates against the gateway and rejects brmToken", async () => {
  const { plugin } = setup()
  const ok = await plugin.auth.methods[2].authorize({ key: "ak-test" })
  assert.equal(ok.type, "success")
  assert.equal(ok.key, "ak-test")
  assert.equal(ok.metadata.kind, "apikey")

  const bad = await plugin.auth.methods[2].authorize({ key: "bad-key" })
  assert.equal(bad.type, "failed")

  const jwt = await plugin.auth.methods[2].authorize({ key: TOKEN })
  assert.equal(jwt.type, "failed")
  assert.match(jwt.error, /Cookie/)
})

test("loader forces Bearer auth for cookie and api-key accounts", async () => {
  const { plugin, mock } = setup()
  const cookieLoader = await plugin.auth.loader(async () => ({
    type: "api",
    key: TOKEN,
    metadata: { kind: "cookie", planKey: "plan-key-1" },
  }))
  const cookieRes = await cookieLoader.fetch("https://open.bohrium.com/openapi/model-gateway/v1/chat/completions", {
    method: "POST",
    headers: { "x-api-key": "wrong", "content-type": "application/json" },
    body: "{}",
  })
  assert.equal(cookieRes.status, 200)
  const cookieChat = mock.calls.filter((c) => c.path.endsWith("/chat/completions")).at(-1)
  assert.equal(cookieChat.headers.get("authorization"), "Bearer plan-key-1")
  assert.equal(cookieChat.headers.get("x-api-key"), null)

  const keyLoader = await plugin.auth.loader(async () => ({
    type: "api",
    key: "ak-test",
    metadata: { kind: "apikey" },
  }))
  await keyLoader.fetch("https://open.bohrium.com/openapi/model-gateway/v1/messages", {
    method: "POST",
    headers: { "x-api-key": "wrong", "anthropic-version": "2023-06-01" },
    body: "{}",
  })
  const keyChat = mock.calls.filter((c) => c.path.endsWith("/messages")).at(-1)
  assert.equal(keyChat.headers.get("authorization"), "Bearer ak-test")
  assert.equal(keyChat.headers.get("x-api-key"), null)
  assert.equal(keyChat.headers.get("anthropic-version"), "2023-06-01")
})

test("cookie-only account returns 403 instead of 401", async () => {
  const { plugin } = setup()
  const loader = await plugin.auth.loader(async () => ({
    type: "api",
    key: TOKEN,
    metadata: { kind: "cookie" },
  }))
  const res = await loader.fetch("https://open.bohrium.com/openapi/model-gateway/v1/chat/completions", {
    method: "POST",
    body: "{}",
  })
  assert.equal(res.status, 403)
  const body = await res.json()
  assert.equal(body.error.code, "bohrium_cookie_only")
})

test("cookie account retries once with a refreshed plan key on 401", async () => {
  let chatCalls = 0
  const { plugin, mock, saved } = setup({
    revealKey: "plan-key-2",
    chatHandler: () => {
      chatCalls++
      return chatCalls === 1 ? json({ error: { message: "expired" } }, 401) : json({ ok: true })
    },
  })
  const auth = {
    type: "api",
    key: TOKEN,
    metadata: { kind: "cookie", planKey: "plan-key-1", planId: "p1" },
  }
  const loader = await plugin.auth.loader(async () => auth)
  const res = await loader.fetch("https://open.bohrium.com/openapi/model-gateway/v1/chat/completions", {
    method: "POST",
    body: "{}",
  })
  assert.equal(res.status, 200)
  assert.equal(chatCalls, 2)
  const chats = mock.calls.filter((c) => c.path.endsWith("/chat/completions"))
  assert.equal(chats[0].headers.get("authorization"), "Bearer plan-key-1")
  assert.equal(chats[1].headers.get("authorization"), "Bearer plan-key-2")
  assert.equal(saved.length, 1)
  assert.equal(saved[0].body.metadata.planKey, "plan-key-2")
})

test("usage maps cookie overview and access-key balance", async () => {
  const { plugin } = setup()
  const cookieUsage = await plugin.auth.usage(async () => ({
    type: "api",
    key: TOKEN,
    metadata: { kind: "cookie" },
  }))
  assert.equal(cookieUsage.plan, "Coding Pro")
  assert.equal(cookieUsage.balance, "¥12.50")
  assert.ok(cookieUsage.windows.some((w) => w.name === "光子" && w.balance === 500))
  assert.equal(cookieUsage.actions.length, 3)

  const keyUsage = await plugin.auth.usage(async () => ({
    type: "api",
    key: "ak-test",
    metadata: { kind: "apikey" },
  }))
  assert.equal(keyUsage.plan, "standard")
  assert.ok(keyUsage.windows.some((w) => w.name === "账户余额" && w.balance === 9.9))
})

test("model hooks use live catalog and account permissions", async () => {
  const { plugin } = setup()
  const cookieModels = await plugin.provider.models(null, {
    auth: { type: "api", key: TOKEN, metadata: { kind: "cookie", planKey: "plan-key-1" } },
  })
  assert.deepEqual(Object.keys(cookieModels).sort(), ["dp-a", "dp-c"])
  assert.equal(cookieModels["dp-a"].name, "DP A")
  assert.equal(cookieModels["dp-a"].limit.context, 200000)
  assert.equal(cookieModels["dp-a"].api.url, "https://open.bohrium.com/openapi/model-gateway/v1")
  assert.equal(cookieModels["dp-a"].capabilities.reasoning, true)
  assert.equal(cookieModels["dp-a"].tag, "¥2/M")
  assert.equal(cookieModels["dp-c"].api.npm, "@ai-sdk/openai")

  const keyModels = await plugin.provider.models(null, {
    auth: { type: "api", key: "ak-test", metadata: { kind: "apikey" } },
  })
  assert.deepEqual(Object.keys(keyModels).sort(), ["dp-a", "dp-c"])
  assert.equal(keyModels["dp-c"].api.npm, "@ai-sdk/openai")
})

test("action returns portal URLs", async () => {
  const { plugin } = setup()
  assert.deepEqual(await plugin.auth.action(null, null, { id: "details" }), {
    url: "https://coding-plan.dp.tech/#insights",
  })
  await assert.rejects(() => plugin.auth.action(null, null, { id: "nope" }))
})
