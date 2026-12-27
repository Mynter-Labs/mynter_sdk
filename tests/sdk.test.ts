import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createPublicClient, custom, decodeFunctionData, encodeFunctionResult, parseAbi, type Hex } from "viem";
import { mainnet } from "viem/chains";

import { MYNTER_ADDRESSES, MYNTER_MARKETS, poolKey, quoteMynter, readHookMarket } from "../src/markets.js";
import { evaluateDexCexLag, evaluateLimitOrder, evaluateLiquidityRebalance, maximumInput, minimumOutput, planLiquidityRange } from "../src/strategies.js";
import { MYNTER_MARKETS as exportedMarkets, evaluateLimitOrder as exportedLimit } from "../src/index.js";

test("SDK markets match configured pools and standard v4 addresses", () => {
  assert.equal(exportedMarkets, MYNTER_MARKETS);
  assert.equal(exportedLimit, evaluateLimitOrder);
  assert.deepEqual(MYNTER_MARKETS.map((market) => market.id), ["eth-usdc", "eth-usdt"]);
  assert.equal(MYNTER_MARKETS[0].poolId, "0x992c0ab607f401315eab1f5fca82b46775716e4af51df9361b510d829effcf9c");
  assert.equal(MYNTER_MARKETS[1].poolId, "0xc73d0691a937b5e3c9ad65b00599a25e594e1b4ff04b104481b28918db34a1eb");
  assert.equal(poolKey(MYNTER_MARKETS[0]).currency1, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
  assert.equal(MYNTER_ADDRESSES.quoter, "0x52f0e24d1c21c8a0cb1e5a5dd6198556bd9e1203");
});

test("DEX/CEX lag requires fresh data and edge above policy plus costs", () => {
  const base = { dexPrice: 2_020n * 10n ** 18n, cexPrice: 2_000n * 10n ** 18n, dexAtMs: 1000, cexAtMs: 1000, nowMs: 1000, maxAgeMs: 1000, minEdgeBps: 25, costBps: 20, amountIn: 10n ** 18n, maxAmountIn: 10n ** 18n };
  assert.deepEqual(evaluateDexCexLag(base), { decision: "ready", reason: "ready", side: "sell", edgeBps: 100n, amountIn: base.amountIn });
  assert.equal(evaluateDexCexLag({ ...base, dexPrice: 1_980n * 10n ** 18n }).side, "buy");
  assert.equal(evaluateDexCexLag({ ...base, costBps: 75 }).reason, "edge-too-small");
  assert.equal(evaluateDexCexLag({ ...base, dexPrice: base.cexPrice }).reason, "edge-too-small");
  assert.equal(evaluateDexCexLag({ ...base, cexAtMs: 1001 }).reason, "stale");
  assert.equal(evaluateDexCexLag({ ...base, nowMs: 2001 }).reason, "stale");
  assert.equal(evaluateDexCexLag({ ...base, amountIn: base.maxAmountIn + 1n }).reason, "amount-exceeds-cap");
  assert.equal(evaluateDexCexLag({ ...base, dexPrice: 0n }).reason, "invalid");
});

test("limit-order decisions are inclusive, expire and reject stale or over-cap observations", () => {
  const base = { side: "sell" as const, currentPrice: 2000n, targetPrice: 2000n, observedAtMs: 1000, nowMs: 1000, maxAgeMs: 1000, expiresAtMs: 2000, amountIn: 10n, maxAmountIn: 10n };
  assert.equal(evaluateLimitOrder(base).decision, "ready");
  assert.equal(evaluateLimitOrder({ ...base, side: "buy" }).decision, "ready");
  assert.equal(evaluateLimitOrder({ ...base, currentPrice: 1999n }).reason, "not-triggered");
  assert.equal(evaluateLimitOrder({ ...base, side: "buy", currentPrice: 2001n }).reason, "not-triggered");
  assert.equal(evaluateLimitOrder({ ...base, nowMs: 2000 }).reason, "expired");
  assert.equal(evaluateLimitOrder({ ...base, observedAtMs: 0, nowMs: 1001 }).reason, "stale");
  assert.equal(evaluateLimitOrder({ ...base, amountIn: 11n }).reason, "amount-exceeds-cap");
  assert.equal(evaluateLimitOrder({ ...base, targetPrice: 0n }).reason, "invalid");
});

test("liquidity ranges stay valid at protocol boundaries and identify rebalance conditions", () => {
  assert.deepEqual(planLiquidityRange({ currentTick: 1234, tickSpacing: 1, widthTicks: 1000 }), { tickLower: 734, tickUpper: 1734, inRange: true });
  assert.deepEqual(planLiquidityRange({ currentTick: -887272, tickSpacing: 1, widthTicks: 1000 }), { tickLower: -887272, tickUpper: -886272, inRange: true });
  assert.deepEqual(planLiquidityRange({ currentTick: 887272, tickSpacing: 1, widthTicks: 1000 }), { tickLower: 886272, tickUpper: 887272, inRange: false });
  assert.deepEqual(planLiquidityRange({ currentTick: 2, tickSpacing: 10, widthTicks: 30 }), { tickLower: -10, tickUpper: 20, inRange: true });
  assert.throws(() => planLiquidityRange({ currentTick: 0, tickSpacing: 10, widthTicks: 11 }), /invalid/i);
  const range = { currentTick: 10, tickLower: 0, tickUpper: 100, tickSpacing: 1, bufferTicks: 10 };
  assert.equal(evaluateLiquidityRebalance(range).reason, "near-boundary");
  assert.equal(evaluateLiquidityRebalance({ ...range, currentTick: 50 }).reason, "in-range");
  assert.equal(evaluateLiquidityRebalance({ ...range, currentTick: 100 }).reason, "out-of-range");
  assert.throws(() => evaluateLiquidityRebalance({ ...range, tickLower: 101 }), /invalid/i);
});

test("slippage helpers never round minimum up or maximum down", () => {
  assert.equal(minimumOutput(101n, 50), 100n);
  assert.equal(maximumInput(101n, 50), 102n);
  assert.equal(minimumOutput(100n, 0), 100n);
  assert.equal(maximumInput(100n, 0), 100n);
  assert.throws(() => minimumOutput(0n, 50), /invalid/i);
  assert.throws(() => minimumOutput(1n, 9999), /zero/i);
  assert.throws(() => maximumInput(100n, 10_000), /invalid/i);
  assert.throws(() => maximumInput((1n << 128n) - 1n, 50), /range/i);
});

const hookAbi = parseAbi([
  "struct PoolMarketData { uint160 sqrtPriceX96; uint160 effectivePrice041X96; uint160 effectivePrice140X96; uint128 activeLiquidity; uint24 fee; int256 spread041Bps; int256 spread140Bps; }",
  "function poolMarketData() view returns (uint160 hookPriceX96, PoolMarketData[] pools)",
  "function effectivePrice(bool zeroForOne,uint24 index) view returns (uint160)",
  "function totalActiveLiquidity() view returns (uint256)",
  "function estimateTarget(bool zeroForOne,int256 amountSpecified) view returns (uint160)",
  "function estimateEquilibriumTarget(bool zeroForOne) view returns (uint160)",
]);
const stateAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96,int24 tick,uint24 protocolFee,uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128)",
]);
const quoteAbi = parseAbi([
  "function quoteExactInputSingle(((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountOut,uint256 gasEstimate)",
  "function quoteExactOutputSingle(((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountIn,uint256 gasEstimate)",
]);

