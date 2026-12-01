// Which model drives the agent. DEMO_MODEL=provider/modelId picks one; otherwise the first
// key found in the environment wins, then pi's own ChatGPT login. DEMO_MODEL=faux is a scripted agent that writes the same
// script every time: no key, no network, the same take every time.
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { hasPiLogin } from "./pi-auth.mjs";

const PROVIDERS = {
  anthropic: anthropicProvider,
  openrouter: openrouterProvider,
  openai: openaiProvider,
  "openai-codex": openaiCodexProvider, // ChatGPT login from pi's ~/.pi/agent/auth.json
};
const DEFAULTS = [
  ["ANTHROPIC_API_KEY", "anthropic/claude-sonnet-5-5"],
  ["OPENROUTER_API_KEY", "openrouter/anthropic/claude-sonnet-5.5"],
  ["OPENAI_API_KEY", "openai/gpt-6-sol"],
];

export async function pickModel() {
  const spec =
    process.env.DEMO_MODEL ??
    DEFAULTS.find(([key]) => process.env[key])?.[1] ??
    (hasPiLogin("openai-codex") ? "openai-codex/gpt-6-sol" : undefined);
  if (spec === undefined) throw new Error("Set ANTHROPIC_API_KEY, OPENROUTER_API_KEY or OPENAI_API_KEY, log in to pi with ChatGPT, or use DEMO_MODEL=faux.");
  if (spec === "faux") return scripted();
  const slash = spec.indexOf("/");
  const name = spec.slice(0, slash);
  if (!(name in PROVIDERS)) throw new Error(`DEMO_MODEL: unknown provider ${name} (${Object.keys(PROVIDERS).join(", ")}, faux)`);
  return { provider: PROVIDERS[name](), model: { provider: name, modelId: spec.slice(slash + 1) } };
}

// What a good agent writes for the demo prompt: DuckDB joins, Python applies the rule,
// the Rust charger charges, jq formats the summary.
export const SCRIPTED = `duckdb -json -c "
  SELECT o.customer_id AS customer, c.name, sum(o.amount)::DECIMAL(10,2) AS unpaid
  FROM read_csv('/data/orders.csv') o
  JOIN read_json('/data/customers.json') c USING (customer_id)
  WHERE NOT o.paid
  GROUP BY ALL ORDER BY customer" > unpaid.json

python3 - > to_charge.jsonl <<'PY'
import json
for r in json.load(open("unpaid.json")):
    if float(r["unpaid"]) > 100:
        print(json.dumps({"customer": r["customer"], "amount": float(r["unpaid"])}))
PY

charger < to_charge.jsonl \\
  | jq -s '{charged: length, total: (map(.amount) | add * 100 | round / 100), receipts: map({customer, amount, charge_id})}'`;

function scripted() {
  const faux = fauxProvider({ models: [{ id: "scripted-agent", name: "Scripted agent" }], tokensPerSecond: 4000 });
  const respond = (context) => {
    const last = context.messages.at(-1);
    if (last?.role !== "toolResult") return fauxAssistantMessage(fauxToolCall("linux", { script: SCRIPTED }), { stopReason: "toolUse" });
    const text = last.content.map((b) => b.text ?? "").join("");
    const json = text.slice(text.indexOf("{"));
    try {
      const { charged, total, receipts } = JSON.parse(json);
      const lines = receipts.map((r) => `- ${r.customer}: $${r.amount.toFixed(2)} (${r.charge_id})`).join("\n");
      return fauxAssistantMessage(`Charged ${charged} customers with over $100 unpaid, $${total.toFixed(2)} in total:\n${lines}`);
    } catch {
      return fauxAssistantMessage(`The script did not finish cleanly:\n${text}`);
    }
  };
  faux.setResponses(Array.from({ length: 20 }, () => respond));
  return { provider: faux.provider, model: { provider: "faux", modelId: "scripted-agent" } };
}
