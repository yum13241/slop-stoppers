// Measures guns by running their states, for `npm run firerate` (tools/firerate.mjs): the tics
// between shots with fire held and tapped, and how long a gun takes to kill.
//  - Held: fire stays down. Tapped: as fast as the gun takes a new press, never holding through
//    A_ReFire (see WeaponUser.tapping). The two only differ when A_ReFire is on a frame with tics.
//  - Each gun starts raised with a full clip, and never runs out of reserve, so reloads show up
//    but running dry doesn't. Only primary fire is measured.
//  - Time to kill assumes every bullet hits: damage times Weapon.Falloff's multiplier at the
//    distance, each tic's hits added up and rounded, and armor taking its share, as the server
//    does. It's counted from the first shot to the one that kills, averaged over several rolls
//    (they only differ for rolled damage, FBF_DOOMDAMAGE).
import { ClassInfo, isDescendant } from "../defs/compile";
import { SimRandom } from "../sim/random";
import { WEAPON_TOP, WeaponUser, damageScale } from "../sim/weapons";
import type { GameData } from "./gamedata";
import { absorb } from "./items";
import { weaponSlots } from "./slots";

const TICRATE = 35;
/** How long fire is held for the patterns: a minute, long enough for several reloads. */
const RUN_TICS = TICRATE * 60;
/** Rolls averaged for time to kill. */
const ROLLS = 25;
/** Longest repeating pattern looked for, in shots. */
const MAX_PATTERN = 64;

export interface Target
{
	health: number;
	armor: number;
	/** 0 to 100, as Armor.SavePercent is written. */
	savePercent: number;
}

export interface FireRate
{
	/** Tics between shots, as a repeating pattern (reloads included); empty if it never shoots twice. */
	pattern: number[];
	/** False when no pattern repeats; pattern is then the first gaps. */
	repeats: boolean;
	/** Shots per minute, reloads included. */
	rpm: number;
}

export interface GunReport
{
	name: string;
	tag: string;
	held: FireRate;
	tapped: FireRate;
	/** Per distance (meters): shots and seconds to kill, with fire held; null if it never kills. */
	kills: ({ shots: number; seconds: number } | null)[];
}

/** The guns players can have: their classes' weapon slots in order, then start items not in a slot. */
export function playerWeapons(game: GameData): ClassInfo[]
{
	const found = new Map<string, ClassInfo>();
	const add = (name: string) =>
	{
		const info = game.classes.get(name.toLowerCase());
		if (info && isDescendant(info, "Weapon") && !found.has(info.name.toLowerCase()))
			found.set(info.name.toLowerCase(), info);
	};
	for (const player of game.playerClasses)
		for (const slot of weaponSlots(game.classes, player))
			slot.forEach(add);
	for (const player of game.playerClasses)
		player.startItems.forEach((item) => add(item.name));
	return [...found.values()];
}

/** A gun raised and ready, with its clip full and endless reserve. */
function armed(game: GameData, info: ClassInfo, seed: number, tapping: boolean): WeaponUser
{
	const user = new WeaponUser(new SimRandom(seed), game.classes);
	user.give(info.name);
	user.tapping = tapping;
	// Ammo first: select() won't take an empty gun.
	refill(user, info);
	if (!user.select(info.name))
		throw new Error(`${info.name} can't be selected`);
	for (let i = 0; i < 400 && user.psprite.y !== WEAPON_TOP; i++)
		user.tick({ fire: false, altFire: false, zoom: false });
	user.tick({ fire: false, altFire: false, zoom: false });
	return user;
}

function refill(user: WeaponUser, info: ClassInfo): void
{
	for (const property of ["weapon.ammotype", "weapon.ammotype2"])
	{
		const type = info.properties.get(property)?.[0];
		if (type !== undefined && type !== "")
			user.ammo.set(String(type).toLowerCase(), 1e9);
	}
}

/** Holds fire for a number of tics; returns, per tic that shot, the tic and the damage per bullet. */
function holdFire(user: WeaponUser, info: ClassInfo, tics: number): { tic: number; bullets: number[]; weapon: string }[]
{
	const shots: { tic: number; bullets: number[]; weapon: string }[] = [];
	for (let tic = 0; tic < tics; tic++)
	{
		refill(user, info);
		user.tick({ fire: true, altFire: false, zoom: false });
		const bullets: number[] = [];
		let weapon = info.name;
		for (const event of user.events.splice(0))
		{
			if (event.type === "hitscan")
			{
				bullets.push(...event.bullets.map((bullet) => bullet.damage));
				weapon = event.weapon;
			}
		}
		if (bullets.length > 0)
			shots.push({ tic, bullets, weapon });
	}
	return shots;
}

