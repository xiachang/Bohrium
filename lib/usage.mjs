function num(v) {
  if (v == null || v === "") return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function formatNumber(n, digits = 2) {
  if (!Number.isFinite(n)) return "—"
  return Number(n).toLocaleString("zh-CN", { maximumFractionDigits: digits })
}

function formatCny(n) {
  if (!Number.isFinite(n)) return "—"
  return `¥${Number(n).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function timeMs(v) {
  if (v == null || v === "") return null
  const n = typeof v === "number" ? v : Date.parse(v)
  if (!Number.isFinite(n)) return null
  return n < 1e12 ? n * 1000 : n
}

function dateText(v) {
  const ms = timeMs(v)
  if (ms == null) return ""
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

export const CARD_ACTIONS = [
  { id: "details", label: "用量明细", labels: { zh: "用量明细" } },
  { id: "models", label: "模型与价格", labels: { zh: "模型与价格" } },
  { id: "buy", label: "购买/续费", labels: { zh: "购买/续费" } },
]

export function actionUrl(id) {
  if (id === "details") return "https://coding-plan.dp.tech/#insights"
  if (id === "models") return "https://coding-plan.dp.tech/#models"
  if (id === "buy") return "https://coding-plan.dp.tech/#buy-plans"
  return null
}

export function withActions(usage, magpie) {
  if (magpie?.cardActions) usage.actions = CARD_ACTIONS
  return usage
}

function planWindows(overview) {
  const plans = Array.isArray(overview?.plans) ? overview.plans : []
  const windows = []
  let untilMs = null
  for (const p of plans) {
    if (!p || p.status !== "active") continue
    const credits = num(p.credits)
    const remaining = num(p.remaining)
    const remainingPercent = num(p.remaining_percent)
    const name = p.name || p.tier?.name || p.tier_id || "Bohrium 套餐"
    let usedPct = null
    if (remainingPercent != null) usedPct = Math.max(0, Math.min(1000, 100 - remainingPercent))
    else if (credits != null && credits > 0 && remaining != null) {
      usedPct = Math.max(0, Math.min(1000, ((credits - remaining) / credits) * 100))
    }
    const win = { name }
    if (usedPct != null) win.used = Math.round(usedPct * 10) / 10
    if (credits != null && remaining != null) {
      win.amount = Math.max(0, credits - remaining)
      win.limit = credits
      win.unit = "信用值"
      win.display = `剩 ${formatNumber(remaining, 2)} / ${formatNumber(credits, 2)} 信用值`
    } else if (remaining != null) {
      win.balance = remaining
      win.unit = "信用值"
      win.balanceText = `${formatNumber(remaining, 2)} 信用值`
    } else if (remainingPercent != null) {
      win.display = `剩余 ${formatNumber(remainingPercent, 1)}%`
    }
    const exp = timeMs(p.expires_at ?? p.expiresAt)
    if (exp != null) {
      const date = dateText(p.expires_at ?? p.expiresAt)
      if (win.display) win.display += ` · ${date} 到期`
      else win.display = `${date} 到期`
      if (exp > Date.now() && (untilMs == null || exp < untilMs)) untilMs = exp
    }
    windows.push(win)
  }
  return { windows, untilMs }
}

function walletWindows(balances) {
  const b = balances && typeof balances === "object" ? balances : {}
  const windows = []
  const photon = num(b.photon)
  if (photon != null) {
    windows.push({
      name: "光子",
      balance: photon,
      balanceText: `${formatNumber(photon, 2)} 光子`,
      unit: "光子",
    })
  }
  const cny = num(b.balance_cny ?? b.balanceCny)
  if (cny != null) {
    windows.push({
      name: "账户余额",
      balance: cny,
      balanceText: formatCny(cny),
      unit: "CNY",
    })
  }
  const org = num(b.org_balance_cny ?? b.orgBalanceCny)
  if (org != null && org > 0) {
    windows.push({
      name: "组织余额",
      balance: org,
      balanceText: formatCny(org),
      unit: "CNY",
    })
  }
  return windows
}

export function usageFromOverview(overview) {
  const data = overview && typeof overview === "object" ? overview : {}
  const { windows: pWindows, untilMs } = planWindows(data)
  const wWindows = walletWindows(data.balances)
  const windows = [...pWindows, ...wWindows]
  const planNames = (Array.isArray(data.plans) ? data.plans : [])
    .filter((p) => p && p.status === "active")
    .map((p) => p.name || p.tier?.name || p.tier_id)
    .filter(Boolean)
  const nickname = typeof data.nickname === "string" ? data.nickname.trim() : ""
  const userId = data.user_id ?? data.userId
  const usage = {
    plan: planNames.length ? planNames.join(" + ") : windows.length ? "按量付费" : "Bohrium 模型网关",
    windows,
  }
  if (nickname) usage.user = nickname
  else if (userId != null) usage.user = `用户 ${userId}`
  if (untilMs != null) usage.until = new Date(untilMs).toISOString()
  const cny = num(data.balances?.balance_cny ?? data.balances?.balanceCny)
  const photon = num(data.balances?.photon)
  if (cny != null) usage.balance = formatCny(cny)
  else if (photon != null) usage.balance = `${formatNumber(photon, 2)} 光子`
  return usage
}

export function usageFromBalance(payload) {
  const data = payload && typeof payload === "object" ? payload : {}
  const windows = []
  const photon = num(data.photon)
  if (photon != null) {
    windows.push({
      name: "光子",
      balance: photon,
      balanceText: `${formatNumber(photon, 2)} 光子`,
      unit: "光子",
    })
  }
  const bal = data.balance
  if (bal && typeof bal === "object") {
    const amount = num(bal.amount)
    if (amount != null) {
      const currency = String(bal.currency || "CNY").toUpperCase()
      windows.push({
        name: "账户余额",
        balance: amount,
        balanceText: currency === "CNY" ? formatCny(amount) : `${currency} ${formatNumber(amount, 2)}`,
        unit: currency,
      })
    }
  } else {
    const amount = num(bal)
    if (amount != null) {
      windows.push({
        name: "账户余额",
        balance: amount,
        balanceText: formatCny(amount),
        unit: "CNY",
      })
    }
  }
  const usage = {
    plan: data.plan ? String(data.plan) : "Bohrium API Key",
    windows,
  }
  const firstWallet = windows[0]
  if (firstWallet?.balanceText) usage.balance = firstWallet.balanceText
  if (!windows.length) usage.error = "余额接口未返回可用数据"
  return usage
}

export function portalErrorUsage(result, plan = "Bohrium 模型网关") {
  if (result?.status === 401) {
    return { plan, error: "Bohrium 登录已过期，请重新登录。", signIn: "expired", windows: [] }
  }
  return {
    plan,
    error: result?.error ? `无法读取 Bohrium 账户信息：${result.error}` : "无法读取 Bohrium 账户信息",
    windows: [],
  }
}

export const _internal = { num, formatNumber, formatCny, timeMs, planWindows, walletWindows }
