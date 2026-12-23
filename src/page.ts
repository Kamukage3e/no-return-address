import { mixFetch, setupMixTunnel } from "@nymproject/mix-fetch";
import { disconnectMixTunnel, type SetupMixTunnelOpts } from "@nymproject/mix-tunnel";
import { flows, SOURCE_ADDRESS, type Fetch } from "./calls.ts";
import workerSource from "./bypass-worker.js?raw";
import workerUrl from "./bypass-worker.js?url&no-inline";

const routes: Record<string, Fetch> = { direct: (url, init) => fetch(url, init), mixnet: mixFetch };
// The source address is personal: it stays in this map and only "did it change" leaves the page.
const sources: Record<string, string> = {};

async function call(route: string, name: string) {
  const send = routes[route];
  const flow = flows[name];
  if (!send || !flow) throw new Error(`unknown ${route} / ${name}`);
  const start = performance.now();
  try {
    const answer = await flow(send);
    const ms = Math.round(performance.now() - start);
    if (name !== SOURCE_ADDRESS) return { ms, ok: answer.includes('"result"'), answer: answer.slice(0, 120) };
    sources[route] = answer;
    return { ms, ok: answer.length > 0, answer: "(hidden)" };
  } catch (err) {
    return { ms: Math.round(performance.now() - start), ok: false, answer: String(err) };
  }
}

const violations: string[] = [];
document.addEventListener("securitypolicyviolation", (e) => violations.push(e.blockedURI));

const fromWorker = (url: string, targets: string[]) =>
  new Promise((resolve) => {
    const worker = new Worker(url);
    worker.onmessage = (e) => resolve(e.data);
    worker.onerror = () => resolve("worker failed to start");
    worker.postMessage(targets);
  });

async function bypass(targets: string[]) {
  violations.length = 0;
  const results = [];
  for (const url of targets.filter((u) => u.startsWith("http"))) {
    try {
      await fetch(url, { mode: "no-cors" });
      results.push({ url, outcome: "sent" });
    } catch (err) {
      results.push({ url, outcome: `rejected ${err instanceof Error ? err.name : String(err)}` });
    }
  }
  const blobUrl = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  const blobWorker = await fromWorker(blobUrl, targets);
  const urlWorker = await fromWorker(workerUrl, targets);
  return { page: { results, violations: [...violations] }, blobWorker, urlWorker };
}

/** Whether STUN over UDP yields a public (server-reflexive) candidate. The candidate itself never leaves. */
const stunReachable = (stunUrl: string) =>
  new Promise<boolean>((resolve) => {
    const peer = new RTCPeerConnection({ iceServers: [{ urls: stunUrl }] });
    const finish = (found: boolean) => (peer.close(), resolve(found));
    peer.onicecandidate = (e) => {
      if (!e.candidate) finish(false);
      else if (e.candidate.type === "srflx") finish(true);
    };
    setTimeout(() => finish(false), 10_000);
    peer.createDataChannel("probe");
    void peer.createOffer().then((offer) => peer.setLocalDescription(offer));
  });

const api = {
  names: Object.keys(flows),
  call,
  bypass,
  stunReachable,
  setup: async (opts: SetupMixTunnelOpts) => {
    const start = performance.now();
    await setupMixTunnel(opts);
    return Math.round(performance.now() - start);
  },
  disconnect: disconnectMixTunnel,
  sourceChanged: () =>
    sources["direct"] && sources["mixnet"] ? sources["direct"] !== sources["mixnet"] : "not compared",
};
declare global {
  interface Window { probe: typeof api }
}
window.probe = api;
