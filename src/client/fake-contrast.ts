// Fake contrast, as in UZDoom (side_t::GetLightLevel, with smooth lighting): walls running
// east-west on the map get one light level, walls running north-south another, and angled walls
// a blend by their angle. Lighting alone shades every wall facing away from the sun the same, so
// two of them meeting at a corner would melt together; this keeps any two walls at an angle apart.
import { WallShade } from "../shared/defs/mapinfo";

/**
 * How much one light level changes a surface's brightness: 1/128, so UZDoom's default -8 and +8
 * make two walls at a right angle differ by an eighth.
 */
const PER_LIGHT_LEVEL = 1 / 128;

/**
 * The brightness factor for a surface facing `normal` (ours: y up, map x is our x, map y is our
 * -z). Floors and ceilings keep 1; a slope gets as much as it leans, so nothing jumps where a ramp
 * turns into a wall. (UZDoom has no slanted walls to copy.)
 */
export function fakeContrast(normal: { x: number; y: number; z: number }, shade: WallShade): number
{
	const across = Math.hypot(normal.x, normal.z);
	if (across < 1e-6)
		return 1;
	// A wall runs perpendicular to its normal, so on the map it runs along (normal.z, normal.x),
	// give or take signs: UZDoom's atan(dy / dx) is atan(|x| / |z|), and dx = 0 (a normal along
	// x) is a wall running north-south.
	const angle = Math.abs(normal.z) < 1e-9 ? Math.PI / 2 : Math.atan(Math.abs(normal.x) / Math.abs(normal.z));
	const level = shade.horiz + angle / (Math.PI / 2) * (shade.vert - shade.horiz);
	return 1 + Math.round(level) * PER_LIGHT_LEVEL * across;
}