test("SDK reads a consistent block and quotes both modes through the official Quoter", async () => {
  const calls: { to: string; data: Hex; block?: unknown }[] = [];
  const client = createPublicClient({ chain: mainnet, transport: custom({ request: async ({ method, params }) => {
    if (method === "eth_chainId") return "0x1";
    if (method === "eth_blockNumber") return "0x7b";
    if (method === "eth_getCode") return "0x01";
    if (method !== "eth_call") throw new Error(`Unexpected ${method}`);
    const [call, block] = params as [{ to: string; data: Hex }, unknown];
    calls.push({ ...call, block });
    if (call.to.toLowerCase() === MYNTER_ADDRESSES.stateView.toLowerCase()) {
      const decoded = decodeFunctionData({ abi: stateAbi, data: call.data });
      if (decoded.functionName === "getSlot0") return encodeFunctionResult({ abi: stateAbi, functionName: "getSlot0", result: [10n, 2, 0, 0] });
      return encodeFunctionResult({ abi: stateAbi, functionName: "getLiquidity", result: 11n });
    }
    if (call.to.toLowerCase() === MYNTER_ADDRESSES.quoter.toLowerCase()) {
      const decoded = decodeFunctionData({ abi: quoteAbi, data: call.data });
      assert.equal(decoded.args[0].exactAmount, 100n);
      assert.equal(decoded.args[0].poolKey.hooks.toLowerCase(), MYNTER_MARKETS[0].hook.toLowerCase());
      return encodeFunctionResult({ abi: quoteAbi, functionName: decoded.functionName, result: [200n, 123n] });
    }
    const decoded = decodeFunctionData({ abi: hookAbi, data: call.data });
    if (decoded.functionName === "poolMarketData") return encodeFunctionResult({ abi: hookAbi, functionName: decoded.functionName, result: [10n, []] });
    if (decoded.functionName === "totalActiveLiquidity") return encodeFunctionResult({ abi: hookAbi, functionName: decoded.functionName, result: 12n });
    if (decoded.functionName === "estimateTarget") return encodeFunctionResult({ abi: hookAbi, functionName: decoded.functionName, result: 13n });
    if (decoded.functionName === "estimateEquilibriumTarget") return encodeFunctionResult({ abi: hookAbi, functionName: decoded.functionName, result: 14n });
    return encodeFunctionResult({ abi: hookAbi, functionName: "effectivePrice", result: 15n });
  } }) });
  const market = MYNTER_MARKETS[0];
  const snapshot = await readHookMarket(client, market, { zeroForOne: true, amountSpecified: -100n });
  assert.equal(snapshot.blockNumber, 123n);
  assert.equal(snapshot.ownLiquidity, 11n);
  assert.equal(snapshot.externalLiquidity, 12n);
  assert.equal(snapshot.target, 13n);
  assert.equal(snapshot.best, 15n);
  assert.equal(calls.length, 7);
  assert.ok(calls.every((call) => call.block === "0x7b"));
  for (const mode of ["exactInput", "exactOutput"] as const) {
    const result = await quoteMynter(client, market, { mode, zeroForOne: true, amount: 100n });
    assert.deepEqual(result, { blockNumber: 123n, amount: 200n, gasEstimate: 123n });
  }
});
