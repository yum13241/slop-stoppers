// Still pictures of models for menus: each class's Spawn-frame model (its pickup look) from
// MODELDEF, drawn once into an image. The model is shown upright from its right side, the way it was
// built (y up, forward along -z, as MODELDEF expects of weapons), so MODELDEF's Offset and angle
// offsets, which place it on the floor, are left out; its Scale and Material colors are kept.
// Drawn with the game's own renderer into an offscreen target, so menus don't need a second WebGL
// context.
import * as THREE from "three";
import { ClassInfo } from "../shared/defs/compile";
import { GameDefs, materialOverrides, modelUrl } from "./defs-loader";
import { spawnModel } from "./items";
import { ModelLibrary } from "./models";

/** Pixels; drawn at twice this and scaled down, which smooths the edges. */
const WIDTH = 192;
const HEIGHT = 96;
const MARGIN = 1.1;

/** Class name (lowercase) to an image URL, for the classes that have a model. */
export async function renderPreviews(renderer: THREE.WebGLRenderer, library: ModelLibrary, defs: GameDefs, classes: readonly ClassInfo[]): Promise<Map<string, string>>
{
	const previews = new Map<string, string>();
	const width = WIDTH * 2;
	const height = HEIGHT * 2;
	const target = new THREE.WebGLRenderTarget(width, height);
	target.texture.colorSpace = THREE.SRGBColorSpace;
	const scene = new THREE.Scene();
	scene.add(new THREE.HemisphereLight(0xdfefff, 0x5a6048, 1.8));
	const sun = new THREE.DirectionalLight(0xfff2dd, 1.6);
	sun.position.set(2, 3, 1);
	scene.add(sun);
	const camera = new THREE.OrthographicCamera();
	const pixels = new Uint8Array(width * height * 4);
	const full = Object.assign(document.createElement("canvas"), { width, height });
	const small = Object.assign(document.createElement("canvas"), { width: WIDTH, height: HEIGHT });

	for (const info of classes)
	{
		const found = spawnModel(defs, info);
		if (!found)
			continue;
		let model: THREE.Object3D;
		try
		{
			model = (await library.instantiate(modelUrl(found.def, found.index), materialOverrides(defs, found.def))).root;
		}
		catch (error)
		{
			console.warn(`${info.name}: no preview: ${(error as Error).message}`);
			continue;
		}
		const holder = new THREE.Group();
		holder.scale.set(...found.def.scale);
		holder.add(model);
		scene.add(holder);
		holder.updateMatrixWorld(true);
		const box = new THREE.Box3().setFromObject(holder);
		const center = box.getCenter(new THREE.Vector3());
		const size = box.getSize(new THREE.Vector3());
		// Looking at its right side (from +x): z across the picture, y up it.
		const halfWidth = Math.max(size.z / 2, (size.y / 2) * (width / height)) * MARGIN;
		const halfHeight = halfWidth * (height / width);
		Object.assign(camera, { left: -halfWidth, right: halfWidth, top: halfHeight, bottom: -halfHeight, near: 0.01, far: size.x + 2 });
		camera.position.set(center.x + size.x / 2 + 1, center.y, center.z);
		camera.lookAt(center);
		camera.updateProjectionMatrix();

		const previousTarget = renderer.getRenderTarget();
		const previousColor = renderer.getClearColor(new THREE.Color());
		const previousAlpha = renderer.getClearAlpha();
		renderer.setRenderTarget(target);
		renderer.setClearColor(0x000000, 0);
		renderer.clear();
		renderer.render(scene, camera);
		renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
		renderer.setRenderTarget(previousTarget);
		renderer.setClearColor(previousColor, previousAlpha);
		scene.remove(holder);

		// WebGL's rows go bottom to top.
		const image = new ImageData(width, height);
		const row = width * 4;
		for (let y = 0; y < height; y++)
			image.data.set(pixels.subarray((height - 1 - y) * row, (height - y) * row), y * row);
		full.getContext("2d")!.putImageData(image, 0, 0);
		const context = small.getContext("2d")!;
		context.clearRect(0, 0, WIDTH, HEIGHT);
		context.drawImage(full, 0, 0, WIDTH, HEIGHT);
		previews.set(info.name.toLowerCase(), small.toDataURL());
	}
	target.dispose();
	return previews;
}
