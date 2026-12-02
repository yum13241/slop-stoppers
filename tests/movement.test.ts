import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClassInfo, compileClasses, loadDecorate } from "../src/shared/defs/compile";
import { Aabb, MoveInput, moveParams, PlayerMover, UNITS_PER_METER } from "../src/shared/sim/movement";
import { World } from "../src/shared/world/world";

let classes: Map<string, ClassInfo>;

beforeAll(async () =>
{
	const root = join(__dirname, "../public/game");
	const defs = await loadDecorate("decorate.txt", async (path) => readFileSync(join(root, path), "utf8"));
	classes = compileClasses(defs).classes;
});

const floor: Aabb = { min: { x: -500, y: -1, z: -500 }, max: { x: 500, y: 0, z: 500 } };
const box = (x: number, z: number, w: number, h: number, d: number): Aabb =>
	({ min: { x: x - w / 2, y: 0, z: z - d / 2 }, max: { x: x + w / 2, y: h, z: z + d / 2 } });
const flat = World.fromBoxes([floor]);
const worldOf = (world: World | Aabb[]) => world instanceof World ? world : World.fromBoxes(world);

const ups = (mover: PlayerMover) => mover.horizontalSpeed * UNITS_PER_METER;
const input = (partial: Partial<MoveInput>): MoveInput => ({ forward: 0, side: 0, jump: false, yaw: 0, ...partial });

function player(name = "SS_PlayerHybrid", world: World | Aabb[] = flat): PlayerMover
{
	const mover = new PlayerMover(moveParams(classes.get(name.toLowerCase())!));
	mover.tick(input({}), worldOf(world));
	return mover;
}

function run(mover: PlayerMover, cmd: MoveInput, tics: number, world: World | Aabb[] = flat): void
{
	world = worldOf(world);
	for (let i = 0; i < tics; i++)
		mover.tick(cmd, world);
}

