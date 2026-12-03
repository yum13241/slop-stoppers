// Weapon bob and view bob. Only your own view moves; nothing here changes the game.
//
// Both run on a clock, as in Doom, so running faster makes the swing bigger but never quicker. Its
// size grows with your speed on the ground up to your class's top speed, and settles in the air.
//
// The properties are UZDoom's, on our own curves:
//  - Weapon.BobSpeed: how fast the gun swings. At 1 it's Doom's: side to side and back every 64
//    tics, dipping every 32. Weapon.BobRangeX, Weapon.BobRangeY: how far, 1 being the default.
//    Weapon.BobStyle: the shape it traces, with UZDoom's formulas. +WEAPON.DONTBOB holds the gun still.
//  - Player.ViewBob: how much the camera moves up and down, 0 to 1.5 (0, off, by default); at 1
//    and full speed it's UZDoom's 8 units either way. Unlike UZDoom, it doesn't scale the weapon's
//    bob. Player.ViewBobSpeed: tics per cycle, as in UZDoom (20 by default; higher is slower).
// The gun only bobs while its current frame called A_WeaponReady without WRF_NOBOB, as in UZDoom.
import { BobStyle, ClassInfo } from "../shared/defs/compile";
import { UNITS_PER_METER } from "../shared/sim/movement";

/** Doom's weapon bob: 128 of its 8192 fine angles a tic, a full cycle every 64 tics at BobSpeed 1. */
const WEAPON_CYCLE_TICS = 64;
/** How far the gun swings at BobRange 1, sideways and down, in meters in front of the camera. */
const WEAPON_RANGE_X = 0.012;
const WEAPON_RANGE_Y = 0.014;
/** How far the camera moves either way at ViewBob 1 and full speed, in meters: UZDoom's MAXBOB / 2. */
const VIEW_RANGE = 8 / UNITS_PER_METER;
/** UZDoom's default Player.ViewBobSpeed. */
const DEFAULT_VIEW_BOB_SPEED = 20;
/** Per tic, how much of the way the bob's size moves toward its target, growing and settling. */
const EASE_IN = 0.2;
const EASE_OUT = 0.45;

const number = (info: ClassInfo | null | undefined, name: string, fallback: number): number =>
{
	const value = Number(info?.properties.get(name)?.[0] ?? fallback);
	return Number.isFinite(value) ? value : fallback;
};

/** UZDoom's BobWeapon shapes: sideways and down (positive is down), each from -1 to 1. */
function shape(style: BobStyle, angle: number): { x: number; y: number }
{
	const s = Math.abs(Math.sin(angle));
	switch (style)
	{
		case "inverse":
			return { x: Math.cos(angle), y: 1 - s };
		case "alpha":
			return { x: Math.sin(angle), y: s };
		case "inversealpha":
			return { x: Math.sin(angle), y: 1 - s };
		case "smooth":
			return { x: Math.cos(angle), y: 0.5 * (1 - Math.cos(angle * 2)) };
		case "inversesmooth":
			return { x: Math.cos(angle), y: 0.5 * (1 + Math.cos(angle * 2)) };
		default:
			return { x: Math.cos(angle), y: s };
	}
}

interface BobTic
{
	weaponPhase: number;
	weaponAmount: number;
	viewPhase: number;
	viewAmount: number;
}

export class Bob
{
	private previous: BobTic = { weaponPhase: 0, weaponAmount: 0, viewPhase: 0, viewAmount: 0 };
	private current: BobTic = { ...this.previous };

	/**
	 * One tic. speed: your speed on the ground (0 in the air); maxSpeed: your class's top speed,
	 * in the same units; weaponBobs: whether the gun's frame allows bob.
	 */
	tic(speed: number, maxSpeed: number, weaponBobs: boolean, weapon: ClassInfo | null, player: ClassInfo | null): void
	{
		this.previous = { ...this.current };
		const now = this.current;
		const target = maxSpeed > 0 ? Math.min(speed / maxSpeed, 1) : 0;
		const ease = (amount: number, toward: number) => amount + (toward - amount) * (toward < amount ? EASE_OUT : EASE_IN);

		now.weaponAmount = ease(now.weaponAmount, weaponBobs && !weapon?.flags.get("dontbob") ? target : 0);
		now.weaponPhase += (2 * Math.PI / WEAPON_CYCLE_TICS) * number(weapon, "weapon.bobspeed", 1);
		const viewTics = number(player, "player.viewbobspeed", DEFAULT_VIEW_BOB_SPEED);
		now.viewAmount = ease(now.viewAmount, target);
		now.viewPhase += viewTics > 0 ? 2 * Math.PI / viewTics : 0;
	}

	/** Puts the bob back to rest (on spawning). */
	reset(): void
	{
		this.current = { weaponPhase: 0, weaponAmount: 0, viewPhase: 0, viewAmount: 0 };
		this.previous = { ...this.current };
	}

	/** The gun's offset in meters (x right, y up), between the last two tics by alpha. */
	weapon(alpha: number, weapon: ClassInfo | null): { x: number; y: number }
	{
		const phase = lerp(this.previous.weaponPhase, this.current.weaponPhase, alpha);
		const amount = lerp(this.previous.weaponAmount, this.current.weaponAmount, alpha);
		if (amount === 0 || !weapon)
			return { x: 0, y: 0 };
		const style = String(weapon.properties.get("weapon.bobstyle")?.[0] ?? "normal") as BobStyle;
		const { x, y } = shape(style, phase);
		return {
			x: x * WEAPON_RANGE_X * number(weapon, "weapon.bobrangex", 1) * amount,
			y: -y * WEAPON_RANGE_Y * number(weapon, "weapon.bobrangey", 1) * amount,
		};
	}

	/** How far the camera sits above its normal height, in meters (below when negative). */
	view(alpha: number, player: ClassInfo | null): number
	{
		const scale = Math.min(Math.max(number(player, "player.viewbob", 0), 0), 1.5);
		if (scale === 0)
			return 0;
		const phase = lerp(this.previous.viewPhase, this.current.viewPhase, alpha);
		const amount = lerp(this.previous.viewAmount, this.current.viewAmount, alpha);
		return amount === 0 ? 0 : Math.sin(phase) * VIEW_RANGE * scale * amount;
	}
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
