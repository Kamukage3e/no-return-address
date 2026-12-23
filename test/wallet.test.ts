import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeErrorResult, erc20Abi, keccak256, parseAbi, parseTransaction } from "viem";
import { openRoute } from "../src/route.ts";
import { createWallet, PaymentUnknownError, USDT_ADDRESS, type Done, type Sent } from "../src/wallet.ts";

const quiet = () => () => {};
/** Keeps one row per request, filled in when the request finishes. */
const record = (rows: { method: string; done?: Done }[]) => (sent: Sent) => {
  const row: { method: string; done?: Done } = { method: sent.method };
  rows.push(row);
  return (done: Done) => {
    row.done = done;
  };
};

const TO ="0x000000000000000000000000000000000000dEaD";
const HASH = `0x${"ab".repeat(32)}` as const;
const SHORT_MS = 50;

/** A node on which the named method is never answered; like mixFetch, it gives up only when aborted. */
function silentOn(silent: string) {
  const node = fakeNode();
  const asked: { method: string; params: `0x${string}`[] }[] = [];
  const send = async (url: string, init?: RequestInit): Promise<Response> => {
    const request = JSON.parse(String(init?.body)) as { method: string; params: `0x${string}`[] };
    asked.push(request);
    if (request.method !== silent) return node.send(url, init);
    return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
  };
  return { send, asked: (method: string) => asked.filter((r) => r.method === method) };
}
const wallet50 = (send: Parameters<typeof createWallet>[0]) => createWallet(send, quiet, undefined, SHORT_MS);

test("a payment with no answer is sent once and reported as unknown, with its hash to check", async () => {
  const node = silentOn("eth_sendRawTransaction");
  await assert.rejects(wallet50(node.send).send(TO, "0.001", "BNB"), (err) => {
    const sent = node.asked("eth_sendRawTransaction");
    assert.equal(sent.length, 1, "the payment was resent");
    assert.ok(err instanceof PaymentUnknownError);
    assert.equal(err.hash, keccak256(sent[0]?.params[0] ?? "0x"));
    assert.ok(err.message.includes(keccak256(sent[0]?.params[0] ?? "0x")));
    assert.match(err.message, /check .* before sending again/i);
    assert.doesNotMatch(err.message, /fail/i);
    return true;
  });
});

test("a stall before the payment is handed over is not called unknown, and nothing is sent", async () => {
  const node = silentOn("eth_estimateGas");
  await assert.rejects(wallet50(node.send).send(TO, "0.001", "BNB"), (err) => !(err instanceof PaymentUnknownError));
  assert.equal(node.asked("eth_sendRawTransaction").length, 0);
});

test("a payment the node refuses is not called unknown", async () => {
  const node = fakeNode();
  const wallet = wallet50(async (url: string, init?: RequestInit) => {
    const { id, method } = JSON.parse(String(init?.body)) as { id: number; method: string };
    return method === "eth_sendRawTransaction"
      ? Response.json({ jsonrpc: "2.0", id, error: { code: -32000, message: "nonce too low" } })
      : node.send(url, init);
  });
  await assert.rejects(wallet.send(TO, "0.001", "BNB"), (err) => !(err instanceof PaymentUnknownError));
});

test("a sent payment whose confirmation never arrives keeps its hash and is reported as unknown", async () => {
  const node = silentOn("eth_getTransactionReceipt");
  await assert.rejects(wallet50(node.send).confirmed(HASH), (err) => err instanceof PaymentUnknownError && err.hash === HASH && err.message.includes(HASH));
});

test("each request is announced before it is sent, then finished with its time and any error", async () => {
  const rows: { method: string; done?: Done }[] = [];
  const announcedAtSend: number[] = [];
  const down = new Error("tunnel closed");
  const wallet = createWallet(
    async () => {
      announcedAtSend.push(rows.filter((r) => !r.done).length);
      throw down;
    },
    record(rows),
  );
  await assert.rejects(wallet.overview());
  assert.ok(announcedAtSend.length > 0 && announcedAtSend.every((n) => n > 0));
  assert.ok(rows.every((r) => r.done && !r.done.ok && r.done.ms >= 0 && r.done.error === down));
});

test("a read with no answer gives up after one attempt", async () => {
  const node = silentOn("eth_getBalance");
  await assert.rejects(wallet50(node.send).overview(), /too long/);
  assert.equal(node.asked("eth_getBalance").length, 1);
});

/** A node on which the first request for `method` fails: a dead connection, or an HTTP error status. */
function flakyOn(method: string, how: "throws" | "returns 500") {
  const node = fakeNode();
  let asked = 0;
  const send = async (url: string, init?: RequestInit): Promise<Response> => {
    const request = JSON.parse(String(init?.body)) as { method: string };
    if (request.method !== method || ++asked > 1) return node.send(url, init);
    if (how === "throws") throw new Error("tunnel request failed");
    return new Response("unavailable", { status: 500 });
  };
  return { send, asked: () => asked };
}

for (const how of ["throws", "returns 500"] as const) {
  test(`a payment whose hand-off ${how} is sent once, never again`, async () => {
    const node = flakyOn("eth_sendRawTransaction", how);
    await assert.rejects(wallet50(node.send).send(TO, "0.001", "BNB"), PaymentUnknownError);
    assert.equal(node.asked(), 1, "the payment was resent");
  });
}

test("a tunnel that never opens ends in a message that says to reload", { timeout: 2_000 }, async () => {
  const stuck = async () => ({ mixFetch: async () => Response.json({}), setupMixTunnel: () => new Promise<void>(() => {}) });
  // The test's own timer keeps the process alive while the deadline is pending.
  await assert.rejects(openRoute(stuck, SHORT_MS), /did not open.*reload/i);
});

