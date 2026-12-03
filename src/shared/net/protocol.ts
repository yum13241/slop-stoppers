// Messages between the client and a room, sent as JSON. The client sends its input for every tic;
// the server simulates each one as it arrives (like QuakeWorld), so a client's prediction runs
// exactly the same steps, and sends back snapshots of everyone.
import { MoverState } from "../sim/movement";
import { WeaponState } from "../sim/weapons";

/** One tic of a player's controls. */
export interface NetInput
{
	/** Counts up by one per tic from 0; the server acks the last one it applied. */
	seq: number;
	forward: number;
	side: number;
	jump: boolean;
	/** Radians, three.js convention: yaw 0 looks down -Z and positive turns left; positive pitch looks up. */
	yaw: number;
	pitch: number;
	fire: boolean;
	alt: boolean;
	zoom: boolean;
	reload: boolean;
	/** A weapon class to switch to this tic. */
	select?: string;
	/** Index into the player classes: which movement style. */
	moveClass: number;
	/**
	 * A checksum of the client's predicted state after this input (predictionHash). The server
	 * compares it with its own and only sends your state back when they differ.
	 */
	hash?: number;
	/**
	 * The server tic the client was drawing everyone else at (fractional, since it interpolates).
	 * The server rewinds them to it when this tic's shots are traced, so what you hit on your
	 * screen is what you hit.
	 */
	viewTick: number;
}

/** The part of a player the client predicts: compared with its own guess, and loaded on a mismatch. */
export interface PredictedState
{
	alive: boolean;
	moveClass: number;
	/** Buttons held since the press that respawned you, ignored until let go. */
	heldFromSpawn: { fire: boolean; jump: boolean };
	mover: MoverState;
	weapon: WeaponState;
}

export interface RoomRules
{
	selectEmpty: boolean;
	autoSwitch: boolean;
	/** The practice dummies standing in the range. */
	dummies: boolean;
	/**
	 * Inputs per message, 1 or 2. Two (the default) halves the messages the room is billed for;
	 * one arrives more evenly, so everyone sees you a tic or so sooner.
	 */
	inputBatch: number;
	/**
	 * A map from MAPINFO, by its lump name. Asking for null (or one that isn't listed) gets MAPINFO's
	 * first map; the welcome's rules always name the map the room plays.
	 */
	map: string | null;
	/** Whether the kill command works (it costs a frag, as in Doom). Always on offline. */
	suicide: boolean;
}

export type ClientMessage =
	/**
	 * rules only count for whoever creates the room. primary: the gun picked for your first life
	 * (a class name; see loadout.ts).
	 */
	| { t: "hello"; name: string; rules: RoomRules; primary?: string | null }
	/** The primary for your next life. */
	| { t: "loadout"; primary: string }
	/** Spawn now, if you're waiting to and allowed to (the loadout menu's OK button). */
	| { t: "spawn" }
	/** Kill yourself, if the room's rules allow it. */
	| { t: "kill" }
	| { t: "input"; inputs: NetInput[] }
	| { t: "ping"; time: number };

/** What changes rarely about a player: sent in the roster, only when something in it changes. */
export interface PlayerInfo
{
	id: number;
	name: string;
	frags: number;
	deaths: number;
	/**
	 * Counts lives, so the client knows not to slide a player from where they died. 0: joined but
	 * not spawned yet (picking a loadout), so not drawn.
	 */
	life: number;
	alive: boolean;
	dummy: boolean;
	/** No input from them for a while: frozen on everyone's screen, connection trouble (or a lag switch). */
	lagging: boolean;
}

/**
 * Where a player is, sent only when it changed: id, then feet x, y, z (meters, rounded to
 * millimeters: only drawn, never simulated), yaw (-pi to pi) and pitch (radians, to a thousandth),
 * and horizontal speed (meters per second, which picks the walk or idle animation).
 */
export type MotionRow = [id: number, x: number, y: number, z: number, yaw: number, pitch: number, speed: number];

/** A player as the client sees them: the roster entry and the latest motion, put together by SnapshotReader. */
export interface PlayerSnapshot extends PlayerInfo
{
	x: number;
	y: number;
	z: number;
	yaw: number;
	pitch: number;
	speed: number;
}

export type GameEvent =
	/**
	 * A weapon sound, from another player (yours you already heard). Settings left out are
	 * A_StartSound's defaults: channel 0, flags 0, volume 1, attenuation 1, pitch 0.
	 */
	| { e: "sound"; p: number; name: string; channel?: number; flags?: number; volume?: number; attenuation?: number; pitch?: number }
	/** Where another player's bullets hit the world: x, y, z per bullet, plus the shot's origin. */
	| { e: "impacts"; p: number; from: [number, number, number]; points: number[]; damage: number }
	/**
	 * One shot's bullets hitting a player, added up: everyone sees blood; the shooter also gets a
	 * damage number. pellets: how many of the shot's bullets hit this player, out of `of` fired.
	 */
	| { e: "hit"; p: number; victim: number; at: [number, number, number]; from: [number, number, number]; damage: number; pellets: number; of: number }
	| { e: "kill"; killer: number; victim: number; weapon: string | null }
	/** You picked up an item (only the one who took it hears about it, as in Doom). */
	| { e: "pickup"; item: number }
	| { e: "join"; p: number; name: string }
	| { e: "leave"; p: number; name: string };

export type ServerMessage =
	| { t: "welcome"; id: number; tick: number; rules: RoomRules; seed: number }
	| {
		t: "snap";
		tick: number;
		/** The last input of yours the server has applied (or dropped). */
		ack: number;
		/** Your inputs waiting in the server's jitter buffer. */
		queued: number;
		/**
		 * The fewest that were waiting at any tic in the last second. The client speeds up or slows
		 * down its own clock a little to keep this a bit over one: never running dry, never backing up.
		 */
		queueLow: number;
		health: number;
		armor: number;
		/**
		 * Your state right now, only when it differs from what your client predicted for `ack` (by
		 * the input's hash), on your first snapshot, and when you spawn. spawnYaw is where your last
		 * spawn spot faced: inputs already on their way when you respawned still carry your old
		 * aim, so your own yaw can't be trusted for that.
		 */
		you?: PredictedState & { spawnYaw: number };
		/** Players whose roster entry changed (or who joined) since your last snapshot. */
		roster?: PlayerInfo[];
		/** Players who left since your last snapshot. */
		gone?: number[];
		/** Players whose motion changed since your last snapshot. */
		moves: MotionRow[];
		/** The map's items that are taken right now (ids from mapItems), waiting to respawn. */
		taken: number[];
		events: GameEvent[];
	}
	| { t: "pong"; time: number }
	| { t: "error"; message: string };

/**
 * Tics between snapshots: one, so 35 a second. Messages to players aren't what a room is billed
 * for, and twice as many snapshots halves how far behind everyone else has to be drawn.
 */
export const SNAPSHOT_INTERVAL = 1;