describe("Quake movement", () =>
{
	it("runs at 320 units per second and no faster on the ground", () =>
	{
		const mover = player();
		run(mover, input({ forward: 1 }), 35);
		expect(ups(mover)).toBeCloseTo(320, 0);
		run(mover, input({ forward: 1, side: 1 }), 35);
		expect(ups(mover)).toBeLessThanOrEqual(320.5);
	});

	it("stops within about half a second of letting go (QuakeWorld friction)", () =>
	{
		const mover = player();
		run(mover, input({ forward: 1 }), 35);
		run(mover, input({}), 21);
		expect(ups(mover)).toBe(0);
	});

	it("jumps about 45 units high (270^2 / (2 * 800))", () =>
	{
		const mover = player();
		let peak = 0;
		mover.tick(input({ jump: true }), flat);
		for (let i = 0; i < 60; i++)
		{
			mover.tick(input({}), flat);
			peak = Math.max(peak, mover.position.y * UNITS_PER_METER);
		}
		expect(peak).toBeGreaterThan(42);
		expect(peak).toBeLessThan(47);
		expect(mover.onGround).toBe(true);
	});

	it("keeps its speed through a bunnyhop: no friction on the landing tic while jump is held", () =>
	{
		const held = player();
		run(held, input({ forward: 1 }), 35);
		run(held, input({ jump: true }), 40);
		const released = player();
		run(released, input({ forward: 1 }), 35);
		run(released, input({ jump: true }), 1);
		run(released, input({}), 39);
		expect(ups(held)).toBeGreaterThan(300);
		expect(ups(released)).toBeLessThan(ups(held));
	});

	// Ideal strafe-jumping: always look along your velocity while holding a strafe key, so the
	// wish direction stays at 90 degrees to it. That's the most speed air control can add.
	function strafeJump(mover: PlayerMover, tics: number, check?: () => void): number
	{
		let best = 0;
		for (let i = 0; i < tics; i++)
		{
			const yaw = Math.atan2(-mover.velocity.x, -mover.velocity.z);
			mover.tick(input({ side: 1, jump: mover.params.autoJump || i % 2 === 0, yaw }), flat);
			check?.();
			best = Math.max(best, ups(mover));
		}
		return best;
	}

	it("caps air speed at Player.MaxHopSpeed however you strafe, when it's set", () =>
	{
		const mover = player();
		mover.params = { ...mover.params, maxHopSpeed: 420 / UNITS_PER_METER, hopSoftCap: 0, hopHardCap: 0 };
		run(mover, input({ forward: 1 }), 35);
		strafeJump(mover, 400, () => expect(ups(mover)).toBeLessThanOrEqual(420.5));
	});

	it("lets the default build speed by strafe-jumping, but never past the 2x hard cap", () =>
	{
		const mover = player();
		run(mover, input({ forward: 1 }), 35);
		const best = strafeJump(mover, 600, () => expect(ups(mover)).toBeLessThanOrEqual(640 + 35));
		expect(best).toBeGreaterThan(450);
	});

	it("gets up to speed holding forward + jump from a standstill (JumpAccel)", () =>
	{
		const mover = player();
		run(mover, input({ forward: 1, jump: true }), 70);
		expect(ups(mover)).toBeGreaterThan(250);

		// Same autojump, but without takeoff acceleration: stuck hopping at QuakeWorld's 30-unit air cap.
		const stuck = player();
		stuck.params = { ...stuck.params, jumpAccel: false };
		run(stuck, input({ forward: 1, jump: true }), 70);
		expect(ups(stuck)).toBeLessThan(60);
	});

	it("cuts speed past the soft cap on each jump", () =>
	{
		const mover = player();
		mover.velocity.x = 600 / UNITS_PER_METER;
		mover.tick(input({ jump: true }), flat);
		// 448 + (600 - 448) * 0.65 = 546.8
		expect(ups(mover)).toBeCloseTo(546.8, 0);
	});

	it("buffers a QuakeWorld jump pressed in the air, and doesn't pogo while jump stays held", () =>
	{
		const mover = player("SS_PlayerQW");
		mover.tick(input({ jump: true }), flat);
		expect(mover.onGround).toBe(false);
		// Keep holding: land, and stay landed.
		run(mover, input({ jump: true }), 40);
		expect(mover.onGround).toBe(true);
		run(mover, input({ jump: true }), 5);
		expect(mover.onGround).toBe(true);

		// Jump, release in the air, press again before landing and hold: jumps on the landing tic.
		run(mover, input({}), 1);
		mover.tick(input({ jump: true }), flat);
		run(mover, input({}), 5);
		// Landing is detected at the end of a tic (like QuakeWorld's PM_CategorizePosition); the
		// buffered jump must fire on the very next tic, before friction gets a chance to run.
		let landedOn = -1, jumpedOn = -1;
		for (let i = 0; i < 40 && jumpedOn < 0; i++)
		{
			const wasOnGround = mover.onGround;
			mover.tick(input({ jump: true }), flat);
			if (!wasOnGround && mover.onGround)
				landedOn = i;
			if (wasOnGround && mover.velocity.y > 0)
				jumpedOn = i;
		}
		expect(landedOn).toBeGreaterThan(0);
		expect(jumpedOn).toBe(landedOn + 1);
	});

	it("lets plain QuakeWorld strafe-jumping build speed past 320", () =>
	{
		const mover = player("SS_PlayerQW");
		run(mover, input({ forward: 1 }), 35);
		expect(strafeJump(mover, 300)).toBeGreaterThan(400);
	});
});

