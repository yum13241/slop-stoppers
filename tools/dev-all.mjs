// npm run dev:all: everything for working on the game locally, in one terminal.
//  - build: `vite build --watch`, keeping dist/ current, which the Worker serves and rooms read
//    the weapon files from
//  - worker: `wrangler dev` on 127.0.0.1:8787 (rooms, and signaling for hosted games), started
//    once the first build is done
//  - vite: `vite` on :5173, with hot reload; it passes /room and /signal through to the Worker
// Each line is labeled with where it came from. Ctrl+C stops all three; so does any of them stopping.
import { spawn } from "node:child_process";

const children = [];
let stopping = false;

function stopAll(code)
{
	if (stopping)
		return;
	stopping = true;
	for (const child of children)
		child.kill("SIGTERM");
	setTimeout(() => process.exit(code), 500);
}

/** Runs `npx <args>`, labeling its output; onLine sees each line. */
function run(label, args, onLine = () => {})
{
	const child = spawn("npx", args, { stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
	children.push(child);
	for (const stream of [child.stdout, child.stderr])
	{
		let pending = "";
		stream.setEncoding("utf8");
		stream.on("data", (chunk) =>
		{
			const lines = (pending + chunk).split("\n");
			pending = lines.pop();
			for (const line of lines)
			{
				if (line.trim() === "")
					continue;
				console.log(`[${label}] ${line}`);
				onLine(line);
			}
		});
	}
	child.on("exit", (code) =>
	{
		if (!stopping)
		{
			console.log(`[${label}] stopped (exit code ${code}); stopping the rest`);
			stopAll(code ?? 1);
		}
	});
	return child;
}

process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));

let started = false;
run("build", ["vite", "build", "--watch"], (line) =>
{
	// The Worker serves dist/, so it waits for the first build.
	if (!started && /built in/.test(line))
	{
		started = true;
		run("worker", ["wrangler", "dev", "--port", "8787", "--ip", "127.0.0.1"]);
		run("vite", ["vite"]);
	}
});
