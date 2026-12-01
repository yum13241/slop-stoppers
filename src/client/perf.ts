// ?perf: a graph of the last few seconds of frames, for telling stutter apart from its causes.
// Per frame, bottom up: how long the game's own work took (sim, prediction, drawing calls), how
// long the whole frame took (gray: the browser, the GPU and waiting for the screen are the rest),
// how far the mouse moved (blue, on top) and how many mouse events brought that (white, under it).
// Turning at a steady speed, the blue should be even. If it zigzags while the frames are even,
// the movement is arriving unevenly: the white shows whether whole events are going missing.
// Where the browser allows it (WebGL's GPU timer), green is how long the GPU took to draw the frame.

const SAMPLES = 240;
const HEIGHT = 90;
/** Milliseconds per pixel for the frame bars. */
const MS_SCALE = 2;

export class PerfGraph
{
	private readonly canvas: HTMLCanvasElement;
	private readonly context: CanvasRenderingContext2D;
	private readonly interval = new Float32Array(SAMPLES);
	private readonly work = new Float32Array(SAMPLES);
	private readonly mouse = new Float32Array(SAMPLES);
	private readonly events = new Uint8Array(SAMPLES);
	private readonly gpuTime = new Float32Array(SAMPLES).fill(NaN);
	private triangles = 0;
	readonly timer: GpuTimer | null;
	private next = 0;

	/** gpu: what WebGL says it draws with, shown on the graph (software rendering explains a lot). */
	constructor(private readonly gpu: string, gl: WebGL2RenderingContext | WebGLRenderingContext)
	{
		this.timer = GpuTimer.create(gl);
		this.canvas = document.body.appendChild(document.createElement("canvas"));
		this.canvas.id = "perf";
		this.canvas.width = SAMPLES;
		this.canvas.height = HEIGHT;
		this.context = this.canvas.getContext("2d")!;
	}

	/** One frame: ms since the previous one, ms of our own work in it, mouse pixels moved, and in how many events. */
	record(interval: number, work: number, mouse: number, events: number, triangles: number): void
	{
		this.triangles = triangles;
		this.gpuTime[this.next] = this.timer?.latest() ?? NaN;
		this.events[this.next] = Math.min(255, events);
		this.interval[this.next] = interval;
		this.work[this.next] = work;
		this.mouse[this.next] = mouse;
		this.next = (this.next + 1) % SAMPLES;
		this.draw();
	}

	private draw(): void
	{
		const c = this.context;
		c.clearRect(0, 0, SAMPLES, HEIGHT);
		c.fillStyle = "rgba(0, 0, 0, 0.45)";
		c.fillRect(0, 0, SAMPLES, HEIGHT);
		let mouseMax = 1;
		for (const m of this.mouse)
			mouseMax = Math.max(mouseMax, m);
		let worst = 0;
		let long = 0;
		for (let i = 0; i < SAMPLES; i++)
		{
			const at = (this.next + i) % SAMPLES;
			const interval = this.interval[at]!, work = this.work[at]!;
			worst = Math.max(worst, interval);
			if (interval > 25)
				long++;
			c.fillStyle = interval > 25 ? "#d04040" : "#8a8f98";
			c.fillRect(i, HEIGHT - interval / MS_SCALE, 1, interval / MS_SCALE);
			c.fillStyle = "#f0c040";
			c.fillRect(i, HEIGHT - work / MS_SCALE, 1, work / MS_SCALE);
			const gpu = this.gpuTime[at]!;
			if (!Number.isNaN(gpu))
			{
				c.fillStyle = "#40e070";
				c.fillRect(i, HEIGHT - gpu / MS_SCALE - 1, 1, 2);
			}
			c.fillStyle = "#5aa0ff";
			c.fillRect(i, 0, 1, (this.mouse[at]! / mouseMax) * 20);
			c.fillStyle = "#ffffff";
			c.fillRect(i, 22, 1, Math.min(this.events[at]!, 10) * 2);
		}
		// 60 and 30 fps lines.
		c.fillStyle = "rgba(255, 255, 255, 0.5)";
		c.fillRect(0, HEIGHT - 16.7 / MS_SCALE, SAMPLES, 1);
		c.fillRect(0, HEIGHT - 33.3 / MS_SCALE, SAMPLES, 1);
		c.fillStyle = "#fff";
		c.font = "10px monospace";
		c.fillText(`worst ${worst.toFixed(0)} ms  over 25 ms: ${long}`, 4, HEIGHT - 4);
		c.fillText(this.gpu.slice(0, 44), 4, HEIGHT - 28);
		const gpuTimes = [...this.gpuTime].filter((t) => !Number.isNaN(t));
		const gpuText = gpuTimes.length > 0
			? `gpu ${(gpuTimes.reduce((a, b) => a + b, 0) / gpuTimes.length).toFixed(1)} ms avg, ${Math.max(...gpuTimes).toFixed(1)} max`
			: "gpu timer not available";
		c.fillText(`${gpuText}  ${(this.triangles / 1000).toFixed(1)}k tris`, 4, HEIGHT - 16);
	}
}

/**
 * GPU time per frame, from EXT_disjoint_timer_query(_webgl2). Results come back a frame or more
 * later, so latest() is the newest finished one. Browsers often hide the extension (Firefox does
 * by default), in which case create() returns null.
 */
export class GpuTimer
{
	private readonly pending: WebGLQuery[] = [];
	private running: WebGLQuery | null = null;
	private last = NaN;

	private constructor(private readonly gl: WebGL2RenderingContext, private readonly ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number })
	{
	}

	static create(gl: WebGL2RenderingContext | WebGLRenderingContext): GpuTimer | null
	{
		if (!("createQuery" in gl))
			return null;
		const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
		return ext ? new GpuTimer(gl, ext) : null;
	}

	begin(): void
	{
		if (this.running || this.pending.length > 4)
			return;
		this.running = this.gl.createQuery();
		if (this.running)
			this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.running);
	}

	end(): void
	{
		if (!this.running)
			return;
		this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
		this.pending.push(this.running);
		this.running = null;
	}

	latest(): number
	{
		const gl = this.gl;
		while (this.pending.length > 0 && gl.getQueryParameter(this.pending[0]!, gl.QUERY_RESULT_AVAILABLE))
		{
			const query = this.pending.shift()!;
			const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
			if (!disjoint)
				this.last = (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6;
			gl.deleteQuery(query);
		}
		return this.last;
	}
}
