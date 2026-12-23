import { TIMEOUT_MS, type Fetch } from "./calls.ts";

/** The hosts that are contacted directly, before the tunnel exists. index.html allows only these. */
export const DIRECT = [
  { what: "Nym directory", host: "validator.nymtech.net" },
  { what: "Nym gateway", host: "pulse6.nymgateway.com" },
] as const;

/** One fixed gateway, so the page's security policy can name it instead of allowing any host. */
const GATEWAY = "EDEtSQ6dVEE6JQqQLZFMdLETCx9NNgqoxkbvoyvfQR48";

type Mixnet = { mixFetch: Fetch; setupMixTunnel: (opts: { preferredGateway: string }) => Promise<void> };
// 18 MB, so it loads only when someone opens the route.
const loadMixnet = (): Promise<Mixnet> => import("@nymproject/mix-fetch");

/**
 * The tunnel is a singleton with no way to cancel a setup, so trying again means reloading the page.
 * A setup that finishes after the deadline is ignored: nothing holds its fetch.
 */
export async function openRoute(load = loadMixnet, timeoutMs = TIMEOUT_MS): Promise<Fetch> {
  const connect = async () => {
    const { mixFetch, setupMixTunnel } = await load();
    await setupMixTunnel({ preferredGateway: GATEWAY });
    return mixFetch;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer in ${timeoutMs / 1000} seconds.`)), timeoutMs);
  });
  try {
    return await Promise.race([connect(), deadline]);
  } catch (err) {
    const cause = err instanceof Error ? err.message.split("\n")[0] : String(err);
    throw new Error(`The private route did not open. ${cause} Reload the page to try again.`, { cause: err });
  } finally {
    clearTimeout(timer);
  }
}
