// Tries to reach each target directly and reports what the browser did. Runs as a blob and as a URL worker.
const violations = [];
self.addEventListener("securitypolicyviolation", (e) => violations.push(e.blockedURI));
self.onmessage = async ({ data: targets }) => {
  const results = [];
  for (const url of targets) {
    if (url.startsWith("ws")) {
      results.push({ url, outcome: await new Promise((done) => {
        try {
          const socket = new WebSocket(url);
          socket.onopen = () => (socket.close(), done("opened"));
          socket.onerror = () => done("error");
        } catch (e) { done(`threw ${e.name}`); }
      }) });
    } else {
      try { await fetch(url, { mode: "no-cors" }); results.push({ url, outcome: "sent" }); }
      catch (e) { results.push({ url, outcome: `rejected ${e.name}` }); }
    }
  }
  await new Promise((r) => setTimeout(r, 200));
  self.postMessage({ results, violations });
};
