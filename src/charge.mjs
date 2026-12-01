// `charge_card`: the side effect. Appends one line to charges.log per charge.
//
// Replay-safe and idempotent by its own task ID: a rerun of the `linux` call reattaches to
// the same nested task (same key), so a charge the crash cut off between the append and
// pi-durable's commit finds its line already there and does not append again.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { num, obj, str } from "@earendil-works/pi-schema";
import * as ui from "./ui.mjs";

export const CHARGES_LOG = "charges.log";
// Pretend payment-network latency, so a kill can land between charges on camera.
const LATENCY_MS = Number(process.env.CHARGE_LATENCY_MS ?? 700);

const chargeCard = defineTool({
  name: "charge_card",
  description: "Charge a customer's card on file.",
  parameters: obj({ customer: str(), amount: num() }),
  structuredOutputSchema: obj({ charge_id: str(), customer: str(), amount: num(), status: str() }),
  callers: ["tools"],
  replay: "safe",
  async execute({ customer, amount }, api) {
    const chargeId = `ch_${createHash("sha256").update(`charge:${api.taskId}`).digest("hex").slice(0, 12)}`;
    const log = existsSync(CHARGES_LOG) ? readFileSync(CHARGES_LOG, "utf8") : "";
    if (log.includes(chargeId)) {
      ui.chargeSkipped(chargeId, customer, amount);
    } else {
      await new Promise((r) => setTimeout(r, LATENCY_MS));
      appendFileSync(CHARGES_LOG, `${chargeId} ${customer} ${amount.toFixed(2)}\n`);
      // Test hook: die after the side effect, before pi-durable stores the result.
      if (process.env.CRASH_AFTER_APPEND === customer) process.kill(process.pid, "SIGKILL");
    }
    const receipt = { charge_id: chargeId, customer, amount, status: "charged" };
    return { output: [{ type: "text", text: JSON.stringify(receipt) }], structuredOutput: receipt };
  },
});

export const ChargeExtension = defineExtension({ name: "payments", tools: [chargeCard] });
