import { defineConfig } from "vitest/config";

export default defineConfig({
	build: {
		// Conservative syntax, so older browsers on low-end machines still run it.
		target: "es2020",
		outDir: "dist",
		// three.js alone is ~660 kB minified (170 kB gzipped); that is expected.
		chunkSizeWarningLimit: 800,
	},
	test: {
		include: ["tests/**/*.test.ts"],
	},
});
