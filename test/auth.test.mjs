import test from "node:test"
import assert from "node:assert/strict"
import {
  authKind,
  cookieAccountId,
  cookieTokenOf,
  inferenceKeyOf,
  jwtIdentity,
  keyAccountId,
  keyLabel,
  looksLikeJwt,
  parseCookieToken,
  planKeyOf,
} from "../lib/auth.mjs"
import { makeJwt } from "./helpers.mjs"

test("parseCookieToken accepts bare JWT, cookie pair and full Cookie header", () => {
  const jwt = makeJwt({ identity: { userId: 42 }, exp: Math.floor(Date.now() / 1000) + 3600 })
  assert.equal(parseCookieToken(jwt), jwt)
  assert.equal(parseCookieToken(`brmToken=${jwt}`), jwt)
  assert.equal(parseCookieToken(`foo=bar; brmToken=${jwt}; baz=qux`), jwt)
  assert.equal(parseCookieToken(`Cookie: foo=bar; brmToken=${jwt}; baz=qux`), jwt)
  assert.equal(parseCookieToken(`sso-brmToken=${jwt}; other=1`), jwt)
  assert.equal(parseCookieToken("not-a-token"), null)
})

test("jwtIdentity extracts userId and expiry", () => {
  const jwt = makeJwt({ identity: { userId: 99, env: "prod" }, exp: Math.floor(Date.now() / 1000) + 3600 })
  const id = jwtIdentity(jwt)
  assert.equal(id.userId, 99)
  assert.equal(id.expired, false)
  assert.equal(looksLikeJwt(jwt), true)
})

test("account ids are stable and distinguish users and keys", () => {
  const jwt = makeJwt({ identity: { userId: 7 } })
  assert.equal(cookieAccountId(jwt), "bohrium-7")
  assert.notEqual(keyAccountId("key-one"), keyAccountId("key-two"))
  assert.equal(keyAccountId("key-one"), keyAccountId("key-one"))
  assert.match(keyLabel("abcd1234efgh5678"), /^Key abcd…5678$/)
})

test("authKind and credential helpers cover all login shapes", () => {
  const jwt = makeJwt({ identity: { userId: 7 } })
  const oauth = { type: "oauth", kind: "cookie", access: jwt, planKey: "plan-1" }
  const cookieApi = { type: "api", key: jwt, metadata: { kind: "cookie", planKey: "plan-2" } }
  const keyApi = { type: "api", key: "ak-secret", metadata: { kind: "apikey" } }

  assert.equal(authKind(oauth), "cookie")
  assert.equal(authKind(cookieApi), "cookie")
  assert.equal(authKind(keyApi), "apikey")
  assert.equal(cookieTokenOf(oauth), jwt)
  assert.equal(cookieTokenOf(cookieApi), jwt)
  assert.equal(planKeyOf(oauth), "plan-1")
  assert.equal(planKeyOf(cookieApi), "plan-2")
  assert.equal(inferenceKeyOf(oauth), "plan-1")
  assert.equal(inferenceKeyOf(cookieApi), "plan-2")
  assert.equal(inferenceKeyOf(keyApi), "ak-secret")
})
