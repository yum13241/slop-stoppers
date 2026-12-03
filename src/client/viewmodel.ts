// Draws the first-person weapon from the sim's weapon sprite: MODELDEF picks the model and clip
// for the current sprite+frame, and the sprite's position/rotation move it around like UZDoom
// moves a HUD sprite (A_Raise/A_Lower, A_WeaponOffset, A_OverlayRotate), plus our A_WeaponPose's
// depth and turns.
import * as THREE from "three";
import { ClassInfo, CompiledState } from "../shared/defs/compile";
import { findBinding, FrameBinding, ModelDef } from "../shared/defs/modeldef";
import { PSprite, TICRATE, WEAPON_TOP, WeaponUser } from "../shared/sim/weapons";
import { GameDefs, gameUrl, materialOverrides, modelUrl } from "./defs-loader";
import { ModelInstance, ModelLibrary } from "./models";

/** Doom HUD units to meters in front of the camera. Tuned by eye. */
const UNIT = 0.004;
const DEG = Math.PI / 180;
/** Where the muzzle flash light sits, in camera space (meters); x follows the muzzle that fired. */
const FLASH_LIGHT = new THREE.Vector3(0, -0.05, -0.6);

/** Quake 2's "hand" setting. MODELDEF placements are written for center; the others shift and mirror. */
export type Hand = "center" | "right" | "left";
const HAND_SHIFT: Record<Hand, number> = { center: 0, right: 0.1, left: -0.1 };

interface Snapshot
{
	x: number;
	y: number;
	z: number;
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
	/** A FrameIndex pose: the clip stays at this time (seconds). */
	heldAt: number | null;
	/** A FrameIndex Blend: the clip moves from one time to heldAt over a frame's tics. */
	blend: { from: number; startedOn: number; tics: number } | null;
}

interface Slot
{
	def: ModelDef;
	instance: ModelInstance;
	holder: THREE.Group;
	/** Each barrel's end, in the holder's own coordinates (MODELDEF Muzzle lines, or found from the model). */
	muzzles: THREE.Vector3[];
	/** How lit up each muzzle is: 1 when it fires, fading out over a couple of tics. */
	glow: number[];
	/** Fired since the last frame: shown at full strength once before it starts fading, so slow machines see it too. */
	fresh: boolean[];
	/** One MuzzleFlash image per muzzle, if the model has one. */
	flashes: THREE.Sprite[];
	clip: string;
	playing: PlayingClip | null;
}

