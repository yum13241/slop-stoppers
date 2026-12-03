import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMap } from "../src/shared/game/arena";
import { GameData, loadGameData } from "../src/shared/game/gamedata";
import { PlayerSim, predictionMatches, sanitizeInput } from "../src/shared/game/player";
import { GameServer } from "../src/shared/game/server";
import { NetInput, PredictedState, ServerMessage } from "../src/shared/net/protocol";

const rangeArena = loadMap(readFileSync(join(__dirname, "../public/game/maps/range.map"), "utf8"), "range");

let game: GameData;
const rules = { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 2, map: null };

beforeAll(async () =>
{
	const root = join(__dirname, "../public/game");
	game = await loadGameData(async (path) => readFileSync(join(root, path), "utf8"));
});

function input(seq: number, extra: Partial<NetInput> = {}): NetInput
{
	return { seq, forward: 0, side: 0, jump: false, yaw: 0, pitch: 0, fire: false, alt: false, zoom: false, reload: false, moveClass: 0, viewTick: 0, ...extra };
}

type Snap = Extract<ServerMessage, { t: "snap" }>;
const snap = (server: GameServer, id: number) => server.snapshotFor(id) as Snap;

type Internals = { players: Map<number, { sim: PlayerSim; health: number }> };
const simOf = (server: GameServer, id: number) => (server as unknown as Internals).players.get(id)!;

function room(...names: string[]): { server: GameServer; ids: number[] }
{
	const server = new GameServer(game, rangeArena, rules);
	const ids = names.map((name) => server.join(name).id);
	return { server, ids };
}

/** One player's inputs, one per server tic, the way a steady connection delivers them. */
class Client
{
	seq = 0;

	constructor(private readonly server: GameServer, readonly id: number)
	{
	}

	/** Sends one input and runs the server tic that uses it. */
	tic(extra: Partial<NetInput> = {}): Snap
	{
		this.server.receive(this.id, { t: "input", inputs: [input(this.seq++, { viewTick: this.server.tick, ...extra })] });
		this.server.step();
		return snap(this.server, this.id);
	}

	/** Idle until the spawn weapon is up (weapons only advance on their owner's inputs). */
	ready(): this
	{
		for (let i = 0; i < 12; i++)
			this.tic();
		return this;
	}
}

/**
 * Puts a player somewhere with this much health, then runs the server to the next snapshot tic,
 * since those are all a client sees (and all a shot can rewind to).
 */
function place(server: GameServer, id: number, x: number, z: number, health = 100): void
{
	const player = simOf(server, id);
	player.sim.mover.position.x = x;
	player.sim.mover.position.z = z;
	player.health = health;
	do
		server.step();
	while (!server.snapshotDue);
}

