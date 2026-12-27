export type TradeSide = "buy" | "sell";
export type LagDecision = {
  decision: "hold" | "ready";
  reason: "stale" | "invalid" | "amount-exceeds-cap" | "edge-too-small" | "ready";
  side: TradeSide | null;
  edgeBps: bigint | null;
  amountIn: bigint | null;
};

function finiteTimestamp(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function bps(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value < 10_000;
}

function amount(value: bigint) {
  return value > 0n && value < 1n << 128n;
}

export function evaluateDexCexLag(input: {
  dexPrice: bigint; cexPrice: bigint; dexAtMs: number; cexAtMs: number; nowMs: number;
  maxAgeMs: number; minEdgeBps: number; costBps?: number; amountIn: bigint; maxAmountIn?: bigint;
}): LagDecision {
  const hold = (reason: LagDecision["reason"], edgeBps: bigint | null = null): LagDecision =>
    ({ decision: "hold", reason, side: null, edgeBps, amountIn: null });
  if (!finiteTimestamp(input.nowMs) || !finiteTimestamp(input.dexAtMs) || !finiteTimestamp(input.cexAtMs) ||
      !Number.isSafeInteger(input.maxAgeMs) || input.maxAgeMs < 0 || !bps(input.minEdgeBps) ||
      (input.costBps !== undefined && !bps(input.costBps)) || input.dexPrice <= 0n || input.cexPrice <= 0n ||
      !amount(input.amountIn) || (input.maxAmountIn !== undefined && !amount(input.maxAmountIn))) return hold("invalid");
  if (input.dexAtMs > input.nowMs || input.cexAtMs > input.nowMs ||
      input.nowMs - input.dexAtMs > input.maxAgeMs || input.nowMs - input.cexAtMs > input.maxAgeMs) return hold("stale");
  const edgeBps = (input.dexPrice > input.cexPrice ? input.dexPrice - input.cexPrice : input.cexPrice - input.dexPrice) * 10_000n / input.cexPrice;
  if (input.maxAmountIn !== undefined && input.amountIn > input.maxAmountIn) return hold("amount-exceeds-cap", edgeBps);
  if (edgeBps <= BigInt(input.minEdgeBps) + BigInt(input.costBps ?? 0)) return hold("edge-too-small", edgeBps);
  return { decision: "ready", reason: "ready", side: input.dexPrice > input.cexPrice ? "sell" : "buy", edgeBps, amountIn: input.amountIn };
}

export function evaluateLimitOrder(input: {
  side: TradeSide; currentPrice: bigint; targetPrice: bigint; observedAtMs: number; nowMs: number;
  maxAgeMs: number; expiresAtMs?: number; amountIn: bigint; maxAmountIn?: bigint;
}): { decision: "hold" | "ready"; reason: "invalid" | "stale" | "expired" | "amount-exceeds-cap" | "not-triggered" | "ready"; side: TradeSide; amountIn: bigint | null } {
  const hold = (reason: "invalid" | "stale" | "expired" | "amount-exceeds-cap" | "not-triggered") =>
    ({ decision: "hold" as const, reason, side: input.side, amountIn: null });
  if ((input.side !== "buy" && input.side !== "sell") || input.currentPrice <= 0n || input.targetPrice <= 0n ||
      !finiteTimestamp(input.nowMs) || !finiteTimestamp(input.observedAtMs) || !Number.isSafeInteger(input.maxAgeMs) ||
      input.maxAgeMs < 0 || (input.expiresAtMs !== undefined && !finiteTimestamp(input.expiresAtMs)) ||
      !amount(input.amountIn) || (input.maxAmountIn !== undefined && !amount(input.maxAmountIn))) return hold("invalid");
  if (input.expiresAtMs !== undefined && input.nowMs >= input.expiresAtMs) return hold("expired");
  if (input.observedAtMs > input.nowMs || input.nowMs - input.observedAtMs > input.maxAgeMs) return hold("stale");
  if (input.maxAmountIn !== undefined && input.amountIn > input.maxAmountIn) return hold("amount-exceeds-cap");
  if (input.side === "buy" ? input.currentPrice > input.targetPrice : input.currentPrice < input.targetPrice) return hold("not-triggered");
  return { decision: "ready", reason: "ready", side: input.side, amountIn: input.amountIn };
}

export function planLiquidityRange(input: { currentTick: number; tickSpacing: number; widthTicks: number; minTick?: number; maxTick?: number }) {
  const spacing = input.tickSpacing;
  const width = input.widthTicks;
  if (!Number.isSafeInteger(spacing) || spacing <= 0) throw new Error("Invalid liquidity range.");
  const minTick = input.minTick ?? Math.ceil(-887272 / spacing) * spacing;
  const maxTick = input.maxTick ?? Math.floor(887272 / spacing) * spacing;
  if (!Number.isSafeInteger(input.currentTick) ||
      !Number.isSafeInteger(width) || width <= 0 || width % spacing !== 0 ||
      !Number.isSafeInteger(minTick) || !Number.isSafeInteger(maxTick) || minTick % spacing !== 0 ||
      maxTick % spacing !== 0 || minTick >= maxTick || width > maxTick - minTick ||
      input.currentTick < minTick || input.currentTick > maxTick) throw new Error("Invalid liquidity range.");
  const center = Math.floor(input.currentTick / spacing) * spacing;
  const lower = Math.max(minTick, Math.min(center - Math.floor(width / spacing / 2) * spacing, maxTick - width));
  return { tickLower: lower, tickUpper: lower + width, inRange: input.currentTick >= lower && input.currentTick < lower + width };
}

export function evaluateLiquidityRebalance(input: { currentTick: number; tickLower: number; tickUpper: number; tickSpacing: number; bufferTicks: number }) {
  const { currentTick, tickLower, tickUpper, tickSpacing, bufferTicks } = input;
  if (![currentTick, tickLower, tickUpper, tickSpacing, bufferTicks].every(Number.isSafeInteger) ||
      tickSpacing <= 0 || tickLower % tickSpacing !== 0 || tickUpper % tickSpacing !== 0 ||
      tickLower >= tickUpper || bufferTicks < 0) throw new Error("Invalid liquidity position.");
  if (currentTick < tickLower || currentTick >= tickUpper) return { decision: "rebalance" as const, reason: "out-of-range" };
  if (currentTick - tickLower <= bufferTicks || tickUpper - currentTick <= bufferTicks) return { decision: "rebalance" as const, reason: "near-boundary" };
  return { decision: "hold" as const, reason: "in-range" };
}

export function minimumOutput(quotedOutput: bigint, slippageBps: number) {
  if (!amount(quotedOutput) || !bps(slippageBps)) throw new Error("Invalid output or slippage.");
  const minimum = quotedOutput * BigInt(10_000 - slippageBps) / 10_000n;
  if (minimum === 0n) throw new Error("Minimum output rounds to zero.");
  return minimum;
}

export function maximumInput(quotedInput: bigint, slippageBps: number) {
  if (!amount(quotedInput) || !bps(slippageBps)) throw new Error("Invalid input or slippage.");
  const maximum = (quotedInput * BigInt(10_000 + slippageBps) + 9_999n) / 10_000n;
  if (maximum >= 1n << 128n) throw new Error("Maximum input exceeds the supported range.");
  return maximum;
}
