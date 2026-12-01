// The demo: one prompt, one durable `linux` call. Run it, kill -9 it, run it again.
// Everything lives in session.sqlite; a second start picks up the unfinished run.
import { existsSync } from "node:fs";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { AssistantEntry, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ChargeExtension } from "./charge.mjs";
import { createLinuxExtension } from "./linux.mjs";
import { pickModel } from "./model.mjs";
import { piAuthStore } from "./pi-auth.mjs";
import * as ui from "./ui.mjs";

const DB = process.env.DEMO_DB ?? "session.sqlite";
const PROMPT =
  "orders.csv and customers.json are in /data. Find customers with over $100 in unpaid orders, charge them, and give me a summary.";

const resuming = existsSync(DB);
const { provider, model } = await pickModel();
const models = createModels(model.provider === "openai-codex" ? { credentials: piAuthStore() } : {});
models.setProvider(provider);

const registry = createRegistry();
registry.install(createLinuxExtension());
registry.install(ChargeExtension);

const harness = await Harness.open(await openNodeSqliteStorage(DB), { models, registry }, ctx);
const root = await harness.root(ctx, { agent: { model } });

if (resuming) {
  ui.banner(`process restarted · resuming the unfinished run from ${DB}`);
} else {
  ui.banner(`Pi Durable · model ${model.provider}/${model.modelId} · sandbox: unkernel Alpine VM`);
  ui.user(PROMPT);
}
harness.resume();

// Same requestId after a restart: the same submission, not a second one.
const submission = await root.submit({ type: "input", content: PROMPT, requestId: "demo" }, ctx);
const settled = await submission.wait(ctx);
if (settled.status === "done" && settled.type === "input") {
  const entry = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), ctx);
  const message = entry?.model?.[0];
  const text = (message?.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  ui.answer(text);
} else {
  ui.line(`run ended without an answer: ${JSON.stringify(settled)}`);
  process.exitCode = 1;
}
await harness.close(ctx);
const peak = process.resourceUsage().maxRSS / 1024;
ui.note(`peak RSS ${peak.toFixed(0)} MiB`);
