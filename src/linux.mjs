// The `linux` tool: run a shell script in a fresh Linux guest, durably.
//
// The guest is a pure function of (base image, script, journal). Every input from outside
// arrives through `host <tool> <json>`, which becomes a nested pi tool call keyed by its
// sequence number. A rerun after a crash boots the same image, runs the same script, and
// gets the same answers in the same order: finished calls come back from pi-durable's
// store instead of running again. If the guest asks for something else, the rerun stops.
import { copyJson } from "@earendil-works/chord/json";
import { defineDoc, defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { bootGuest } from "./sandbox.mjs";
import * as ui from "./ui.mjs";

/** What the guest asked the host for, in order: `{ tool, args, done? }`. */
const LinuxJournal = defineDoc({
  kind: "demo.linux.journal",
  version: 1,
  scope: "task",
  initial: () => ({ entries: [] }),
  checkpointWhen: () => false,
});

const DESCRIPTION = `Run a POSIX shell script in a fresh Alpine Linux (aarch64) machine and return its stdout and exit code.
Installed: duckdb (CLI), python3 (stdlib only), jq, busybox. No network.
/data holds the user's files. /opt/demo is on PATH.
\`host <tool> '<json args>'\` calls a host tool and prints its JSON result. Host tools: charge_card {"customer": string, "amount": number}.
\`charger\` (Rust) reads JSON lines {"customer", "amount"} on stdin, charges each through the host, and prints one JSON receipt per line.
The script runs with \`set -eo pipefail\` in /tmp. A crash of the host machine is survived: the script reruns and side effects already done are not repeated.`;

const PROMPT_SECTION = `You have a whole Linux machine through the \`linux\` tool. Do all the work in ONE \`linux\` call: chain the tools in one script with pipes, and print only what the user needs. Charge customers by piping JSON lines into \`charger\`, never by looping \`host\` yourself. Prefer DuckDB for joins (read_csv, read_json) and keep money as DECIMAL rounded to cents. After the tool returns, answer with a short summary.`;

export function createLinuxExtension() {
  const linux = defineTool({
    name: "linux",
    description: DESCRIPTION,
    parameters: obj({ script: str({ description: "Shell script to run." }) }),
    callers: ["model"],
    replay: "safe",
    execute: ({ script }, api, context) => runScript(script, api, context),
  });
  return defineExtension({ name: "linux", tools: [linux], sections: [section("linux", () => PROMPT_SECTION)] });
}

async function runScript(script, api, context) {
  const journal = await api.commit(async (tx) => copyJson((await tx.doc(LinuxJournal, api.taskId)).entries), context);
  // Fixed for every run of this call, so a rerun sees the same clock and hash seed.
  const epoch = await api.memo("linux.epoch", Math.floor(api.now() / 1000), context);
  const rerun = (await api.memo("linux.started", context)) !== undefined;
  await api.memo("linux.started", true, context);
  ui.linuxStart(script, { rerun, journaled: journal.filter((e) => e.done).length });

  let seq = 0;
  let divergence;
  let vm;

  // One `host <tool> <json>` from the guest.
  async function host(c) {
    const n = ++seq;
    const [tool = "", raw = "{}"] = c.args;
    let args;
    try {
      args = JSON.parse(raw);
    } catch {
      throw new Error(`host: invalid JSON args: ${raw}`);
    }
    const prior = journal[n - 1];
    if (prior !== undefined && (prior.tool !== tool || JSON.stringify(prior.args) !== JSON.stringify(args))) {
      divergence = `host call #${n}: journal has ${prior.tool} ${JSON.stringify(prior.args)}, guest asked ${tool} ${JSON.stringify(args)}`;
      void vm?.stop();
      throw new Error("replay diverged");
    }
    if (prior === undefined) {
      // Intent first, so a crash mid-call still leaves the order on record.
      await api.commit(async (tx) => (await tx.doc(LinuxJournal, api.taskId)).entries.push({ tool, args }), context);
    }
    const replayed = prior?.done === true;
    const started = performance.now();
    const result = await api.executeTool(tool, args, context, { key: `h${n}`, progress: false });
    if (!replayed) {
      await api.commit(async (tx) => {
        (await tx.doc(LinuxJournal, api.taskId)).entries[n - 1].done = true;
      }, context);
    }
    ui.hostCall(n, tool, args, result, { replayed, ms: performance.now() - started });
    if (result.isError) {
      if (process.env.DEMO_DEBUG) console.error(JSON.stringify(result, null, 1));
      const why = result.diagnostics?.map((d) => d.message).join("; ") || `${tool} failed`;
      throw new Error(why);
    }
    return `${JSON.stringify(result.structuredOutput)}\n`;
  }

  const bootStart = performance.now();
  vm = await bootGuest({ host });
  const bootMs = performance.now() - bootStart;

  const runStart = performance.now();
  const prelude = `export TZ=UTC PYTHONHASHSEED=0 SOURCE_DATE_EPOCH=${epoch} PATH=/opt/demo:$PATH; set -eo pipefail; cd /tmp\n`;
  let res;
  try {
    res = await vm.exec("sh", ["-c", prelude + script]);
  } catch (error) {
    if (divergence === undefined) throw error;
  } finally {
    await vm.stop?.();
  }
  const runMs = performance.now() - runStart;

  if (divergence === undefined && seq < journal.length) {
    divergence = `the guest made ${seq} host calls, the journal has ${journal.length}`;
  }
  if (divergence !== undefined) {
    ui.divergence(divergence);
    return { output: [{ type: "text", text: `Replay diverged, stopped: ${divergence}` }], isError: true };
  }

  ui.linuxDone(res.exitCode, { bootMs, runMs, calls: seq });
  const text = [`exit code: ${res.exitCode}`, res.stdout.trimEnd(), res.stderr ? `stderr:\n${res.stderr.trimEnd()}` : ""]
    .filter(Boolean)
    .join("\n");
  return { output: [{ type: "text", text }], isError: res.exitCode !== 0, details: { bootMs, runMs, hostCalls: seq } };
}
