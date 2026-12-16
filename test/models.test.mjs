import test from "node:test"
import assert from "node:assert/strict"
import { buildModelMap, markFallback, pickNpm, priceOf, protocolsOf } from "../lib/models.mjs"

test("protocol priority selects the right AI SDK package", () => {
  assert.equal(pickNpm(["chat", "responses"]), "@ai-sdk/openai-compatible")
  assert.equal(pickNpm(["responses", "messages"]), "@ai-sdk/openai")
  assert.equal(pickNpm(["messages"]), "@ai-sdk/anthropic")
  assert.equal(pickNpm(["images"]), null)
  assert.deepEqual(protocolsOf({ protocols: ["Chat", "responses"] }), ["chat", "responses"])
})

test("portal models map price to CNY tag, not USD cost", () => {
  const price = priceOf({ prices: [{ min_input_tokens: 0, input: 2, output: 8, cache_read: 0.5 }] })
  assert.deepEqual(price, { input: 2, output: 8, cacheRead: 0.5, cacheWrite: null })
  const map = buildModelMap({
    baseUrl: "https://open.bohrium.com/openapi/model-gateway/v1",
    portalModels: [
      {
        id: "dp-a",
        display_name: "DP A",
        protocols: ["chat", "responses"],
        prices: [{ min_input_tokens: 0, input: 2, output: 8 }],
      },
      { id: "dp-image", display_name: "Image", protocols: ["images"] },
    ],
  })
  assert.deepEqual(Object.keys(map), ["dp-a"])
  assert.equal(map["dp-a"].name, "DP A")
  assert.equal(map["dp-a"].api.npm, "@ai-sdk/openai-compatible")
  assert.equal(map["dp-a"].api.url, "https://open.bohrium.com/openapi/model-gateway/v1")
  assert.equal(map["dp-a"].capabilities.toolcall, true)
  assert.equal(map["dp-a"].tag, "¥2/M")
  assert.equal(map["dp-a"].cost, undefined)
  assert.match(map["dp-a"].description, /输入 ¥2/)
})

test("gateway list filters portal catalog and enriches limits/capabilities", () => {
  const map = buildModelMap({
    portalModels: [
      { id: "dp-a", display_name: "DP A", protocols: ["chat"], prices: [{ input: 3, output: 9 }] },
      { id: "dp-b", display_name: "DP B", protocols: ["chat"] },
    ],
    gatewayModels: [
      {
        id: "dp-a",
        context_window: 200000,
        max_output_tokens: 64000,
        reasoning: true,
        input: ["text", "image"],
      },
    ],
  })
  assert.deepEqual(Object.keys(map), ["dp-a"])
  assert.equal(map["dp-a"].name, "DP A")
  assert.equal(map["dp-a"].limit.context, 200000)
  assert.equal(map["dp-a"].limit.output, 64000)
  assert.equal(map["dp-a"].reasoning, true)
  assert.equal(map["dp-a"].attachment, true)
  assert.equal(map["dp-a"].capabilities.attachment, true)
  assert.equal(map["dp-a"].capabilities.input.image, true)
  assert.deepEqual(map["dp-a"].modalities.input, ["text", "image"])
  assert.equal(map["dp-a"].tag, "¥3/M")
})

test("gateway-only models work and markFallback adds non-enumerable-ish flags", () => {
  const map = buildModelMap({
    gatewayModels: [{ id: "dp-r", display_name: "DP Reasoner", protocols: ["responses"], max_output_tokens: 16000 }],
  })
  assert.equal(map["dp-r"].api.npm, "@ai-sdk/openai")
  assert.equal(map["dp-r"].limit.output, 16000)
  const marked = markFallback(map, "offline")
  assert.equal(marked[Symbol.for("magpie.fellBack")], true)
  assert.equal(marked[Symbol.for("magpie.fellBackWhy")], "offline")
})
