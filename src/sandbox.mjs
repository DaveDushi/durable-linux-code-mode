// Boots one throwaway Linux guest: the fixed base image under a fresh in-memory overlay,
// no network, fixtures and the `charger` binary served from the host over 9p, and a `host`
// command that hands each call back to the caller.
import { readFileSync } from "node:fs";
import { createKernel, fetchDistro, MemoryFs, nodeFs, openDisk } from "unkernel";

const IMAGE = "image/base.img";
const CHARGER = "charger/target/aarch64-unknown-linux-musl/release/charger";

let kernel;
let distro;

export async function bootGuest({ host }) {
  kernel ??= WebAssembly.compile(readFileSync(new URL(import.meta.resolve("unkernel/unkernel.wasm"))));
  distro ??= fetchDistro("alpine");

  const bin = new MemoryFs();
  bin.writeFile("/charger", readFileSync(CHARGER), { mode: 0o755 });

  const vm = await createKernel({
    kernel: await kernel,
    distro: await distro,
    // snapshot: the guest's writes stay in memory, so every boot starts from the same bytes.
    disks: [await openDisk(IMAGE, { snapshot: true })],
    memoryMiB: 1024,
    mounts: {
      "/mnt/fixtures": { fs: nodeFs("data"), readOnly: true },
      "/opt/demo": { fs: bin, readOnly: true },
    },
    commands: { host },
    log: () => {},
  });
  // The data disk is mounted at /data, so the fixtures are linked in rather than mounted there.
  await vm.exec("sh", ["-c", "ln -s /mnt/fixtures/orders.csv /mnt/fixtures/customers.json /data/"], { user: "root" });
  return vm;
}
