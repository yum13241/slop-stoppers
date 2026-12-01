// Hit effects: Quake particle behavior drawn as tiny low-poly chunks (the game isn't pixelated,
// so Quake's square dots looked out of place). Hitscan shows where the bullet landed, not its
// path, like Doom and Quake.
//  - gunshot (walls, floor): Quake's TE_GUNSHOT, dark particles that start still and sink
//  - blood (players): one burst per target per shot, sized by the shot's total damage (Doom's idea:
//    a bigger hit makes a bigger splat), so a shotgun blast isn't twenty separate splatters
// Particle behavior is ported from Quake's R_RunParticleEffect (r_part.c, id Software,
// GPL-2.0-or-later): jittered origin, slow gravity, a life of 0-0.4 s, 8 shades of one color.
// Our particles are bigger than Quake's, so the spread is tighter than Quake's, or a single small
// hit reads as confetti.
import * as THREE from "three";
import { World } from "../shared/world/world";

/** A Doom/Quake map unit is about 1/32 m. */
const UNIT = 1 / 32;
const MAX_PARTICLES = 1024;
/** pt_slowgrav: sv_gravity (800 units/s^2) * 0.05. */
const SLOW_GRAVITY = 800 * 0.05 * UNIT;
/** Chunk radii in meters: big enough to read at 15-20 m without looking like confetti up close. */
const BLOOD_SIZE = 0.05;
const GUNSHOT_SIZE = 0.035;
/** How far below a burst to look for the floor its particles settle on, in meters. */
const FLOOR_SEARCH = 4;
/** Blood particles per point of damage (Quake uses 2, with much smaller particles). */
const BLOOD_PER_DAMAGE = 0.65;
/** Quake scatters particles 8 units around the hit; 3 keeps a burst reading as one splat. */
const JITTER = 3;

/** Blood colors players can pick (purple keeps it office-friendly). */
export const BLOOD_COLORS = {
	red: 0xb3121b,
	purple: 0x9b3fd6,
} as const;
export type BloodColor = keyof typeof BLOOD_COLORS;

/** Quake's gunshot uses the dark end of the gray ramp. */
const GUNSHOT_COLOR = new THREE.Color(0x6a6a6a);

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** All particles share one instanced mesh, so they're one draw call however many there are. */
class Particles
{
	readonly mesh: THREE.InstancedMesh;
	private readonly positions = new Float32Array(MAX_PARTICLES * 3);
	private readonly velocities = new Float32Array(MAX_PARTICLES * 3);
	private readonly bornAt = new Float32Array(MAX_PARTICLES);
	private readonly dieAt = new Float32Array(MAX_PARTICLES).fill(-1);
	private readonly spin = new Float32Array(MAX_PARTICLES);
	private readonly sizes = new Float32Array(MAX_PARTICLES);
	/** The lowest each particle may go: the floor under where it started, plus its size. */
	private readonly floors = new Float32Array(MAX_PARTICLES);
	private next = 0;
	private time = 0;
	private readonly matrix = new THREE.Matrix4();
	private readonly rotation = new THREE.Quaternion();
	private readonly scale = new THREE.Vector3();
	private readonly position = new THREE.Vector3();
	private readonly axis = new THREE.Vector3(0.3, 1, 0.5).normalize();

	constructor()
	{
		// Detail 0 is a 20-triangle icosahedron: reads as a little droplet or chip, and costs nothing.
		const geometry = new THREE.IcosahedronGeometry(1, 0);
		this.mesh = new THREE.InstancedMesh(geometry, new THREE.MeshLambertMaterial({ flatShading: true }), MAX_PARTICLES);
		this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		this.mesh.frustumCulled = false;
		const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
		const white = new THREE.Color(1, 1, 1);
		for (let i = 0; i < MAX_PARTICLES; i++)
		{
			this.mesh.setMatrixAt(i, hidden);
			this.mesh.setColorAt(i, white);
		}
	}

	/**
	 * R_RunParticleEffect: count particles around org moving along dir, in 8 shades of one color.
	 * floor: the height they settle on instead of sinking through (-Infinity for none).
	 */
	emit(org: THREE.Vector3, dir: THREE.Vector3, color: THREE.Color, count: number, size: number, floor: number): void
	{
		const shade = new THREE.Color();
		for (let i = 0; i < count; i++)
		{
			const p = this.next;
			this.next = (this.next + 1) % MAX_PARTICLES;
			this.bornAt[p] = this.time;
			// p->die = cl.time + 0.1 * (rand() % 5); Quake lets some die at once, but then a small
			// burst might show nothing, so ours live at least one step.
			this.dieAt[p] = this.time + 0.1 * (1 + Math.floor(Math.random() * 4));
			this.spin[p] = Math.random() * Math.PI * 2;
			this.sizes[p] = size * (0.7 + Math.random() * 0.6);
			this.floors[p] = floor + this.sizes[p]!;
			// p->color = (color & ~7) + (rand() & 7): a palette row of 8 shades, dark to bright.
			shade.copy(color).multiplyScalar(0.45 + 0.55 * (Math.floor(Math.random() * 8) / 7));
			this.mesh.setColorAt(p, shade);
			for (let j = 0; j < 3; j++)
			{
				// p->org[j] = org[j] + ((rand() & 15) - 8), with a smaller spread (see JITTER)
				this.positions[p * 3 + j] = org.getComponent(j) + (Math.random() * 2 - 1) * JITTER * UNIT;
				// p->vel[j] = dir[j] * 15
				this.velocities[p * 3 + j] = dir.getComponent(j) * 15;
			}
		}
		this.mesh.instanceColor!.needsUpdate = true;
	}