function snapshot(sprite: PSprite): Snapshot
{
	return { x: sprite.x, y: sprite.y, z: sprite.z, pitch: sprite.pitch, yaw: sprite.yaw, roll: sprite.roll };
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
	private readonly flashLight = new THREE.PointLight(0xffc070, 0, 1.5);
	private readonly flashTextures = new Map<string, THREE.Texture>();

	constructor(private defs: GameDefs, private readonly library: ModelLibrary)
	{
		this.scene.add(new THREE.HemisphereLight(0xffffff, 0x50505a, 2.0));
		const key = new THREE.DirectionalLight(0xffffff, 1.4);
		key.position.set(-1, 2, 1);
		this.scene.add(key);
		this.scene.add(this.camera);
		this.camera.add(this.anchor);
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
		this.flashTextures.clear();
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
				this.applyClip(slot, found.binding, user.tics, typeof state.tics === "number" && state.tics > 0 ? state.tics : 1);
		}
	}

	/**
	 * A shot left the gun. rounds says which rounds of the clip it used (see the sim's flash
	 * event); round N comes out of muzzle N mod the number of muzzles. Without it, all of them.
	 */
	muzzleFlash(rounds?: number[]): void
	{
		const slot = this.shown;
		if (!slot)
			return;
		const fired = rounds ? rounds.map((round) => round % slot.muzzles.length) : slot.muzzles.map((_, i) => i);
		for (const index of fired)
		{
			slot.glow[index] = 1;
			slot.fresh[index] = true;
			const sprite = slot.flashes[index];
			if (sprite)
				sprite.material.rotation = Math.random() * Math.PI * 2;
		}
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
		const local = this.shown.muzzles[0]!.clone().applyMatrix4(this.shown.holder.matrixWorld);
		const distance = local.length();
		const ndc = local.project(this.camera);
		const direction = new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(worldCamera).sub(worldCamera.position).normalize();
		return worldCamera.position.clone().addScaledVector(direction, distance);
	}

	/** alpha = how far we are between the last tic and the next one (0..1). */
	update(user: WeaponUser, alpha: number, dt: number, bob: { x: number; y: number; z: number }): void
	{
		const found = user.ready && user.psprite.state ? this.bindingFor(user.ready.info, user.psprite.state, user.psprite) : null;
		this.show(found && found.binding.modelIndex !== -1 ? this.slotFor(found.def, found.binding.modelIndex) : null);

		const playing = this.shown?.playing;
		if (playing)
		{
			const clipTics = playing.startTic + (user.tics - playing.startedOn + alpha) * playing.speed;
			const blend = playing.blend;
			if (blend && playing.heldAt !== null)
			{
				const f = Math.min(1, Math.max(0, (user.tics - blend.startedOn + alpha) / blend.tics));
				playing.action.time = blend.from + (playing.heldAt - blend.from) * f;
			}
			else
				playing.action.time = playing.heldAt ?? Math.min(clipTics / TICRATE, playing.action.getClip().duration - 1e-4);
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
			// The camera looks down -z, so forward is negative.
			this.anchor.position.set(HAND_SHIFT[this.hand] + side * (lerp(a.x, b.x) * UNIT + bob.x), -drop + bob.y, -lerp(a.z, b.z) * UNIT - bob.z);
			// Lowering also tips the gun forward a bit so it reads as "put away", not "slid down".
			this.anchor.rotation.set(lerp(a.pitch, b.pitch) * DEG - drop * 1.2, side * lerp(a.yaw, b.yaw) * DEG, side * lerp(a.roll, b.roll) * DEG, "YXZ");
		}

		this.updateFlashes(dt);
	}

	/** Fades the muzzle glow, and puts the light where the shot came out. */
	private updateFlashes(dt: number): void
	{
		const slot = this.shown;
		if (!slot)
		{
			this.flashLight.intensity = 0;
			return;
		}
		let total = 0;
		const at = new THREE.Vector3();
		slot.glow.forEach((glow, i) =>
		{
			const faded = slot.fresh[i] ? glow : Math.max(0, glow - dt * 14);
			slot.fresh[i] = false;
			slot.glow[i] = faded;
			const sprite = slot.flashes[i];
			if (sprite)
			{
				sprite.visible = faded > 0.02;
				sprite.material.opacity = faded;
			}
			if (faded > 0)
			{
				at.addScaledVector(slot.muzzles[i]!, faded);
				total += faded;
			}
		});
		if (total === 0)
		{
			this.flashLight.intensity = 0;
			return;
		}
		// The light stays where it always was, above the gun at arm's length (we see the gun from
		// above, so that's where light has to come from for it to light up), but slides sideways
		// to the barrel that fired, and with the hand setting.
		at.divideScalar(total);
		this.camera.updateMatrixWorld(true);
		const muzzle = this.camera.worldToLocal(slot.holder.localToWorld(at));
		this.flashLight.position.set(muzzle.x, FLASH_LIGHT.y, FLASH_LIGHT.z);
		this.flashLight.intensity = Math.min(1, total) * 3;
	}

	private flashTexture(file: string): THREE.Texture
	{
		let texture = this.flashTextures.get(file);
		if (!texture)
		{
			texture = new THREE.TextureLoader().load(gameUrl(file));
			texture.colorSpace = THREE.SRGBColorSpace;
			this.flashTextures.set(file, texture);
		}
		return texture;
	}

	private makeFlashes(def: ModelDef, holder: THREE.Group, muzzles: THREE.Vector3[]): THREE.Sprite[]
	{
		const flash = def.muzzleFlash;
		if (!flash)
			return [];
		const texture = this.flashTexture(flash.file);
		return muzzles.map((muzzle) =>
		{
			const material = new THREE.SpriteMaterial({ map: texture, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
			const sprite = new THREE.Sprite(material);
			// The holder carries the model's Scale; undo it so MuzzleFlash's size is real meters.
			sprite.scale.set(flash.size / def.scale[0], flash.size / def.scale[1], 1);
			// Centered just past the muzzle, so the flash bursts out of it rather than sitting in it.
			sprite.position.copy(muzzle).add(new THREE.Vector3(0, 0, -flash.size * 0.35 / def.scale[2]));
			sprite.visible = false;
			sprite.renderOrder = 1;
			holder.add(sprite);
			return sprite;
		});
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

	/**
	 * Starts loading every model these weapons use, so the first switch to one doesn't show an
	 * empty hand for a frame while its model loads.
	 */
	preload(classNames: readonly string[]): void
	{
		const wanted = new Set(classNames.map((name) => name.toLowerCase()));
		for (const def of this.defs.models)
			if (wanted.has(def.className.toLowerCase()))
				for (const index of def.models.keys())
					this.slotFor(def, index);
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
				const muzzles = def.muzzles.length > 0 ? def.muzzles.map((m) => new THREE.Vector3(...m)) : [findMuzzle(holder)];
				const flashes = this.makeFlashes(def, holder, muzzles);
				holder.position.set(...def.offset);
				holder.scale.set(...def.scale);
				holder.rotation.set(def.pitchOffset * DEG, def.angleOffset * DEG, def.rollOffset * DEG, "YXZ");
				const slot: Slot = { def, instance, holder, muzzles, glow: muzzles.map(() => 0), fresh: muzzles.map(() => false), flashes, clip: "", playing: null };
				this.loaded.set(key, slot);
				return slot;
			}));
		}
		return null;
	}

	private applyClip(slot: Slot, binding: FrameBinding, tic: number, tics: number): void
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

		const clip = slot.instance.clips.get(binding.clip);
		if (!clip)
		{
			console.warn(`modeldef.txt:${binding.line}: model has no clip "${binding.clip}" (has: ${[...slot.instance.clips.keys()].join(", ")})`);
			return;
		}
		const heldAt = binding.pose === null ? null : keyframeTime(clip, binding.pose, binding.line);

		// Same clip as the previous frame: keep going (even if it already finished and is holding its
		// last pose), or for a FrameIndex, go to its keyframe (Blend: from where the clip is now).
		if (slot.clip === binding.clip && slot.playing && (heldAt !== null || slot.playing.heldAt === null))
		{
			// From the previous pose itself: a slow frame may not have drawn it reaching there yet.
			slot.playing.blend = binding.blend ? { from: slot.playing.heldAt ?? slot.playing.action.time, startedOn: tic, tics } : null;
			slot.playing.heldAt = heldAt;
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
		slot.playing = { action, startedOn: tic, startTic: binding.startTic, speed: binding.speed, heldAt, blend: binding.blend ? { from: 0, startedOn: tic, tics } : null };
	}
}

/** When a clip's keyframe number index happens, from its track with the most keyframes. */
function keyframeTime(clip: THREE.AnimationClip, index: number, line: number): number
{
	let times: ArrayLike<number> = [0];
	for (const track of clip.tracks)
		if (track.times.length > times.length)
			times = track.times;
	if (index >= times.length)
		console.warn(`modeldef.txt:${line}: clip "${clip.name}" has keyframes 0 to ${times.length - 1}, not ${index}`);
	return times[Math.min(index, times.length - 1)]!;
}