describe("game server", () =>
{
	it("runs a client's inputs exactly as the client predicted them", () =>
	{
		const { server, ids: [id] } = room("A");
		const client = new PlayerSim(game, rules, 0);
		client.load(snap(server, id!).you);

		const inputs: NetInput[] = [];
		for (let seq = 0; seq < 120; seq++)
			inputs.push(input(seq, { forward: 1, side: seq % 40 < 20 ? 1 : -1, jump: seq % 30 === 0, yaw: seq * 0.02, fire: seq % 20 < 3, select: seq === 50 ? "SS_AKM" : undefined }));

		const predicted: PredictedState[] = [];
		const arena = rangeArena;
		for (const i of inputs)
		{
			client.step(sanitizeInput(i), arena.world);
			predicted.push(client.save());
		}
		// Sent in pairs, with server tics in between, like a real connection.
		for (let i = 0; i < inputs.length; i += 2)
		{
			server.receive(id!, { t: "input", inputs: inputs.slice(i, i + 2) });
			server.step();
			server.step();
		}
		const result = snap(server, id!);
		expect(result.ack).toBe(119);
		expect(predictionMatches(predicted[119]!, result.you)).toBe(true);
		expect(result.you.weapon.ready).toBe("SS_AKM");
	});

	it("rides out inputs arriving in clumps of four, as from a machine running at 9 fps", () =>
	{
		const { server, ids: [id] } = room("A");
		const positions: number[] = [];
		let seq = 0;
		for (let t = 0; t < 200; t++)
		{
			if (t % 4 === 3)
				server.receive(id!, { t: "input", inputs: Array.from({ length: 4 }, () => input(seq++, { forward: 1 })) });
			server.step();
			if (server.snapshotDue)
				positions.push(snap(server, id!).you.mover.position.z);
		}
		// Past the first second (the queue settling and the run-up), every snapshot moved as far.
		const steps = positions.slice(20).map((z, i, list) => (i === 0 ? null : list[i - 1]! - z)).slice(1);
		for (const step of steps)
			expect(step).toBeCloseTo(steps[0]!, 6);
	});

	it("moves everyone one input per tic, so pairs of inputs don't make others stutter", () =>
	{
		const { server, ids: [id] } = room("A");
		// Inputs arrive two at a time, just after one snapshot and just before the next, out of
		// step with the server's clock: each snapshot should still show two tics of progress.
		const positions: number[] = [];
		let seq = 0;
		for (let t = 0; t < 80; t++)
		{
			if (t % 2 === 1)
				server.receive(id!, { t: "input", inputs: [input(seq++, { forward: 1 }), input(seq++, { forward: 1 })] });
			server.step();
			if (server.snapshotDue)
				positions.push(snap(server, id!).you.mover.position.z);
		}
		const steps = positions.slice(10).map((z, i, list) => (i === 0 ? null : list[i - 1]! - z)).slice(1);
		for (const step of steps)
			expect(step).toBeCloseTo(steps[0]!, 6);
	});

	it("traces shots against where the shooter saw the target", () =>
	{
		const { server, ids: [shooterId, targetId] } = room("Shooter", "Target");
		const shooter = new Client(server, shooterId!).ready();
		// The shooter is at the first spawn (0, 8), facing -Z. Stand the target in front of it, on a
		// snapshot tic, then move it away.
		place(server, targetId!, 0, 0);
		const sawItAt = server.tick;
		place(server, targetId!, 5, 0);

		// The 1911's first shot is exact: straight down -Z, through where the target was.
		const result = shooter.tic({ fire: true, viewTick: sawItAt });
		expect(result.events.filter((e) => e.e === "hit")).toEqual([expect.objectContaining({ damage: 16, pellets: 1, of: 1 })]);
		expect(snap(server, targetId!).you.health).toBe(100 - 16);

		// Seen where it is now, the same shot misses.
		for (let i = 0; i < 20; i++)
			shooter.tic();
		expect(shooter.tic({ fire: true, viewTick: server.tick }).events.filter((e) => e.e === "hit")).toHaveLength(0);
	});

	it("adds up one shot's pellets on a target, and says how many of them hit", () =>
	{
		const { server, ids: [shooterId, targetId] } = room("Shooter", "Target");
		const shooter = new Client(server, shooterId!).ready();
		shooter.tic({ select: "SS_IZH43" });
		for (let i = 0; i < 30; i++)
			shooter.tic();
		// Right in front of the barrels, so every pellet lands.
		place(server, targetId!, 0, 7);
		simOf(server, targetId!).health = 1000;
		const hits = shooter.tic({ fire: true, viewTick: server.tick }).events.filter((e) => e.e === "hit");
		expect(hits).toHaveLength(1);
		const hit = hits[0] as Extract<typeof hits[number], { e: "hit" }>;
		// Fire shoots both barrels (two A_FireBullets in one tic), which counts as one shot.
		expect([hit.pellets, hit.of]).toEqual([20, 20]);
		// Doom's 5 x 1d3 per pellet.
		expect(hit.damage).toBeGreaterThanOrEqual(100);
		expect(hit.damage).toBeLessThanOrEqual(300);
	});

	it("rewinds steady high ping, but not lag switches, backtracking, or more than 0.34 s", () =>
	{
		// The target stands in front of the shooter, then moves away. Each shot is aimed where the
		// shooter's screen showed it and claims that view, but they get there differently.
		const shoot = (how: "highPing" | "lagSwitch" | "backtrack" | "tooOld") =>
		{
			const { server, ids: [shooterId, targetId] } = room("Shooter", "Target");
			const shooter = new Client(server, shooterId!);
			// How old this client's view always is: 8 tics (230 ms) of honest ping, or 16, past the cap.
			const viewAge = how === "highPing" ? 8 : how === "tooOld" ? 16 : 0;
			const send = (extra: Partial<NetInput> = {}) => server.receive(shooterId!, { t: "input", inputs: [input(shooter.seq++, { viewTick: server.tick - viewAge, ...extra })] });
			for (let i = 0; i < 40; i++)
			{
				send();
				server.step();
			}
			place(server, targetId!, 0, 0);
			const sawItAt = server.tick;
			place(server, targetId!, 5, 0);
			if (how === "lagSwitch")
			{
				// Fired the moment it saw the target, but nothing gets through for 8 tics.
				const held: NetInput[] = [input(shooter.seq++, { fire: true, viewTick: sawItAt })];
				for (let i = 0; i < 8; i++)
				{
					held.push(input(shooter.seq++, { viewTick: server.tick }));
					server.step();
				}
				server.receive(shooterId!, { t: "input", inputs: held });
			}
			else
			{
				// High ping sees the target viewAge tics late and fires then. A backtracking cheat on a
				// fast connection waits 8 tics, then claims it saw the target where it used to be.
				while (server.tick < sawItAt + (how === "backtrack" ? 8 : viewAge))
				{
					send();
					server.step();
				}
				send({ fire: true, viewTick: sawItAt });
			}
			const events = [];
			for (let i = 0; i < 40; i++)
			{
				server.step();
				events.push(...snap(server, shooterId!).events);
			}
			return events.filter((e) => e.e === "hit").length;
		};
		expect([shoot("highPing"), shoot("lagSwitch"), shoot("backtrack"), shoot("tooOld")]).toEqual([1, 0, 0, 0]);
	});

	it("flags a player whose inputs have stopped coming as lagging", () =>
	{
		const { server, ids: [a, b] } = room("A", "B");
		const client = new Client(server, a!);
		for (let i = 0; i < 20; i++)
			client.tic();
		const lagging = (id: number) => snap(server, a!).players.find((p) => p.id === id)!.lagging;
		expect(lagging(a!)).toBe(false);
		expect(lagging(b!)).toBe(true);
	});

	it("kills and counts the frag; the dead respawn on a fresh fire or jump, after a second", () =>
	{
		const { server, ids: [shooterId, targetId] } = room("Shooter", "Target");
		const shooter = new Client(server, shooterId!).ready();
		const target = new Client(server, targetId!);
		// The target is holding fire as it dies.
		target.tic({ fire: true });
		place(server, targetId!, 0, 2, 10);
		const kill = shooter.tic({ fire: true, viewTick: server.tick }).events.find((e) => e.e === "kill");
		expect(kill).toMatchObject({ killer: shooterId, victim: targetId });
		expect(snap(server, targetId!).players.find((p) => p.id === shooterId)!.frags).toBe(1);

		// Still holding the trigger from before: not a fresh press, however long it's held.
		for (let i = 0; i < 40; i++)
			expect(target.tic({ fire: true }).you.alive).toBe(false);
		// Nobody respawns on a timer.
		for (let i = 0; i < 200; i++)
			expect(target.tic().you.alive).toBe(false);
		const after = target.tic({ jump: true });
		expect(after.you.alive).toBe(true);
		expect(after.you.health).toBe(100);
		expect(after.players.find((p) => p.id === targetId)!.life).toBe(2);
	});

	it("doesn't respawn on a press in the first second", () =>
	{
		const { server, ids: [shooterId, targetId] } = room("Shooter", "Target");
		const shooter = new Client(server, shooterId!).ready();
		const target = new Client(server, targetId!);
		place(server, targetId!, 0, 2, 10);
		shooter.tic({ fire: true, viewTick: server.tick });
		for (let i = 0; i < 25; i++)
			target.tic();
		expect(target.tic({ fire: true }).you.alive).toBe(false);
	});

	it("doesn't jump or shoot with the button that respawned you until you let go of it", () =>
	{
		const { server, ids: [shooterId, targetId] } = room("Shooter", "Target");
		const shooter = new Client(server, shooterId!).ready();
		const target = new Client(server, targetId!);
		place(server, targetId!, 0, 2, 10);
		shooter.tic({ fire: true, viewTick: server.tick });
		for (let i = 0; i < 40; i++)
			target.tic();

		// Respawn with jump and keep holding it, with fire held too: no hop, no shot.
		expect(target.tic({ jump: true }).you.alive).toBe(true);
		for (let i = 0; i < 30; i++)
		{
			const view = target.tic({ jump: true, fire: true });
			expect(view.you.mover.velocity.y).toBe(0);
			expect(view.events.filter((e) => e.e === "impacts" || e.e === "hit")).toHaveLength(0);
		}
		expect(snap(server, shooterId!).events.filter((e) => e.e === "sound")).toHaveLength(0);
		// Let go and press again: now it jumps.
		target.tic();
		expect(target.tic({ jump: true }).you.mover.velocity.y).toBeGreaterThan(0);
	});

	it("never runs more than one input per tic on average, and drains a burst quickly", () =>
	{
		const { server, ids: [id] } = room("A");
		// A hacked client sending two inputs every tic.
		let seq = 0;
		for (let t = 0; t < 100; t++)
		{
			server.receive(id!, { t: "input", inputs: [input(seq++, { forward: 1 }), input(seq++, { forward: 1 })] });
			server.step();
		}
		const run = (server as unknown as { players: Map<number, { lastSeq: number; queue: unknown[] }> }).players.get(id!)!;
		// Each run input acks its own seq; with the oldest thrown away, count what ran instead.
		expect(run.queue.length).toBeLessThanOrEqual(35);
		const ranAtMost = 100 + 18;
		expect(snap(server, id!).you.weapon.tics).toBeLessThanOrEqual(ranAtMost);

		// An honest client after a 0.4 s stall: the backlog is gone about two seconds later.
		const honest = room("B");
		const b = honest.ids[0]!;
		let s = 0;
		for (let t = 0; t < 20; t++)
		{
			honest.server.receive(b, { t: "input", inputs: [input(s++)] });
			honest.server.step();
		}
		for (let t = 0; t < 14; t++)
			honest.server.step();
		honest.server.receive(b, { t: "input", inputs: Array.from({ length: 14 }, () => input(s++)) });
		for (let t = 0; t < 70; t++)
		{
			honest.server.receive(b, { t: "input", inputs: [input(s++)] });
			honest.server.step();
		}
		const queue = (honest.server as unknown as { players: Map<number, { queue: unknown[] }> }).players.get(b)!.queue;
		expect(queue.length).toBeLessThanOrEqual(4);
	});
});
