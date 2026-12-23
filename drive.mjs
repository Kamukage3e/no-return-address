// Serves the page with Vite, drives it in headless Chromium and records traffic two ways:
// CDP (per request, per page/worker target) and a logging forward proxy (every TCP connection).
// Usage: node drive.mjs '{"mode":"name","csp":"...","reps":6,"setup":{},"mix":true,"leaks":false}'
import http from "node:http";
import net from "node:net";
import { createRequire } from "node:module";
import { createServer } from "vite";

const require = createRequire(import.meta.url);
if (!process.env.PLAYWRIGHT_DIR) throw new Error("Set PLAYWRIGHT_DIR to the folder of an installed Playwright with Chromium.");
const { chromium } = require(process.env.PLAYWRIGHT_DIR);

const opts = { mode: "control", csp: "", reps: 1, setup: {}, mix: true, leaks: false, ...JSON.parse(process.argv[2] ?? "{}") };
const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));
const freePort = async () => { const s = net.createServer(); const p = await listen(s); s.close(); return p; };

// Proxy: host:port only, so no source address is ever recorded.
const connections = {};
const note = (key) => (connections[key] = (connections[key] ?? 0) + 1);
const proxy = http.createServer((req, res) => {
  const url = new URL(req.url);
  note(`${req.method} http://${url.host}`);
  const up = http.request(url, { method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on("error", () => res.destroy());
  req.pipe(up);
});
proxy.on("connect", (req, client, head) => {
  note(`CONNECT ${req.url}`);
  const { hostname, port } = new URL(`http://${req.url}`);
  const up = net.connect(Number(port || 80), hostname.replace(/^\[|\]$/g, ""), () => {
    client.write("HTTP/1.1 200 OK\r\n\r\n");
    up.write(head); up.pipe(client); client.pipe(up);
  });
  up.on("error", () => client.destroy());
  client.on("error", () => up.destroy());
});
const proxyPort = await listen(proxy);

// Canary: a local target that proves worker fetches and WebSockets are captured.
const canary = http.createServer((_req, res) => res.end("ok"));
canary.on("upgrade", (_req, socket) => socket.destroy());
const canaryPort = await listen(canary);

const server = await createServer({
  logLevel: "silent",
  server: { port: await freePort(), host: "127.0.0.1", hmr: false, ws: false, headers: opts.csp ? { "Content-Security-Policy": opts.csp } : {} },
});
await server.listen();
const pageUrl = `${server.resolvedUrls.local[0]}probe.html`;

const debugPort = await freePort();
const browser = await chromium.launch({ args: [`--remote-debugging-port=${debugPort}`, `--proxy-server=http://127.0.0.1:${proxyPort}`, "--proxy-bypass-list=<-loopback>"] });

const requests = [];
const refusals = new Set();
const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
const cdp = new WebSocket(webSocketDebuggerUrl);
await new Promise((r) => (cdp.onopen = r));
let id = 0;
const send = (method, params = {}, sessionId) => cdp.send(JSON.stringify({ id: ++id, method, params, sessionId }));
const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
const targets = {};
cdp.onmessage = ({ data }) => {
  const { method, params, sessionId } = JSON.parse(data);
  if (method === "Target.attachedToTarget") {
    const s = params.sessionId;
    targets[s] = params.targetInfo.type;
    send("Network.enable", {}, s);
    send("Log.enable", {}, s);
    send("Target.setAutoAttach", AUTO_ATTACH, s);
    send("Runtime.runIfWaitingForDebugger", {}, s);
  }
  const from = targets[sessionId];
  const record = (kind, url) => requests.push(`${from} ${kind} ${/^(data|blob):/.test(url) ? url.slice(0, 5) : url.split("?")[0]}`);
  if (method === "Network.requestWillBeSent") record(params.request.method, params.request.url);
  if (method === "Network.webSocketCreated") record("WEBSOCKET", params.url);
  if (method === "Log.entryAdded" && params.entry.text.includes("Content Security Policy")) refusals.add(`${from}: ${params.entry.text.slice(0, 220)}`);
};
send("Target.setAutoAttach", AUTO_ATTACH);

const out = { mode: opts.mode, csp: opts.csp, setup: opts.setup };
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(200_000);
  await page.goto(pageUrl);
  await page.waitForFunction(() => window.probe);
  const names = await page.evaluate(() => window.probe.names);
  const timings = async (route) => {
    const result = {};
    for (let i = 0; i < opts.reps; i++)
      for (const name of names) (result[name] ??= []).push(await page.evaluate(([r, n]) => window.probe.call(r, n), [route, name]));
    return result;
  };
  if (!opts.csp) out.direct = await timings("direct");
  if (opts.mix) {
    try {
      out.setupMs = await page.evaluate((o) => window.probe.setup(o), opts.setup);
      out.mixnet = await timings("mixnet");
    } catch (err) { out.setupError = String(err).slice(0, 300); }
  }
  out.sourceChanged = await page.evaluate(() => window.probe.sourceChanged());
  const before = requests.length;
  const local = `127.0.0.1:${canaryPort}`;
  out.canary = local;
  out.bypass = await page.evaluate((t) => window.probe.bypass(t), [`http://${local}/canary`, `ws://${local}/canary`, "https://bsc-dataseed.bnbchain.org/", "https://api.ipify.org/", "wss://echo.websocket.org/"]);
  await page.waitForTimeout(500);
  out.bypassWire = requests.slice(before);
  if (opts.leaks) {
    out.stunPublicCandidate = await page.evaluate(() => window.probe.stunReachable("stun:stun.l.google.com:19302"));
    const at = requests.length;
    await page.evaluate(() => { setTimeout(() => (location.href = "https://api.ipify.org/nav")); });
    await page.waitForTimeout(5000);
    out.navigationWire = requests.slice(at);
  }
  out.requests = requests.slice(0, before);
} catch (err) {
  out.error = String(err).slice(0, 400);
  out.requests = requests;
} finally {
  out.refusals = [...refusals];
  out.connections = connections;
  console.log(JSON.stringify(out));
  cdp.close();
  await browser.close();
  await server.close();
  proxy.close(); proxy.closeAllConnections();
  canary.close();
  process.exit(0);
}