describe("Doom movement", () =>
{
	it("steers in the air with sv_aircontrol 0.25, and air friction keeps it from running away", () =>
	{
		const mover = player("SS_PlayerDoom");
		mover.tick(input({ jump: true }), flat);
		run(mover, input({ side: 1 }), 12);
		const sideways = ups(mover);
		expect(sideways).toBeGreaterThan(100);
		expect(sideways).toBeLessThan(600);
	});

	it("gives Simple 321 ups with little drift: 90% of top speed, and stopped, within about 0.2 s", () =>
	{
		const mover = player("SS_Player");
		run(mover, input({ forward: 1 }), 7);
		const early = ups(mover);
		run(mover, input({ forward: 1 }), 140);
		// Velocity reads after friction; the distance covered each tic is the speed before it.
		const steady = ups(mover);
		expect(early).toBeGreaterThan(0.9 * steady);
		const before = mover.position.z;
		run(mover, input({ forward: 1 }), 35);
		expect((before - mover.position.z) * UNITS_PER_METER).toBeCloseTo(321, -1);
		expect(mover.movedSpeed * UNITS_PER_METER).toBeCloseTo(321, 0);
		run(mover, input({}), 7);
		expect(ups(mover)).toBeLessThan(0.1 * steady);
	});

	it("gives Simple the same control in the air as on the ground", () =>
	{
		// Running forward, jump and pull back: Simple stops about as fast as it would on the ground.
		const mover = player("SS_Player");
		run(mover, input({ forward: 1 }), 140);
		mover.tick(input({ forward: 1, jump: true }), flat);
		run(mover, input({ forward: -1 }), 7);
		expect(mover.onGround).toBe(false);
		expect(mover.velocity.z).toBeGreaterThan(0); // moving backward now

		// Doom keeps most of its momentum through the same jump.
		const doom = player("SS_PlayerDoom");
		run(doom, input({ forward: 1 }), 140);
		doom.tick(input({ forward: 1, jump: true }), flat);
		run(doom, input({ forward: -1 }), 7);
		expect(doom.velocity.z).toBeLessThan(0); // still moving forward
	});

	it("gives Simple a floaty hop: about 48 units high and 0.62 s in the air", () =>
	{
		const mover = player("SS_Player");
		mover.tick(input({ jump: true }), flat);
		let peak = 0, tics = 1;
		while (!mover.onGround && tics < 100)
		{
			mover.tick(input({}), flat);
			peak = Math.max(peak, mover.position.y);
			tics++;
		}
		expect(peak * UNITS_PER_METER).toBeGreaterThan(44);
		expect(peak * UNITS_PER_METER).toBeLessThan(49);
		expect(tics / 35).toBeCloseTo(0.62, 1);
	});

	it("isn't faster hopping than running, holding a diagonal or turning while strafing", () =>
	{
		for (const name of ["SS_Player", "SS_PlayerDoom"])
		{
			const mover = player(name);
			const cmd = input({ forward: 1, side: 1 });
			run(mover, cmd, 140);
			const runSpeed = ups(mover);
			let start = { ...mover.position };
			run(mover, cmd, 35);
			const running = Math.hypot(mover.position.x - start.x, mover.position.z - start.z);

			run(mover, { ...cmd, jump: true }, 70);
			start = { ...mover.position };
			let fastest = 0;
			for (let i = 0; i < 175; i++)
			{
				run(mover, { ...cmd, jump: true }, 1);
				fastest = Math.max(fastest, ups(mover));
			}
			const hopping = Math.hypot(mover.position.x - start.x, mover.position.z - start.z) / 5;
			expect(hopping, name).toBeLessThanOrEqual(running * 1.001);
			expect(fastest, name).toBeLessThanOrEqual(runSpeed / mover.params.doomFriction * 1.001);

			// Air strafing: strafe and turn toward it every tic.
			let yaw = 0;
			fastest = 0;
			for (let i = 0; i < 175; i++)
			{
				yaw -= 0.05;
				run(mover, input({ side: 1, jump: true, yaw }), 1);
				fastest = Math.max(fastest, ups(mover));
			}
			expect(fastest, name).toBeLessThanOrEqual(runSpeed / mover.params.doomFriction * 1.001);
		}
	});

	it("runs no faster diagonally, unless Player.NormalizeMove is 0", () =>
	{
		const speeds = (normalize: boolean) =>
		{
			const mover = player("SS_Player");
			mover.params = { ...mover.params, normalizeMove: normalize };
			run(mover, input({ forward: 1 }), 140);
			const straight = ups(mover);
			run(mover, input({ forward: 1, side: 1 }), 140);
			return ups(mover) / straight;
		};
		expect(speeds(true)).toBeCloseTo(1, 5);
		expect(speeds(false)).toBeCloseTo(Math.SQRT2, 5);
	});

	it("jumps onto a ledge about 60 units high, like GZDoom (36-unit jump + 24-unit step)", () =>
	{
		const reaches = (height: number) =>
		{
			const ledge = box(0, -22, 8, height / UNITS_PER_METER, 40);
			const world = World.fromBoxes([floor, ledge]);
			const mover = player("SS_PlayerDoom", world);
			// Stand right in front of the ledge, then jump into it.
			mover.position.z = ledge.max.z + mover.params.radius + 0.05;
			mover.tick(input({ forward: 1, jump: true }), world);
			run(mover, input({ forward: 1 }), 40, world);
			return mover.position.y * UNITS_PER_METER > height - 0.5;
		};
		expect(reaches(58)).toBe(true);
		expect(reaches(62)).toBe(false);
	});

	it("jumps 36 units high, like GZDoom's JumpZ 8", () =>
	{
		const mover = player("SS_PlayerDoom");
		mover.tick(input({ jump: true }), flat);
		let peak = 0;
		for (let i = 0; i < 40; i++)
		{
			mover.tick(input({}), flat);
			peak = Math.max(peak, mover.position.y);
		}
		expect(peak * UNITS_PER_METER).toBeGreaterThan(35);
		expect(peak * UNITS_PER_METER).toBeLessThan(36.5);
	});

	it("covers about 16.7 units per tic at full run (583 per second)", () =>
	{
		const mover = player("SS_PlayerDoom");
		run(mover, input({ forward: 1 }), 140);
		const before = mover.position.z;
		run(mover, input({ forward: 1 }), 35);
		const perSecond = (before - mover.position.z) * UNITS_PER_METER;
		expect(perSecond).toBeGreaterThan(570);
		expect(perSecond).toBeLessThan(590);
	});
});

