// Draws the first-person weapon from the sim's weapon sprite: MODELDEF picks the model and clip
// for the current sprite+frame, and the sprite's position/rotation move it around like GZDoom
// moves a HUD sprite (A_Raise/A_Lower, A_WeaponOffset), plus our A_WeaponRotate.
import * as THREE from "three";
import { ClassInfo, CompiledState } from "../shared/defs/compile";
import { findBinding, FrameBinding, ModelDef } from "../shared/defs/modeldef";
import { PSprite, TICRATE, WEAPON_TOP, WeaponUser } from "../shared/sim/weapons";
import { GameDefs, materialOverrides, modelUrl } from "./defs-loader";
import { ModelInstance, ModelLibrary } from "./models";

/** Doom HUD units to meters in front of the camera. Tuned by eye. */
const UNIT = 0.004;
const DEG = Math.PI / 180;

/** Quake 2's "hand" setting. MODELDEF placements are written for center; the others shift and mirror. */
export type Hand = "center" | "right" | "left";
const HAND_SHIFT: Record<Hand, number> = { center: 0, right: 0.1, left: -0.1 };

interface Snapshot
{
	x: number;
	y: number;
	pitch: number;
	yaw: number;
	roll: number;
}

interface PlayingClip
{
	action: THREE.AnimationAction;
	/** Sim tic the clip started on, and the clip tic it started from. */
	startedOn: number;
	startTic: number;
	speed: number;
}

interface Slot
{
	def: ModelDef;
	instance: ModelInstance;
	holder: THREE.Group;
	/** The barrel's end, in the holder's own coordinates, for tracers. */
	muzzle: THREE.Vector3;
	clip: string;
	playing: PlayingClip | null;
}

function snapshot(sprite: PSprite): Snapshot
{
	return { x: sprite.x, y: sprite.y, pitch: sprite.pitch, yaw: sprite.yaw, roll: sprite.roll };
}

// Guns are normalized so the muzzle faces -Z; the muzzle is the middle of the front-most vertices.
function findMuzzle(root: THREE.Object3D): THREE.Vector3
{
	root.updateMatrixWorld(true);
	const points: THREE.Vector3[] = [];
	root.traverse((node) =>
	{
		const mesh = node as THREE.Mesh;
		if (!mesh.isMesh)
			return;
		const positions = mesh.geometry.attributes.position!;
		for (let i = 0; i < positions.count; i++)
			points.push(new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld));
	});
	if (points.length === 0)
		return new THREE.Vector3();

	let minZ = Infinity, maxZ = -Infinity;
	for (const p of points)
	{
		minZ = Math.min(minZ, p.z);
		maxZ = Math.max(maxZ, p.z);
	}
	const front = points.filter((p) => p.z <= minZ + (maxZ - minZ) * 0.03);
	const muzzle = front.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(front.length);
	muzzle.z = minZ;
	return muzzle;
}

export class Viewmodel
{
	readonly scene = new THREE.Scene();
	readonly camera = new THREE.PerspectiveCamera(54, 1, 0.01, 10);
	hand: Hand = "center";

	private readonly anchor = new THREE.Group();
	private readonly slots = new Map<string, Promise<Slot>>();
	private readonly loaded = new Map<string, Slot>();
	private shown: Slot | null = null;
	private previous: Snapshot | null = null;
	private current: Snapshot | null = null;
	private flash = 0;
	private readonly flashLight = new THREE.PointLight(0xffc070, 0, 1.5);

	constructor(private defs: GameDefs, private readonly library: ModelLibrary)
	{
		this.scene.add(new THREE.HemisphereLight(0xffffff, 0x50505a, 2.0));
		const key = new THREE.DirectionalLight(0xffffff, 1.4);
		key.position.set(-1, 2, 1);
		this.scene.add(key);
		this.scene.add(this.camera);
		this.camera.add(this.anchor);
		this.flashLight.position.set(0, -0.05, -0.6);
		this.camera.add(this.flashLight);
	}

	setDefs(defs: GameDefs): void
	{
		this.defs = defs;
		this.slots.clear();
		for (const slot of this.loaded.values())
			slot.holder.removeFromParent();
		this.loaded.clear();
		this.shown = null;
	}

	/**
	 * Call once per sim tic, after the sim ticked. Clips start here, on the exact tic their frame
	 * starts, so a slow frame can't skip through a clip, and every state the sim passed through
	 * counts, even ones it left in the same tic.
	 */
	afterTic(user: WeaponUser): void
	{
		this.previous = this.current ?? snapshot(user.psprite);
		this.current = snapshot(user.psprite);

		for (const { weapon, state } of user.entered.splice(0))
		{
			const found = this.bindingFor(weapon, state, user.psprite);
			if (!found || found.binding.modelIndex === -1)
				continue;
			const slot = this.slotFor(found.def, found.binding.modelIndex);
			if (slot)
				this.applyClip(slot, found.binding, user.tics);
		}
	}

	muzzleFlash(): void
	{
		this.flash = 1;
	}

