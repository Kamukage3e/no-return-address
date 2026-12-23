import { mixFetch, setupMixTunnel } from "@nymproject/mix-fetch";
import { disconnectMixTunnel } from "@nymproject/mix-tunnel";
import { flows, SOURCE_ADDRESS, type Fetch } from "./calls.ts";

const answers: Record<string, string[]> = {};

async function run(route: string, send: Fetch): Promise<void> {
  for (const [name, flow] of Object.entries(flows)) {
    const start = performance.now();
    let answer: string;
    try {
      answer = await flow(send);
    } catch (err) {
      answer = `FAILED ${err instanceof Error ? err.message : String(err)}`;
    }
    (answers[name] ??= []).push(answer);
    // The source address is personal, so only whether it changed is ever printed.
    const shown = name === SOURCE_ADDRESS &&!answer.startsWith("FAILED") ? "(hidden)" : answer;
    console.log(`${route.padEnd(8)} ${name.padEnd(15)} ${Math.round(performance.now() - start)} ms  ${shown.slice(0, 160)}`);
  }
}

await run("direct", fetch);
const start = performance.now();
await setupMixTunnel();
console.log(`mixnet   tunnel ready    ${Math.round(performance.now() - start)} ms`);
await run("mixnet", mixFetch);
await disconnectMixTunnel();

const [direct, mixed] = answers[SOURCE_ADDRESS] ?? [];
const bothWorked = [direct, mixed].every((a) => a && !a.startsWith("FAILED"));
console.log(bothWorked ? `source address changed: ${direct !== mixed}` : "source address: not compared");
process.exit(0);
