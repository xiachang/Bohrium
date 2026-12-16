import test from "node:test"
import assert from "node:assert/strict"
import {
  actionUrl,
  portalErrorUsage,
  usageFromBalance,
  usageFromOverview,
  withActions,
} from "../lib/usage.mjs"

test("overview maps plan credits, photon and CNY balance", () => {
  const usage = usageFromOverview({
    user_id: 12,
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
      { id: "old", name: "Expired", status: "expired", credits: 100, remaining: 0 },
    ],
  })
  assert.equal(usage.plan, "Coding Pro")
  assert.equal(usage.user, "Ada")
  assert.equal(usage.balance, "¥12.50")
  assert.ok(usage.until)
  const plan = usage.windows.find((w) => w.name === "Coding Pro")
  assert.equal(plan.used, 30)
  assert.equal(plan.amount, 300)
  assert.equal(plan.limit, 1000)
  assert.equal(plan.unit, "信用值")
  assert.match(plan.display, /700/)
  const photon = usage.windows.find((w) => w.name === "光子")
  assert.equal(photon.balance, 500)
  assert.equal(photon.balanceText, "500 光子")
  const cny = usage.windows.find((w) => w.name === "账户余额")
  assert.equal(cny.balance, 12.5)
  assert.equal(cny.balanceText, "¥12.50")
})

test("unknown usage is not fabricated as zero", () => {
  const usage = usageFromOverview({ plans: [{ id: "p", status: "active", name: "P" }] })
  const win = usage.windows[0]
  assert.equal(win.used, undefined)
  assert.equal(win.amount, undefined)
  assert.equal(win.balance, undefined)
})

test("access-key balance maps wallet and plan", () => {
  const usage = usageFromBalance({
    balance: { amount: 9.9, currency: "CNY" },
    photon: 42,
    plan: "standard",
  })
  assert.equal(usage.plan, "standard")
  assert.equal(usage.windows.length, 2)
  assert.equal(usage.windows[1].balanceText, "¥9.90")
})

test("portal 401 becomes signIn expired and card actions are opt-in", () => {
  const err = portalErrorUsage({ status: 401, error: "expired" })
  assert.equal(err.signIn, "expired")
  assert.match(err.error, /重新登录/)

  const plain = usageFromBalance({ photon: 1 })
  assert.equal(plain.actions, undefined)
  const withAction = withActions({ windows: [] }, { cardActions: true })
  assert.equal(withAction.actions.length, 3)
  assert.equal(actionUrl("details"), "https://coding-plan.dp.tech/#insights")
  assert.equal(actionUrl("nope"), null)
})