	/**
	 * Where a tracer should start in the world so that it appears to leave the gun's barrel.
	 * The gun is drawn by its own camera, so we go through screen space: find the muzzle on screen,
	 * then put a point the same distance out along that screen position in the world camera.
	 */
	muzzleInWorld(worldCamera: THREE.Camera): THREE.Vector3 | null
	{
		if (!this.shown)
			return null;
		this.camera.updateMatrixWorld(true);
		const local = this.shown.muzzle.clone().applyMatrix4(this.shown.holder.matrixWorld);
		const distance = local.length();
		const ndc = local.project(this.camera);
		const direction = new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(worldCamera).sub(worldCamera.position).normalize();
		return worldCamera.position.clone().addScaledVector(direction, distance);
	}

	/** alpha = how far we are between the last tic and the next one (0..1). */
	update(user: WeaponUser, alpha: number, dt: number, bob: { x: number; y: number }): void
	{
		const found = user.ready && user.psprite.state ? this.bindingFor(user.ready.info, user.psprite.state, user.psprite) : null;
		this.show(found && found.binding.modelIndex !== -1 ? this.slotFor(found.def, found.binding.modelIndex) : null);

		const playing = this.shown?.playing;
		if (playing)
		{
			const clipTics = playing.startTic + (user.tics - playing.startedOn + alpha) * playing.speed;
			playing.action.time = Math.min(clipTics / TICRATE, playing.action.getClip().duration - 1e-4);
			this.shown!.instance.mixer!.update(0);
		}

		if (this.shown)
		{
			const { def } = this.shown;
			this.shown.holder.position.set(...(this.hand === "center" && def.centerOffset ? def.centerOffset : def.offset));
		}

		const a = this.previous, b = this.current;
		if (a && b)
		{
			const lerp = (p: number, q: number) => p + (q - p) * alpha;
			// Left-handed mirrors the whole gun, including sideways offsets and turns from DECORATE.
			const side = this.hand === "left" ? -1 : 1;
			const drop = (lerp(a.y, b.y) - WEAPON_TOP) * UNIT;
			this.anchor.scale.x = side;
			this.anchor.position.set(HAND_SHIFT[this.hand] + side * (lerp(a.x, b.x) * UNIT + bob.x), -drop + bob.y, 0);
			// Lowering also tips the gun forward a bit so it reads as "put away", not "slid down".
			this.anchor.rotation.set(lerp(a.pitch, b.pitch) * DEG - drop * 1.2, side * lerp(a.yaw, b.yaw) * DEG, side * lerp(a.roll, b.roll) * DEG, "YXZ");
		}

		this.flash = Math.max(0, this.flash - dt * 14);
		this.flashLight.intensity = this.flash * 3;
	}

	private bindingFor(weapon: ClassInfo, state: CompiledState, sprite: PSprite)
	{
		// "####"/"#" keep the previous sprite/frame; at this point the sim has already resolved them.
		const spriteName = state.sprite === "####" || state.sprite === "----" ? sprite.sprite : state.sprite;
		const frame = state.frame === "#" ? sprite.frame : state.frame;
		return findBinding(this.defs.models, weapon.name, spriteName, frame);
	}

	private show(slot: Slot | null): void
	{
		if (this.shown === slot)
			return;
		this.shown?.holder.removeFromParent();
		this.shown = slot;
		if (slot)
			this.anchor.add(slot.holder);
	}

	private slotFor(def: ModelDef, index: number): Slot | null
	{
		const key = `${def.file}:${def.line}:${index}`;
		const ready = this.loaded.get(key);
		if (ready)
			return ready;
		if (!this.slots.has(key))
		{
			this.slots.set(key, this.library.instantiate(modelUrl(def, index), materialOverrides(this.defs, def)).then((instance) =>
			{
				const holder = new THREE.Group();
				holder.add(instance.root);
				const muzzle = findMuzzle(holder);
				holder.position.set(...def.offset);
				holder.scale.set(...def.scale);
				holder.rotation.set(def.pitchOffset * DEG, def.angleOffset * DEG, def.rollOffset * DEG, "YXZ");
				const slot: Slot = { def, instance, holder, muzzle, clip: "", playing: null };
				this.loaded.set(key, slot);
				return slot;
			}));
		}
		return null;
	}

	private applyClip(slot: Slot, binding: FrameBinding, tic: number): void
	{
		const mixer = slot.instance.mixer;
		if (!mixer)
			return;

		if (binding.clip === "")
		{
			if (slot.clip !== "")
			{
				mixer.stopAllAction();
				slot.instance.resetPose();
				slot.clip = "";
				slot.playing = null;
			}
			return;
		}

		// Same clip as the previous frame: keep going (even if it already finished and is holding its last pose).
		if (slot.clip === binding.clip)
			return;

		const clip = slot.instance.clips.get(binding.clip);
		if (!clip)
		{
			console.warn(`modeldef.txt:${binding.line}: model has no clip "${binding.clip}" (has: ${[...slot.instance.clips.keys()].join(", ")})`);
			return;
		}

		mixer.stopAllAction();
		slot.instance.resetPose();
		const action = mixer.clipAction(clip);
		action.reset();
		action.setLoop(THREE.LoopOnce, 1);
		action.clampWhenFinished = true;
		// Time is set from sim tics every frame; the mixer itself never advances it.
		action.timeScale = 0;
		action.play();
		slot.clip = binding.clip;
		slot.playing = { action, startedOn: tic, startTic: binding.startTic, speed: binding.speed };
	}
}
