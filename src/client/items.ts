// Draws the map's items: each class's model from MODELDEF, picked by the sprite and frame of its
// Spawn state, as GZDoom does for actors. Taken items are hidden until the server says they're back.
// With the ROTATING flag in its Model block, an item spins (one turn every two seconds).
// An item class with no model shows as a magenta wire box of its Radius and Height, so a mapper
// can still see where it is.
import * as THREE from "three";
import { ClassInfo } from "../shared/defs/compile";
import { frameKey, ModelDef } from "../shared/defs/modeldef";
import { itemSize, MapItem } from "../shared/game/items";
import { GameDefs, materialOverrides, modelUrl } from "./defs-loader";
import { ModelLibrary } from "./models";

const DEG = Math.PI / 180;
const SPIN = Math.PI;

export class ItemsView
{
	private readonly roots: THREE.Object3D[] = [];
	private readonly spinning = new Set<THREE.Object3D>();
	private readonly group = new THREE.Group();

	constructor(scene: THREE.Scene, library: ModelLibrary, defs: GameDefs, readonly items: readonly MapItem[])
	{
		scene.add(this.group);
		for (const item of items)
		{
			const root = new THREE.Group();
			root.position.set(item.x, item.y, item.z);
			root.rotation.y = item.yaw;
			this.group.add(root);
			this.roots.push(root);

			const found = spawnModel(defs, item.info);
			if (!found)
			{
				const { radius, height } = itemSize(item.info);
				const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(radius * 2, height, radius * 2)), new THREE.LineBasicMaterial({ color: 0xff00ff }));
				box.position.y = height / 2;
				root.add(box);
				continue;
			}
			const { def, index } = found;
			if ([...def.flags].some((flag) => flag.toUpperCase() === "ROTATING"))
				this.spinning.add(root);
			void library.instantiate(modelUrl(def, index), materialOverrides(defs, def)).then((model) =>
			{
				const holder = new THREE.Group();
				holder.position.set(...def.offset);
				holder.scale.set(...def.scale);
				holder.rotation.set(def.pitchOffset * DEG, def.angleOffset * DEG, def.rollOffset * DEG, "YXZ");
				holder.add(model.root);
				root.add(holder);
			});
		}
	}

	/** Shows everything but the taken items. */
	setTaken(taken: readonly number[]): void
	{
		const hidden = new Set(taken);
		this.roots.forEach((root, id) => { root.visible = !hidden.has(id); });
	}

	update(dt: number): void
	{
		for (const root of this.spinning)
			root.rotation.y += SPIN * dt;
	}

	dispose(): void
	{
		this.group.removeFromParent();
	}
}

/** The Model block and model for the first frame of the class's Spawn state, if MODELDEF has one. */
export function spawnModel(defs: GameDefs, info: ClassInfo): { def: ModelDef; index: number } | null
{
	const spawn = info.labels.get("spawn");
	const state = spawn === undefined || spawn < 0 ? undefined : info.states[spawn];
	if (!state)
		return null;
	const key = frameKey(state.sprite, state.frame);
	for (const def of defs.models)
	{
		if (def.className.toLowerCase() !== info.name.toLowerCase())
			continue;
		const binding = def.frames.get(key);
		if (binding && binding.modelIndex >= 0 && def.models.has(binding.modelIndex))
			return { def, index: binding.modelIndex };
	}
	return null;
}
