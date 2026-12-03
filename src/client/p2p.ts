// Browser hosting: a game run by one player's browser, with everyone else connected to it directly
// over WebRTC. The Worker's signaling channel (/signal/<code>, see src/shared/net/signal.ts) only
// introduces them; the game goes straight between each player and the host.
//  - HostSession runs the game server in a worker (host-worker.ts), keeps a socket open on the
//    signaling channel so players can join, and carries messages between them and the server.
//  - HostedConnection is a joining player's side.
// Data channels are reliable and ordered, like a WebSocket, since snapshots only carry what
// changed and each builds on the last.
import { ClientMessage, RoomRules, ServerMessage } from "../shared/net/protocol";
import { HostSignal, ICE_SERVERS, JoinerSignal, KEEPALIVE, KEEPALIVE_MS, ToHost, ToJoiner } from "../shared/net/signal";
import { ServerDecoder, WireData } from "../shared/net/wire";
import type { FromWorker, ToWorker } from "./host-worker";
import { JoinableConnection } from "./net";

/** How long a joining player waits for a direct connection before giving up. */
const CONNECT_TIMEOUT_MS = 20000;
/** How long a connection can go quiet ("disconnected") before a joining player gives up on it. */
const DISCONNECTED_MS = 8000;
/** A player this far behind on receiving (in bytes queued) is dropped: their connection can't keep up. */
const MAX_BUFFERED = 1 << 20;
/** The host's own player, as the server worker knows them. */
const LOCAL = "local";
/** Room codes made up for hosts: no 0/O or 1/I to mix up when read out. */
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomCode(): string
{
	const values = crypto.getRandomValues(new Uint32Array(6));
	return [...values].map((v) => CODE_LETTERS[v % CODE_LETTERS.length]).join("");
}

function signalUrl(code: string, role: "host" | "join"): string
{
	const scheme = location.protocol === "https:" ? "wss" : "ws";
	return `${scheme}://${location.host}/signal/${encodeURIComponent(code)}?role=${role}`;
}

/** What to say when the signaling channel can't be reached at all. */
function unreachable(): string
{
	return import.meta.env.DEV
		? "Couldn't reach the signaling server. With npm run dev, hosting also needs `npx wrangler dev` running (see the README)."
		: "Couldn't reach the signaling server.";
}

interface Peer
{
	connection: RTCPeerConnection;
	channel: RTCDataChannel | null;
	/** Settles once the offer is in, so ICE candidates that arrive early wait for it. */
	described: Promise<void>;
}

export class HostSession
{
	/** Whether players can join right now, and if not, why. Shown to the host. */
	status = { text: "Setting up hosting...", good: false };
	onStatus: () => void = () => {};
	/** The host's own player's connection. */
	readonly local: LocalConnection;
	private readonly worker: Worker;
	private readonly peers = new Map<string, Peer>();
	private signal: WebSocket | null = null;
	private keepalive: ReturnType<typeof setInterval> | null = null;
	private stopped = false;

	constructor(readonly code: string, rules: RoomRules)
	{
		this.worker = new Worker(new URL("./host-worker.ts", import.meta.url), { type: "module" });
		this.local = new LocalConnection(`hosting ${code}`, (message) => this.post({ t: "data", peer: LOCAL, data: JSON.stringify(message) }), () => this.stop());
		this.worker.addEventListener("message", (event: MessageEvent<FromWorker>) => this.fromWorker(event.data));
		this.worker.addEventListener("error", (event) => this.local.fail(`The game server stopped: ${event.message || "an error in its worker"}`));
		this.post({ t: "init", rules });
		this.openSignal();
		// Closing the tab closes everyone's connection at once, instead of leaving them to time out.
		addEventListener("pagehide", () => this.stop());
	}

	/** The link to send players. */
	get joinLink(): string
	{
		return `${location.origin}${location.pathname}?join=${this.code}`;
	}

	private setStatus(text: string, good: boolean): void
	{
		this.status = { text, good };
		this.onStatus();
	}

	stop(): void
	{
		if (this.stopped)
			return;
		this.stopped = true;
		if (this.keepalive !== null)
			clearInterval(this.keepalive);
		this.signal?.close(1000, "stopped hosting");
		for (const peer of this.peers.values())
			peer.connection.close();
		this.peers.clear();
		this.worker.terminate();
	}

	private post(message: ToWorker): void
	{
		this.worker.postMessage(message);
	}

	private fromWorker(message: FromWorker): void
	{
		switch (message.t)
		{
			case "ready":
				break;
			case "failed":
				this.local.fail(message.message);
				this.stop();
				break;
			case "send":
				if (message.peer === LOCAL)
				{
					this.local.deliver(message.data);
					break;
				}
				{
					const channel = this.peers.get(message.peer)?.channel;
					if (channel?.readyState !== "open")
						break;
					if (channel.bufferedAmount > MAX_BUFFERED)
					{
						this.closePeer(message.peer);
						break;
					}
					if (typeof message.data === "string")
						channel.send(message.data);
					else
						channel.send(message.data);
				}
				break;
			case "drop":
				// Give the reason, sent just before, a moment to get there.
				setTimeout(() => this.closePeer(message.peer), 500);
				break;
		}
	}

