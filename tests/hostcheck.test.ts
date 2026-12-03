import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMap } from "../src/shared/game/arena";
import { GameData, loadGameData } from "../src/shared/game/gamedata";
import { Candidate, classifyNat, measureRoomTraffic } from "../src/shared/net/hostcheck";

const srflx = (address: string, port: number): Candidate => ({ type: "srflx", address, port });
const host: Candidate = { type: "host", address: "0b2f.local", port: 50000 };

describe("hosting check", () =>
{
	it("calls a router easy when both STUN servers see the same public port", () =>
	{
		const report = classifyNat([host, srflx("203.0.113.5", 40001)], [host, srflx("203.0.113.5", 40002)], [host, srflx("203.0.113.5", 40003)]);
		expect(report).toEqual({ verdict: "easy", publicIPv4: "203.0.113.5", publicIPv6: null });
	});

	it("calls it symmetric when the same socket shows a different port to each server", () =>
	{
		const both = [srflx("203.0.113.5", 40003), srflx("203.0.113.5", 40004)];
		expect(classifyNat([srflx("203.0.113.5", 40001)], [srflx("203.0.113.5", 40002)], both).verdict).toBe("symmetric");
	});

	it("can't tell with only one server answering, and reports nothing answering as blocked", () =>
	{
		expect(classifyNat([srflx("203.0.113.5", 40001)], [host], [srflx("203.0.113.5", 40003)]).verdict).toBe("unknown");
		expect(classifyNat([host], [host], [host])).toEqual({ verdict: "blocked", publicIPv4: null, publicIPv6: null });
	});

	it("notes IPv6, and judges the router by IPv4 alone", () =>
	{
		const v6 = srflx("2001:db8::5", 40010);
		const report = classifyNat([srflx("203.0.113.5", 1), v6], [srflx("203.0.113.5", 2)], [srflx("203.0.113.5", 3), v6]);
		expect(report).toEqual({ verdict: "easy", publicIPv4: "203.0.113.5", publicIPv6: "2001:db8::5" });
	});

	describe("room traffic", () =>
	{
		let game: GameData;
		const arena = loadMap(readFileSync(join(__dirname, "fixtures/game/maps/range.map"), "utf8"), "range");
		beforeAll(async () =>
		{
			const root = join(__dirname, "fixtures/game");
			game = await loadGameData(async (path) => readFileSync(join(root, path), "utf8"));
		});

		it("measures what each player is sent, which grows with the player count", () =>
		{
			const few = measureRoomTraffic(game, arena, 2, 1);
			const many = measureRoomTraffic(game, arena, 8, 1);
			expect(few).toBeGreaterThan(0);
			expect(many).toBeGreaterThan(few);
		});
	});
});
