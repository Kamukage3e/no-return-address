import { BaseError, createPublicClient, createWalletClient, erc20Abi, http, isHex, keccak256, parseEther, RpcRequestError, type Address, type Hash, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { TIMEOUT_MS, type Fetch } from "./calls.ts";

const RPC_URL = "https://bsc-testnet-dataseed.bnbchain.org";

/** Test USDT on BSC testnet. It has 18 decimals there, like BNB, so parseEther fits both. */
export const USDT_ADDRESS: Address = "0x337610d27c682E347C9cD60BD4b3b107C9d34dDd";
export type Coin = "BNB" | "USDT";

/** One outbound request made by the wallet, for the routing list on the page. */
export type Sent = { method: string; host: string };
export type Done = { ms: number; ok: boolean; error?: unknown };
/** Called as a request starts; what it returns is called once, when that request ends. */
export type OnSent = (sent: Sent) => (done: Done) => void;

export type Wallet = {
  address: Address;
  overview(): Promise<{ balance: bigint; usdt: bigint; gasPrice: bigint; block: bigint }>;
  send(to: Address, amount: string, coin: Coin): Promise<Hash>;
  confirmed(hash: Hash): Promise<boolean>;
};

function rpcCall(body: unknown): { method: string; params: unknown[] } {
  const parsed: unknown = typeof body === "string" ? JSON.parse(body) : null;
  const call = typeof parsed === "object" && parsed !== null ? parsed : {};
  return {
    method: "method" in call ? String(call.method) : "unknown",
    params: "params" in call && Array.isArray(call.params) ? call.params : [],
  };
}

/** A payment that may have reached the chain: never call it failed and never resend it. */
export class PaymentUnknownError extends Error {
  readonly hash: Hash;
  constructor(message: string, hash: Hash, options?: ErrorOptions) {
    super(message, options);
    this.hash = hash;
  }
}

/** Every request of the wallet goes through `send`; there is no other way out of this file. */
export function createWallet(send: Fetch, onSent: OnSent, key: Hex = generatePrivateKey(), timeoutMs = TIMEOUT_MS): Wallet {
  const account = privateKeyToAccount(key);
  // Hash of the payment last handed to the route. One at a time: the page disables Send meanwhile.
  let handedOff: Hash | undefined;
  const transport = http(RPC_URL, {
    timeout: timeoutMs,
    // viem would also resend payments. A retried read does not help: when reads fail, the whole route is dead.
    retryCount: 0,
    fetchFn: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const { method, params } = rpcCall(init?.body);
      const entry = { method, host: new URL(url).host };
      const [raw] = params;
      if (method === "eth_sendRawTransaction" && typeof raw === "string" && isHex(raw)) handedOff = keccak256(raw);
      const done = onSent(entry);
      const start = performance.now();
      const took = () => Math.round(performance.now() - start);
      try {
        const res = await send(url, init);
        done({ ms: took(), ok: res.ok, error: res.ok ? undefined : new Error(`HTTP ${res.status}`) });
        return res;
      } catch (err) {
        done({ ms: took(), ok: false, error: err });
        throw err;
      }
    },
  });
  // A node can answer a read with "ask this web address" (CCIP read). viem would use the global fetch for that.
  const reader = createPublicClient({ chain: bscTestnet, transport, ccipRead: false });
  const writer = createWalletClient({ account, chain: bscTestnet, transport, ccipRead: false });
  return {
    address: account.address,
    async overview() {
      const [balance, usdt, gasPrice, block] = await Promise.all([
        reader.getBalance({ address: account.address }),
        reader.readContract({ address: USDT_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [account.address] }),
        reader.getGasPrice(),
        reader.getBlockNumber({ cacheTime: 0 }),
      ]);
      return { balance, usdt, gasPrice, block };
    },
    async send(to, amount, coin) {
      handedOff = undefined;
      try {
        return await (coin === "BNB"
          ? writer.sendTransaction({ to, value: parseEther(amount) })
          : writer.writeContract({ address: USDT_ADDRESS, abi: erc20Abi, functionName: "transfer", args: [to, parseEther(amount)] }));
      } catch (err) {
        // An error the node itself answered with is a refusal. Anything else after the hand-off is unknown.
        const refused = err instanceof BaseError && err.walk((e) => e instanceof RpcRequestError);
        if (!handedOff || refused) throw err;
        throw new PaymentUnknownError(`No answer, so this payment may or may not have been sent. Check transaction ${handedOff} before sending again.`, handedOff, { cause: err });
      }
    },
    async confirmed(hash) {
      try {
        const receipt = await reader.waitForTransactionReceipt({ hash, timeout: timeoutMs });
        return receipt.status === "success";
      } catch (err) {
        throw new PaymentUnknownError(`Sent, but not confirmed yet. Check transaction ${hash} before sending again.`, hash, { cause: err });
      }
    },
  };
}