	/** The signaling socket: open as long as the game runs, so players can join. Reconnects if it drops. */
	private openSignal(): void
	{
		if (this.stopped)
			return;
		const socket = new WebSocket(signalUrl(this.code, "host"));
		this.signal = socket;
		let opened = false;
		let refused: string | null = null;
		socket.addEventListener("open", () =>
		{
			opened = true;
			this.keepalive = setInterval(() => socket.send(KEEPALIVE), KEEPALIVE_MS);
		});
		socket.addEventListener("message", (event) =>
		{
			let message: ToHost;
			try
			{
				message = JSON.parse(String(event.data));
			}
			catch
			{
				return;
			}
			if (message.t === "error")
				refused = message.message;
			else if (message.t === "hosting")
				this.setStatus(`Players can join at ${this.joinLink}`, true);
			else
				void this.fromSignal(message);
		});
		socket.addEventListener("close", () =>
		{
			if (this.keepalive !== null)
				clearInterval(this.keepalive);
			this.keepalive = null;
			if (this.stopped)
				return;
			if (refused)
			{
				// The code is taken: nothing to retry.
				this.setStatus(`Players can't join: ${refused}`, false);
				return;
			}
			// Players already in keep playing; only new ones can't join until it's back.
			this.setStatus(`Players can't join right now: ${opened ? "lost the signaling server" : unreachable()} Trying again...`, false);
			setTimeout(() => this.openSignal(), 5000);
		});
	}

	private send(message: HostSignal): void
	{
		if (this.signal?.readyState === WebSocket.OPEN)
			this.signal.send(JSON.stringify(message));
	}

	private async fromSignal(message: Exclude<ToHost, { t: "error" | "hosting" }>): Promise<void>
	{
		const from = message.from;
		if (message.t === "left")
		{
			// Their signaling socket closed: fine once connected, otherwise they gave up. Their side of
			// the channel can open a moment before ours, so give it a few seconds.
			setTimeout(() =>
			{
				if (this.peers.get(from)?.channel?.readyState !== "open")
					this.closePeer(from);
			}, 5000);
			return;
		}
		if (message.t === "ice")
		{
			const peer = this.peers.get(from);
			if (peer)
				await peer.described.then(() => peer.connection.addIceCandidate(message.candidate)).catch(() => {});
			return;
		}
		if (this.peers.has(from))
			return;
		const connection = new RTCPeerConnection({ iceServers: ICE_SERVERS });
		const described = connection.setRemoteDescription({ type: "offer", sdp: message.sdp });
		const peer: Peer = { connection, channel: null, described };
		this.peers.set(from, peer);
		connection.addEventListener("icecandidate", (event) =>
		{
			if (event.candidate)
				this.send({ t: "ice", to: from, candidate: event.candidate.toJSON() });
		});
		connection.addEventListener("connectionstatechange", () =>
		{
			if (connection.connectionState === "failed" || connection.connectionState === "closed")
				this.closePeer(from);
		});
		connection.addEventListener("datachannel", (event) =>
		{
			const channel = event.channel;
			peer.channel = channel;
			channel.addEventListener("message", (e) => this.post({ t: "data", peer: from, data: String(e.data) }));
			channel.addEventListener("close", () => this.closePeer(from));
		});
		try
		{
			await described;
			const answer = await connection.createAnswer();
			await connection.setLocalDescription(answer);
			this.send({ t: "answer", to: from, sdp: answer.sdp ?? "" });
		}
		catch
		{
			this.closePeer(from);
		}
	}

	private closePeer(name: string): void
	{
		const peer = this.peers.get(name);
		if (!peer)
			return;
		this.peers.delete(name);
		peer.connection.close();
		this.post({ t: "close", peer: name });
	}
}

/** The host's own player: messages go to the worker and back, with no network in between. */
export class LocalConnection implements JoinableConnection
{
	onMessage: (message: ServerMessage) => void = () => {};
	onClose: (reason: string) => void = () => {};
	closedReason: string | null = null;

	constructor(readonly label: string, private readonly forward: (message: ClientMessage) => void, private readonly stop: () => void)
	{
	}

	send(message: ClientMessage): void
	{
		if (this.closedReason === null)
			this.forward(message);
	}

	close(): void
	{
		this.stop();
	}

	/** The host's own player gets the same bytes as everyone else, through the same decoding. */
	private readonly decoder = new ServerDecoder();

	deliver(data: WireData): void
	{
		if (this.closedReason === null)
			this.onMessage(this.decoder.decode(data));
	}

