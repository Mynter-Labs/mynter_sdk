import { decodeFunctionResult, encodeFunctionData, parseAbi, type Address, type Hex, type PublicClient } from "viem";

export const MYNTER_ADDRESSES = {
  poolManager: "0x000000000004444c5dc75cB358380D2e3dE08A90",
  stateView: "0x7ffe42c4a5deea5b0fec41c94c136cf115597227",
  quoter: "0x52f0e24d1c21c8a0cb1e5a5dd6198556bd9e1203",
  router: "0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85",
  positionManager: "0xbd216513d74c8cf14cf4747e6aaa6420ff64ee9e",
  permit2: "0x000000000022d473030f116ddee9f6b43ac78ba3",
} as const satisfies Record<string, Address>;

export const MYNTER_MARKETS = [
  { id: "eth-usdc", label: "ETH/USDC", token0: "0x0000000000000000000000000000000000000000", token1: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals0: 18, decimals1: 6, hook: "0x52bf1A8075581C2E40854D3ECe7181e1Fb41258B", poolId: "0x992c0ab607f401315eab1f5fca82b46775716e4af51df9361b510d829effcf9c", fee: 0, tickSpacing: 1 },
  { id: "eth-usdt", label: "ETH/USDT", token0: "0x0000000000000000000000000000000000000000", token1: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals0: 18, decimals1: 6, hook: "0xF028a2640078FFD41078e1F2E5A6425Cc83D658b", poolId: "0xc73d0691a937b5e3c9ad65b00599a25e594e1b4ff04b104481b28918db34a1eb", fee: 0, tickSpacing: 1 },
] as const satisfies readonly { id: string; label: string; token0: Address; token1: Address; decimals0: number; decimals1: number; hook: Address; poolId: Hex; fee: number; tickSpacing: number }[];

export type MynterMarket = (typeof MYNTER_MARKETS)[number];
type Client = Pick<PublicClient, "getChainId" | "getBlockNumber" | "getBytecode" | "readContract" | "call">;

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

export function poolKey(market: MynterMarket) {
  return { currency0: market.token0, currency1: market.token1, fee: market.fee, tickSpacing: market.tickSpacing, hooks: market.hook };
}

async function chain(client: Client) {
  if (await client.getChainId() !== 1) throw new Error("Expected Ethereum Mainnet (chain ID 1).");
}

export async function readHookMarket(client: Client, market: MynterMarket, input: { zeroForOne: boolean; amountSpecified: bigint }) {
  await chain(client);
  if (typeof input.zeroForOne !== "boolean" || input.amountSpecified === 0n || input.amountSpecified < -(1n << 128n) || input.amountSpecified >= 1n << 128n) throw new Error("Invalid market direction or amount.");
  const blockNumber = await client.getBlockNumber();
  const [slot, ownLiquidity, data, best, externalLiquidity, target, equilibrium] = await Promise.all([
    client.readContract({ address: MYNTER_ADDRESSES.stateView, abi: stateAbi, functionName: "getSlot0", args: [market.poolId], blockNumber }),
    client.readContract({ address: MYNTER_ADDRESSES.stateView, abi: stateAbi, functionName: "getLiquidity", args: [market.poolId], blockNumber }),
    client.readContract({ address: market.hook, abi: hookAbi, functionName: "poolMarketData", blockNumber }),
    client.readContract({ address: market.hook, abi: hookAbi, functionName: "effectivePrice", args: [input.zeroForOne, 0], blockNumber }),
    client.readContract({ address: market.hook, abi: hookAbi, functionName: "totalActiveLiquidity", blockNumber }),
    client.readContract({ address: market.hook, abi: hookAbi, functionName: "estimateTarget", args: [input.zeroForOne, input.amountSpecified], blockNumber }),
    client.readContract({ address: market.hook, abi: hookAbi, functionName: "estimateEquilibriumTarget", args: [input.zeroForOne], blockNumber }),
  ]);
  if (slot[0] === 0n) throw new Error("The selected pool is not initialized.");
  return { blockNumber, slot, ownLiquidity, data, best, externalLiquidity, target, equilibrium };
}

export async function quoteMynter(client: Client, market: MynterMarket, input: { mode: "exactInput" | "exactOutput"; zeroForOne: boolean; amount: bigint; account?: Address }) {
  await chain(client);
  if ((input.mode !== "exactInput" && input.mode !== "exactOutput") || typeof input.zeroForOne !== "boolean" ||
      input.amount <= 0n || input.amount >= 1n << 128n) throw new Error("Invalid quote mode, direction or amount.");
  const blockNumber = await client.getBlockNumber();
  const code = await client.getBytecode({ address: MYNTER_ADDRESSES.quoter });
  if (!code || code === "0x") throw new Error("Uniswap v4 Quoter is not deployed.");
  const functionName = input.mode === "exactInput" ? "quoteExactInputSingle" : "quoteExactOutputSingle";
  const data = encodeFunctionData({ abi: quoteAbi, functionName, args: [{ poolKey: poolKey(market), zeroForOne: input.zeroForOne, exactAmount: input.amount, hookData: "0x" }] });
  const result = await client.call({ to: MYNTER_ADDRESSES.quoter, data, account: input.account, blockNumber });
  if (!result.data) throw new Error("The v4 Quoter returned no data.");
  const [amount, gasEstimate] = decodeFunctionResult({ abi: quoteAbi, functionName, data: result.data });
  if (amount <= 0n) throw new Error("The v4 Quoter returned no amount.");
  return { blockNumber, amount, gasEstimate };
}
