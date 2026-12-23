// Live check: a fresh, empty testnet wallet read and used only through the mixnet.
import { mixFetch, setupMixTunnel } from "@nymproject/mix-fetch";
import { disconnectMixTunnel } from "@nymproject/mix-tunnel";
import { createWallet } from "./wallet.ts";

const BURN = "0x000000000000000000000000000000000000dEaD";

await setupMixTunnel();
const wallet = createWallet(mixFetch, (s) => ({ ms, ok }) => console.log(`mixnet ${s.host} ${s.method} ${ms} ms ${ok ? "ok" : "FAILED"}`));
console.log("overview", await wallet.overview());
try {
  console.log("sent", await wallet.send(BURN, "0.0001", "BNB"));
} catch (err) {
  console.log("send refused:", err instanceof Error ? err.message.split("\n")[0] : String(err));
}
await disconnectMixTunnel();
process.exit(0);
