// Plays SNDINFO sounds through Web Audio. Each sound source (a player, a target) has channels
// like UZDoom's: a new sound on a busy channel cuts the old one off, except on CHAN_AUTO or with
// CHANF_OVERLAP. Sounds with a position come from that point in the world; the rest (your own
// gun) play straight into your ears, as UZDoom does for the local player.
import * as THREE from "three";
import { resolveSound, SoundInfo } from "../shared/defs/sndinfo";
import { gameUrl } from "./defs-loader";

const CHANF_NOSTOP = 4096;
const CHANF_OVERLAP = 8192;
/** UZDoom at ATTN_NORM: full volume out to 200 units, silent past 1200. In meters. */
const FULL_VOLUME_RANGE = 200 / 32;
const SILENT_RANGE = 1200 / 32;
/** Cutting a sound off mid-wave clicks; a short fade doesn't. Seconds. */
const STOP_FADE = 0.015;

export interface PlayOptions
{
	/** Whose channels the sound uses. Without one, the sound is on its own and never cut off. */
	source?: object;
	channel?: number;
	flags?: number;
	volume?: number;
	attenuation?: number;
	pitch?: number;
	/** Meters, in the world. Without one, the sound isn't positional. */
	position?: THREE.Vector3;
}

interface Voice
{
	source: object | undefined;
	channel: number;
	/** Lowercase logical name, for $limit. */
	name: string;
	node: AudioBufferSourceNode;
	gain: GainNode;
	stopping: boolean;
}

export class SoundPlayer
{
	readonly context = new AudioContext();
	private readonly master: GainNode;
	private info: SoundInfo = { sounds: new Map(), warnings: [] };
	private readonly buffers = new Map<string, AudioBuffer | null>();
	private readonly voices: Voice[] = [];
	private readonly warned = new Set<string>();

	setVolume(volume: number): void
	{
		this.master.gain.value = volume;
	}

	constructor(volume: number)
	{
		this.master = this.context.createGain();
		this.master.gain.value = volume;
		this.master.connect(this.context.destination);
		// Browsers keep audio suspended until the page gets a click or a key press.
		const resume = () => void this.context.resume();
		addEventListener("pointerdown", resume);
		addEventListener("keydown", resume);
	}

	/** Takes new definitions and (re)loads every file they name. */
	async setSounds(info: SoundInfo): Promise<void>
	{
		this.info = info;
		this.buffers.clear();
		const files = new Set([...info.sounds.values()].flatMap((def) => (def.file ? [def.file] : [])));
		await Promise.all([...files].map(async (file) =>
		{
			try
			{
				// no-cache: re-converted files should show up when the definitions are reloaded.
				const response = await fetch(gameUrl(`sounds/${file}`), { cache: "no-cache" });
				if (!response.ok)
					throw new Error(`${response.status}`);
				this.buffers.set(file, await this.context.decodeAudioData(await response.arrayBuffer()));
			}
			catch (error)
			{
				this.buffers.set(file, null);
				console.warn(`can't load sound ${file}: ${(error as Error).message}`);
			}
		}));
	}

	play(name: string, options: PlayOptions = {}): void
	{
		// Until the page gets its first click, the browser keeps audio paused, and a paused clock
		// doesn't move: anything started now would all play at once on that click, long after
		// it happened. A sound you couldn't hear when it happened is just gone.
		if (this.context.state !== "running")
			return;
		const resolved = resolveSound(this.info, name, (count) => Math.floor(Math.random() * count));
		if (!resolved)
		{
			this.warnOnce(name, `no sound '${name}' in sndinfo.txt`);
			return;
		}
		const buffer = this.buffers.get(resolved.file);
		if (!buffer)
			return;

		const key = name.toLowerCase();
		const channel = options.channel ?? 0;
		const flags = options.flags ?? 0;
		if (options.source && channel !== 0 && !(flags & CHANF_OVERLAP))
		{
			const busy = this.voices.find((v) => v.source === options.source && v.channel === channel && !v.stopping);
			if (busy && flags & CHANF_NOSTOP)
				return;
			if (busy)
				this.stop(busy);
		}
		if (resolved.limit > 0)
		{
			const same = this.voices.filter((v) => v.name === key && !v.stopping);
			for (let i = 0; i <= same.length - resolved.limit; i++)
				this.stop(same[i]!);
		}

		const node = this.context.createBufferSource();
		node.buffer = buffer;
		node.playbackRate.value = resolved.pitch * (options.pitch ?? 1);
		const gain = this.context.createGain();
		gain.gain.value = resolved.volume * (options.volume ?? 1);
		node.connect(gain);

		const attenuation = resolved.attenuation * (options.attenuation ?? 1);
		if (options.position && attenuation > 0)
		{
			// Equal-power panning: HRTF sounds better but costs far more on low-end machines.
			const panner = new PannerNode(this.context, {
				panningModel: "equalpower",
				distanceModel: "linear",
				refDistance: FULL_VOLUME_RANGE / attenuation,
				maxDistance: SILENT_RANGE / attenuation,
				positionX: options.position.x,
				positionY: options.position.y,
				positionZ: options.position.z,
			});
			gain.connect(panner).connect(this.master);
		}
		else
			gain.connect(this.master);

		const voice: Voice = { source: options.source, channel, name: key, node, gain, stopping: false };
		this.voices.push(voice);
		node.onended = () =>
		{
			const index = this.voices.indexOf(voice);
			if (index >= 0)
				this.voices.splice(index, 1);
			gain.disconnect();
		};
		node.start();
	}

	/** Call once a frame, after the camera has moved. */
	updateListener(camera: THREE.Camera): void
	{
		const listener = this.context.listener;
		const position = camera.getWorldPosition(new THREE.Vector3());
		const forward = camera.getWorldDirection(new THREE.Vector3());
		const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.getWorldQuaternion(new THREE.Quaternion()));
		if (listener.positionX)
		{
			const t = this.context.currentTime;
			listener.positionX.setValueAtTime(position.x, t);
			listener.positionY.setValueAtTime(position.y, t);
			listener.positionZ.setValueAtTime(position.z, t);
			listener.forwardX.setValueAtTime(forward.x, t);
			listener.forwardY.setValueAtTime(forward.y, t);
			listener.forwardZ.setValueAtTime(forward.z, t);
			listener.upX.setValueAtTime(up.x, t);
			listener.upY.setValueAtTime(up.y, t);
			listener.upZ.setValueAtTime(up.z, t);
		}
		else
		{
			// Firefox only has the older setters.
			listener.setPosition(position.x, position.y, position.z);
			listener.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
		}
	}

	private stop(voice: Voice): void
	{
		voice.stopping = true;
		const t = this.context.currentTime;
		voice.gain.gain.setValueAtTime(voice.gain.gain.value, t);
		voice.gain.gain.linearRampToValueAtTime(0, t + STOP_FADE);
		voice.node.stop(t + STOP_FADE);
	}

	private warnOnce(key: string, message: string): void
	{
		if (this.warned.has(key))
			return;
		this.warned.add(key);
		console.warn(message);
	}
}
