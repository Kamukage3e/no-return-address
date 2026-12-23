# No Return Address

A BNB Chain testnet wallet for the browser. Its requests to BNB Chain go through the Nym mixnet, so the chain's servers do not get your IP address. They still see your wallet address, and every payment is public on the chain.

The page lists every wallet request with its route and time. It also names the two Nym servers that are contacted directly and do see your IP address.

**Test coins only.** The key is kept in the browser's local storage. Never send real BNB to it.

**[Open the live page](https://kamukage3e.github.io/no-return-address/)**. It is the `docs/` folder of this repository, made with `pnpm build --outDir docs`.

## Run it

Needs Node 22.18 or later and pnpm. Tested with Node 26.

```
pnpm install --ignore-scripts
pnpm build
pnpm exec vite preview --host 127.0.0.1
```

Choose **Open private route**. When it works, your test BNB and test USDT balances appear. In our tests that took 24 to 62 seconds from the click. To send either coin, first add testnet BNB to the address shown, because fees are paid in BNB.

## How it works

- `src/wallet.ts` creates the wallet with viem. Every request uses the one `send` function it is given.
- `src/route.ts` opens the Nym tunnel and returns that function. It uses one fixed gateway, so the page's security policy can name it.
- `src/lockdown.ts` turns off WebRTC, pop-ups, new-tab links and leaving the page, which the security policy does not cover. Code already running in the page can still get around it in three known ways.
- If the tunnel is closed, requests fail. They are never sent directly instead.
- The route sometimes fails to open, or opens and returns nothing. The page then asks you to reload. See [ROUTING.md](ROUTING.md) for how often.

## Check it

```
pnpm types
pnpm test                    # no wallet request leaves except through the given route
pnpm build && pnpm bypass    # tries twelve ways around the mixnet; three of them work
node src/wallet-probe.ts     # from Node: reads the testnet through the mixnet, then tries to send from a new, empty wallet
```

`pnpm bypass` needs Playwright with Chromium. Set `PLAYWRIGHT_DIR` to its folder.

[ROUTING.md](ROUTING.md) lists every flow, the ways around the mixnet that are not blocked, and the measured speed.

## Tested with a real payment

On 23 December 2026 the wallet sent 0.001 test BNB to itself through the mixnet, and [the payment was confirmed](https://testnet.bscscan.com/tx/0x01d23780ae9368f35b9133fedddecab28bc04294db0f13d7daaf2b5a18425c09). ROUTING.md has the time of each step.

## Licences

The code is under the [MIT licence](LICENSE). The two fonts, Martian Mono and Schibsted Grotesk, are under the SIL Open Font License; their licences are in `public/licences/`.
