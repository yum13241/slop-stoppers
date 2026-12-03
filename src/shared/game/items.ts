// Items on the map: DECORATE Inventory classes placed in TrenchBroom by class name. The rules for
// picking them up are UZDoom's (Health, BasicArmorPickup, BasicArmorBonus, Ammo, BackpackItem),
// which are Doom's:
//  - Health gives Inventory.Amount up to Inventory.MaxAmount (0, the default, means the player's
//    Player.MaxHealth), and isn't picked up at or above that.
//  - BasicArmorPickup replaces your armor with Armor.SaveAmount points that absorb
//    Armor.SavePercent of damage, unless you already have that many points.
//  - BasicArmorBonus adds Armor.SaveAmount points up to Armor.MaxSaveAmount; with no armor, you get
//    its Armor.SavePercent too.
//  - Ammo gives Inventory.Amount, up to its Inventory.MaxAmount.
//  - BackpackItem gives every ammo type its Ammo.BackpackAmount. UZDoom's also raises how much
//    ammo you can carry; ours doesn't, and so it's only picked up when it gives something.
// Anything with +INVENTORY.ALWAYSPICKUP is picked up even when it gives nothing (Doom's bonuses).
// A taken item comes back after Inventory.RespawnTics (default 30 s, UZDoom's).
import { ClassInfo, isDescendant } from "../defs/compile";
import { UNITS_PER_METER } from "../sim/movement";
import { TICRATE, WeaponUser } from "../sim/weapons";
import { Arena } from "./arena";

export type ItemKind = "health" | "armor" | "armorbonus" | "ammo" | "backpack";

export interface MapItem
{
	/** Its index in the map's item list; the server and every client number them the same way. */
	id: number;
	info: ClassInfo;
	kind: ItemKind;
	/** Bottom center, meters. */
	x: number;
	y: number;
	z: number;
	yaw: number;
}

/** What a pickup can change on a player: their health and armor (the server's) and their ammo. */
export interface Taker
{
	health: number;
	maxHealth: number;
	armor: Armor;
	weapon: WeaponUser;
}

export interface Armor
{
	amount: number;
	/** 0 to 1: how much of each hit the armor takes instead of you. */
	savePercent: number;
}

/** UZDoom's default Inventory.RespawnTics. */
export const DEFAULT_RESPAWN_TICS = 30 * TICRATE;
/** UZDoom's Actor defaults, in map units. */
const DEFAULT_RADIUS = 20;
const DEFAULT_HEIGHT = 16;
/** Doom's P_TouchSpecialThing: an item can be up to 8 units below your feet and still be touched. */
const TOUCH_BELOW = 8 / UNITS_PER_METER;

const property = (info: ClassInfo, name: string): unknown => info.properties.get(name)?.[0];
const numberProperty = (info: ClassInfo, name: string, fallback: number): number =>
{
	const value = Number(property(info, name) ?? fallback);
	return Number.isFinite(value) ? value : fallback;
};

/** What kind of item a class is, or a reason it can't be one yet. */
export function itemKind(info: ClassInfo): ItemKind | string
{
	if (isDescendant(info, "Health"))
		return "health";
	if (isDescendant(info, "BasicArmorPickup"))
		return "armor";
	if (isDescendant(info, "BasicArmorBonus"))
		return "armorbonus";
	if (isDescendant(info, "Ammo"))
		return "ammo";
	if (isDescendant(info, "BackpackItem"))
		return "backpack";
	if (isDescendant(info, "Weapon"))
		return "weapon pickups will come with the Deathmatch mode";
	if (isDescendant(info, "Inventory"))
		return "only Health, BasicArmorPickup, BasicArmorBonus, Ammo and BackpackItem items work so far";
	return "it isn't an Inventory class";
}

/**
 * The map's items: things whose classname is an item class. Other things get a warning (Quake's
 * maps are full of entities we don't have). Run the same way on the server and every client, so
 * the ids match.
 */
export function mapItems(arena: Arena, classes: ReadonlyMap<string, ClassInfo>, warnings: string[] = []): MapItem[]
{
	const items: MapItem[] = [];
	for (const thing of arena.things)
	{
		const info = classes.get(thing.classname.toLowerCase());
		if (!info)
		{
			warnings.push(`line ${thing.line}: there's no class called '${thing.classname}'; skipped`);
			continue;
		}
		const kind = itemKind(info);
		if (kind !== "health" && kind !== "armor" && kind !== "armorbonus" && kind !== "ammo" && kind !== "backpack")
		{
			warnings.push(`line ${thing.line}: '${info.name}' can't be placed: ${kind}`);
			continue;
		}
		items.push({ id: items.length, info, kind, x: thing.x, y: thing.y, z: thing.z, yaw: thing.yaw });
	}
	return items;
}

