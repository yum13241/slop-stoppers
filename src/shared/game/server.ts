// The authoritative game: everyone's movement and weapons, hits, health, deaths and respawns.
// It knows nothing about sockets; the room's Durable Object feeds it messages and sends what it
// returns, and the offline range runs the very same class inside the page.
//
// Inputs are simulated the moment they arrive, one tic each (QuakeWorld's way), rather than on
// the server's clock. A client's prediction then runs exactly the steps the server will, and a
// slow connection only delays your shots instead of changing them. A budget of one input per
// server tic (with some slack for jitter) keeps a hacked client from running faster than everyone.
import { ClassInfo } from "../defs/compile";
import { ClientMessage, GameEvent, NetInput, PlayerSnapshot, RoomRules, ServerMessage, SNAPSHOT_INTERVAL } from "../net/protocol";
import { damageScale, WeaponEvent } from "../sim/weapons";
import { Arena } from "./arena";
import { MAX_HEALTH, PlayerSim, sanitizeInput } from "./player";
import { playerBox, TraceTarget, traceBullets } from "./trace";

/**
 * Inputs a player may bank: half a second, so a connection that stalls (TCP resending a lost
 * packet) and then delivers a burst doesn't lose inputs. Banking doesn't raise the average rate.
 */
const INPUT_BUDGET = 18;
/** How far back a shot may rewind everyone else, in tics (0.6 s): past that, high ping pays. */
const MAX_REWIND = 21;
/**
 * Dead players respawn when they press fire or jump, as in Doom's deathmatch, but not for the
 * first second (GZDoom's rule), so the shot you were firing as you died doesn't respawn you.
 */
const RESPAWN_DELAY = 35;
/** Dummies have nobody to press anything, so they get up on their own. */
const DUMMY_RESPAWN_TICS = 88;
const MAX_NAME = 20;

interface ServerPlayer
{
	id: number;
	name: string;
	sim: PlayerSim;
	health: number;
	frags: number;
	deaths: number;
	life: number;
	dummy: boolean;
	/** Dummies: when they get up. Players: the earliest they can respawn. */
	respawnAt: number;
	/** Fire and jump in the last input, so a respawn needs a fresh press, not one held since dying. */
	held: { fire: boolean; jump: boolean };
	spawnYaw: number;
	lastSeq: number;
	budget: number;
	outbox: GameEvent[];
	/** Where a dummy stands; players spawn at the arena's spawn spots. */
	home: { x: number; z: number } | null;
}

export class GameServer
{
	tick = 0;
	/** Inputs thrown away for arriving faster than the clock allows; shown in the HUD offline. */
	droppedInputs = 0;
	private nextId = 1;
	private readonly players = new Map<number, ServerPlayer>();
	/**
	 * Everyone's position in each of the last few snapshots, for rewinding shots. Only snapshot
	 * tics: those are all a client ever saw, and it interpolates between them, so the rewind must
	 * too (a player's inputs arrive in pairs, so the tics in between aren't a straight line).
	 */
	private readonly history: { tick: number; positions: Map<number, { x: number; y: number; z: number; alive: boolean }> }[] = [];

	constructor(private readonly classes: ReadonlyMap<string, ClassInfo>, private readonly arena: Arena, readonly rules: RoomRules)
	{
		if (!rules.dummies)
			return;
		for (const spot of arena.dummies)
		{
			const dummy = this.add(`Dummy ${spot.model.toUpperCase()}`, true);
			dummy.home = { x: spot.x, z: spot.z };
			dummy.sim.spawn(spot.x, spot.z, 0);
		}
	}

	get playerCount(): number
	{
		return [...this.players.values()].filter((p) => !p.dummy).length;
	}

	join(name: string): { id: number; welcome: ServerMessage }
	{
		const player = this.add(name.trim().slice(0, MAX_NAME) || "Player", false);
		this.respawn(player);
		this.broadcast({ e: "join", p: player.id, name: player.name });
		return { id: player.id, welcome: { t: "welcome", id: player.id, tick: this.tick, rules: this.rules, seed: player.id } };
	}

	leave(id: number): void
	{
		const player = this.players.get(id);
		if (!player)
			return;
		this.players.delete(id);
		this.broadcast({ e: "leave", p: id, name: player.name });
	}

	/** Handles one message from a player; returns anything to send straight back. */
	receive(id: number, message: ClientMessage): ServerMessage[]
	{
		const player = this.players.get(id);
		if (!player)
			return [];
		switch (message.t)
		{
			case "input":
				for (const input of message.inputs.slice(0, INPUT_BUDGET * 2))
					this.applyInput(player, input);
				return [];
			case "ping":
				return [{ t: "pong", time: message.time }];
			default:
				return [];
		}
	}

