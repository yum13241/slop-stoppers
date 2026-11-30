import { defineConfig } from "vitest/config";

export default defineConfig({
	build: {
		// Thorium/Chromium on the old laptops is current, but keep syntax conservative for the 4 GB machines' sake.
		target: "es2020",
		outDir: "dist",
		// three.js alone is ~660 kB minified (170 kB gzipped); that is expected.
		chunkSizeWarningLimit: 800,
	},
	test: {
		include: ["tests/**/*.test.ts"],
	},
});
