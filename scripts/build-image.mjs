// Builds image/base.img once: Alpine's data disk with python3, duckdb and jq installed.
// This is the only time the guest has a network. Every `linux` call later boots this image
// read-only with a fresh in-memory overlay.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { bundledBoot, createImageFromKwsparse, createKernel, directBackend, fetchDistro, openDisk } from "unkernel";

const IMAGE = "image/base.img";
const PACKAGES = ["python3", "jq"];
// Alpine 3.24 does not package DuckDB yet; edge/community does (1.5.6 for aarch64).
const EDGE = "https://dl-cdn.alpinelinux.org/alpine/edge/community";

if (existsSync(IMAGE) && !process.argv.includes("--force")) {
  console.log(`${IMAGE} exists (pass --force to rebuild)`);
  process.exit(0);
}
mkdirSync("image", { recursive: true });
rmSync(IMAGE, { force: true });

const kernel = await WebAssembly.compile(readFileSync(new URL(import.meta.resolve("unkernel/unkernel.wasm"))));
const { size } = await createImageFromKwsparse(IMAGE, bundledBoot(kernel).datadisk);
console.log(`created ${IMAGE} (${size / 1048576} MiB)`);

const vm = await createKernel({
  kernel,
  distro: await fetchDistro("alpine"),
  disks: [await openDisk(IMAGE)],
  net: directBackend(),
  log: () => {},
});

async function sh(script) {
  console.log(`$ ${script}`);
  const r = await vm.exec("sh", ["-c", script], { user: "root" });
  process.stdout.write(r.stdout + r.stderr);
  if (r.exitCode !== 0) throw new Error(`exit ${r.exitCode}: ${script}`);
  return r.stdout;
}

await sh(`grep -q /community /etc/apk/repositories || sed -n 's#/main$#/community#p' /etc/apk/repositories >> /etc/apk/repositories`);
await sh(`apk add --no-progress ${PACKAGES.join(" ")}`);
await sh(`apk add --no-progress -X ${EDGE} duckdb`);
await sh(`python3 --version && jq --version && duckdb --version`);
await sh(`sync`);
await vm.sync();
vm.write("poweroff\n");
await sh("poweroff").catch(() => {});
console.log(await vm.exited);