/** The shortest pattern the gaps repeat with (allowing a different start), or the first gaps. */
export function repeatingPattern(gaps: readonly number[]): { pattern: number[]; repeats: boolean }
{
	for (let start = 0; start <= 2; start++)
	{
		const rest = gaps.slice(start);
		for (let length = 1; length <= Math.min(MAX_PATTERN, Math.floor(rest.length / 2)); length++)
		{
			if (rest.every((gap, i) => gap === rest[i % length]))
				return { pattern: rest.slice(0, length), repeats: true };
		}
	}
	return { pattern: gaps.slice(0, 12), repeats: false };
}

function fireRate(game: GameData, info: ClassInfo, tapping: boolean): FireRate
{
	const shots = holdFire(armed(game, info, 1, tapping), info, RUN_TICS);
	const gaps = shots.slice(1).map((shot, i) => shot.tic - shots[i]!.tic);
	const { pattern, repeats } = repeatingPattern(gaps);
	const span = shots.length > 1 ? shots[shots.length - 1]!.tic - shots[0]!.tic : 0;
	return { pattern, repeats, rpm: span > 0 ? (gaps.length / span) * TICRATE * 60 : 0 };
}

function timeToKill(game: GameData, info: ClassInfo, distance: number, target: Target): { shots: number; seconds: number } | null
{
	let shotsTotal = 0;
	let ticsTotal = 0;
	for (let seed = 1; seed <= ROLLS; seed++)
	{
		const user = armed(game, info, seed, false);
		const armor = { amount: target.armor, savePercent: target.savePercent / 100 };
		let health = target.health;
		let first: number | null = null;
		let count = 0;
		let killedAt: number | null = null;
		// Ten seconds is plenty for anything worth measuring.
		for (const shot of holdFire(user, info, TICRATE * 10))
		{
			first ??= shot.tic;
			count++;
			const scale = damageScale(game.classes.get(shot.weapon.toLowerCase()) ?? info, distance);
			health -= absorb(armor, Math.round(shot.bullets.reduce((sum, damage) => sum + damage * scale, 0)));
			if (health <= 0)
			{
				killedAt = shot.tic;
				break;
			}
		}
		if (killedAt === null || first === null)
			return null;
		shotsTotal += count;
		ticsTotal += killedAt - first;
	}
	return { shots: shotsTotal / ROLLS, seconds: ticsTotal / ROLLS / TICRATE };
}

export function measureGun(game: GameData, info: ClassInfo, distances: readonly number[], target: Target): GunReport
{
	return {
		name: info.name,
		tag: String(info.properties.get("tag")?.[0] ?? info.name),
		held: fireRate(game, info, false),
		tapped: fireRate(game, info, true),
		kills: distances.map((distance) => timeToKill(game, info, distance, target)),
	};
}

/** Runs of 3 or more of the same gap are written "12 x9". */
function describePattern(rate: FireRate): string
{
	if (rate.pattern.length === 0)
		return "one shot";
	const parts: string[] = [];
	for (let i = 0; i < rate.pattern.length;)
	{
		let run = 1;
		while (rate.pattern[i + run] === rate.pattern[i])
			run++;
		parts.push(run >= 3 ? `${rate.pattern[i]} x${run}` : Array(run).fill(rate.pattern[i]).join(", "));
		i += run;
	}
	return `${parts.join(", ")}${rate.repeats ? "" : ", ..."}`;
}

/** The report as a text table. */
export function formatReport(reports: readonly GunReport[], distances: readonly number[], target: Target): string
{
	const header = ["Gun", "Held (tics between shots)", "RPM", "Tapped", "RPM", ...distances.map((d) => `Kill at ${d} m`)];
	const rows = reports.map((report) => [
		`${report.tag} (${report.name})`,
		describePattern(report.held),
		report.held.rpm.toFixed(0),
		describePattern(report.tapped) === describePattern(report.held) ? "same" : describePattern(report.tapped),
		report.tapped.rpm.toFixed(0),
		...report.kills.map((kill) => (kill ? `${kill.seconds.toFixed(2)} s, ${Number.isInteger(kill.shots) ? kill.shots : kill.shots.toFixed(1)} shot${kill.shots === 1 ? "" : "s"}` : "no kill")),
	]);
	const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => row[column]!.length)));
	const line = (cells: string[]) => cells.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd();
	return [
		line(header),
		line(widths.map((width) => "-".repeat(width))),
		...rows.map(line),
		"",
		`Target: ${target.health} health${target.armor > 0 ? `, ${target.armor} armor saving ${target.savePercent}%` : ", no armor"}. Every bullet hits; RPM includes reloads.`,
	].join("\n");
}
