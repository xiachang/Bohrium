import { createServer } from "node:http"

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function pageHtml({ portalPageUrl, loginUrl }) {
  const portal = escapeHtml(portalPageUrl)
  const login = escapeHtml(loginUrl)
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:">
<title>Bohrium 模型网关 · magpie 登录</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;max-width:720px;margin:40px auto;padding:0 18px;color:#17213a;line-height:1.7}
h2{margin:0 0 8px}
p.lead{color:#4b5875}
code,textarea{background:#f2f5fb;border-radius:6px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
textarea{width:100%;height:110px;padding:10px;border:1px solid #c9d3e6;font-size:13px;box-sizing:border-box}
ol{padding-left:1.4em}
li{margin:6px 0}
.actions{display:flex;gap:10px;flex-wrap:wrap;margin:14px 0}
a.button,button{display:inline-block;background:#3357d8;color:#fff;border:0;border-radius:8px;padding:8px 16px;font-size:14px;cursor:pointer;text-decoration:none}
a.button.secondary{background:#e8edfb;color:#2643ad}
.note{background:#fff8e6;border:1px solid #f0dca8;border-radius:8px;padding:10px 12px;font-size:13px}
#msg{margin-top:12px;font-weight:600;white-space:pre-wrap}
</style></head>
<body>
<h2>Bohrium 模型网关 → magpie 登录</h2>
<p class="lead">用浏览器登录 Bohrium 后，把登录 Cookie 交给本机 magpie。Cookie 只会发送给 Bohrium 官方接口，不会离开本机到其他服务。</p>
<ol>
<li>打开 <a href="${portal}" target="_blank" rel="noreferrer">coding-plan.dp.tech</a> 并登录（也可以从 <a href="${login}" target="_blank" rel="noreferrer">Bohrium 登录页</a> 进入）。</li>
<li>在已登录的 coding-plan.dp.tech 页面按 <code>F12</code> 打开 DevTools，切到 <b>Console</b>，执行下面任意一行，把结果复制出来：
  <div class="actions"><code>copy(localStorage.getItem('brmToken') || document.cookie)</code></div>
  如果结果为空，再试：<div class="actions"><code>copy(document.cookie)</code></div>
  也可以从 <b>Network</b> 里任意请求的 <b>Cookie</b> 请求头复制整行。
</li>
<li>粘贴到下面输入框并提交。支持 <code>brmToken=…</code>、整行 Cookie 或裸 JWT。</li>
</ol>
<textarea id="ck" placeholder="brmToken=eyJ…; 其他 Cookie…（整行粘贴即可）"></textarea>
<div class="actions"><button type="button" onclick="submitToken()">提交登录</button></div>
<p class="note">登录后插件会读取当前有效套餐的现有 Key，用于在本机 magpie 里发起模型请求；不会创建、重置或删除你的 Key。没有有效套餐时，账号仍可查看模型、用量和余额。</p>
<div id="msg" role="status"></div>
<script>
async function submitToken(){
  const msg=document.getElementById('msg')
  const text=document.getElementById('ck').value
  if(!text.trim()){msg.style.color='#b42318';msg.textContent='请先粘贴 Cookie 或 brmToken';return}
  msg.style.color='#4b5875';msg.textContent='正在验证并读取账号信息…'
  try{
    const r=await fetch('/submit',{method:'POST',headers:{'content-type':'text/plain'},body:text})
    const j=await r.json().catch(()=>({}))
    if(j.ok){msg.style.color='#087443';msg.textContent='✓ '+(j.message||'登录成功')+'，可以回到 magpie 了。这个页面可以关闭。'}
    else{msg.style.color='#b42318';msg.textContent='✗ '+(j.error||'登录失败，请检查 Cookie 后重试')}
  }catch(e){msg.style.color='#b42318';msg.textContent='✗ '+e.message}
}
</script>
</body></html>`
}

const MAX_BODY = 64 * 1024

// Starts a loopback-only helper page. validate(text) returns
// {ok:true, value, accountId?, message?} or {ok:false, error}.
export function startBrowserLogin({ portalPageUrl, loginUrl, timeoutMs = 5 * 60_000, signal, validate } = {}) {
  return new Promise((resolveFlow, rejectFlow) => {
    let settled = false
    let resolveDone
    const done = new Promise((resolve) => {
      resolveDone = resolve
    })

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener("abort", onAbort)
      server.closeAllConnections?.()
      server.close(() => {})
      resolveDone(result)
    }
    const onAbort = () => finish({ ok: false, reason: "aborted" })
    const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), timeoutMs)
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer)
        return rejectFlow({ reason: "aborted" })
      }
      signal.addEventListener("abort", onAbort)
    }

    const server = createServer((req, res) => {
      const baseHeaders = {
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
      }
      const sendJson = (status, obj, after) => {
        res.writeHead(status, { ...baseHeaders, "content-type": "application/json; charset=utf-8" })
        res.end(JSON.stringify(obj), after)
      }
      const url = req.url || "/"
      if (req.method === "GET" && (url === "/" || url.startsWith("/?"))) {
        res.writeHead(200, { ...baseHeaders, "content-type": "text/html; charset=utf-8" })
        res.end(pageHtml({ portalPageUrl, loginUrl }))
        return
      }
      if (req.method === "POST" && url === "/submit") {
        const origin = String(req.headers.origin || "")
        const addr = server.address()
        const selfOrigin = `http://127.0.0.1:${addr?.port}`
        if (origin && origin !== selfOrigin) {
          return sendJson(403, { ok: false, error: "请从本登录页提交" })
        }
        let size = 0
        const chunks = []
        req.on("data", (chunk) => {
          size += chunk.length
          if (size > MAX_BODY) {
            sendJson(413, { ok: false, error: "粘贴内容过长" })
            req.destroy()
            return
          }
          chunks.push(chunk)
        })
        req.on("end", async () => {
          if (res.writableEnded) return
          const text = Buffer.concat(chunks).toString("utf8")
          let result
          try {
            result = await validate?.(text)
          } catch (err) {
            result = { ok: false, error: `验证失败：${err?.message ?? err}` }
          }
          if (!result?.ok) {
            return sendJson(200, { ok: false, error: result?.error || "登录失败" })
          }
          sendJson(
            200,
            { ok: true, accountId: result.accountId, message: result.message || "登录成功" },
            () => finish({ ok: true, value: result.value, accountId: result.accountId }),
          )
        })
        return
      }
      res.writeHead(404, { ...baseHeaders, "content-type": "text/plain; charset=utf-8" })
      res.end("not found")
    })

    server.on("error", (err) => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      rejectFlow({ reason: `listen-failed: ${err?.message ?? err}` })
    })

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      resolveFlow({ url: `http://127.0.0.1:${addr.port}/`, done })
    })
  })
}

export const _internal = { pageHtml, MAX_BODY }
