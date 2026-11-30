// Turns the raw downloads in sounds/ into the files the game loads (public/game/sounds).
// Each entry cuts one sound out of its source (a single shot from a demo reel, say), fades the
// end so it never stops on a click, mixes it to mono and peak-normalizes it. Mono because a
// positional sound is a single point anyway, and it halves the size.
// MP3 because every browser's decodeAudioData reads it; ffmpeg's LAME writes the gapless header,
// so the encoder's padding doesn't delay the shot.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const projectRoot = join(dirname(new URL(import.meta.url).pathname), "..");
const outRoot = join(projectRoot, "public/game/sounds");
const manifest = JSON.parse(readFileSync(join(projectRoot, "tools/asset-manifest.json"), "utf8"));

/**
 * Where every sound peaks before its own gain. MP3 overshoots the peaks of hard-clipped sources by
 * a few dB anyway; the browser decodes to float, so that survives, and the game's master volume
 * keeps the mix under full scale.
 */
const PEAK_DB = -2;

const scratch = mkdtempSync(join(tmpdir(), "convert-sounds-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

function zipEntryPath(pack, file)
{
	return pack.root ? `${pack.root}/${file}` : file;
}

function listZip(pack, prefix)
{
	const entries = execFileSync("unzip", ["-Z1", join(projectRoot, pack.zip)], { encoding: "utf8" }).split("\n");
	const full = zipEntryPath(pack, prefix);
	return entries.filter((e) => e.startsWith(full) && !e.endsWith("/")).map((e) => e.slice(full.length));
}

function sourceBytes(pack, file)
{
	if (pack.zip)
		return execFileSync("unzip", ["-p", join(projectRoot, pack.zip), zipEntryPath(pack, file)], { maxBuffer: 64 << 20 });
	return readFileSync(join(projectRoot, pack.file));
}

function filters(entry)
{
	const chain = [];
	if (entry.start !== undefined || entry.end !== undefined)
		chain.push(`atrim=start=${entry.start ?? 0}${entry.end !== undefined ? `:end=${entry.end}` : ""}`, "asetpts=PTS-STARTPTS");
	// Cutting into the middle of a waveform clicks; a few milliseconds of fade hides it.
	if (entry.start)
		chain.push("afade=t=in:d=0.003");
	if (entry.fadeOut && entry.end !== undefined)
		chain.push(`afade=t=out:st=${(entry.end - (entry.start ?? 0) - entry.fadeOut).toFixed(3)}:d=${entry.fadeOut}`);
	chain.push("aformat=channel_layouts=mono");
	return chain;
}

function ffmpeg(args)
{
	return spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-y", ...args], { encoding: "utf8" });
}

// Through files rather than pipes: ffmpeg stops reading once the cut ends (a broken pipe for us),
// and LAME can only write its gapless header into a file it can seek back into.
function convert(input, entry, out)
{
	const source = join(scratch, "source");
	writeFileSync(source, input);
	const chain = filters(entry);

	// In float: volumedetect converts to 16-bit first, so a peak the mono mix pushed over full
	// scale reads as exactly 0 dB.
	const probe = ffmpeg(["-i", source, "-af", [...chain, "aformat=sample_fmts=flt", "astats=measure_perchannel=0:measure_overall=Peak_level"].join(","), "-f", "null", "-"]);
	const peak = /Peak level dB: (-?[\d.]+)/.exec(probe.stderr);
	if (!peak)
		throw new Error(`${out}: ffmpeg couldn't read the source\n${probe.stderr}`);
	const gain = PEAK_DB - Number(peak[1]) + (entry.gain ?? 0);

	const target = join(outRoot, out);
	mkdirSync(dirname(target), { recursive: true });
	const encode = ffmpeg(["-i", source, "-map_metadata", "-1", "-af", [...chain, `volume=${gain.toFixed(2)}dB`].join(","), "-ar", "44100", "-c:a", "libmp3lame", "-q:a", "4", target]);
	if (encode.status !== 0)
		throw new Error(`${out}: ffmpeg failed\n${encode.stderr}`);
	return statSync(target).size;
}

const credits = [];

for (const entry of manifest.sounds)
{
	const pack = manifest.soundPacks[entry.pack];
	if (!pack)
		throw new Error(`${entry.out}: no sound pack '${entry.pack}'`);
	const files = entry.glob
		? listZip(pack, entry.glob).map((f) => [entry.glob + f, entry.out + entry.glob.split("/").pop() + f.replace(/\.\w+$/, ".mp3")])
		: [[pack.file ?? entry.file, entry.out]];
	let bytes = 0;
	for (const [source, out] of files)
	{
		bytes += convert(sourceBytes(pack, source), entry, out);
		const cut = entry.start !== undefined || entry.end !== undefined ? ` (${entry.start ?? 0}-${entry.end ?? "end"} s)` : "";
		credits.push({ out, source: (pack.url ?? zipEntryPath(pack, source)) + cut, author: pack.author, license: pack.license });
	}
	console.log(`${entry.out}: ${files.length} file(s), ${(bytes / 1024).toFixed(0)} KB`);
}

mkdirSync(outRoot, { recursive: true });
writeFileSync(join(outRoot, "CREDITS.json"), JSON.stringify(credits, null, "\t") + "\n");
