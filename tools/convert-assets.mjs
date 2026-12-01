// Turns the CC0 packs in graphics/ into the .glb files and map textures the game loads.
// Reads straight out of the zips so graphics/ stays exactly as downloaded.
// `node tools/convert-assets.mjs textures` does only the map textures.
import "./node-three-shims.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";

const projectRoot = join(dirname(new URL(import.meta.url).pathname), "..");
const outRoot = join(projectRoot, "public/game/models");
const textureRoot = join(projectRoot, "public/game/textures");
const onlyTextures = process.argv[2] === "textures";
const manifest = JSON.parse(readFileSync(join(projectRoot, "tools/asset-manifest.json"), "utf8"));

function zipEntryPath(pack, file)
{
	return pack.root ? `${pack.root}/${file}` : file;
}

function readFromZip(pack, file)
{
	return execFileSync("unzip", ["-p", join(projectRoot, pack.zip), zipEntryPath(pack, file)], { maxBuffer: 64 << 20 });
}

function listZip(pack, prefix)
{
	const entries = execFileSync("unzip", ["-Z1", join(projectRoot, pack.zip)], { encoding: "utf8" }).split("\n");
	const full = zipEntryPath(pack, prefix);
	return entries.filter((e) => e.startsWith(full) && !e.endsWith("/")).map((e) => e.slice(full.length));
}

function writeOut(relative, data, root = outRoot)
{
	const target = join(root, relative);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, data);
}

// Clips come out of Blender as "Armature|Fire"; MODELDEF refers to them as plain "Fire".
// Some files also carry a duplicate clip on the mesh itself, which we drop.
function cleanClips(clips)
{
	const byName = new Map();
	for (const clip of clips)
	{
		const name = clip.name.split("|").pop().trim();
		const existing = byName.get(name);
		if (!existing || clip.tracks.length > existing.tracks.length)
		{
			clip.name = name;
			byName.set(name, clip);
		}
	}
	return [...byName.values()];
}

// The 2018 clips also move the whole gun (the armature and its root bone), tuned for that pack's
// own camera. We want DECORATE (A_WeaponOffset/A_WeaponRotate) in charge of whole-gun motion,
// so only the moving parts' bones keep their tracks: bolt handle, slide, hammer, shells, mags.
function stripRootMotion(root, clips)
{
	const rootNames = new Set();
	root.traverse((node) =>
	{
		if (!node.isSkinnedMesh)
			return;
		for (const bone of node.skeleton.bones)
		{
			if (bone.parent && !bone.parent.isBone)
			{
				rootNames.add(bone.name);
				rootNames.add(bone.parent.name);
			}
		}
	});
	for (const clip of clips)
		clip.tracks = clip.tracks.filter((track) => !rootNames.has(track.name.split(".")[0]));
	return [...rootNames];
}

// Blender exports linear colors but FBXLoader treats them as sRGB, so they come out nearly black.
function fixMaterials(root, linearColors)
{
	root.traverse((node) =>
	{
		if (!node.isMesh)
			return;

		const replace = (old) =>
		{
			const color = old.color ? old.color.clone() : new THREE.Color(1, 1, 1);
			if (linearColors)
				color.convertLinearToSRGB();
			return new THREE.MeshStandardMaterial({ name: old.name, color, roughness: 1, metalness: 0 });
		};
		node.material = Array.isArray(node.material) ? node.material.map(replace) : replace(node.material);
	});
}

// FBX meshes come split into dozens of runs of faces per material (87 on the AWM), and every run
// is a draw call. Sorting faces by material leaves one run per material.
function mergeMaterialGroups(root)
{
	root.traverse((node) =>
	{
		const geometry = node.geometry;
		if (!node.isMesh || !geometry || geometry.groups.length <= 1)
			return;

		const order = [...geometry.groups].sort((a, b) => a.materialIndex - b.materialIndex);
		const groups = [];
		const pushGroup = (start, count, materialIndex) =>
		{
			const last = groups[groups.length - 1];
			if (last && last.materialIndex === materialIndex)
				last.count += count;
			else
				groups.push({ start, count, materialIndex });
		};

		if (geometry.index)
		{
			const source = geometry.index.array;
			const target = new source.constructor(source.length);
			let cursor = 0;
			for (const group of order)
			{
				target.set(source.subarray(group.start, group.start + group.count), cursor);
				pushGroup(cursor, group.count, group.materialIndex);
				cursor += group.count;
			}
			geometry.setIndex(new THREE.BufferAttribute(target, 1));
		}
		else
		{
			for (const [name, attribute] of Object.entries(geometry.attributes))
			{
				const size = attribute.itemSize;
				const target = new attribute.array.constructor(attribute.array.length);
				let cursor = 0;
				for (const group of order)
				{
					target.set(attribute.array.subarray(group.start * size, (group.start + group.count) * size), cursor * size);
					cursor += group.count;
				}
				geometry.setAttribute(name, new THREE.BufferAttribute(target, size, attribute.normalized));
			}
			let cursor = 0;
			for (const group of order)
			{
				pushGroup(cursor, group.count, group.materialIndex);
				cursor += group.count;
			}
		}

		geometry.clearGroups();
		for (const group of groups)
			geometry.addGroup(group.start, group.count, group.materialIndex);
	});
}

