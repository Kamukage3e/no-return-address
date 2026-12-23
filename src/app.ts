import "./lockdown.ts";
import { BaseError, ContractFunctionRevertedError, ExecutionRevertedError, formatEther, formatGwei, InsufficientFundsError, isAddress, isHex, parseEther, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import type { Fetch } from "./calls.ts";
import { DIRECT, openRoute } from "./route.ts";
import { createWallet, PaymentUnknownError, type Done, type Sent } from "./wallet.ts";

const KEY_NAME = "testnet-key";
const UNKNOWN_NAME = "unknown-payment";
const COPIED_MS = 1_500;
const SECOND_MS = 1_000;
const OPEN_FIRST = "Open the private route first.";
const CONFIRM_FIRST = "Check the last payment and confirm it above.";

function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`missing #${id}`);
  return el;
}
const text = (id: string, value: string): void => {
  byId(id, HTMLElement).textContent = value;
};
const button = (id: string): HTMLButtonElement => byId(id, HTMLButtonElement);
function reason(err: unknown): string {
  if (err instanceof BaseError && err.walk((e) => e instanceof InsufficientFundsError))
    return "Not enough test BNB for this amount and its fee. Add test coins, then refresh the balance.";
  if (err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError || e instanceof ExecutionRevertedError))
    return "BNB Chain refused this USDT payment. The most likely reason is not enough test USDT.";
  return err instanceof Error ? (err.message.split("\n")[0] ?? err.message) : String(err);
}

const PLAIN: Record<string, string> = {
  eth_getBalance: "Read BNB balance",
  eth_call: "Read USDT balance",
  eth_gasPrice: "Read gas price",
  eth_maxPriorityFeePerGas: "Read priority fee",
  eth_blockNumber: "Read latest block",
  eth_getBlockByNumber: "Read block details",
  eth_getTransactionCount: "Count past payments",
  eth_fillTransaction: "Prepare payment",
  eth_estimateGas: "Estimate fee",
  eth_chainId: "Check network",
  eth_sendRawTransaction: "Send payment",
  eth_getTransactionReceipt: "Check confirmation",
  eth_getTransactionByHash: "Find payment",
};

/** Test coins only: a key that is lost or read by someone else is worth nothing. */
function testKey(): Hex {
  const saved = localStorage.getItem(KEY_NAME);
  if (saved && isHex(saved)) return saved;
  const key = generatePrivateKey();
  localStorage.setItem(KEY_NAME, key);
  return key;
}

/** Adds a row at the top of the list and returns its time cell, so a pending row can be finished. */
function log(route: "Mixnet" | "Direct", what: string, where: string, time: string): HTMLTableCellElement {
  const row = document.createElement("tr");
  row.dataset["route"] = route.toLowerCase();
  for (const value of [route, what, where, time]) {
    const cell = document.createElement("td");
    cell.textContent = value;
    row.append(cell);
  }
  byId("log", HTMLTableSectionElement).prepend(row);
  return row.cells[3] ?? row.insertCell();
}

function logRequest({ method, host }: Sent): (done: Done) => void {
  const start = performance.now();
  const cell = log("Mixnet", PLAIN[method] ?? method, host, "pending 0 s");
  const tick = setInterval(() => {
    cell.textContent = `pending ${Math.floor((performance.now() - start) / SECOND_MS)} s`;
  }, SECOND_MS);
  return ({ ms, ok, error }) => {
    clearInterval(tick);
    cell.textContent = ok ? `${ms} ms` : `${ms} ms, ${reason(error)}`;
    cell.classList.toggle("error-text", !ok);
  };
}

let route: Fetch | undefined;
const wallet = createWallet(
  (url, init) => (route ? route(url, init) : Promise.reject(new Error("The private route is not open."))),
  logRequest,
  testKey(),
);
text("address", wallet.address);

/** The only place Send is turned on or off; an empty reason means on. */
function lockSend(why: string): void {
  button("send").disabled = why !== "";
  text("send-why", why);
}

/** Keeps a payment with an unknown result on screen, across reloads, until the visitor has checked it. */
function holdPayment(hash: string): void {
  localStorage.setItem(UNKNOWN_NAME, hash);
  text("unknown-hash", hash);
  byId("unknown", HTMLElement).hidden = false;
}

