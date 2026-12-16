import test from "node:test"
import assert from "node:assert/strict"
import { startBrowserLogin } from "../lib/browser-login.mjs"

test("browser login helper validates origin and completes on submit", async () => {
  let seen = ""
  const flow = await startBrowserLogin({
    portalPageUrl: "https://coding-plan.dp.tech/",
    loginUrl: "https://platform.bohrium.com/login",
    validate: async (text) => {
      seen = text
      if (!text.includes("brmToken=")) return { ok: false, error: "missing token" }
      return { ok: true, value: { type: "success", access: "jwt" }, accountId: "bohrium-1", message: "ok" }
    },
  })
  try {
    const page = await fetch(flow.url)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /copy\(document\.cookie\)/)
    assert.match(html, /localStorage\.getItem\('brmToken'\)/)

    const origin = new URL(flow.url).origin
    const bad = await fetch(`${flow.url}submit`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "text/plain" },
      body: "brmToken=abc",
    })
    assert.equal(bad.status, 403)

    const badInput = await fetch(`${flow.url}submit`, {
      method: "POST",
      headers: { origin, "content-type": "text/plain" },
      body: "nothing",
    })
    assert.equal(badInput.status, 200)
    assert.equal((await badInput.json()).ok, false)

    const good = await fetch(`${flow.url}submit`, {
      method: "POST",
      headers: { origin, "content-type": "text/plain" },
      body: "brmToken=abc",
    })
    assert.equal(good.status, 200)
    assert.equal((await good.json()).ok, true)
    assert.equal(seen, "brmToken=abc")

    const done = await flow.done
    assert.equal(done.ok, true)
    assert.equal(done.value.access, "jwt")
    assert.equal(done.accountId, "bohrium-1")
  } finally {
    // flow already closed itself after success
  }
})

test("browser login helper can be aborted", async () => {
  const ac = new AbortController()
  const flow = await startBrowserLogin({
    portalPageUrl: "https://coding-plan.dp.tech/",
    loginUrl: "https://platform.bohrium.com/login",
    signal: ac.signal,
    validate: async () => ({ ok: false, error: "nope" }),
  })
  ac.abort()
  const done = await flow.done
  assert.equal(done.ok, false)
  assert.equal(done.reason, "aborted")
})
