// Asset check page (?gallery): every converted model, side view, muzzles should point right (-Z).
import * as THREE from "three";
import { ModelLibrary, type ModelInstance } from "./models";
import { loadGameDefs, materialOverrides } from "./defs-loader";

const weapons = ["1911", "awm", "sks", "ak47", "doubleshotgun", "mp40", "famas"];
const characters = "abcdefghijklmnopqr".split("").map((c) => `character-${c}`);

export async function startGallery(): Promise<void>
{
	const canvas = document.getElementById("view") as HTMLCanvasElement;
	const labels = document.getElementById("labels")!;
	const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
	renderer.setPixelRatio(Math.min(devicePixelRatio, 2));

	const scene = new THREE.Scene();
	scene.background = new THREE.Color(0x2a2f3a);
	scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 2.2));
	const sun = new THREE.DirectionalLight(0xffffff, 1.6);
	sun.position.set(3, 5, 2);
	scene.add(sun);

	// Looking down -X so that -Z (our "forward") is screen-right.
	const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
	camera.position.set(9, 0.6, -1.6);
	camera.lookAt(0, 0.6, -1.6);

	const library = new ModelLibrary();
	const defs = await loadGameDefs();
	const animated: ModelInstance[] = [];
	const tagged: { object: THREE.Object3D; text: string }[] = [];

	for (const [i, name] of weapons.entries())
	{
		const model = defs.models.find((m) => [...m.models.values()].includes(`${name}.glb`));
		const instance = await library.instantiate(`/game/models/weapons/${name}.glb`, materialOverrides(defs, model));
		instance.root.position.set(0, 2.2 - (i % 4) * 0.55, -0.6 - Math.floor(i / 4) * 1.6);
		scene.add(instance.root);
		const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -0.18, 0), 0.25, 0xff4040);
		instance.root.add(arrow);
		tagged.push({ object: instance.root, text: `${name}${instance.clips.size ? ` [${[...instance.clips.keys()].join(", ")}]` : ""}` });

		if (instance.mixer)
		{
			animated.push(instance);
			cycleClips(instance);
		}
	}

	for (const [i, name] of characters.entries())
	{
		const instance = await library.instantiate(`/game/models/players/${name}.glb`);
		instance.root.position.set(0, -0.55, 1.4 - i * 0.24);
		instance.root.scale.setScalar(0.22);
		instance.root.rotation.y = Math.PI / 2;
		scene.add(instance.root);
		const walk = instance.clips.get(i % 2 ? "walk" : "holding-both-shoot");
		if (instance.mixer && walk)
		{
			instance.mixer.clipAction(walk).play();
			animated.push(instance);
		}
	}

	for (const [i, name] of ["grenade", "crate"].entries())
	{
		const instance = await library.instantiate(`/game/models/pickups/${name}.glb`);
		instance.root.position.set(0, 0.05 - i * 0.4, -5.2);
		instance.root.scale.setScalar(0.6);
		scene.add(instance.root);
		tagged.push({ object: instance.root, text: name });
	}

	for (const { text } of tagged)
		labels.appendChild(document.createElement("div")).textContent = text;

	let last = performance.now();
	const projected = new THREE.Vector3();
	renderer.setAnimationLoop(() =>
	{
		const width = innerWidth, height = innerHeight;
		if (canvas.width !== Math.floor(width * renderer.getPixelRatio()))
		{
			renderer.setSize(width, height, false);
			camera.aspect = width / height;
			camera.updateProjectionMatrix();
		}

		const now = performance.now();
		const dt = (now - last) / 1000;
		last = now;
		for (const instance of animated)
			instance.mixer!.update(dt);
		renderer.render(scene, camera);

		tagged.forEach(({ object }, i) =>
		{
			projected.setFromMatrixPosition(object.matrixWorld).project(camera);
			const label = labels.children[i] as HTMLElement;
			label.style.left = `${(projected.x * 0.5 + 0.5) * width}px`;
			label.style.top = `${(-projected.y * 0.5 + 0.5) * height + 28}px`;
		});
	});
}

function cycleClips(instance: ModelInstance): void
{
	const names = [...instance.clips.keys()];
	let index = 0;
	const playNext = () =>
	{
		const clip = instance.clips.get(names[index++ % names.length]!)!;
		instance.mixer!.stopAllAction();
		const action = instance.mixer!.clipAction(clip);
		action.setLoop(THREE.LoopOnce, 1);
		action.clampWhenFinished = true;
		action.reset().play();
	};
	instance.mixer!.addEventListener("finished", () => setTimeout(playNext, 400));
	playNext();
}
