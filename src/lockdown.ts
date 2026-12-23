// Closes ways out of the page that its Content Security Policy does not cover: WebRTC, leaving the
// page, and pop-ups. This stops accidents and simple scripts. Hostile code already running in the
// page could still look for another way, so it is a second barrier and not a guarantee.

for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
  Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
}

Object.defineProperty(window, "open", { value: () => null, writable: false, configurable: false });

const leaves = (url: string) => new URL(url).origin !== location.origin;

// Only Chromium-based and other recent browsers have the Navigation API; without it, leaving the page is not blocked.
if ("navigation" in window) {
  window.navigation.addEventListener("navigate", (event) => {
    if (leaves(event.destination.url) && event.cancelable) event.preventDefault();
  });
}

// A link that opens a new tab never fires "navigate" here, so its click is stopped instead. A link
// that code clicks without putting it in the page is not seen.
for (const type of ["click", "auxclick"] as const) {
  window.addEventListener(
    type,
    (event) => {
      const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement);
      if (link?.href && leaves(link.href)) event.preventDefault();
    },
    { capture: true },
  );
}
