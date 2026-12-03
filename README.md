# Slop Stoppers

A browser arena shooter in the Doom/Quake mold: hitscan, low spread, fast weapon switching,
endless free-for-all. Weapons are defined in a DECORATE dialect and mapped to models with a
MODELDEF dialect, so balancing means editing text files, not code.

## Running it

```sh
npm install
npm run assets   # converts graphics/ and sounds/ into public/game (already done; needs unzip, ImageMagick, ffmpeg)
npm run dev      # http://localhost:5173
npm run dev:all  # the same, plus the Worker for rooms and hosting (see below)
```

- `/` opens the start screen over the offline range: your name, Play offline (with a map), Host a
  game, Join a game, Cloudflare room, and Settings (name, mouse speed, volume, resolution,
  antialiasing, raw mouse, HUD shape, gun position, blood color, movement style, room key; saved
  in the browser). Starting a game goes to its URL (the flags below), so a link or a reload lands
  in the same place; opening a URL with `?host`, `?join=`, `?room=`, `?map=` or `?play` skips the
  start screen. Names are up to 20 characters; joining a game where someone already has yours
  (ignoring case) makes you "Name (1)", then "(2)", and the game tells you. Letting go of the mouse (Esc) in a game opens the pause menu: Resume, Settings,
  Leave, and the join link when you're hosting. URL flags like `?scale=` still win over the saved
  settings for that visit.
- The game itself, offline on the firing range with practice dummies: click to look, WASD, Space jump,
  **M cycles movement styles**, LMB fire, RMB alt-fire (or zoom), Z zoom, R reload, the number keys
  (weapon slots, as in UZDoom) or the wheel to switch weapons, Tab scores, H hand, B blood color (M, H
  and B change the saved settings too), **F5 reloads the weapon files and models**
  after you edit them. You join without a body: pick a primary in the loadout menu (its number
  keys, the wheel or a click), then OK (which also grabs the mouse), or fire or jump once the
  mouse is grabbed. The menu comes back each time you die. K is the kill command: you die and
  lose a frag, as in Doom. F3 shows the developer overlay (network numbers, movement, every key).
- The HUD puts health and armor bottom left, the gun and its ammo bottom right, the kill feed top
  right and other messages top left. `?hudaspect=4:3` (or `5:4`, `16:10`, `16:9`, `21:9`, `full`,
  the default) keeps it inside a box of that shape, centered, so on a wide screen it sits where a
  4:3 screen's edges would be; nothing is stretched. The choice is remembered. It scales with the
  window's height. Other players have their names over their heads while you can see their head
  (never through walls), fading out between 20 and 35 m.
- `/?host&name=You` hosts a game in this browser: the game server runs in your browser, and the
  people you invite connect straight to you, with nothing going through Cloudflare but the
  introductions. It makes up a code (or pick one: `?host=CODE`); the first click copies the join
  link, `/?join=CODE`, to the clipboard, and holding Tab shows it under the scores. The same rules
  as opening a room apply (`?map=`, `?dummies` and so on). Players and host see each other's IP
  addresses, as in any direct connection. If the host closes the tab, the game ends.
- `/?hostcheck` checks whether players could connect to a game hosted in this browser. It asks two public STUN servers (Cloudflare's and
  Google's) how this computer's address looks from outside: if the router keeps the same public port
  for both, players can usually connect directly; a different port for each (a symmetric NAT) means
  most can't. It also shows the public IPv4 and IPv6 addresses, and the upload a host would need for
  4 to 24 players, measured by running a room of simulated players who all move and shoot.
- `/?room=CODE&name=You` joins room CODE (4-12 letters or digits); whoever has the code can join.
  Opening a room (being the first one in) takes the server's room key, so nobody else can run
  games on its Cloudflare quota: open `/?roomkey=KEY` once and the browser remembers it (and takes
  it out of the address bar); `/?roomkey=` forgets it. A local `wrangler dev` needs no key.
  The first one in sets the room's rules from their URL: `?map=NAME` (a map listed in
  `mapinfo.txt`; without it, the first one listed there), `?selectempty`, `?autoswitch`, `?dummies`,
  `?inputs=1`, `?suicide` (the kill command works in the room). Everyone who joins later plays the room's map, whatever their own URL says. Offline, `?nodummies` removes the dummies and `?lag=150` fakes a
  150 ms round trip.
- `/?gallery` shows every converted model side by side, for checking new assets.
- `?scale=0.5` renders at half resolution, for weak GPUs.
- `?aa=1` turns antialiasing on. It's off by default: at 1080p it made Firefox stutter on a UHD 630.
- `?rawmouse=0` asks the browser for ordinary (OS-adjusted) mouse movement instead of raw input.
- `?perf` graphs the last 4 seconds of frames: gray is each frame's time, yellow the game's own work
  in it, red a frame over 25 ms, and along the top, how far the mouse moved in each frame (blue) and how
  many mouse events brought that (white, two pixels per event). Green is the GPU's time per frame,
  where the browser exposes WebGL's GPU timer (Chromium-based ones do). It also names the GPU
  WebGL is really using and counts the triangles drawn.