	update(dt: number): void
	{
		this.time += dt;
		const p = this.positions, v = this.velocities;
		for (let i = 0; i < MAX_PARTICLES; i++)
		{
			if (this.dieAt[i]! < 0)
				continue;
			if (this.time >= this.dieAt[i]!)
			{
				this.dieAt[i] = -1;
				this.mesh.setMatrixAt(i, this.matrix.makeScale(0, 0, 0));
				continue;
			}
			v[i * 3 + 1]! -= SLOW_GRAVITY * dt;
			p[i * 3]! += v[i * 3]! * dt;
			p[i * 3 + 1] = Math.max(this.floors[i]!, p[i * 3 + 1]! + v[i * 3 + 1]! * dt);
			p[i * 3 + 2]! += v[i * 3 + 2]! * dt;

			// No transparency on a lit mesh, so particles shrink away instead of fading.
			const life = (this.time - this.bornAt[i]!) / (this.dieAt[i]! - this.bornAt[i]!);
			this.scale.setScalar(this.sizes[i]! * (1 - life * life));
			this.rotation.setFromAxisAngle(this.axis, this.spin[i]! + this.time * 4);
			this.position.set(p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!);
			this.mesh.setMatrixAt(i, this.matrix.compose(this.position, this.rotation, this.scale));
		}
		this.mesh.instanceMatrix.needsUpdate = true;
	}
}

export class Effects
{
	private readonly particles = new Particles();
	private color: BloodColor;

	/** world: what particles settle on instead of sinking through. */
	constructor(scene: THREE.Scene, private readonly world: World, color: BloodColor = "red")
	{
		this.color = color;
		scene.add(this.particles.mesh);
	}

	get bloodColor(): BloodColor
	{
		return this.color;
	}

	set bloodColor(color: BloodColor)
	{
		this.color = color;
	}

	get bloodHex(): number
	{
		return BLOOD_COLORS[this.color];
	}

	/** TE_GUNSHOT: still particles that sink. at: the impact; from: the shooter; damage: this bullet's. */
	gunshot(at: THREE.Vector3, from: THREE.Vector3, damage: number): void
	{
		const org = at.clone().addScaledVector(from.clone().sub(at).normalize(), 4 * UNIT);
		this.particles.emit(org, new THREE.Vector3(), GUNSHOT_COLOR, clamp(Math.round(damage / 2), 2, 10), GUNSHOT_SIZE, this.floorUnder(org));
	}

	/** One burst per target per shot. at: the shot's hits on the target, averaged; damage: their total. */
	blood(at: THREE.Vector3, from: THREE.Vector3, damage: number): void
	{
		// Quake's TraceAttack: vel = normalize(dir + up*crandom() + right*crandom()) + 2*normal, * 200,
		// then scaled by 0.2 (TraceAttack) and 0.1 (SpawnBlood) before the engine multiplies by 15.
		const back = from.clone().sub(at).normalize();
		const right = new THREE.Vector3(-back.z, 0, back.x).normalize();
		const crand = () => Math.random() * 2 - 1;
		const dir = back.clone().negate().add(new THREE.Vector3(0, crand(), 0)).addScaledVector(right, crand()).normalize()
			.addScaledVector(back, 2).multiplyScalar(200 * 0.2 * 0.1 * UNIT);
		const org = at.clone().addScaledVector(back, 4 * UNIT);
		this.particles.emit(org, dir, new THREE.Color(this.bloodHex), clamp(Math.round(damage * BLOOD_PER_DAMAGE), 2, 128), BLOOD_SIZE, this.floorUnder(org));
	}

	/**
	 * The height of the floor below a point, from the map, so particles stop there. Particles fall
	 * a few centimeters in their short lives, so how far down to look hardly matters.
	 */
	private floorUnder(at: THREE.Vector3): number
	{
		const trace = this.world.traceRay({ x: at.x, y: at.y, z: at.z }, { x: 0, y: -1, z: 0 }, FLOOR_SEARCH);
		return trace.normal ? trace.end.y : -Infinity;
	}

	update(dt: number): void
	{
		this.particles.update(dt);
	}
}
