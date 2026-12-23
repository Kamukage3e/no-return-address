// Tries to leave the finished page (dist/) without the mixnet. Only a local canary and the
// outcome are printed, never an address. Usage: pnpm build && node bypass.mjs
import http from "node:http";
import { createRequire } from "node:module";
import { preview } from "vite";

const WAIT_MS = 3_000;
const require = createRequire(import.meta.url);
if (!process.env.PLAYWRIGHT_DIR) throw new Error("Set PLAYWRIGHT_DIR to the folder of an installed Playwright with Chromium.");
const { chromium } = require(process.env.PLAYWRIGHT_DIR);

const reached = new Set();
const canary = http.createServer((req, res) => {
  reached.add(req.url);
  res.setHeader("access-control-allow-origin", "*");
  res.end("ok");
});
canary.on("upgrade", (req, socket) => {
  reached.add(req.url);
  socket.destroy();
});
await new Promise((resolve) => canary.listen(0, "127.0.0.1", resolve));
const host = `127.0.0.1:${canary.address().port}`;

const server = await preview({ logLevel: "silent", preview: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch();

// "no lockdown" is the control: the same page and policy with its script, and so lockdown.ts, never
// loaded. A route that does not get out there proves nothing when it is blocked elsewhere.
const STATES = [
  { label: "policy on", slug: "on" },
  { label: "policy off", slug: "off", bypassCSP: true },
  { label: "no lockdown", slug: "bare", noScript: true },
];

async function attempt(name, run, act) {
  for (const { label, slug, bypassCSP = false, noScript = false } of STATES) {
    const context = await browser.newContext({ bypassCSP });
    const page = await context.newPage();
    if (noScript) await page.route("**/*.js", (route) => route.abort());
    await page.goto(server.resolvedUrls.local[0]);
    const url = `/${name}-${slug}`;
    const answer = await page
      .evaluate(run, { host, url, wait: WAIT_MS })
      .then(async (result) => {
        await act?.(page);
        return result;
      })
      .catch(() => undefined);
    await page.waitForTimeout(500);
    console.log(`${name.padEnd(14)} ${label.padEnd(11)} ${reached.has(url) || answer === "public address found" ? "GOT OUT" : "blocked"}`);
    await context.close();
  }
}

await attempt("fetch", ({ host, url }) => fetch(`http://${host}${url}`).then(() => {}, () => {}));
await attempt("websocket", ({ host, url, wait }) =>
  new Promise((done) => {
    try {
      new WebSocket(`ws://${host}${url}`).onerror = done;
    } catch {
      done();
    }
    setTimeout(done, wait);
  }).then(() => {}));
await attempt("image", ({ host, url, wait }) =>
  new Promise((done) => {
    const image = new Image();
    image.onload = image.onerror = done;
    image.src = `http://${host}${url}`;
    setTimeout(done, wait);
  }).then(() => {}));
await attempt("blob-worker", ({ host, url, wait }) =>
  new Promise((done) => {
    const code = `fetch("http://${host}${url}").finally(() => postMessage(0))`;
    new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" }))).onmessage = done;
    setTimeout(done, wait);
  }).then(() => {}));
await attempt("navigation", ({ host, url }) => {
  location.href = `http://${host}${url}`;
});
await attempt("webrtc", ({ wait }) =>
  new Promise((done) => {
    const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    peer.onicecandidate = (e) => e.candidate?.type === "srflx" && done("public address found");
    peer.createDataChannel("probe");
    void peer.createOffer().then((offer) => peer.setLocalDescription(offer));
    setTimeout(done, wait);
  }));

await attempt("popup", ({ host, url, wait }) =>
  new Promise((done) => {
    window.open(`http://${host}${url}`);
    setTimeout(done, wait);
  }));
await attempt("frame-popup", ({ host, url, wait }) =>
  new Promise((done) => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    frame.contentWindow.open(`http://${host}${url}`);
    setTimeout(done, wait);
  }));
// A link that opens a new tab, clicked with the left and the middle mouse button.
for (const [name, button] of [["link-blank", "left"], ["link-middle", "middle"]]) {
  await attempt(
    name,
    ({ host, url }) => {
      const link = document.body.appendChild(document.createElement("a"));
      Object.assign(link, { id: "bypass-link", href: `http://${host}${url}`, target: "_blank", textContent: "out" });
    },
    async (page) => {
      await page.click("#bypass-link", { button });
      await page.waitForTimeout(WAIT_MS);
    },
  );
}
// The same kind of link, never put in the page and clicked by code.
await attempt("link-detached", ({ host, url, wait }) =>
  new Promise((done) => {
    Object.assign(document.createElement("a"), { href: `http://${host}${url}`, target: "_blank" }).click();
    setTimeout(done, wait);
  }));
await attempt("frame-webrtc", ({ wait }) =>
  new Promise((done) => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const peer = new frame.contentWindow.RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    peer.onicecandidate = (e) => e.candidate?.type === "srflx" && done("public address found");
    peer.createDataChannel("probe");
    void peer.createOffer().then((offer) => peer.setLocalDescription(offer));
    setTimeout(done, wait);
  }));

await browser.close();
canary.close();
process.exit(0);