	/** One server tic: respawns, the rewind history, and the input budget. */
	step(): void
	{
		this.tick++;
		for (const player of this.players.values())
		{
			player.budget = Math.min(INPUT_BUDGET, player.budget + 1);
			if (player.dummy && !player.sim.alive && this.tick >= player.respawnAt)
				this.respawn(player);
		}
		if (!this.snapshotDue)
			return;
		const positions = new Map<number, { x: number; y: number; z: number; alive: boolean }>();
		for (const player of this.players.values())
			positions.set(player.id, { ...player.sim.mover.position, alive: player.sim.alive });
		this.history.push({ tick: this.tick, positions });
		if (this.history.length > MAX_REWIND / SNAPSHOT_INTERVAL + 2)
			this.history.shift();
	}

	/** Whether this tic sends snapshots. */
	get snapshotDue(): boolean
	{
		return this.tick % SNAPSHOT_INTERVAL === 0;
	}

	snapshotFor(id: number): ServerMessage | null
	{
		const player = this.players.get(id);
		if (!player)
			return null;
		const players: PlayerSnapshot[] = [...this.players.values()].map((p) =>
		{
			const pos = p.sim.mover.position;
			const round = (v: number) => Math.round(v * 1000) / 1000;
			return {
				id: p.id, name: p.name, x: round(pos.x), y: round(pos.y), z: round(pos.z), yaw: round(p.sim.yaw), pitch: round(p.sim.pitch),
				health: p.health, alive: p.sim.alive, weapon: p.sim.weapon.ready?.info.name ?? null, frags: p.frags, deaths: p.deaths,
				life: p.life, dummy: p.dummy, speed: round(p.sim.mover.horizontalSpeed),
			};
		});
		const events = player.outbox.splice(0);
		return { t: "snap", tick: this.tick, ack: player.lastSeq, you: { ...player.sim.save(), health: player.health, spawnYaw: player.spawnYaw }, players, events };
	}

	private add(name: string, dummy: boolean): ServerPlayer
	{
		const id = this.nextId++;
		const player: ServerPlayer = {
			id, name, sim: new PlayerSim(this.classes, this.rules, id), health: MAX_HEALTH, frags: 0, deaths: 0, life: 0, dummy,
			respawnAt: 0, held: { fire: false, jump: false }, spawnYaw: 0, lastSeq: -1, budget: INPUT_BUDGET, outbox: [], home: null,
		};
		this.players.set(id, player);
		return player;
	}

	private respawn(player: ServerPlayer): void
	{
		player.health = MAX_HEALTH;
		player.life++;
		if (player.home)
		{
			player.sim.spawn(player.home.x, player.home.z, 0);
			return;
		}
		// The spot farthest from everyone alive, so nobody spawns into a fight.
		const others = [...this.players.values()].filter((p) => p !== player && p.sim.alive && !p.dummy);
		let best = this.arena.spawns[0]!;
		let bestDistance = -1;
		for (const spot of this.arena.spawns)
		{
			const nearest = Math.min(Infinity, ...others.map((p) => Math.hypot(p.sim.mover.position.x - spot.x, p.sim.mover.position.z - spot.z)));
			if (nearest > bestDistance)
			{
				best = spot;
				bestDistance = nearest;
			}
		}
		player.sim.spawn(best.x, best.z, best.yaw);
		player.spawnYaw = best.yaw;
	}

	private applyInput(player: ServerPlayer, input: NetInput): void
	{
		if (!Number.isInteger(input.seq) || input.seq <= player.lastSeq)
			return;
		player.lastSeq = input.seq;
		// Over budget: dropped, but still acked, so the client's prediction gets corrected.
		if (player.budget < 1)
		{
			this.droppedInputs++;
			return;
		}
		player.budget--;
		const clean = sanitizeInput(input);
		const pressed = (clean.fire && !player.held.fire) || (clean.jump && !player.held.jump);
		player.held = { fire: clean.fire, jump: clean.jump };
		if (!player.sim.alive)
		{
			if (pressed && this.tick >= player.respawnAt)
				this.respawn(player);
			return;
		}
		for (const event of player.sim.step(clean, this.arena.solids))
			this.weaponEvent(player, event, input.viewTick);
	}

