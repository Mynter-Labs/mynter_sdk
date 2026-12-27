# Mynter SDK

Read-only TypeScript helpers for Mynter's Uniswap v4 pools on Ethereum Mainnet. This repository is the canonical public source for the SDK. It does not sign or send transactions, manage wallet keys, or execute strategies automatically.

## Install

The package is configured as `@mynter-labs/sdk` with `viem` as a peer dependency. The package has not been published to npm; until it is, clone this repository and use `npm install && npm run build`, or download the source.

```bash
git clone https://github.com/Mynter-Labs/mynter_sdk.git
cd mynter_sdk
npm install
npm run build
```

For a published package, the intended import is `@mynter-labs/sdk`. For a local checkout, import from `./dist/index.js` after building. The `./markets` and `./strategies` subpaths are also exported.

## Market and quote helpers

```ts
import { createPublicClient, http } from "viem";
import { mainnet } from "viem/chains";
import { MYNTER_MARKETS, readHookMarket, quoteMynter, minimumOutput } from "./dist/index.js";

const client = createPublicClient({ chain: mainnet, transport: http(rpcUrl) });
const market = MYNTER_MARKETS[0]; // ETH/USDC
const amount = 10n ** 18n;
const state = await readHookMarket(client, market, { zeroForOne: true, amountSpecified: -amount });
const quote = await quoteMynter(client, market, { mode: "exactInput", zeroForOne: true, amount });
const minimum = minimumOutput(quote.amount, 50);
```

The Quoter uses `eth_call`. `quoteMynter` supports `exactInput` and `exactOutput`; its `amount` is output for exact input and input for exact output. `readHookMarket` returns StateView and Hook data at one block. It does not assume a Hook helper exists on an unverified older deployment. Native ETH is `address(0)`, not WETH.

## Strategy helpers

- `evaluateDexCexLag`: fresh same-scale DEX/CEX prices, edge after costs and an amount cap; does not fetch CEX data or perform cross-venue settlement.
- `evaluateLimitOrder`: evaluates an agent-stored order and expiry; a watcher, not a native Uniswap v4 limit order or an order book.
- `planLiquidityRange`: centers a valid tick range and shifts it at protocol bounds without silently shrinking it.
- `evaluateLiquidityRebalance`: detects out-of-range or near-boundary positions; does not mint or withdraw.
- `minimumOutput` / `maximumInput`: conservative integer slippage bounds.

All decisions are advisory. Requote and simulate with the real sender, recipient, native value and approvals; require independent operator authorization before sending. A target or spread is not a hard limit or guaranteed profit.

## Validation

```bash
npm run typecheck
npm test
npm run build
```

Technical documentation: https://docs.mynter.xyz/en/overview
