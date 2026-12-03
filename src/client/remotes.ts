// Everyone else, drawn a few tics in the past: between the two snapshots around the render tic,
// so movement looks smooth even though snapshots only come 17.5 times a second. The server
// rewinds to the same tic when it checks your shots.
import * as THREE from "three";
import { PlayerSnapshot } from "../shared/net/protocol";
import { ModelInstance, ModelLibrary } from "./models";

const MODEL_LETTERS = "abcdefghijklmnopqr";
const MODEL_HEIGHT = 1.8;
/** Snapshots kept for interpolation: about a second. */
const KEEP = 20;

interface Remote
{
	id: number;
	model: ModelInstance | null;
	loading: boolean;
	idle: THREE.AnimationAction | null;
	walk: THREE.AnimationAction | null;
	die: THREE.AnimationAction | null;
	playing: "idle" | "walk" | "die" | null;
	materials: THREE.MeshLambertMaterial[];
	/** 1 right after a hit, fading to 0: tints the character the blood color. */
	flash: number;
	/** Where they're drawn this frame, for sounds and for your client's own impact effects. */
	position: THREE.Vector3;
	alive: boolean;
	seen: boolean;
	name: string;
	/** Spawned and drawn this frame (not waiting in the loadout menu). */
	shown: boolean;
}

export class RemotePlayers
{
	private readonly snapshots: { tick: number; players: Map<number, PlayerSnapshot> }[] = [];
	private readonly remotes = new Map<number, Remote>();
	/** The server tic the last update() drew everyone at: what the player actually saw. */
	drawnTick = 0;

	constructor(private readonly scene: THREE.Scene, private readonly library: ModelLibrary, private readonly selfId: () => number)
	{
	}

	push(tick: number, players: PlayerSnapshot[]): void
	{
		this.snapshots.push({ tick, players: new Map(players.map((p) => [p.id, p])) });
		if (this.snapshots.length > KEEP)
			this.snapshots.shift();
	}

	/** The newest snapshot's view of a player. */
	latest(id: number): PlayerSnapshot | undefined
	{
		return this.snapshots[this.snapshots.length - 1]?.players.get(id);
	}

	/** Where a remote player is drawn right now (feet), if they're in the game. */
	positionOf(id: number): THREE.Vector3 | null
	{
		return this.remotes.get(id)?.position ?? null;
	}

	/** Living remote players as boxes where they're drawn, for tracing your own predicted shots. */
	drawnBoxes(radius: number, height: number): { id: number; box: { min: THREE.Vector3; max: THREE.Vector3 } }[]
	{
		return [...this.remotes.values()].filter((r) => r.alive && r.seen).map((r) => ({
			id: r.id,
			box: { min: new THREE.Vector3(r.position.x - radius, r.position.y, r.position.z - radius), max: new THREE.Vector3(r.position.x + radius, r.position.y + height, r.position.z + radius) },
		}));
	}

	/** Living players drawn this frame, for name tags. */
	tagTargets(): { id: number; name: string; position: THREE.Vector3 }[]
	{
		return [...this.remotes.values()].filter((r) => r.alive && r.shown);
	}

	hurt(id: number): void
	{
		const remote = this.remotes.get(id);
		if (remote)
			remote.flash = 1;
	}

