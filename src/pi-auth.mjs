// A pi-ai credential store backed by pi's own ~/.pi/agent/auth.json, so the demo can use the
// ChatGPT login pi already has. OAuth refresh tokens rotate, so refreshed credentials are
// written back; otherwise the next pi session would hold a dead token.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const AUTH = join(homedir(), ".pi", "agent", "auth.json");
const load = () => JSON.parse(readFileSync(AUTH, "utf8"));

export const hasPiLogin = (providerId) => existsSync(AUTH) && load()[providerId]?.type === "oauth";

export function piAuthStore() {
  let chain = Promise.resolve();
  return {
    async read(providerId) {
      return load()[providerId];
    },
    async list() {
      return Object.entries(load()).map(([providerId, c]) => ({ providerId, type: c.type }));
    },
    modify(providerId, fn) {
      const run = chain.then(async () => {
        const next = await fn(load()[providerId]);
        if (next !== undefined) {
          const all = load();
          all[providerId] = next;
          writeFileSync(`${AUTH}.tmp`, JSON.stringify(all, null, 2));
          renameSync(`${AUTH}.tmp`, AUTH);
        }
        return next;
      });
      chain = run.catch(() => {});
      return run;
    },
    async delete() {
      throw new Error("the demo never deletes pi credentials");
    },
  };
}