test("a tunnel that opens in time hands out the mixnet fetch", async () => {
  const mixFetch = async () => Response.json({});
  assert.equal(await openRoute(async () => ({ mixFetch, setupMixTunnel: async () => {} }), SHORT_MS), mixFetch);
});

const answers: Record<string, string> = {
  eth_getBalance: "0xde0b6b3a7640000",
  eth_call: `0x${"0".repeat(64)}`,
  eth_gasPrice: "0x5f5e100",
  eth_blockNumber: "0x10",
  eth_chainId: "0x61",
  eth_getTransactionCount: "0x0",
  eth_estimateGas: "0x5208",
  eth_sendRawTransaction: HASH,
};

function fakeNode() {
  const methods: string[] = [];
  const send = async (_url: string, init?: RequestInit): Promise<Response> => {
    const { id, method } = JSON.parse(String(init?.body)) as { id: number; method: string };
    methods.push(method);
    const result = method === "eth_getBlockByNumber" ? { number: "0x10", baseFeePerGas: null, transactions: [] } : answers[method];
    return Response.json({ jsonrpc: "2.0", id, result });
  };
  return { methods, send };
}

test("no wallet request leaves except through the given route", async (t) => {
  const direct = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("a request went out directly");
  });
  const node = fakeNode();
  const sent: { method: string; done?: Done }[] = [];
  const wallet = createWallet(node.send, record(sent));

  assert.equal((await wallet.overview()).balance, 10n ** 18n);
  assert.equal(await wallet.send(TO, "0.001", "BNB"), HASH);

  assert.equal(direct.mock.callCount(), 0);
  assert.ok(node.methods.includes("eth_sendRawTransaction"));
  assert.deepEqual(sent.map((s) => s.method).toSorted(), node.methods.toSorted());
});

test("a node that answers a read with an off-chain lookup cannot make the wallet call out directly", async (t) => {
  const direct = t.mock.method(globalThis, "fetch", async () => Response.json({ data: "0x" }));
  const node = fakeNode();
  const data = encodeErrorResult({
    abi: parseAbi(["error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)"]),
    errorName: "OffchainLookup",
    // viem only follows a lookup whose sender is the contract it asked.
    args: [USDT_ADDRESS, ["https://gateway.invalid/{sender}/{data}"], "0x", "0x00000000", "0x"],
  });
  let lookups = 0;
  const wallet = createWallet(async (url, init) => {
    const { id, method } = JSON.parse(String(init?.body)) as { id: number; method: string };
    if (method !== "eth_call") return node.send(url, init);
    lookups++;
    return Response.json({ jsonrpc: "2.0", id, error: { code: 3, message: "execution reverted", data } });
  }, quiet);

  await assert.rejects(wallet.overview());
  assert.ok(lookups > 0);
  assert.deepEqual(direct.mock.calls.map((c) => String(c.arguments[0])), []);
});

test("test USDT is read and sent through the given route, to the right person and amount", async (t) => {
  const direct = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("a request went out directly");
  });
  const node = fakeNode();
  let raw: `0x${string}` | undefined;
  const wallet = createWallet(async (url, init) => {
    const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: `0x${string}`[] };
    if (method === "eth_call") return Response.json({ jsonrpc: "2.0", id, result: `0x${(25n * 10n ** 17n).toString(16).padStart(64, "0")}` });
    if (method === "eth_sendRawTransaction") raw = params[0];
    return node.send(url, init);
  }, quiet);

  assert.equal((await wallet.overview()).usdt, 25n * 10n ** 17n);
  assert.equal(await wallet.send(TO, "0.5", "USDT"), HASH);
  assert.ok(raw);
  const tx = parseTransaction(raw);
  assert.equal(tx.to?.toLowerCase(), USDT_ADDRESS.toLowerCase());
  assert.equal(tx.value ?? 0n, 0n);
  assert.deepEqual(decodeFunctionData({ abi: erc20Abi, data: tx.data ?? "0x" }), { functionName: "transfer", args: [TO, 5n * 10n ** 17n] });
  assert.equal(direct.mock.callCount(), 0);
});

for (const [status, paid] of [["0x1", true], ["0x0", false]] as const) {
  test(`a payment with chain status ${status} is ${paid ? "" : "not "}reported as paid`, async (t) => {
    const direct = t.mock.method(globalThis, "fetch", async () => {
      throw new Error("a request went out directly");
    });
    const node = fakeNode();
    const receipt = {
      transactionHash: HASH, blockHash: HASH, blockNumber: "0x10", transactionIndex: "0x0", status,
      from: TO, to: TO, contractAddress: null, cumulativeGasUsed: "0x5208", gasUsed: "0x5208",
      effectiveGasPrice: "0x5f5e100", logs: [], logsBloom: "0x", type: "0x0",
    };
    const wallet = createWallet(async (url, init) => {
      const { id, method } = JSON.parse(String(init?.body)) as { id: number; method: string };
      return method === "eth_getTransactionReceipt" ? Response.json({ jsonrpc: "2.0", id, result: receipt }) : node.send(url, init);
    }, quiet);
    assert.equal(await wallet.confirmed(HASH), paid);
    assert.equal(direct.mock.callCount(), 0);
  });
}

test("a failed request is listed as failed, and never retried on a direct route", async (t) => {
  const direct = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const sent: { method: string; done?: Done }[] = [];
  const wallet = createWallet(
    async () => {
      throw new Error("tunnel closed");
    },
    record(sent),
  );
  await assert.rejects(wallet.overview());
  assert.equal(direct.mock.callCount(), 0);
  assert.ok(sent.length > 0 && sent.every((s) => s.done?.ok === false));
});
