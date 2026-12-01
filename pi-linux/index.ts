// pi-linux: pi's bash tool, backed by a small Linux machine that runs inside pi.
//
// On Windows the agent gets real bash, coreutils, Python, Node, git, jq and DuckDB, without
// WSL, Docker or PowerShell quoting. The project directory is shared read-write at /work, so
// the read/edit/write tools and bash see the same files.
import { posix, relative, sep } from "node:path";
import { type BashOperations, createBashTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { boot, buildImage, imageReady, PACKAGES, WORK } from "./vm.ts";

type Vm = Awaited<ReturnType<typeof boot>>;

export default function (pi: ExtensionAPI) {
	pi.registerFlag("linux-net", { description: "pi-linux: give the Linux VM network access", type: "boolean" });
	pi.registerFlag("linux-mem", { description: "pi-linux: VM memory in MiB (default 1024)", type: "string" });

	const root = process.cwd();
	let vm: Promise<Vm> | undefined;

	function guest(log: (line: string) => void): Promise<Vm> {
		vm ??= (async () => {
			if (!imageReady()) {
				log("pi-linux: building the Linux image (first run only, about 2 minutes)...\n");
				await buildImage((line) => log(`${line}\n`));
			}
			return boot({
				cwd: root,
				net: pi.getFlag("linux-net") === true,
				memoryMiB: Number(pi.getFlag("linux-mem") ?? 1024),
			});
		})();
		vm.catch(() => {
			vm = undefined;
		});
		return vm;
	}

	// Host paths under the project map to /work; anything else starts at /work.
	function guestPath(cwd: string) {
		const rel = relative(root, cwd);
		if (rel.startsWith("..") || /^[a-zA-Z]:/.test(rel)) return WORK;
		return posix.join(WORK, ...rel.split(sep));
	}

	const ops: BashOperations = {
		async exec(command, cwd, { onData, signal, timeout, env }) {
			const machine = await guest((line) => onData(Buffer.from(line)));
			// Only pi's own session variables go in; the Windows environment stays out.
			const piEnv = Object.fromEntries(Object.entries(env ?? {}).filter(([k, v]) => k.startsWith("PI_") && v !== undefined));
			const proc = await machine.spawn("bash", ["-c", command], {
				pty: false,
				user: "root",
				cwd: guestPath(cwd),
				env: { ...piEnv, HOME: "/root", LANG: "C.UTF-8" } as Record<string, string>,
			});
			let timedOut = false;
			const timer = timeout ? setTimeout(() => ((timedOut = true), proc.kill("SIGKILL")), timeout * 1000) : undefined;
			const onAbort = () => proc.kill("SIGKILL");
			signal?.addEventListener("abort", onAbort, { once: true });
			const pump = async (stream: ReadableStream<Uint8Array>) => {
				for await (const chunk of stream) onData(Buffer.from(chunk));
			};
			try {
				await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
				const end = await proc.ended;
				if (signal?.aborted) throw new Error("aborted");
				if (timedOut) throw new Error(`timeout:${timeout}`);
				if (end.type === "exit") return { exitCode: end.code };
				if (end.type === "signal") return { exitCode: 128 + end.signal };
				return { exitCode: null };
			} finally {
				if (timer) clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
			}
		},
	};

	const bash = createBashTool(root, { operations: ops });
	pi.registerTool({
		...bash,
		description:
			`${bash.description}\n\nCommands run in a Linux VM (Alpine, aarch64), not on the host. ` +
			`The project directory is mounted read-write at ${WORK}, and commands start there; use Linux paths. ` +
			`Installed: ${PACKAGES.join(", ")}, duckdb. Files outside ${WORK} last until pi exits.`,
	});

	// `!command` from the user runs in the same VM.
	pi.on("user_bash", () => ({ operations: ops }));

	pi.on("before_agent_start", async (event) => ({
		systemPrompt:
			`${event.systemPrompt}\n\nThe bash tool runs in a Linux VM. The current working directory ${root} ` +
			`is mounted there at ${WORK}. Other file tools (read, edit, write) use the host path.` +
			(pi.getFlag("linux-net") === true ? "" : " The VM has no network."),
	}));

	pi.registerCommand("linux", {
		description: "pi-linux: build the Linux image now, or show the VM status",
		handler: async (_args, ctx) => {
			if (!imageReady()) ctx.ui.notify("pi-linux: building the Linux image, about 2 minutes...", "info");
			const machine = await guest(() => {});
			const r = await machine.exec("sh", ["-c", "uname -srm; . /etc/os-release; echo $PRETTY_NAME"], { user: "root" });
			ctx.ui.notify(`pi-linux: ${r.stdout.trim().replace("\n", " · ")} · project at ${WORK}`, "info");
		},
	});

	pi.on("session_shutdown", async () => {
		const machine = await vm?.catch(() => undefined);
		vm = undefined;
		await machine?.stop().catch(() => {});
	});
}
