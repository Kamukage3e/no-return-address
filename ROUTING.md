# Routing report

The connections No Return Address makes, and whether each goes through the Nym mixnet. Measured on 23 December 2026 in headless Chromium on macOS. Requests were recorded with the browser's own network log, and a logging proxy recorded the TCP connections.

DNS lookups were not recorded. Your DNS provider can see lookups for the page host and the two Nym servers, unless your lookups are private. We did not check separately how the Nym library looks up the BNB Chain server's name.

## Flows

| Flow | Host | Route | Sees your IP address |
|---|---|---|---|
| Load the page | wherever the page is hosted | Direct | Yes, the page host |
| Nym network directory | `validator.nymtech.net` | Direct | Yes |
| Tunnel to the first gateway | `pulse6.nymgateway.com:9001` | Direct, carries the encrypted mixnet traffic | Yes |
| Read BNB and USDT balances, gas price, latest block | `bsc-testnet-dataseed.bnbchain.org` | Mixnet | No |
| Prepare a payment: count, fee, block details | `bsc-testnet-dataseed.bnbchain.org` | Mixnet | No |
| Send a payment, check confirmation | `bsc-testnet-dataseed.bnbchain.org` | Mixnet | No |

### Why some flows are direct

The mixnet cannot be reached before the page has loaded, the directory has been read and a gateway is connected. These hosts learn that you use Nym. They are not sent your wallet address or your BNB Chain requests.

## Source address

An echo service, `api.ipify.org`, was asked for the caller's address twice, once directly and once through the mixnet. **The two answers were different.** The addresses themselves are not stored or printed.

This was measured with the test page (`probe.html`), which uses the same library. The BNB Chain servers do not report the address they see.

## Can a request go around the mixnet?

**In the wallet code:** all wallet requests use one function, `send`, in `src/wallet.ts`. If the tunnel fails, the request fails. A test replaces the browser's `fetch` and fails if it is ever called. A fallback to `fetch` was added on purpose to check this, and the test failed as it should.

**In the browser:** the page's Content Security Policy allows connections to the directory and one gateway only. The policy does not cover leaving the page, pop-ups, links that open a new tab or WebRTC, so `src/lockdown.ts` turns those off when the page starts.

`pnpm bypass` tries twelve ways out of the finished page. Each is tried with the policy on, with the policy off, and with the page's scripts not loaded, so that `lockdown.ts` never runs. The last column shows that the test can see each route when `lockdown.ts` is not there to stop it.

| Attempt | Policy on | Policy off | Without `lockdown.ts`, policy on | Stopped by |
|---|---|---|---|---|
| `fetch` | Blocked | Got out | Blocked | Policy |
| `WebSocket` | Blocked | Got out | Blocked | Policy |
| Image | Blocked | Got out | Blocked | Policy |
| `fetch` from a blob worker | Blocked | Got out | Blocked | Policy |
| Page navigation | Blocked | Blocked | Got out | `lockdown.ts` |
| Pop-up | Blocked | Blocked | Got out | `lockdown.ts` |
| WebRTC contacting a STUN server | Blocked | Blocked | Got out | `lockdown.ts` |
| New-tab link, left click | Blocked | Blocked | Got out | `lockdown.ts` |
| New-tab link, middle click | Blocked | Blocked | Got out | `lockdown.ts` |
| Pop-up opened from a new frame | **Got out** | Got out | Got out | Nothing |
| New-tab link clicked by code, never put in the page | **Got out** | Got out | Got out | Nothing |
| WebRTC from a hidden frame | **Got out**, a public address was found | Got out | Got out | Nothing |

So three of the twelve still work. Code in the page can create an empty frame and use that frame's own pop-up or WebRTC, or make a link that is not part of the page and click it. `lockdown.ts` stops accidents and simple scripts, not hostile code that is looking for a way out. The navigation block needs a browser with the Navigation API. The wallet's own code never navigates away, opens a pop-up or a link, creates a frame or uses WebRTC.

These runs used an automated browser, which by default turns off the pop-up blocker. Whether a normal browser's blocker would stop the pop-ups or the links clicked by code was not tested.

## Speed

Milliseconds. "First" includes connecting to the host. "Later" is the median of the next five calls.

| Request | Direct, first | Direct, later | Mixnet, first | Mixnet, later |
|---|---|---|---|---|
| Source address | 507 | 178 | 8,495 | 956 |
| Latest block | 1,116 | 160 | 5,757 | 782 |
| Gas price | 155 | 154 | 962 | 986 |
| Balance | 152 | 152 | 852 | 869 |

Opening the tunnel took 9.3 to 13.1 seconds. These calls read BNB Chain **mainnet**, and all of them passed through the local logging proxy. The wallet itself uses **testnet**, so do not compare this table with the payment below.

### One real payment

On 23 December 2026 the finished page sent 0.001 test BNB from the wallet to itself, in desktop Chrome. The payment was confirmed in block 150099130, and a second public node reported the same result.

Transaction: [`0x01d23780ae9368f35b9133fedddecab28bc04294db0f13d7daaf2b5a18425c09`](https://testnet.bscscan.com/tx/0x01d23780ae9368f35b9133fedddecab28bc04294db0f13d7daaf2b5a18425c09)

These are the times the page showed for each request. All of them went through the mixnet.

| Step | Milliseconds |
|---|---|
| Prepare payment | 1,194 |
| Count past payments | 981 |
| Read block details | 4,062 |
| Read priority fee | 4,226 |
| Estimate fee | 950 |
| Send payment | 1,021 |
| Check confirmation | 1,059 |

This is one run, and there is no direct payment to compare it with. In the same session the first three reads took 12.9 to 15.7 seconds, which is slower than the first calls in the table above.

## Known limits

- Sending test USDT is covered by a test with a stand-in server. It has not yet been done on the real testnet.
- The route is not fully reliable. In 49 test runs on 23 December 2026 it failed to open once. In 3 of the other 48 it opened, but no balance came back. When it worked, the balance appeared 24 to 42 seconds after the click. A later run the same day took 62 seconds.
- When a balance does not come back, the page asks for a reload, which opens a new route. Asking again on the same route did not help in the one real failure where we tried it.
- A payment is handed to the route once and never resent. If no answer comes back, the page calls it unknown and shows its hash to check.

- One fixed gateway is a single point of failure. If it is down, the wallet does not open. It does not fall back to a direct connection.
- BNB Chain still sees the wallet address and every payment. The mixnet hides where a request came from, not what is on the chain.
- In the page's request list, "Mixnet" and "Direct" are labels set in the code, not a live measurement. The recordings and the test described above are the evidence for them.
- Only Chromium was tested.
