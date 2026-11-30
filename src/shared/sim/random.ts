/** Seeded RNG so the server and a replaying client roll the same spread. Returns 0..255 like Doom's P_Random. */
export class SimRandom
{
	constructor(private state: number)
	{
	}

	byte(): number
	{
		// mulberry32
		this.state = (this.state + 0x6d2b79f5) | 0;
		let t = this.state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) & 255;
	}

	/** Doom's Random2: difference of two rolls, so results cluster around zero. */
	signed(): number
	{
		return this.byte() - this.byte();
	}

	range(min: number, max: number): number
	{
		if (max < min)
			[min, max] = [max, min];
		return min + (this.byte() % (max - min + 1));
	}
}
