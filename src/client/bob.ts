// Weapon bob and view bob. Only your own view moves; nothing here changes the game.
//
// Both run on a clock, so running faster makes the swing bigger but never quicker.
//
// The properties are UZDoom's, plus a Quake style of our own:
//  - Weapon.BobSpeed: how fast the gun swings. At 1 it's Doom's: side to side and back every 64
//    tics, dipping every 32. Weapon.BobRangeX, Weapon.BobRangeY: how far, 1 being the default.
//    Weapon.BobStyle: the shape it traces, with UZDoom's formulas, or Quake (below).
//    +WEAPON.DONTBOB holds the gun still.
//  - Player.ViewBob: how much the camera moves up and down, 0 to 1.5 (0, off, by default). Unlike
//    UZDoom, it doesn't scale the weapon's bob. Player.ViewBobSpeed: tics per cycle, as in UZDoom
//    (20 by default; higher is slower). Player.ViewBobStyle: Doom (UZDoom's: up and down evenly, 8
//    units either way at ViewBob 1 and full speed) or Quake.
// UZDoom's styles grow with your speed on the ground up to your class's top speed, and settle in
// the air. The gun only bobs while its current frame called A_WeaponReady without WRF_NOBOB, as in
// UZDoom.
//
// Quake (V_CalcBob and V_CalcRefdef in Quake's view.c): one number, the bob, from your horizontal
// speed, in the air too: speed x 0.02 (cl_bob), mixed 30% steady and 70% on a sine wave, kept
// between 4 units up and 7 down, so at running speed its top is cut flat. Quake raises the camera
// and the gun by the bob together, so on screen the gun doesn't move up or down; the world does.
// What the gun does on its own is push forward along your view by 0.4 x the bob (back when it's
// negative). Here the camera's part is ViewBobStyle Quake, scaled by ViewBob, and the gun's push is
// BobStyle Quake, scaled by BobRangeY. Both run on the camera's clock (Quake's cl_bobcycle, 0.6 s,
// is about 21 tics), the gun's sped up by BobSpeed, so they stay in step at BobSpeed 1.
import { BobStyle, ClassInfo, ViewBobStyle } from "../shared/defs/compile";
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
/** Quake's cl_bob, and the limits V_CalcBob keeps the bob within, in map units. */
const QUAKE_BOB = 0.02;
const QUAKE_UP = 4;
const QUAKE_DOWN = -7;
/** How far Quake pushes the gun forward for each unit of bob. */
const QUAKE_PUSH = 0.4;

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

/**
 * Quake's V_CalcBob, in map units, for a point in the cycle (radians) and a horizontal speed in
 * map units per second. cl_bobup is 0.5, which makes the cycle a plain sine wave.
 */
export function quakeBob(phase: number, speed: number): number
{
	const bob = speed * QUAKE_BOB;
	return Math.min(QUAKE_UP, Math.max(QUAKE_DOWN, bob * 0.3 + bob * 0.7 * Math.sin(phase)));
}

interface BobTic
{
	weaponPhase: number;
	weaponAmount: number;
	/** How much the gun's frame lets it bob, eased (for the Quake push). */
	weaponGate: number;
	viewPhase: number;
	viewAmount: number;
	/** Horizontal speed in map units per second, ground or air (for Quake). */
	speed: number;
}

const REST: BobTic = { weaponPhase: 0, weaponAmount: 0, weaponGate: 0, viewPhase: 0, viewAmount: 0, speed: 0 };

export class Bob
{
	private previous: BobTic = { ...REST };
	private current: BobTic = { ...REST };

	/**
	 * One tic. speed: your horizontal speed in meters per second; onGround: whether you're on the
	 * ground; maxSpeed: your class's top speed, in meters per second; weaponBobs: whether the gun's
	 * frame allows bob.
	 */
	tic(speed: number, onGround: boolean, maxSpeed: number, weaponBobs: boolean, weapon: ClassInfo | null, player: ClassInfo | null): void
	{
		this.previous = { ...this.current };
		const now = this.current;
		const target = maxSpeed > 0 && onGround ? Math.min(speed / maxSpeed, 1) : 0;
		const ease = (amount: number, toward: number) => amount + (toward - amount) * (toward < amount ? EASE_OUT : EASE_IN);
		const gate = weaponBobs && !weapon?.flags.get("dontbob") ? 1 : 0;

		now.weaponAmount = ease(now.weaponAmount, gate * target);
		now.weaponGate = ease(now.weaponGate, gate);
		now.weaponPhase += (2 * Math.PI / WEAPON_CYCLE_TICS) * number(weapon, "weapon.bobspeed", 1);
		const viewTics = number(player, "player.viewbobspeed", DEFAULT_VIEW_BOB_SPEED);
		now.viewAmount = ease(now.viewAmount, target);
		now.viewPhase += viewTics > 0 ? 2 * Math.PI / viewTics : 0;
		now.speed = speed * UNITS_PER_METER;
	}

	/** Puts the bob back to rest (on spawning). */
	reset(): void
	{
		this.current = { ...REST };
		this.previous = { ...REST };
	}

	/**
	 * The gun's offset in meters (x right, y up, z forward), between the last two tics by alpha.
	 */
	weapon(alpha: number, weapon: ClassInfo | null): { x: number; y: number; z: number }
	{
		if (!weapon)
			return { x: 0, y: 0, z: 0 };
		const style = String(weapon.properties.get("weapon.bobstyle")?.[0] ?? "normal") as BobStyle;
		if (style === "quake")
		{
			const gate = this.at("weaponGate", alpha);
			if (gate === 0)
				return { x: 0, y: 0, z: 0 };
			const phase = this.at("viewPhase", alpha) * number(weapon, "weapon.bobspeed", 1);
			const push = quakeBob(phase, this.at("speed", alpha)) * QUAKE_PUSH / UNITS_PER_METER;
			return { x: 0, y: 0, z: push * number(weapon, "weapon.bobrangey", 1) * gate };
		}
		const amount = this.at("weaponAmount", alpha);
		if (amount === 0)
			return { x: 0, y: 0, z: 0 };
		const { x, y } = shape(style, this.at("weaponPhase", alpha));
		return {
			x: x * WEAPON_RANGE_X * number(weapon, "weapon.bobrangex", 1) * amount,
			y: -y * WEAPON_RANGE_Y * number(weapon, "weapon.bobrangey", 1) * amount,
			z: 0,
		};
	}

	/** How far the camera sits above its normal height, in meters (below when negative). */
	view(alpha: number, player: ClassInfo | null): number
	{
		const scale = Math.min(Math.max(number(player, "player.viewbob", 0), 0), 1.5);
		if (scale === 0)
			return 0;
		const phase = this.at("viewPhase", alpha);
		if ((player?.properties.get("player.viewbobstyle")?.[0] as ViewBobStyle | undefined) === "quake")
		{
			const speed = this.at("speed", alpha);
			return speed === 0 ? 0 : quakeBob(phase, speed) / UNITS_PER_METER * scale;
		}
		const amount = this.at("viewAmount", alpha);
		return amount === 0 ? 0 : Math.sin(phase) * VIEW_RANGE * scale * amount;
	}

	private at(key: keyof BobTic, alpha: number): number
	{
		return lerp(this.previous[key], this.current[key], alpha);
	}
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
