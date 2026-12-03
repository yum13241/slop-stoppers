// Messages for setting up browser hosting: a hosted game's code names a signaling channel (a
// Durable Object at /signal/<code>), where the host and each joining player trade WebRTC offers,
// answers and ICE candidates. Once a player's data channel is open, the game itself goes straight
// between them and the host; the channel only stays open for the host, so more can join.

/** RTCIceCandidateInit, spelled out: the Worker's types don't include WebRTC's. */
export interface IceCandidate
{
	candidate?: string;
	sdpMid?: string | null;
	sdpMLineIndex?: number | null;
	usernameFragment?: string | null;
}

/** From a joining player. */
export type JoinerSignal =
	| { t: "offer"; sdp: string }
	| { t: "ice"; candidate: IceCandidate };

/** From the host, to one joining player. */
export type HostSignal =
	| { t: "answer"; to: string; sdp: string }
	| { t: "ice"; to: string; candidate: IceCandidate };

/** From the signaling channel to the host. */
export type ToHost =
	/** The code is yours: players can join. */
	| { t: "hosting" }
	| { t: "offer"; from: string; sdp: string }
	| { t: "ice"; from: string; candidate: IceCandidate }
	/** A player's signaling socket closed (connected, gave up, or left). */
	| { t: "left"; from: string }
	| { t: "error"; message: string };

/** From the signaling channel to a joining player. */
export type ToJoiner =
	| { t: "answer"; sdp: string }
	| { t: "ice"; candidate: IceCandidate }
	| { t: "error"; message: string };

/** Room codes, for Cloudflare rooms and hosted games alike. */
export const ROOM_CODE = /^[A-Za-z0-9]{4,12}$/;

/** Sent every so often to keep idle sockets open; answered without waking the Durable Object. */
export const KEEPALIVE = "ping";
export const KEEPALIVE_REPLY = "pong";
export const KEEPALIVE_MS = 20000;

/** Public STUN servers both sides ask for their public address. */
export const ICE_SERVERS: { urls: string }[] = [
	{ urls: "stun:stun.cloudflare.com:3478" },
	{ urls: "stun:stun.l.google.com:19302" },
];
