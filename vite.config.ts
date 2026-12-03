import { rm } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { runnerImport, type Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Keeps TrenchBroom's Actors.fgd up to date (tools/make-fgd.ts): on start (dev server and build)
 * and whenever a DECORATE, MAPINFO or MODELDEF file changes while the dev server runs. A file with
 * a mistake leaves the old one alone. The game's code is loaded through Vite's module runner, not
 * imported here, so this config stays plain enough for Vite's native config loader.
 */
function actorsFgdPlugin(): Plugin
{
	let root = process.cwd();
	const update = async () =>
	{
		try
		{
			const { module } = await runnerImport<typeof import("./tools/make-fgd")>(join(root, "tools/make-fgd.ts"), { configFile: false, logLevel: "error" });
			if (await module.writeActorsFgd(root))
				console.log("[fgd] wrote tools/trenchbroom/SlopStoppers/Actors.fgd");
		}
		catch (error)
		{
			console.warn(`[fgd] Actors.fgd not updated: ${(error as Error).message}`);
		}
	};
	const watched = (file: string) =>
	{
		const path = relative(join(root, "public/game"), file).split(sep).join("/");
		return path.startsWith("decorate") || path === "modeldef.txt" || path.startsWith("mapinfo");
	};
	return {
		name: "actors-fgd",
		configResolved(config)
		{
			root = config.root;
		},
		async buildStart()
		{
			await update();
		},
		configureServer(server)
		{
			for (const event of ["add", "change", "unlink"] as const)
				server.watcher.on(event, (file) => { if (watched(file)) void update(); });
		},
	};
}

/**
 * Leaves editor autosaves (public/game/maps/autosave, from TrenchBroom) out of the build: Vite
 * copies everything in public/, and they're only backups of maps being edited.
 */
function skipAutosavesPlugin(): Plugin
{
	let outDir = "dist";
	return {
		name: "skip-autosaves",
		apply: "build",
		configResolved(config)
		{
			outDir = resolve(config.root, config.build.outDir);
		},
		async closeBundle()
		{
			await rm(join(outDir, "game/maps/autosave"), { recursive: true, force: true });
		},
	};
}

export default defineConfig({
	plugins: [actorsFgdPlugin(), skipAutosavesPlugin()],
	build: {
		// Conservative syntax, so older browsers on low-end machines still run it.
		target: "es2020",
		outDir: "dist",
		// three.js alone is ~660 kB minified (170 kB gzipped); that is expected.
		chunkSizeWarningLimit: 800,
	},
	server: {
		// Rooms and signaling are the Worker's: run `npx wrangler dev` next to `npm run dev` and ?room=,
		// ?host and ?join= work here too.
		proxy: {
			"/room": { target: "ws://127.0.0.1:8787", ws: true },
			"/signal": { target: "ws://127.0.0.1:8787", ws: true },
		},
	},
	worker: {
		// The host's game server runs in a module worker (src/client/host-worker.ts).
		format: "es",
	},
	test: {
		include: ["tests/**/*.test.ts"],
	},
});