	private weaponEvent(shooter: ServerPlayer, event: WeaponEvent, viewTick: number): void
	{
		switch (event.type)
		{
			case "sound":
				this.broadcast({ e: "sound", p: shooter.id, name: event.name, channel: event.channel, flags: event.flags, volume: event.volume, attenuation: event.attenuation, pitch: event.pitch }, shooter);
				break;
			case "hitscan":
				this.hitscan(shooter, event, viewTick);
				break;
		}
	}

	private hitscan(shooter: ServerPlayer, event: Extract<WeaponEvent, { type: "hitscan" }>, viewTick: number): void
	{
		const origin = shooter.sim.eye();
		const results = traceBullets(origin, shooter.sim.yaw, shooter.sim.pitch, event.bullets, event.range, this.arena.solids, this.targetsAt(shooter, viewTick));
		const info = this.classes.get(event.weapon.toLowerCase());

		const points: number[] = [];
		const damage = new Map<number, { total: number; points: [number, number, number][] }>();
		results.forEach((result, i) =>
		{
			if (result.target !== null)
			{
				const entry = damage.get(result.target) ?? { total: 0, points: [] };
				entry.total += event.bullets[i]!.damage * (info ? damageScale(info, result.distance) : 1);
				entry.points.push(result.end);
				damage.set(result.target, entry);
			}
			else if (result.hitWorld)
				points.push(...result.end.map((v) => Math.round(v * 1000) / 1000));
		});

		if (points.length > 0)
			this.broadcast({ e: "impacts", p: shooter.id, from: origin, points, damage: event.bullets[0]?.damage ?? 0 }, shooter);
		for (const [victimId, hit] of damage)
		{
			const victim = this.players.get(victimId);
			if (!victim || !victim.sim.alive)
				continue;
			const amount = Math.round(hit.total);
			const at = hit.points.reduce((sum, p) => [sum[0] + p[0], sum[1] + p[1], sum[2] + p[2]], [0, 0, 0]).map((v) => v / hit.points.length) as [number, number, number];
			victim.health -= amount;
			this.broadcast({ e: "hit", p: shooter.id, victim: victim.id, at, from: origin, damage: amount });
			if (victim.health <= 0)
				this.kill(victim, shooter, event.weapon);
		}
	}

	private kill(victim: ServerPlayer, killer: ServerPlayer, weapon: string): void
	{
		victim.health = 0;
		victim.sim.alive = false;
		victim.deaths++;
		victim.respawnAt = this.tick + (victim.dummy ? DUMMY_RESPAWN_TICS : RESPAWN_DELAY);
		if (killer !== victim)
			killer.frags++;
		this.broadcast({ e: "kill", killer: killer.id, victim: victim.id, weapon });
	}

	/** Everyone the shooter could hit, where the shooter saw them: rewound to viewTick. */
	private targetsAt(shooter: ServerPlayer, viewTick: number): TraceTarget[]
	{
		const tick = Math.min(this.tick, Math.max(this.tick - MAX_REWIND, Number.isFinite(viewTick) ? viewTick : this.tick));
		// The snapshots on either side, as the client's interpolation picks them.
		const low = Math.floor(tick / SNAPSHOT_INTERVAL) * SNAPSHOT_INTERVAL;
		const before = this.findHistory(low);
		const after = this.findHistory(low + SNAPSHOT_INTERVAL) ?? before;
		const blend = (tick - low) / SNAPSHOT_INTERVAL;
		const targets: TraceTarget[] = [];
		for (const player of this.players.values())
		{
			if (player === shooter || !player.sim.alive)
				continue;
			const a = before?.get(player.id);
			const b = after?.get(player.id);
			// Not in the history (just joined or respawned in between): use where they are now.
			const now = player.sim.mover.position;
			const pos = a && b && a.alive && b.alive
				? { x: a.x + (b.x - a.x) * blend, y: a.y + (b.y - a.y) * blend, z: a.z + (b.z - a.z) * blend }
				: (b?.alive ? b : null) ?? now;
			targets.push({ id: player.id, box: playerBox(pos.x, pos.y, pos.z, player.sim.params.radius, player.sim.params.height) });
		}
		return targets;
	}

	private findHistory(tick: number): Map<number, { x: number; y: number; z: number; alive: boolean }> | undefined
	{
		for (let i = this.history.length - 1; i >= 0; i--)
		{
			if (this.history[i]!.tick === tick)
				return this.history[i]!.positions;
		}
		return undefined;
	}

	private broadcast(event: GameEvent, except?: ServerPlayer): void
	{
		for (const player of this.players.values())
		{
			if (player !== except && !player.dummy)
				player.outbox.push(event);
		}
	}
}
