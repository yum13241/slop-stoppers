import { defineConfig } from "vitest/config";

export default defineConfig({
	build: {
		// Conservative syntax, so older browsers on low-end machines still run it.
		target: "es2020",
		outDir: "dist",
		// three.js alone is ~660 kB minified (170 kB gzipped); that is expected.
		chunkSizeWarningLimit: 800,
	},
	server: {
		// Rooms are the Worker's: run `npx wrangler dev` next to `npm run dev` and ?room= works here too.
		proxy: { "/room": { target: "ws://127.0.0.1:8787", ws: true } },
	},
	test: {
		include: ["tests/**/*.test.ts"],
	},
});
