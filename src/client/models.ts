import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";

export interface ModelInstance
{
	root: THREE.Object3D;
	mixer: THREE.AnimationMixer | null;
	clips: Map<string, THREE.AnimationClip>;
	/** Puts every node back where the file had it. (skeleton.pose() is wrong under our normalizing parents.) */
	resetPose(): void;
}

/** Material name -> color, so assets from different packs can share one palette. */
export type MaterialOverrides = ReadonlyMap<string, THREE.Color>;

// Lambert is the cheapest lit material three.js has; the HD 7340 and HD 405 need every bit.
function toLambert(material: THREE.Material, overrides: MaterialOverrides | undefined): THREE.Material
{
	const source = material as THREE.MeshStandardMaterial;
	const lambert = new THREE.MeshLambertMaterial({
		name: source.name,
		color: overrides?.get(source.name) ?? source.color ?? new THREE.Color(1, 1, 1),
		map: source.map ?? null,
		transparent: source.transparent,
		alphaTest: source.alphaTest,
	});
	return lambert;
}

export class ModelLibrary
{
	private readonly loader = new GLTFLoader();
	private readonly cache = new Map<string, Promise<GLTF>>();
	// Changes on clear() so re-converted models aren't served from the browser cache either.
	private version = Date.now();

	/** Forget loaded models, so the next instantiate() fetches the files again (R in the range). */
	clear(): void
	{
		this.cache.clear();
		this.version = Date.now();
	}

	load(url: string): Promise<GLTF>
	{
		let pending = this.cache.get(url);
		if (!pending)
		{
			pending = this.loader.loadAsync(`${url}?v=${this.version}`);
			this.cache.set(url, pending);
		}
		return pending;
	}

	async instantiate(url: string, overrides?: MaterialOverrides): Promise<ModelInstance>
	{
		const gltf = await this.load(url);
		const root = cloneSkinned(gltf.scene);
		const converted = new Map<THREE.Material, THREE.Material>();

		root.traverse((node) =>
		{
			const mesh = node as THREE.Mesh;
			if (!mesh.isMesh)
				return;

			// Skinned guns animate their bones outside the bind-pose box, so culling them pops parts out of view.
			mesh.frustumCulled = !(mesh as THREE.SkinnedMesh).isSkinnedMesh;
			const swap = (m: THREE.Material) =>
			{
				let result = converted.get(m);
				if (!result)
				{
					result = toLambert(m, overrides);
					converted.set(m, result);
				}
				return result;
			};
			mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
		});

		const clips = new Map(gltf.animations.map((clip) => [clip.name, clip]));
		const mixer = gltf.animations.length > 0 ? new THREE.AnimationMixer(root) : null;
		const rest: [THREE.Object3D, THREE.Vector3, THREE.Quaternion, THREE.Vector3][] = [];
		root.traverse((node) => rest.push([node, node.position.clone(), node.quaternion.clone(), node.scale.clone()]));
		const resetPose = () =>
		{
			for (const [node, position, quaternion, scale] of rest)
			{
				node.position.copy(position);
				node.quaternion.copy(quaternion);
				node.scale.copy(scale);
			}
		};
		return { root, mixer, clips, resetPose };
	}
}
