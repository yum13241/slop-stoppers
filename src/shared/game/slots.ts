// Weapon slots, worked out the way UZDoom does (FWeaponSlots::StandardSetup, PickWeapon,
// PickNextWeapon), so slot setups from UZDoom mods behave the same here:
//  1. the player class's Player.WeaponSlot lists fill their slots, in the order written;
//  2. every other weapon with a Weapon.SlotNumber (0 to 9) joins that slot, placed by
//     Weapon.SlotPriority: the listed weapons sit between 0 and 1 (evenly spaced), so a priority
//     of 0.5 lands in the middle of them, and the default (32767) puts a weapon after all of them.
//     Lower comes first; ties keep definition order. A weapon another class replaces is left out.
import { ClassInfo, isDescendant, WEAPON_SLOT_COUNT } from "../defs/compile";

/** Weapon class names in each slot, 0 to 9, in cycling order. */
export type WeaponSlots = string[][];

export function weaponSlots(classes: ReadonlyMap<string, ClassInfo>, player: ClassInfo): WeaponSlots
{
	const slots: { name: string; position: number }[][] = player.weaponSlots.map((slot) =>
	{
		const weapons = (slot?.weapons ?? []).flatMap((name) => classes.get(name.toLowerCase())?.name ?? []);
		// FWeaponSlot::SetInitialPositions, in UZDoom's fixed point (65536 is a priority of 1).
		return weapons.map((name, i) => ({ name, position: weapons.length === 1 ? 0x8000 : Math.trunc(i * 0xff00 / (weapons.length - 1)) + 0x80 }));
	});
	const placed = new Set(slots.flat().map((entry) => entry.name.toLowerCase()));
	const replaced = new Set([...classes.values()].flatMap((info) => (info.replaces ? [info.replaces.toLowerCase()] : [])));

	for (const info of classes.values())
	{
		const key = info.name.toLowerCase();
		if (key === "weapon" || !isDescendant(info, "Weapon") || placed.has(key) || replaced.has(key))
			continue;
		const slot = Number(info.properties.get("weapon.slotnumber")?.[0] ?? -1);
		if (!Number.isInteger(slot) || slot < 0 || slot >= WEAPON_SLOT_COUNT)
			continue;
		const priority = Number(info.properties.get("weapon.slotpriority")?.[0] ?? 32767);
		slots[slot]!.push({ name: info.name, position: Math.trunc(priority * 65536) });
	}
	// Array.prototype.sort is stable, like UZDoom's insertion sort.
	return slots.map((slot) => slot.sort((a, b) => a.position - b.position).map((entry) => entry.name));
}

/** Where a weapon sits: its slot and its place in it, or null if it's in none. */
export function locateWeapon(slots: WeaponSlots, weapon: string): { slot: number; index: number } | null
{
	const lower = weapon.toLowerCase();
	for (let slot = 0; slot < slots.length; slot++)
	{
		const index = slots[slot]!.findIndex((name) => name.toLowerCase() === lower);
		if (index >= 0)
			return { slot, index };
	}
	return null;
}

/**
 * Pressing a slot's key (UZDoom's PickWeapon): with a weapon from that slot out, the one before it
 * in the slot, wrapping around; otherwise the last one in the slot you can use. So in a slot with
 * the shotgun and the super shotgun, the first press gets the super shotgun. `current` is the most
 * recent pick (the weapon being switched to, if any), so pressing a key twice in a row steps twice
 * even while the first switch is still happening. Returns null when nothing in the slot can be used.
 */
export function pickWeapon(slots: WeaponSlots, slot: number, current: string | null, usable: (weapon: string) => boolean): string | null
{
	const weapons = slots[slot] ?? [];
	const size = weapons.length;
	const at = current ? weapons.findIndex((name) => name.toLowerCase() === current.toLowerCase()) : -1;
	if (at >= 0)
	{
		for (let j = at === 0 ? size - 1 : at - 1; j !== at; j = j === 0 ? size - 1 : j - 1)
		{
			if (usable(weapons[j]!))
				return weapons[j]!;
		}
	}
	for (let i = size - 1; i >= 0; i--)
	{
		if (usable(weapons[i]!))
			return weapons[i]!;
	}
	return null;
}

/**
 * Next or previous weapon (UZDoom's PickNextWeapon and PickPrevWeapon): through the slots in
 * order, 0 to 9, and through each slot in order, wrapping around. Returns null when no other
 * weapon can be used, or the current one isn't in a slot.
 */
export function cycleWeapon(slots: WeaponSlots, current: string | null, step: 1 | -1, usable: (weapon: string) => boolean): string | null
{
	const order = slots.flat();
	if (order.length === 0)
		return null;
	let start: number;
	if (current === null)
		start = step > 0 ? order.length - 1 : 0;
	else
	{
		start = order.findIndex((name) => name.toLowerCase() === current.toLowerCase());
		if (start < 0)
			return null;
	}
	// With nothing out, the starting point is a candidate too.
	const count = current === null ? order.length : order.length - 1;
	for (let i = 1; i <= count; i++)
	{
		const candidate = order[(start + step * i + order.length * i) % order.length]!;
		if (usable(candidate))
			return candidate;
	}
	return null;
}