- `?volume=0.2` sets the master volume (default 0.5).
- `?blood=purple` (or B in the range) turns blood purple, for events where red is too much.
- `?map=NAME` offline plays `public/game/maps/NAME.map` instead of the default map, listed in
  `mapinfo.txt` or not (see Maps below). On the dev server it also finds id's Quake maps in `tests/fixtures/quake/` (`?map=dm1`),
  and `?map=/path/to/file.map` loads any `.map` the dev server can see.

```sh
npm test           # parsers, weapon sim, game server, collision; content.test.ts checks public/game
npm run typecheck  # client and Worker
npm run fgd        # rewrite TrenchBroom's Actors.fgd from DECORATE (npm run dev does it on every edit)
npm run reference  # rewrite docs/decorate-reference.md from the code (the tests say when it's stale)
npm run firerate   # every gun's tics between shots (held and tapped), RPM and time to kill
npm run build      # -> dist/
npm run worker:dev # build, then Worker + room Durable Object locally on :8787 (serves dist/)
```

The engine tests run on a frozen copy of the game data in `tests/fixtures/game`, so changing
numbers or maps in `public/game` doesn't break them. `tests/content.test.ts` checks the real files
for things that hold whatever the numbers are: everything loads, every gun fires, every map loads,
everything named exists, and `Actors.fgd` is up to date.

`npm run firerate` runs each gun players can have through its states and prints the tics between
shots with fire held and tapped (they differ when `A_ReFire` sits on a frame with tics, since
those tics only pass when fire is let go), the RPM with reloads, and the time to kill at 0, 10, 30
and 60 m. Kills assume every bullet hits, with `Weapon.Falloff`, each tic's damage rounded, and
armor's share, as the server does. Other distances and targets:
`npm run firerate -- 5 20 50 --health 150 --armor 100 --save 33.335`.

Rooms and hosting need the Worker (hosting only to introduce players). `npm run worker:dev` serves
everything from the last build on :8787. To work on the client with hot reload instead, run
`npm run dev:all`: it runs `npm run worker:watch`, `npx wrangler dev` and `npm run dev` in one
terminal, each line labeled with where it came from, and Ctrl+C stops all three. Vite passes `/room` and
`/signal` through to the Worker, so `?room=`, `?host` and `?join=` work on :5173 too. The room
reads the weapon files from `dist/`, so it only sees edits once they're rebuilt. `wrangler dev`
also needs workerd's install script, which npm held back: run `npm install-scripts approve workerd`
(or `npm rebuild workerd`) once.

It's online at https://slopstoppers.skyloftcrew.workers.dev. Cloudflare's Workers Builds deploys
every push to `main` of https://github.com/yum13241/slop-stoppers: it runs `npm test && npm run
build`, then `npx wrangler deploy`, so a failing test stops the deploy. A deploy restarts any
Cloudflare room in progress; hosted games keep running, and players can join them again once the
host has reconnected to `/signal` (a few seconds). To deploy by hand from a fork instead:
`npx wrangler login` once, then `npm run build && npx wrangler deploy`. The Worker is named
`slopstoppers`, so it lands at `https://slopstoppers.<your subdomain>.workers.dev`. Durable Objects
on the free plan need the SQLite kind, which both of ours are.

Set the room key once with `npx wrangler secret put ROOM_KEY` (or in the dashboard, under the
Worker's Settings, Variables and Secrets); deploys keep it. Without one, nobody can open a
Cloudflare room. Hosting in the browser needs no key: the signaling it uses costs next to nothing,
and it's capped per hosted game (16 players connecting at once, 100 messages each, 32 KiB a
message) so it can't be used as a general relay. For `wrangler dev` from another machine, put
`ROOM_KEY=...` in `.dev.vars` (ignored by git).

## Layout

| Path | What |
|---|---|
| `public/game/decorate.txt` | Root DECORATE file; `#include`s the rest of `public/game/decorate/` |
| `public/game/modeldef.txt` | Sprite+frame to model+clip mapping, plus the shared color palette |
| `public/game/sndinfo.txt` | Sound names to files, like UZDoom's SNDINFO |
| `public/game/mapinfo.txt` | Player classes and the maps rooms can play, like UZDoom's MAPINFO |
| `src/shared/defs/` | Tokenizer, DECORATE parser/compiler, MODELDEF, SNDINFO and MAPINFO parsers |
| `src/shared/sim/weapons.ts` | The weapon state machine (runs on the client and the server) |
| `src/shared/game/` | The game server, a player's simulation step, hitscan tracing, the arena |
| `src/shared/net/protocol.ts` | Messages between client and room |
| `src/shared/sim/movement.ts` | Player movement (Quake or Doom style, from DECORATE), sliding along brushes |
| `src/shared/world/` | Convex brushes, the grid over them and box/ray traces; the `.map` parser |
| `src/client/` | Game client (prediction, other players, HUD), gallery, viewmodel, models, sound |
| `src/server/worker.ts` | Worker + `Room` Durable Object, which runs the game server at 35 Hz |
| `public/game/maps/` | Maps (TrenchBroom `.map` files); `public/game/textures/` holds their materials |
| `tools/` | Asset converters (FBX to glTF, sound cutting) and their manifest; `trenchbroom/`, the TrenchBroom game config |