/** Item size in meters: Radius and Height. */
export function itemSize(info: ClassInfo): { radius: number; height: number }
{
	return {
		radius: numberProperty(info, "radius", DEFAULT_RADIUS) / UNITS_PER_METER,
		height: numberProperty(info, "height", DEFAULT_HEIGHT) / UNITS_PER_METER,
	};
}

/** Whether a player (feet at `at`) touches an item: Doom's box overlap, with its 8-unit slack below. */
export function touches(item: MapItem, at: { x: number; y: number; z: number }, radius: number, height: number): boolean
{
	const size = itemSize(item.info);
	const reach = radius + size.radius;
	if (Math.abs(item.x - at.x) >= reach || Math.abs(item.z - at.z) >= reach)
		return false;
	const above = item.y - at.y;
	return above <= height && above >= -TOUCH_BELOW;
}

export function respawnTics(info: ClassInfo): number
{
	const tics = numberProperty(info, "inventory.respawntics", 0);
	return tics > 0 ? tics : DEFAULT_RESPAWN_TICS;
}

/** Tries to give the item to a player. True if it's taken (the item disappears). */
export function pickUp(item: MapItem, taker: Taker, classes: ReadonlyMap<string, ClassInfo>): boolean
{
	const info = item.info;
	const gave = give(item.kind, info, taker, classes);
	return gave || info.flags.get("alwayspickup") === true;
}

function give(kind: ItemKind, info: ClassInfo, taker: Taker, classes: ReadonlyMap<string, ClassInfo>): boolean
{
	switch (kind)
	{
		case "health":
		{
			const amount = numberProperty(info, "inventory.amount", 1);
			const max = numberProperty(info, "inventory.maxamount", 0) || taker.maxHealth;
			if (taker.health >= max)
				return false;
			taker.health = Math.min(max, taker.health + amount);
			return true;
		}
		case "armor":
		{
			const amount = numberProperty(info, "armor.saveamount", 0);
			if (taker.armor.amount >= amount)
				return false;
			taker.armor.amount = amount;
			taker.armor.savePercent = savePercent(info);
			return true;
		}
		case "armorbonus":
		{
			const max = numberProperty(info, "armor.maxsaveamount", 0);
			if (taker.armor.amount >= max)
				return false;
			if (taker.armor.amount <= 0)
				taker.armor.savePercent = savePercent(info);
			taker.armor.amount = Math.min(max, taker.armor.amount + numberProperty(info, "armor.saveamount", 0));
			return true;
		}
		case "ammo":
			return giveAmmo(taker.weapon, info, numberProperty(info, "inventory.amount", 1));
		case "backpack":
		{
			let gave = false;
			for (const ammo of classes.values())
			{
				// Like UZDoom, only the ammo types themselves, not subclasses that share one's pool.
				if (ammo.parent?.name.toLowerCase() === "ammo")
					gave = giveAmmo(taker.weapon, ammo, numberProperty(ammo, "ammo.backpackamount", 0)) || gave;
			}
			return gave;
		}
	}
}

function giveAmmo(weapon: WeaponUser, ammo: ClassInfo, amount: number): boolean
{
	const max = numberProperty(ammo, "inventory.maxamount", Infinity);
	const have = weapon.ammo.get(ammo.name.toLowerCase()) ?? 0;
	if (amount <= 0 || have >= max)
		return false;
	weapon.giveAmmo(ammo.name, amount);
	return true;
}

/** Armor.SavePercent is written as a percentage, as in UZDoom (33.335 for Doom's green armor). */
function savePercent(info: ClassInfo): number
{
	return Math.min(100, Math.max(0, numberProperty(info, "armor.savepercent", 0))) / 100;
}

/**
 * Doom's armor (P_DamageMobj, and UZDoom's BasicArmor): it takes its share of the hit, rounded
 * down, until it runs out. Returns the damage left for health.
 */
export function absorb(armor: Armor, damage: number): number
{
	if (armor.amount <= 0 || damage <= 0)
		return damage;
	let saved = Math.floor(damage * armor.savePercent);
	if (armor.amount <= saved)
	{
		saved = armor.amount;
		armor.savePercent = 0;
	}
	armor.amount -= saved;
	return damage - saved;
}