	update(renderTick: number, dt: number, bloodColor: THREE.Color): void
	{
		this.drawnTick = renderTick;
		const [a, b, blend] = this.bracket(renderTick);
		const present = new Set<number>();
		for (const now of (b ?? a)?.players.values() ?? [])
		{
			if (now.id === this.selfId())
				continue;
			present.add(now.id);
			const before = a?.players.get(now.id);
			// A new life is a teleport, not a slide across the map.
			const from = before && before.life === now.life ? before : now;
			const remote = this.remoteFor(now.id);
			remote.position.set(from.x + (now.x - from.x) * blend, from.y + (now.y - from.y) * blend, from.z + (now.z - from.z) * blend);
			remote.alive = now.alive;
			remote.seen = true;
			remote.name = now.name;
			remote.shown = now.life > 0 && remote.model !== null;
			if (!remote.model)
				continue;
			remote.model.root.position.copy(remote.position);
			// Not spawned yet: there's nobody there.
			remote.model.root.visible = now.life > 0;
			// The characters face +Z; yaw 0 looks down -Z.
			remote.model.root.rotation.y = lerpAngle(from.yaw, now.yaw, blend) + Math.PI;
			this.animate(remote, now.alive ? (now.speed > 0.5 ? "walk" : "idle") : "die");
			remote.model.mixer?.update(dt);
			if (remote.flash > 0)
			{
				remote.flash = Math.max(0, remote.flash - dt * 9);
				for (const material of remote.materials)
					material.emissive.copy(bloodColor).multiplyScalar(remote.flash * 0.9);
			}
		}
		for (const [id, remote] of this.remotes)
		{
			if (present.has(id))
				continue;
			if (remote.model)
				this.scene.remove(remote.model.root);
			this.remotes.delete(id);
		}
	}

	/** The two snapshots around a tic, and how far between them it is. */
	private bracket(tick: number): [{ players: Map<number, PlayerSnapshot> } | undefined, { players: Map<number, PlayerSnapshot> } | undefined, number]
	{
		const list = this.snapshots;
		if (list.length === 0)
			return [undefined, undefined, 0];
		if (tick <= list[0]!.tick)
			return [list[0], list[0], 0];
		for (let i = list.length - 1; i > 0; i--)
		{
			const older = list[i - 1]!, newer = list[i]!;
			if (tick >= older.tick && tick <= newer.tick)
				return [older, newer, (tick - older.tick) / Math.max(1, newer.tick - older.tick)];
		}
		// Past the newest: hold there rather than guess.
		const last = list[list.length - 1]!;
		return [last, last, 0];
	}

	private remoteFor(id: number): Remote
	{
		let remote = this.remotes.get(id);
		if (remote)
			return remote;
		remote = { id, model: null, loading: true, idle: null, walk: null, die: null, playing: null, materials: [], flash: 0, position: new THREE.Vector3(), alive: true, seen: false, name: "", shown: false };
		this.remotes.set(id, remote);
		const created = remote;
		void this.library.instantiate(`/game/models/players/character-${MODEL_LETTERS[id % MODEL_LETTERS.length]}.glb`).then((model) =>
		{
			if (this.remotes.get(id) !== created)
				return;
			const size = new THREE.Box3().setFromObject(model.root).getSize(new THREE.Vector3());
			model.root.scale.setScalar(MODEL_HEIGHT / size.y);
			const action = (name: string) => (model.mixer && model.clips.get(name) ? model.mixer.clipAction(model.clips.get(name)!) : null);
			created.idle = action("idle");
			created.walk = action("walk");
			created.die = action("die");
			if (created.die)
			{
				created.die.setLoop(THREE.LoopOnce, 1);
				created.die.clampWhenFinished = true;
			}
			model.root.traverse((node) =>
			{
				const mesh = node as THREE.Mesh;
				if (mesh.isMesh)
					created.materials.push(...([] as THREE.Material[]).concat(mesh.material) as THREE.MeshLambertMaterial[]);
			});
			created.model = model;
			created.loading = false;
			this.scene.add(model.root);
		});
		return remote;
	}

	private animate(remote: Remote, clip: "idle" | "walk" | "die"): void
	{
		if (remote.playing === clip)
			return;
		remote.idle?.stop();
		remote.walk?.stop();
		remote.die?.stop();
		const action = clip === "idle" ? remote.idle : clip === "walk" ? remote.walk : remote.die;
		action?.reset().play();
		remote.playing = clip;
	}
}

function lerpAngle(a: number, b: number, t: number): number
{
	const delta = Math.atan2(Math.sin(b - a), Math.cos(b - a));
	return a + delta * t;
}