## Maps (TrenchBroom)

Maps are `.map` files from [TrenchBroom](https://trenchbroom.github.io/) (2026.2 or newer), in
`public/game/maps/`. `?map=NAME` plays `public/game/maps/NAME.map` offline. To play a map in rooms,
give it a `map` block in `public/game/mapinfo.txt` (see MAPINFO dialect below); then
`?room=CODE&map=NAME` opens a room on it. The first map listed is the default. `range.map` is the
firing range, the default for now.

1. Link the game config into TrenchBroom's games folder (Windows: `%AppData%\TrenchBroom\games`):
   `ln -s "$PWD/tools/trenchbroom/SlopStoppers" ~/.TrenchBroom/games/SlopStoppers`
2. In TrenchBroom's preferences, under Slop Stoppers, set the game path to this repo's `public/game`.
3. New maps default to the Valve format; save them in `public/game/maps/`.

- Units are Quake's: 32 to a meter, z up. The player is 28 wide and 56 tall, steps up 18 and jumps
  about 45; Quake's stair and doorway habits carry over.
- `info_player_deathmatch` is a spawn spot (its angle is where you face), `info_dummy` a practice
  dummy. Both drop onto the floor below them. Without any `info_player_deathmatch`,
  `info_player_start` is used.
- Items (health, armor, ammo boxes) are the DECORATE classes in `public/game/decorate/items.txt`,
  placed by class name; they drop onto the floor below them too. TrenchBroom's entity list gets
  them from `Actors.fgd`, which is made from DECORATE (with each item's size, what it does, and its
  MODELDEF model): `npm run dev` rewrites it whenever a DECORATE or MODELDEF file changes, and
  `npm run fgd` does it by hand. Then File > Reload Entity Definitions in TrenchBroom. Don't edit
  `Actors.fgd`; `SlopStoppers.fgd` (hand-written, for everything else) includes it.
- Brushes in `worldspawn` and any `func_` entity are solid (doors and lifts don't move yet);
  `func_illusionary` is drawn but not solid; `trigger_` brushes are ignored for now.
- Materials: see `public/game/textures/README.md`. Build with `prototype/` (Kenney's Prototype
  Textures); tool materials live in `special/` (`clip`, `sky` and so on), liquids in `liquid/`.
  TrenchBroom shows the textures; the game still draws each material as a flat color for now.
- Keep sightlines short: no wide-open maps with sniper perches.

## Items

Items work like UZDoom's, which work like Doom's:

| Base class | Picked up when | Gives |
|---|---|---|
| `Health` | below its `Inventory.MaxAmount` (0, the default: the player's `Player.MaxHealth`, 100) | `Inventory.Amount` health, up to that max |
| `BasicArmorPickup` | you have fewer than its `Armor.SaveAmount` points | that many points, absorbing `Armor.SavePercent` (a percentage) of each hit |
| `BasicArmorBonus` | below its `Armor.MaxSaveAmount` | `Armor.SaveAmount` more points, up to that max; with no armor, its `Armor.SavePercent` too |
| `Ammo` | below its `Inventory.MaxAmount` | `Inventory.Amount` rounds |
| `BackpackItem` | any ammo type is below its max | every ammo type's `Ammo.BackpackAmount` |

- `+INVENTORY.ALWAYSPICKUP` takes the item even when it gives nothing (Doom's soulsphere and bonuses).
- Taken items come back after `Inventory.RespawnTics` (default 30 s, as in UZDoom).
- Armor absorbs Doom's way: its share of each hit, rounded down, until its points run out. You
  spawn with none.
- `Inventory.PickupMessage` is shown to whoever picks it up, `Inventory.PickupSound` (a SNDINFO
  name) is played for them.
- Differences from UZDoom: `BackpackItem` doesn't raise how much ammo you can carry, so it's only
  picked up when it gives something. Weapons can't be placed yet (that comes with the Deathmatch
  mode), nor other Inventory classes (`CustomInventory`, powerups).
- Drawn with the MODELDEF model for the first frame of the class's `Spawn` state, as UZDoom does.
  `ROTATING` in the Model block spins it. With no model, a magenta wire box shows where it is.
  For now they're Kenney's crates tinted through MODELDEF's `Material "colormap" Color`.

## Loadouts

Each life is your player class's start items (the sidearm and its ammo) plus a primary you pick:

- The primaries on offer are the guns in the class's weapon slots with `Weapon.Slot Primary`, in
  slot order. A class's `Player.WeaponSlot` lines can narrow them down.
- The primary comes as if picked up: its clip loaded, plus `Weapon.AmmoGive` rounds of its
  `Weapon.AmmoType` and `Weapon.AmmoGive2` of its `Weapon.AmmoType2` (UZDoom's pickup amounts),
  up to each ammo's `Inventory.MaxAmount`. You spawn holding it.
- You join without a body, at a spawn spot, and spawn when you click OK or press fire or jump (no
  wait the first time; after a death, the usual second). Until then other players don't see you.
- While you're waiting to spawn, a menu shows each primary with its pickup model (the MODELDEF model for the
  first frame of its `Spawn` state, drawn upright from its right side), its Tag and its number key.
  The pick is saved in the browser and sent to the room; it counts from your next life. A pick the
  class doesn't offer gets its first primary.
- A class that offers no primaries plays as before: start items only, and no menu.

## MAPINFO dialect

`public/game/mapinfo.txt` is UZDoom's MAPINFO in the new (ZMAPINFO) format, with what the game uses so far:

```
include "mapinfo/more.txt"   // from the game folder, like UZDoom

gameinfo
{
	PlayerClasses = "SS_PlayerHybrid", "SS_Player"   // the first is the default; M cycles through them
	AddPlayerClasses = "SS_PlayerDoom"               // adds to the list instead of starting it over
}

map range "Firing Range"   // maps/range.map, and the title players see
{
	vertwallshade = 16       // fake contrast: optional, these are UZDoom's defaults
	horizwallshade = -16
}
```

- Only maps with a `map` block can be played in rooms, and the first one is the default (offline
  too). A second block for the same map replaces the first.
- Walls get UZDoom's fake contrast, so two walls meeting at a corner never come out the same
  shade even when the sun lights neither: walls running north-south on the map are lighter, walls
  running east-west darker, and angled walls in between, by their angle (UZDoom's smooth fake
  contrast, always on here). `vertwallshade` and `horizwallshade` set how much, halved as in UZDoom
  (so 16 and -16 are +8 and -8 light levels); `evenlighting` turns it off, as Hexen's maps have
  it. A light level is 1/128 of the wall's brightness. Floors and ceilings are left alone, and
  slopes get as much as they lean. `smoothlighting` is accepted and changes nothing.
- Without `PlayerClasses`, every `PlayerPawn` class is playable. Class names may be unquoted.
- UZDoom's other blocks (`episode`, `cluster`, `skill`, `DoomEdNums`, ...) and properties we don't
  use yet are skipped with a warning, so UZDoom MAPINFO loads. Unknown keywords are errors.

## DECORATE dialect

It reads like UZDoom's DECORATE, with these differences. Every action (with its parameters),
property, flag and constant the engine understands is listed in
[docs/decorate-reference.md](docs/decorate-reference.md), which is written from the code.

What carries over from Doom and UZDoom is what weapon and actor files are written around: tic
lengths, how states flow (`Goto`, `Loop`, `A_ReFire`, jumps), spread and damage math, armor, and
item rules, so a weapon pasted from a UZDoom mod times and hits the same. Engine quirks that only
make people add a keyword or a workaround to get the obvious behavior are not copied. For example,
an actor's first frame will run its action functions when the actor spawns, with or without
`NoDelay`, which is accepted and changes nothing. (Map actors don't run their states yet; they
show their first `Spawn` frame.)

- Each tic, the weapon's frames advance first, then fire and weapon switching are checked, in
  UZDoom's order. Every frame lasts its full tics, the first frame of `Fire` included, and what
  `A_WeaponReady` allows lasts for the whole frame that called it.

- A class is written one of two ways:
  - `class SS_AWM : SS_Weapon`, ZScript's header. The parent is required: with none, UZDoom makes
    it an `Object` (Actor's base, by way of `Thinker`), and only actors work here. Properties and
    flags go in `Default { }`. Action functions, named arguments and `States(Weapon)` are only
    allowed in this form. The states themselves are still DECORATE's (no `if`, variables or
    `return`). Punctuation follows UZDoom's ZScript grammar: property lines, frame lines,
    `Stop`, `Loop`, `Wait`, `Fail` and `Goto` end with `;` (`Weapon.SlotNumber 2;`,
    `AKM A 1 A_WeaponReady();`, `TNT1 A 1;`, `Goto Ready;`). Labels, flags, a frame whose action
    is a `{ }` block, function declarations and the blocks themselves don't take one. Calls always
    have parentheses (`A_ReFire();`), and a flag that a class declares (Inventory's, Weapon's,
    PlayerPawn's, ...) is written out in full: `+WEAPON.NOALERT`, not `+NOALERT`. Actor's own
    flags (`+SOLID`) are short, as in ZScript.
  - `Actor SS_Shells : Ammo`, plain DECORATE: properties and flags directly in the body. The
    ZScript-only features above are load errors here. Without a parent it's an `Actor`.
    Lines don't end with `;`: as in UZDoom, a `;` outside `{ }` is an error. A call with no
    arguments is written bare (`A_ReFire`; `A_ReFire()` is an error), and flags can be short
    (`+NOALERT`).
- Sprite names can be any length, or all digits: `AWMBolt BCD 3`, `1911 A 1`. `#### #` works with or
  without quotes.
- Tics run at 35 per second, like Doom.
- `A_FireBullets(h, v, count, damage)`: the damage is exactly what you write. Add
  `FBF_DOOMDAMAGE` to the flags for Doom's ×1d3 roll. The first-shot rule is UZDoom's: one bullet
  with `refire == 0` is exact, and `-1` bullets always gets spread.
- Default `A_Raise`/`A_Lower` speed is 12, not Doom's 6, so a full weapon switch takes about half
  a second instead of nearly one.
- `A_WeaponReady(WRF_NOFIRE)` opens a switch window that stays open until the weapon reaches a
  full `A_WeaponReady` again.
- Reloading is built in, modeled on RRWM's (see below).
- `refire` only counts up for weapons that fire single bullets (it's only used for "first shot is
  exact"), and stops at 255.
- New: `A_ZoomToggle`, `Weapon.ZoomFactor`, `Weapon.ZoomSpread` (spread multiplier while zoomed).
- Bob uses UZDoom's properties (`src/client/bob.ts`). It runs on a clock as in Doom, so moving
  faster makes the swing bigger but never quicker; it grows with your speed on the ground up to
  your class's top speed and settles in the air. At `Weapon.BobSpeed 1` the gun swings side to side
  and back every 64 tics and dips every 32, Doom's timing. `Weapon.BobRangeX` and
  `Weapon.BobRangeY` scale how far (1 is the default), `Weapon.BobStyle` picks UZDoom's shape
  (`Normal`, `Inverse`, `Alpha`, `InverseAlpha`, `Smooth`, `InverseSmooth`), and `+WEAPON.DONTBOB`
  holds a gun still. `Player.ViewBob` (0 to 1.5) moves the camera up and down, 8 units either way
  at 1 and full speed, as in UZDoom; it defaults to 0, off, and unlike UZDoom it doesn't scale the
  weapon's bob. `Player.ViewBobSpeed` is tics per cycle, as in UZDoom (20; higher is slower).
- Not UZDoom's: Quake's bob. `Player.ViewBobStyle Quake` (the other choice is `Doom`) moves the
  camera with Quake's curve: horizontal speed x 0.02, 30% steady and 70% on a sine wave, kept
  between 4 units up and 7 down, in the air too, scaled by `ViewBob`. `Weapon.BobStyle Quake`
  pushes the gun forward along your view by 0.4 x that bob, scaled by `BobRangeY`; it doesn't move
  up, down or sideways, because Quake raises the gun with the camera. Both run on the camera's
  clock (`ViewBobSpeed`; Quake's 0.6 s is about 21 tics), the gun's sped up by `BobSpeed`.
- `A_WeaponOffset`, `A_OverlayOffset` and `A_OverlayRotate` are UZDoom's, flags included
  (`WOF_KEEPX`, `WOF_KEEPY`, `WOF_ADD`, `WOF_RELATIVE`). There's only the weapon's layer:
  `PSP_WEAPON` or 0 work, other layers do nothing. `A_OverlayRotate` turns the weapon in the
  screen's plane (positive is counter-clockwise), which on a 3D viewmodel is its roll.
- Not UZDoom's: `A_WeaponPose(x, y, z, pitch, yaw, roll, flags)` for 3D viewmodels, the whole
  pose at once (UZDoom only turns 3D weapon models in ZScript, with `ModifyBobLayer3D`). x and y
  are `A_WeaponOffset`'s, z moves the gun forward (negative pulls it toward you), pitch tips the
  muzzle up, yaw turns it left, roll is `A_OverlayRotate`'s. Omitted values reset to rest (0, 32,
  0, no rotation), so pass the ones that change by name: `A_WeaponPose(y: 48, pitch: 16)`.
  `A_WeaponPose()` resets the pose. With `WOF_ADD` the values add to the current pose and
  omitted ones stay unchanged.
- Named arguments, in a `class`: `A_FireBullets(3, 1.5, 1, 16, flags: FBF_NORANDOM)`. Same rules as
  UZDoom: only parameters with a default can be named, after all the required ones, in the order
  they're declared; plain arguments after a named one carry on from there. UZDoom's and RRWM's
  actions use the parameter names from their ZScript declarations in UZDoom
  (`A_WeaponOffset(wy: 40)`, `A_AlertMonsters(maxdist: 512)`), which sometimes differ from the
  names in DECORATE documentation. Action functions use their own. Not supported inside
  expressions (`random(...)`).
- `A_Jump`, `A_JumpIf` and `A_JumpIfNoAmmo` take DECORATE's numbered jumps too: `A_JumpIf(x, 2)`
  goes two states on (0 doesn't jump). It has to land on the class's own states.
- New: `A_SetSprite("Name")` swaps the sprite and keeps the frame.
- `A_StartSound(sound, channel, flags, volume, attenuation, pitch)` and the older `A_PlaySound`
  work like UZDoom's: a sound on a busy channel cuts off the one playing there, except on
  `CHAN_AUTO` or with `CHANF_OVERLAP`; `CHANF_NOSTOP` skips it instead. Looping isn't supported yet.
- Bullets stop at UZDoom's `PLAYERMISSILERANGE`, 8192 units (256 m; vanilla Doom's was 2048).
  `Weapon.Range` changes it per weapon; `A_FireBullets`' 7th argument changes it per shot, like UZDoom.
- New: `Weapon.Falloff near, far, fraction` (meters): full damage up to `near`, blending to
  `fraction` × damage at `far`. A fraction over 1 is reverse falloff (the AWM's damage climbs).
- Right-click runs `AltFire`; on weapons without one it runs `Zoom` (with `WRF_ALLOWZOOM`).
- Either way, `{ A_One(); A_Two(); }` blocks work (plain calls only). Inside one, every call has
  parentheses and ends with `;`, as in UZDoom's anonymous functions.
- Action functions, in a `class`: `action void A_FireRound(int count, double spread = 1.5) { A_FireBullets(spread, 1, count, 14); }`.
  Call them from states like built-in actions. Their bodies are action blocks too, so `if`,
  variables and return values aren't supported. Parameters can be used in any argument; `int`
  and `bool` ones convert what's passed. Subclasses inherit them, and a subclass's function with the
  same name replaces its parent's everywhere, even in inherited states (every function acts like
  a ZScript `virtual` one). `A_Jump`/`A_JumpIf` inside one jumps, as it does in a state.
  States in a base class can't `Goto` a label only the children have (like UZDoom); use
  `ResolveState("Ready")` as the frame's action, as in ZScript: it looks the label up in the
  weapon that's running and jumps there.
- A loop of 0-tic states that nothing can jump out of (a `Wait` on a 0-tic frame whose action
  doesn't jump) is a load error.
  Calling the wrong number of arguments, a typo in a name, reusing a built-in action's name, or a
  function that ends up calling itself is a load error.
- UZDoom actions we haven't implemented load as warnings, not errors.
- `Player.StartItem "Class", amount` works like UZDoom's: what a player spawns with, the amount
  defaulting to 1. A weapon comes with a full clip but no reserve, so list its ammo too. A class
  with any start items of its own replaces its parent's whole list. You spawn holding your primary
  (see Loadouts), or with none, the first weapon listed that has ammo. Only weapons and ammo can be start items for now (others warn), and
  a name that isn't an inventory class is a load error.
- Weapon slots are UZDoom's: `Player.WeaponSlot 3, "SS_IZH43", "SS_Other"` fills a slot for a
  player class (a child keeps its parent's slots and changes only the ones it sets), then every
  other weapon with `Weapon.SlotNumber` (0 to 9) joins its slot, placed by `Weapon.SlotPriority`
  (lower first; the listed weapons sit between 0 and 1, and the default puts a weapon after them).
  A slot key picks the last weapon in the slot first and steps backward on each press; the wheel
  goes through slots 0 to 9 in order. `Weapon.Slot Primary`/`Sidearm` is something else: it marks
  the guns a loadout offers as a primary (see Loadouts).

## Reloading

Modeled on RRWM, a reloading library for UZDoom weapons, built into `Weapon` instead of a
`ReloadableWeapon` base class:

- `Weapon.ClipCapacity N` gives a weapon a clip. Without one, it fires straight from the ammo pool,
  like Doom. With one, `A_FireBullets` (with `FBF_USEAMMO`, the default) takes `Weapon.AmmoUse`
  from the clip, and so does AltFire if `Weapon.AmmoType2` is the same type (with `AmmoUse2`).
  The ammo pool is the reserve that reloads take from. The clip survives being holstered.
- The `Reload` state is entered by the reload key, by pressing fire when the clip can't fire,
  by `Weapon.ReloadMode RM_FULLAUTO` after 10 tics in Ready unable to fire, or by the weapon
  itself (`Goto Reload`). `RM_SEMIAUTO` (the default, as in RRWM) doesn't do the timer;
  `RM_MANUAL` only reloads on the key. Holding fire through the last shot doesn't reload; press it
  again.
- `A_WeaponReady` takes reload requests wherever it allows firing, so `A_ReloadableWeaponReady`
  is just another name for it. A `WRF_NOFIRE` switch window doesn't take them.
- `A_ReloadFullClip`, `A_ReloadOneRound`, `A_CheckReloadDone` (jumps to `ReloadDone`, else
  `Ready`, when full, out of reserve, or interrupted), `A_DryReFire`. In a round-by-round loop,
  pressing reload again stops it, and firing goes to `FireReload`/`AltFireReload` if they exist.
  `A_ReloadOneRound` starts a sequence that only `A_CheckReloadDone` or firing ends (`A_ReFire`
  too, as in RRWM), so a fixed reload animation that loads with it, one round per step, has to
  call `A_CheckReloadDone` before going back to `Ready`. A path from `A_ReloadOneRound` to `Ready`
  without it is a load error.
- Dry fire states: `DryFire`, `DryHold`, `DryFireCooldown` and their `DryAlt` versions.
- `A_JumpIf(GetClipAmount() == 0, "Label")`. `invoker.GetClipAmount()` works too, and so do
  `GetClipCapacity()` and `CountInv("Type")`.
- Unlike RRWM, a clip loads one round at a time even when a shot takes more (`AmmoUse 2`), so a
  gun can be left holding an odd number. The IZH-43 does it the other way: each barrel is its
  own one-shell shot, and Fire with both loaded calls `A_FireBullets` twice.

## Netcode

The room's Durable Object runs `GameServer` (`src/shared/game/server.ts`), which decides
everything: movement, weapons, hits, health, deaths and respawns. The offline range runs the very
same class in the page, so playing offline tests the netcode too.

- Clients send their input for every tic, two tics per message (`?inputs=1` when opening a room
  sends one: others see you a tic or so sooner, but the room is billed for twice the messages).
- The server queues each player's inputs and runs one per tic, so everyone moves evenly however
  their inputs arrive (in pairs, or in clumps from a slow machine). Each client runs its clock up
  to 4% fast or slow to keep about one input waiting there: enough not to run dry, little enough
  not to add delay. A real backlog (after a hiccup) runs two a tic until it's gone, but never
  more than one a tic on average, so nobody can run faster by sending more.
- Your own movement and gun are predicted: the client runs each input right away and sends a
  checksum of the state it predicted along with it. Every snapshot (35 a second) says which input
  the server reached; if the server's state after that input has a different checksum, the
  snapshot carries the server's state, and the client takes it and replays the rest. The HUD
  counts these corrections. Normally it stays at 0.
- Snapshots only carry what changed since the last one: positions of players who moved, and
  scoreboard entries (name, frags, deaths, alive) that changed. Health and armor always come.
  Positions are rounded to millimeters, and hit and impact effects to centimeters, since they're
  only drawn. Snapshots are binary (`src/shared/net/wire.ts`; everything else is JSON text):
  numbers as small variable-length integers at those precisions, and sound and weapon names sent
  once per connection, then referred to by number. With everyone running and shooting, a host's
  upload is about 0.55 Mbit/s for 8 players and 3.8 Mbit/s for 24 (it was 1.65 and 12.9 as JSON).
  `/?hostcheck` measures it on your map.
- Everyone else is drawn slightly in the past, between snapshots: one tic plus however much the
  snapshots' arrival jitters, so about 30-50 ms on a steady connection (the HUD shows it). Each
  input says which tic you were looking at, and the server rewinds everyone to it (up to about
  0.34 s, enough for pings up to about 250 ms) when it checks that tic's shots, so you hit what you aimed at on your screen. The HUD's "hits"
  shows server-confirmed hits against the ones your screen showed; they should match.
- Lag switches (cutting your connection, then letting it all through at once) don't pay. You
  can't catch up faster than real time, while cut off you stand still where everyone can shoot
  you, and the server times every input against when that player's inputs usually arrive:
  anything more than about 0.1 s later than usual gets no extra rewind, so those shots miss.
  Steady high ping keeps its full rewind. Players whose inputs have stopped show as lagging on
  the scoreboard.
- Backtracking (a cheat claiming it was looking at an older tic, to hit where someone was before
  they reached cover) doesn't pay either: a shot gets no more rewind than that player's inputs
  usually claim, plus some jitter, and never more than the cap above.
- Wall impacts from your own shots show at once; blood and damage numbers wait for the server.
- Everything a player fires in one tic is one shot (the double-barrel's Fire is two `A_FireBullets`
  calls, one per barrel). Each player it hits takes the bullets that hit them as one total: one
  damage number and one blood burst. For shots of several bullets the number says how many hit,
  out of how many were fired: `30 (5/20)`. Every bullet can still hit a different player.
- Dying works like Doom's deathmatch: your view sinks to the floor and turns toward whoever killed
  you (the mouse does nothing while you're dead), and you respawn by pressing fire or jump, after a
  second so the trigger you were holding doesn't do it. The button you respawned with does nothing
  until you let go of it, so you don't hop or shoot the moment you appear. The spawn spot is the
  one farthest from everyone. Practice dummies get up on their own.
- Sounds that happen before a window has been clicked are dropped: browsers keep a page silent
  until then.
- A hosted game (`?host`) runs the same `GameServer` in a web worker in the host's browser, since
  browsers slow a page's own timers to about once a second while its tab is in the background
  (`src/client/host-worker.ts`, with `PeerRoom` in `src/shared/net/peer-room.ts`). The page
  carries messages between it and everyone: the host's own player through the worker, everyone
  else over WebRTC data channels (`src/client/p2p.ts`), reliable and ordered like a WebSocket.
  To connect, a joining player and the host trade a WebRTC offer, answer and ICE candidates
  through the Worker's `Signal` Durable Object at `/signal/CODE`, which only the host stays
  connected to. Both ask public STUN servers (Cloudflare's and Google's) for their public address.
  There's no relay (TURN) and no fallback to a Cloudflare room yet: when a direct connection
  can't be made (a symmetric NAT on either end), joining fails after 20 seconds and says so.

## Running dry

With nothing loaded and nothing to reload from, pulling the trigger runs the weapon's `DryFire`
state (ours click). Two rules a host will be able to change, on `WeaponUser`:

- `selectEmpty` (off): whether you can select a weapon with no ammo at all, loaded or in reserve.
  Zandronum has the same as a server option; switching to an empty gun only gets you killed.
- `autoSwitch` (off): Doom's switch on empty. Firing an empty weapon lowers it and raises the best
  one with ammo, by UZDoom's `Weapon.SelectionOrder` (lowest first). Off for endless FFA, where
  you'd rather keep your primary out and go for the ammo box you can see; a Doom-style
  deathmatch would turn it on.

## SNDINFO dialect

`public/game/sndinfo.txt` maps the names DECORATE plays to files under `public/game/sounds/`:

```
weapons/awm/fire1		weapons/awm-fire1.mp3
weapons/awm/fire2		weapons/awm-fire2.mp3
$random weapons/awm/fire { weapons/awm/fire1 weapons/awm/fire2 }
$pitchset weapons/akm/fire 0.96 1.04    // a random playback rate each time
$limit weapons/akm/fire 5               // at most 5 at once; another one stops the oldest
```

Also `$alias`, `$volume` and `$attenuation`. Settings on the name you play win over the ones on
the sound it leads to. Other UZDoom directives load as warnings. A name that refers to a sound
that isn't defined is an error when the file loads. Your own weapon's sounds aren't positional;
everything else comes from where it happened, full volume out to about 6 m and silent past 37 m
(UZDoom's 200 and 1200 units) at attenuation 1.

The files are cut out of the raw downloads in `sounds/` by `npm run assets` (`tools/convert-sounds.mjs`,
driven by the `sounds` list in `tools/asset-manifest.json`): trimmed, faded out, mixed to mono,
peak-normalized and encoded as MP3, which every browser can decode.

## Movement

Player classes in `public/game/decorate/player.txt` (anything inheriting `PlayerPawn`) set the
movement with `Player.*` properties, in Quake units (32 per meter) per second:

| Class | Style |
|---|---|
| `SS_PlayerHybrid` (default) | **HybridMove**: QuakeWorld, plus hold-to-bunnyhop, Quake 3-style stair jumping, and Squake-style speed caps |
| `SS_PlayerQW` | Plain QuakeWorld: no autojump (jumps buffer like QW's), no caps, no air step-up |
| `SS_Player` | **Simple**, the parent of the others: snappy Doom movement (friction 0.7, thrust 2.75, 321 ups top speed) where the air works like the ground (`Player.AirControl 1`, `Player.DoomAirFriction 0.7`), with a floaty 48-unit hop |
| `SS_PlayerDoom` | Doom: `Player.Thrust` plus `Player.DoomFriction` per tic, and air control 0.25 with UZDoom's matching air friction (`Player.DoomAirFriction 0`; UZDoom's default `sv_aircontrol` is 1/256, Doom had none). Jumps like UZDoom: 36 units high, and a 24-unit mid-air step-up reaches ledges about 60 units high |

These classes are presets; every `Player.*` number is meant to become a slider in the host menu.

In the Doom-style classes (Simple and Doom), hopping isn't faster than running: unlike UZDoom or
Skulltag, air control only steers, and never raises your speed past running speed. The Quake-style
classes keep bunnyhopping.

Moving diagonally is no faster than moving straight. For Doom movement, `Player.NormalizeMove 0`
lets forward and side thrust add up as in Doom instead, so a diagonal is about 1.41 times as fast.

The Quake path follows QuakeWorld's `pmove.c` (GPL). Credits and terms for everything we took from
elsewhere (Quake, ZMovement, Squake) are in `THIRD_PARTY.md`. Thank you my man Ivory.

## MODELDEF dialect

```
Material "Wood" Color "B5703A"          // global palette, applied by material name

Model SS_AWM                            // class name; several blocks per class are fine
{
	Path "models/weapons"
	Model 0 "awm.glb"
	Scale 0.5 0.5 0.5
	Offset 0 -0.12 -0.44                // meters: right, up, toward camera (held to the side)
	CenterOffset 0 -0.17 -0.42          // used instead when the gun is centered
	Frame AWM A 0 ""                    // "" = rest pose
	Frame AWMFire AB 0 "FireWOBullet" 0 Speed 1.1
	Frame AWMScope A -1                 // -1 = no model
	FrameIndex AWMFire C 0 "FireWOBullet" 6   // hold keyframe 6 of the clip: a pose, no blending
	FrameIndex AWMFire D 0 "FireWOBullet" 9 Blend   // get to keyframe 9 over this frame's tics
	Muzzle -0.013 0.052 -0.275          // one per barrel, model meters (optional)
	MuzzleFlash "models/sprites/muzzle-flash.png" 0.035
}
```

A gun with a clip fires round N from muzzle N mod the number of `Muzzle` lines, so a
double-barrel's barrels flash one at a time. `MuzzleFlash` draws that image (size in meters) at
each muzzle that fires; every gun's muzzle flash also lights it up from above, at the barrel that
fired.

A clip keeps playing across consecutive frames that name it; otherwise it starts at the given
tic (default 0). `FrameIndex` with a clip name instead holds one of the clip's keyframes for the
whole frame, like UZDoom's model frames. With `Blend` it instead moves there through the clip over
the frame's own tics, starting from where the clip was, so DECORATE durations set the speed of each
part of a clip (the 1911's slide goes back in 2 tics and home in 5).
UZDoom's own `FrameIndex sprite frame model index`, with no clip, shows the rest pose. The model files' own clips only move parts (bolt handle, slide, shells); whole-gun
motion is DECORATE's job via `A_WeaponOffset`/`A_WeaponPose`.