function releasePayment(): void {
  localStorage.removeItem(UNKNOWN_NAME);
  byId("unknown", HTMLElement).hidden = true;
}

const sendBlock = (): string => {
  if (!byId("unknown", HTMLElement).hidden) return CONFIRM_FIRST;
  return document.body.dataset["state"] === "open" ? "" : OPEN_FIRST;
};

const held = localStorage.getItem(UNKNOWN_NAME);
if (held) holdPayment(held);
lockSend(sendBlock());
button("checked").addEventListener("click", () => {
  releasePayment();
  lockSend(sendBlock());
});

async function refresh(): Promise<void> {
  button("refresh").disabled = true;
  text("status", "Reading your balance through the mixnet.");
  try {
    const { balance, usdt, gasPrice, block } = await wallet.overview();
    text("balance", `${formatEther(balance)} test BNB`);
    text("usdt", `${formatEther(usdt)} test USDT`);
    text("facts", `Block ${block}. Gas price ${formatGwei(gasPrice)} gwei.`);
    byId("faucet", HTMLElement).hidden = balance > 0n;
    text("status", "Balance read through the mixnet.");
  } catch (err) {
    text("status", `Could not read the balance: ${reason(err)} Reload the page to open a new route. Your wallet stays the same.`);
  } finally {
    button("refresh").disabled = false;
  }
}

let openFailed = false;
button("open").addEventListener("click", async () => {
  if (openFailed) return location.reload();
  button("open").disabled = true;
  text("status", "Opening the private route. In our tests the balance appeared 24 to 62 seconds after the click.");
  for (const { what, host } of DIRECT) log("Direct", what, host, "setup");
  try {
    route = await openRoute();
  } catch (err) {
    text("status", `${reason(err)} Nothing was sent to BNB Chain.`);
    openFailed = true;
    text("open", "Reload and try again");
    button("open").disabled = false;
    return;
  }
  document.body.dataset["state"] = "open";
  text("sender", "Left blank");
  button("open").hidden = true;
  lockSend(sendBlock());
  await refresh();
});
button("refresh").addEventListener("click", () => void refresh());

/** Makes a button copy the text of another element. */
function copies(buttonId: string, sourceId: string): void {
  const label = button(buttonId).textContent ?? "";
  button(buttonId).addEventListener("click", async () => {
    const source = byId(sourceId, HTMLElement);
    try {
      await navigator.clipboard.writeText(source.textContent ?? "");
      text(buttonId, "Copied");
    } catch {
      // The browser refused the clipboard, so leave the text selected for a manual copy.
      getSelection()?.selectAllChildren(source);
      text(buttonId, "Selected");
    }
    setTimeout(() => text(buttonId, label), COPIED_MS);
  });
}
copies("copy", "address");
copies("copy-faucet", "faucet-url");
copies("copy-hash", "unknown-hash");

function isAmount(value: string): boolean {
  return /^\d+(\.\d{1,18})?$/.test(value) && parseEther(value) > 0n;
}

byId("send-form", HTMLFormElement).addEventListener("submit", async (event) => {
  event.preventDefault();
  const to = byId("to", HTMLInputElement).value.trim();
  const amount = byId("amount", HTMLInputElement).value.trim();
  if (!isAddress(to)) return text("send-error", "Enter a full address: 0x and 40 characters.");
  if (!isAmount(amount)) return text("send-error", "Enter an amount above 0, such as 0.001.");
  if (sendBlock()) return;
  text("send-error", "");
  text("result", "Signing here, then sending through the mixnet.");
  lockSend("A payment is in progress.");
  try {
    const hash = await wallet.send(to, amount, byId("coin", HTMLSelectElement).value === "USDT" ? "USDT" : "BNB");
    // Saved, not yet shown: a reload while waiting for the block must not lose it.
    localStorage.setItem(UNKNOWN_NAME, hash);
    text("result", `Sent. Waiting for a block. Transaction ${hash}`);
    const ok = await wallet.confirmed(hash);
    releasePayment();
    text("result", `${ok ? "Confirmed" : "Failed on chain"}. Transaction ${hash}`);
    // Not awaited: the payment is over, so Send must not stay locked while the balance is read.
    void refresh();
  } catch (err) {
    text("result", "");
    if (err instanceof PaymentUnknownError) holdPayment(err.hash);
    else text("send-error", reason(err));
  } finally {
    lockSend(sendBlock());
  }
});
