import * as esbuild from "esbuild";

const plugin = await esbuild.context({
	entryPoints: ["main.ts"],
	bundle: true,
	external: ["obsidian"],
	format: "cjs",
	outfile: "main.js",
	platform: "node",
	target: "ES2020",
});

await plugin.rebuild();
await plugin.dispose();
