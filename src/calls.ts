// Shared by the Node probe (src/probe.ts) and the browser page (src/page.ts).
export const ECHO_URL = "https://api.ipify.org";
export const RPC_URL = "https://bsc-dataseed.bnbchain.org";
export const TIMEOUT_MS = 90_000;
// Any public address works for a balance read; this is the well-known burn address.
const SAMPLE_ADDRESS = "0x000000000000000000000000000000000000dEaD";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const rpc = (method: string, params: unknown[]) => async (send: Fetch) => {
  const res = await send(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return (await res.text()).trim();
};

export const SOURCE_ADDRESS = "source address";

export const flows: Record<string, (send: Fetch) => Promise<string>> = {
  [SOURCE_ADDRESS]: async (send) =>
    (await (await send(ECHO_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) })).text()).trim(),
  "block number": rpc("eth_blockNumber", []),
  "gas price": rpc("eth_gasPrice", []),
  balance: rpc("eth_getBalance", [SAMPLE_ADDRESS, "latest"]),
};
