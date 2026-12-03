// Loadouts: before each life, a player picks a primary from the guns their player class offers,
// and gets it on top of the class's start items (the sidearm and its ammo).
//  - A class offers every gun in its weapon slots marked "Weapon.Slot Primary", in slot order (the
//    order the number keys and the wheel go through).
//  - The primary comes as if picked up: its clip loaded, plus Weapon.AmmoGive rounds of its
//    Weapon.AmmoType and Weapon.AmmoGive2 of its Weapon.AmmoType2, as UZDoom gives them.
//  - A pick the class doesn't offer (or none at all) gets the first gun it does offer.
import { ClassInfo } from "../defs/compile";
import { WeaponUser } from "../sim/weapons";
import type { GameData } from "./gamedata";
import { weaponSlots } from "./slots";

const property = (info: ClassInfo, name: string): unknown => info.properties.get(name)?.[0];

/** The guns a player class offers as its primary, in slot order. */
export function loadoutPrimaries(game: GameData, player: ClassInfo): ClassInfo[]
{
	const offered: ClassInfo[] = [];
	for (const slot of weaponSlots(game.classes, player))
	{
		for (const name of slot)
		{
			const info = game.classes.get(name.toLowerCase());
			if (info && String(property(info, "weapon.slot") ?? "").toLowerCase() === "primary")
				offered.push(info);
		}
	}
	return offered;
}

/** The primary a player gets for a pick: the pick itself if the class offers it, otherwise its first. */
export function choosePrimary(offered: readonly ClassInfo[], pick: string | null): ClassInfo | null
{
	const wanted = pick?.toLowerCase();
	return offered.find((info) => info.name.toLowerCase() === wanted) ?? offered[0] ?? null;
}

/** Gives a weapon as a pickup does: the weapon (clip loaded) and its AmmoGive rounds. */
export function giveWithAmmo(user: WeaponUser, info: ClassInfo): void
{
	user.give(info.name);
	for (const [type, give] of [["weapon.ammotype", ["weapon.ammogive", "weapon.ammogive1"]], ["weapon.ammotype2", ["weapon.ammogive2"]]] as const)
	{
		const ammo = property(info, type);
		const amount = Number(give.map((name) => property(info, name)).find((value) => value !== undefined) ?? 0);
		if (ammo !== undefined && Number.isFinite(amount) && amount > 0)
			user.giveAmmo(String(ammo), amount);
	}
}