describe("collision", () =>
{
	it("stops at a wall and slides along it", () =>
	{
		const wall = box(0, -3, 200, 3, 1);
		const mover = player("SS_PlayerHybrid", [floor, wall]);
		run(mover, input({ forward: 1, side: 1 }), 70, [floor, wall]);
		expect(mover.position.z).toBeGreaterThan(wall.max.z);
		expect(mover.position.x).toBeGreaterThan(2);
	});

	it("walks up a step under 18 units but not a 1 m block", () =>
	{
		const step = box(0, -12, 4, 0.25, 20);
		const mover = player("SS_PlayerHybrid", [floor, step]);
		run(mover, input({ forward: 1 }), 20, [floor, step]);
		expect(mover.position.y).toBeCloseTo(0.25, 2);

		const block = box(0, -12, 4, 1, 20);
		const blocked = player("SS_PlayerHybrid", [floor, block]);
		run(blocked, input({ forward: 1 }), 35, [floor, block]);
		expect(blocked.position.y).toBeCloseTo(0, 2);
		expect(blocked.position.z).toBeGreaterThan(block.max.z);
	});

	it("HybridMove hops up a step mid-air and keeps its speed; plain QuakeWorld stops at the step", () =>
	{
		// A 0.4 m step whose face is at z = -3. Jumping ~6.5 m out at full speed means reaching it
		// on the way down, with feet below its top: the case QuakeWorld can't step.
		const step = box(0, -13, 4, 0.4, 20);
		const world = World.fromBoxes([floor, step]);
		const results: Record<string, { lowest: number; y: number }> = {};
		for (const name of ["SS_PlayerHybrid", "SS_PlayerQW"])
		{
			const mover = player(name, world);
			mover.position.z = 20;
			while (mover.position.z > 3.95)
				mover.tick(input({ forward: 1 }), world);
			mover.tick(input({ forward: 1, jump: true }), world);
			let lowest = Infinity;
			for (let i = 0; i < 25; i++)
			{
				mover.tick(input({ forward: 1 }), world);
				lowest = Math.min(lowest, ups(mover));
			}
			results[name] = { lowest, y: mover.position.y };
		}
		expect(results.SS_PlayerHybrid!.y).toBeCloseTo(0.4, 2);
		expect(results.SS_PlayerHybrid!.lowest).toBeGreaterThan(250);
		expect(results.SS_PlayerQW!.lowest).toBeLessThan(50);
	});

	it("can jump onto a 1.2 m platform", () =>
	{
		// Edge 4 m ahead: a few tics of run-up, then jump while still running.
		const platform = box(0, -14, 4, 1.2, 20);
		const world = World.fromBoxes([floor, platform]);
		const mover = player("SS_PlayerHybrid", world);
		run(mover, input({ forward: 1 }), 5, world);
		run(mover, input({ forward: 1, jump: true }), 1, world);
		run(mover, input({ forward: 1 }), 40, world);
		expect(mover.position.y).toBeCloseTo(1.2, 2);
		expect(mover.onGround).toBe(true);
	});
});