	fail(reason: string): void
	{
		if (this.closedReason !== null)
			return;
		this.closedReason = reason;
		this.onClose(reason);
	}
}

/** A joining player's connection to a game hosted in someone's browser. */
export class HostedConnection implements JoinableConnection
{
	readonly label: string;
	onMessage: (message: ServerMessage) => void = () => {};
	onClose: (reason: string) => void = () => {};
	closedReason: string | null = null;
	private readonly connection = new RTCPeerConnection({ iceServers: ICE_SERVERS });
	private readonly channel: RTCDataChannel;
	private readonly signal: WebSocket;
	private readonly queue: string[] = [];
	/** Settles once the host's answer is in, so ICE candidates that arrive early wait for it. */
	private readonly described: Promise<void>;
	private answered: (sdp: string) => void = () => {};
	private readonly timer: ReturnType<typeof setTimeout>;
	private failed = false;

	constructor(code: string)
	{
		this.label = `hosted game ${code.toUpperCase()}`;
		this.channel = this.connection.createDataChannel("game");
		this.described = new Promise<string>((resolve) => { this.answered = resolve; })
			.then((sdp) => this.connection.setRemoteDescription({ type: "answer", sdp }));
		this.signal = new WebSocket(signalUrl(code, "join"));
		let opened = false;
		this.signal.addEventListener("open", () =>
		{
			opened = true;
			void this.offer();
		});
		this.signal.addEventListener("message", (event) => this.fromSignal(String(event.data)));
		this.signal.addEventListener("close", () =>
		{
			// Closed on purpose once the channel is open; before that, it's a failure.
			if (this.channel.readyState !== "open")
				this.fail(this.closedReason ?? (opened ? "Lost the signaling server while connecting." : unreachable()));
		});
		this.connection.addEventListener("icecandidate", (event) =>
		{
			if (event.candidate)
				this.sendSignal({ t: "ice", candidate: event.candidate.toJSON() });
		});
		let quiet: ReturnType<typeof setTimeout> | null = null;
		this.connection.addEventListener("connectionstatechange", () =>
		{
			const state = this.connection.connectionState;
			if (quiet !== null)
				clearTimeout(quiet);
			quiet = null;
			if (state === "failed")
				this.fail(this.channel.readyState === "open" ? "Lost the connection to the host." : directFailed());
			// Nothing heard for a few seconds; the browser only calls it failed after about half a minute.
			else if (state === "disconnected")
				quiet = setTimeout(() => this.fail("Lost the connection to the host."), DISCONNECTED_MS);
		});
		this.channel.addEventListener("open", () =>
		{
			clearTimeout(this.timer);
			for (const data of this.queue.splice(0))
				this.channel.send(data);
			this.signal.close(1000, "connected");
		});
		const decoder = new ServerDecoder();
		this.channel.binaryType = "arraybuffer";
		this.channel.addEventListener("message", (event) => this.onMessage(decoder.decode(event.data as string | ArrayBuffer)));
		this.channel.addEventListener("close", () => this.fail("The host closed the game."));
		this.timer = setTimeout(() => this.fail(directFailed()), CONNECT_TIMEOUT_MS);
		addEventListener("pagehide", () => this.close());
	}

	send(message: ClientMessage): void
	{
		const data = JSON.stringify(message);
		if (this.channel.readyState === "open")
			this.channel.send(data);
		else if (this.channel.readyState === "connecting")
			this.queue.push(data);
	}

	close(): void
	{
		this.fail("left the game");
	}

	private async offer(): Promise<void>
	{
		try
		{
			const offer = await this.connection.createOffer();
			await this.connection.setLocalDescription(offer);
			this.sendSignal({ t: "offer", sdp: offer.sdp ?? "" });
		}
		catch (error)
		{
			this.fail(`Couldn't start a connection: ${(error as Error).message}`);
		}
	}

	private fromSignal(data: string): void
	{
		let message: ToJoiner;
		try
		{
			message = JSON.parse(data);
		}
		catch
		{
			return;
		}
		if (message.t === "error")
			this.closedReason ??= message.message;
		else if (message.t === "answer")
		{
			this.answered(message.sdp);
			this.described.catch(() => this.fail(directFailed()));
		}
		else if (message.t === "ice")
		{
			const candidate = message.candidate;
			void this.described.then(() => this.connection.addIceCandidate(candidate)).catch(() => {});
		}
	}

	private sendSignal(message: JoinerSignal): void
	{
		if (this.signal.readyState === WebSocket.OPEN)
			this.signal.send(JSON.stringify(message));
	}

	private fail(reason: string): void
	{
		if (this.failed)
			return;
		this.failed = true;
		clearTimeout(this.timer);
		this.closedReason ??= reason;
		this.signal.close();
		this.connection.close();
		this.onClose(this.closedReason);
	}
}

function directFailed(): string
{
	return "Couldn't connect to the host directly. One of your networks blocks it (the host can check theirs at /?hostcheck).";
}
