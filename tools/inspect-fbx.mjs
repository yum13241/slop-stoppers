// Prints the node tree and animation clips of an FBX so we can decide how to map it in MODELDEF.
import "./node-three-shims.mjs";
import { readFileSync } from "node:fs";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";

for (const path of process.argv.slice(2))
{
	const data = readFileSync(path);
	const root = new FBXLoader().parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), "");
	console.log(`=== ${path}`);
	root.traverse((node) =>
	{
		let depth = 0;
		for (let p = node.parent; p; p = p.parent) depth++;
		const kind = node.isSkinnedMesh ? "skinned" : node.isMesh ? "mesh" : node.isBone ? "bone" : node.type;
		const mats = node.isMesh ? " [" + [].concat(node.material).map((m) => `${m.name}#${m.color?.getHexString()}`).join(", ") + "]" : "";
		const tris = node.isMesh ? ` tris=${(node.geometry.index ? node.geometry.index.count : node.geometry.attributes.position.count) / 3}` : "";
		console.log(`${"  ".repeat(depth)}${node.name || "(unnamed)"} <${kind}>${tris}${mats}`);
	});
	for (const clip of root.animations)
	{
		const targets = [...new Set(clip.tracks.map((t) => t.name.split(".")[0]))];
		console.log(`  clip "${clip.name}" ${clip.duration.toFixed(3)}s (${(clip.duration * 35).toFixed(1)} tics) targets: ${targets.join(", ")}`);
	}
}
