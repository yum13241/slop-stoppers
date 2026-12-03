// The hosting check (?hostcheck): can players connect to a game hosted in this browser, and how
// much upload would it take? It asks two public STUN servers how this computer's address looks
// from outside (see src/shared/net/hostcheck.ts for how the answers are read), and runs a room
// full of simulated players to measure the traffic.
import { defaultMap, mapPath } from "../shared/game/gamedata";
import { loadMap } from "../shared/game/arena";
import { Candidate, classifyNat, measureRoomTraffic, NatReport } from "../shared/net/hostcheck";
import { loadGameDefs, readGameFile } from "./defs-loader";

const STUN_A = "stun:stun.cloudflare.com:3478";
const STUN_B = "stun:stun.l.google.com:19302";
const GATHER_TIMEOUT_MS = 6000;
const PLAYER_COUNTS = [4, 8, 16, 24];

/** Collects the ICE candidates a connection gathers with these STUN servers. */
async function gather(servers: string[]): Promise<Candidate[]>
{
	const connection = new RTCPeerConnection({ iceServers: servers.map((urls) => ({ urls })) });
	const found: Candidate[] = [];
	try
	{
		connection.createDataChannel("check");
		const done = new Promise<void>((resolve) =>
		{
			const timer = setTimeout(resolve, GATHER_TIMEOUT_MS);
			connection.addEventListener("icecandidate", (event) =>
			{
				if (!event.candidate)
				{
					clearTimeout(timer);
					resolve();
					return;
				}
				const candidate = parseCandidate(event.candidate);
				if (candidate)
					found.push(candidate);
			});
		});
		await connection.setLocalDescription(await connection.createOffer());
		await done;
	}
	finally
	{
		connection.close();
	}
	return found;
}

/** IPv6 addresses can come in brackets, as in URLs. */
const bare = (address: string) => address.replace(/^\[(.*)\]$/, "$1");

/** The candidate's type, address and port, from its fields or (older browsers) its text. */
function parseCandidate(candidate: RTCIceCandidate): Candidate | null
{
	if (candidate.type && candidate.address && candidate.port)
		return { type: candidate.type, address: bare(candidate.address), port: candidate.port };
	// "candidate:1 1 udp 1686052607 203.0.113.5 54321 typ srflx raddr 0.0.0.0 rport 0"
	const parts = candidate.candidate.split(" ");
	const typeAt = parts.indexOf("typ");
	if (typeAt < 0 || parts.length < 6)
		return null;
	return { type: parts[typeAt + 1]!, address: bare(parts[4]!), port: Number(parts[5]) };
}

function verdictText(report: NatReport): { good: boolean; text: string }
{
	switch (report.verdict)
	{
		case "easy":
			return {
				good: true,
				text: "Your router keeps the same public port whoever you talk to, so players should be able to connect to a game hosted here. "
					+ "Port forwarding or a DMZ for this computer makes it more reliable, but isn't required.",
			};
		case "symmetric":
			return {
				good: false,
				text: "Your router gives each destination its own public port, so most players won't be able to connect to a game hosted here. "
					+ "Use a room on Cloudflare instead, or try from another network.",
			};
		case "unknown":
			return {
				good: false,
				text: "Only one of the two STUN servers answered, so your router couldn't be tested. Try again; if it keeps happening, "
					+ "something on this network blocks one of them.",
			};
		case "blocked":
			return {
				good: false,
				text: "Neither STUN server answered. This network blocks the UDP traffic games need, or there's no internet connection. "
					+ "Hosting from this computer won't work here.",
			};
	}
}

export async function startHostCheck(): Promise<void>
{
	document.title = "Hosting check";
	const root = document.body.appendChild(document.createElement("div"));
	root.id = "hostcheck";
	const add = (tag: string, text = "", className = "") =>
	{
		const element = root.appendChild(document.createElement(tag));
		element.textContent = text;
		if (className)
			element.className = className;
		return element;
	};
	add("h1", "Can this computer host a game?");
	add("p", "This asks two public STUN servers, Cloudflare's and Google's, what your address looks like from the internet. "
		+ "They see your IP address, as any website you visit does; nothing else is sent.");
	const router = add("p", "Testing your router...", "status");
	const addresses = add("div");
	add("h2", "Upload you'd need");
	const upload = add("p", "Measuring...", "status");

	const [onlyA, onlyB, both] = await Promise.all([gather([STUN_A]), gather([STUN_B]), gather([STUN_A, STUN_B])]);
	const report = classifyNat(onlyA, onlyB, both);
	const verdict = verdictText(report);
	router.textContent = verdict.text;
	router.className = verdict.good ? "status good" : "status bad";
	if (report.publicIPv4)
	{
		const line = addresses.appendChild(document.createElement("p"));
		line.textContent = `Your public IPv4 address is ${report.publicIPv4}. If the internet (WAN) address on your router's status page `
			+ "is different, your provider shares one address among several customers (carrier-grade NAT). Then port forwarding and a DMZ "
			+ "can't help, and programs that wait for players to connect over TCP can't be reached. Games that punch through with UDP, "
			+ "as hosting from the browser does, can still work if the router test above passed.";
	}
	const ipv6 = addresses.appendChild(document.createElement("p"));
	ipv6.textContent = report.publicIPv6
		? `IPv6 works here (${report.publicIPv6}). Players who also have IPv6 can usually connect without any router setup.`
		: "No IPv6 here, or the STUN servers couldn't be reached over it.";

	// The traffic depends on the player count far more than on the map; the first map stands in.
	const defs = await loadGameDefs();
	const map = defaultMap(defs);
	const arena = loadMap(await readGameFile(mapPath(map.lump)), map.lump);
	const table = document.createElement("table");
	const head = table.appendChild(document.createElement("tr"));
	for (const title of ["Players", "Upload, everyone fighting"])
		head.appendChild(document.createElement("th")).textContent = title;
	for (const players of PLAYER_COUNTS)
	{
		// The host's own player is in the same page, so only the others need sending to.
		const bitsPerSecond = measureRoomTraffic(defs, arena, players) * (players - 1) * 8;
		const row = table.appendChild(document.createElement("tr"));
		row.appendChild(document.createElement("td")).textContent = String(players);
		row.appendChild(document.createElement("td")).textContent = `${(bitsPerSecond / 1e6).toFixed(1)} Mbit/s`;
	}
	upload.replaceChildren(
		"Measured by running a room of simulated players who all run around and shoot the whole time, so real games need less. "
		+ "Compare with your connection's upload speed (any speed test shows it), and leave some to spare.",
	);
	upload.className = "";
	upload.after(table);
}
