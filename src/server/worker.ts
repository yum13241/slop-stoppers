// Static files are served by Workers Static Assets; this only handles /room/<code>.
// Rooms are private: whoever has the code can join. Netcode comes in milestone 2; for now a room
// just relays messages between its sockets, which is enough to test the plumbing end to end.
import { DurableObject } from "cloudflare:workers";

interface Env
{
	ROOMS: DurableObjectNamespace<Room>;
}

// Most players are in the Western Hemisphere; eastern North America is the fairest middle.
const ROOM_LOCATION: DurableObjectLocationHint = "enam";

export default {
	async fetch(request, env): Promise<Response>
	{
		const match = new URL(request.url).pathname.match(/^\/room\/([A-Za-z0-9]{4,12})$/);
		if (!match)
			return new Response("Not found", { status: 404 });
		if (request.headers.get("Upgrade") !== "websocket")
			return new Response("Expected a WebSocket", { status: 426 });

		const id = env.ROOMS.idFromName(match[1]!.toUpperCase());
		return env.ROOMS.get(id, { locationHint: ROOM_LOCATION }).fetch(request);
	},
} satisfies ExportedHandler<Env>;

export class Room extends DurableObject<Env>
{
	override async fetch(_request: Request): Promise<Response>
	{
		const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
		// Hibernation API: an idle room costs nothing while nobody is sending.
		this.ctx.acceptWebSocket(server);
		return new Response(null, { status: 101, webSocket: client });
	}

	override webSocketMessage(sender: WebSocket, message: string | ArrayBuffer): void
	{
		for (const socket of this.ctx.getWebSockets())
		{
			if (socket !== sender)
				socket.send(message);
		}
	}

	override webSocketClose(socket: WebSocket, code: number, reason: string): void
	{
		socket.close(code, reason);
	}
}