// Normalize so every gun is in meters, centered, muzzle toward -Z.
function normalize(root, entry)
{
	const [rx, ry, rz] = entry.rotate.map(THREE.MathUtils.degToRad);
	root.rotation.set(rx, ry, rz);
	root.updateMatrixWorld(true);

	const box = new THREE.Box3().setFromObject(root);
	const size = box.getSize(new THREE.Vector3());
	const scale = entry.length / Math.max(size.x, size.y, size.z);
	const center = box.getCenter(new THREE.Vector3());

	const wrapper = new THREE.Group();
	wrapper.name = entry.out.split("/").pop().replace(".glb", "");
	root.position.sub(center);
	const scaler = new THREE.Group();
	scaler.scale.setScalar(scale);
	scaler.add(root);
	wrapper.add(scaler);
	return { wrapper, size: size.multiplyScalar(scale) };
}

async function exportGlb(scene, clips)
{
	const result = await new GLTFExporter().parseAsync(scene, { binary: true, animations: clips, onlyVisible: false });
	return Buffer.from(result);
}

function countGroups(root)
{
	let total = 0;
	root.traverse((node) => { if (node.isMesh) total += Math.max(1, node.geometry.groups.length); });
	return total;
}

const credits = [];

for (const entry of onlyTextures ? [] : manifest.fbx)
{
	const pack = manifest.packs[entry.pack];
	const data = readFromZip(pack, entry.file);
	const silenceWarnings = console.warn;
	console.warn = () => {};
	const root = new FBXLoader().parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), "");
	console.warn = silenceWarnings;

	fixMaterials(root, pack.linearColors);
	const groupsBefore = countGroups(root);
	mergeMaterialGroups(root);
	const clips = cleanClips(root.animations);
	if (pack.stripRootMotion)
		stripRootMotion(root, clips);
	const { wrapper, size } = normalize(root, entry);
	writeOut(entry.out, await exportGlb(wrapper, clips));

	const clipInfo = clips.map((c) => `${c.name} (${(c.duration * 35).toFixed(1)} tics: ${[...new Set(c.tracks.map((t) => t.name.split(".")[0]))].join("/")})`).join(", ") || "none";
	console.log(`${entry.out}: ${size.toArray().map((v) => v.toFixed(2)).join(" x ")} m, draw groups ${groupsBefore} -> ${countGroups(root)}, clips: ${clipInfo}`);
	credits.push({ out: entry.out, source: `${pack.root}/${entry.file}`, author: pack.author, license: pack.license });
}

// The packs ship 512px PNGs. Small effect sprites don't need that much, and smaller textures save
// memory on low-end GPUs; each entry picks its own size.
for (const entry of onlyTextures ? [] : manifest.images ?? [])
{
	const pack = manifest.packs[entry.pack];
	const resized = execFileSync("magick", ["png:-", "-resize", `${entry.size}x${entry.size}`, "-strip", "png:-"], { input: readFromZip(pack, entry.file), maxBuffer: 64 << 20 });
	writeOut(entry.out, resized);
	credits.push({ out: entry.out, source: zipEntryPath(pack, entry.file), author: pack.author, license: pack.license });
	console.log(`${entry.out}: ${entry.size}px from ${entry.file}`);
}

for (const entry of onlyTextures ? [] : manifest.copy)
{
	const pack = manifest.packs[entry.pack];
	const files = entry.glob ? listZip(pack, entry.glob).map((f) => [entry.glob + f, entry.out + f]) : [[entry.file, entry.out]];
	for (const [source, out] of files)
	{
		writeOut(out, readFromZip(pack, source));
		credits.push({ out, source: zipEntryPath(pack, source), author: pack.author, license: pack.license });
	}
	console.log(`${entry.out}: copied ${files.length} file(s)`);
}

if (!onlyTextures)
	writeOut("CREDITS.json", JSON.stringify(credits, null, "\t") + "\n");

// Map materials for TrenchBroom (and the game, once it draws textures). A glob keeps the pack's
// folders, lowercased: PNG/Dark/texture_01.png becomes prototype/dark/texture_01.png, which maps
// call "prototype/dark/texture_01".
const textureCredits = [];
for (const entry of manifest.textures ?? [])
{
	const pack = manifest.packs[entry.pack];
	const files = entry.glob
		? listZip(pack, entry.glob).filter((f) => f.endsWith(".png")).map((f) => [entry.glob + f, entry.out + f.toLowerCase()])
		: [[entry.file, entry.out]];
	for (const [source, out] of files)
	{
		const resized = execFileSync("magick", ["png:-", "-resize", `${entry.size}x${entry.size}`, "-strip", "png:-"], { input: readFromZip(pack, source), maxBuffer: 64 << 20 });
		writeOut(out, resized, textureRoot);
		textureCredits.push({ out, source: zipEntryPath(pack, source), author: pack.author, license: pack.license });
	}
	console.log(`textures/${entry.out}: ${files.length} file(s) at ${entry.size}px`);
}
writeOut("CREDITS.json", JSON.stringify(textureCredits, null, "\t") + "\n", textureRoot);
