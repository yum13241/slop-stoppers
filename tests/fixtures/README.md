`sniper-pk3-decorate.txt` is `decorate.txt` from the project author's own GZDoom mod `sniper.pk3`
(GPL-3.0-or-later). It's here to check that real-world DECORATE still parses in our dialect.

`quake/` holds some of id Software's original Quake map sources (`.MAP`), from the release John
Romero put out for Quake's tenth anniversary in October 2006, under the GPL (see
`quake/release_readme.txt` and `quake/gnu.txt`; the readme names no GPL version). They're test data
for the `.map` parser, brush building, collision and the grid: DM1 and E1M1 as big, real maps,
DM8 as a small one, and the `B_*` item boxes as tiny ones. No Quake textures are included, and these
maps aren't part of the game: the dev server can load them with `?map=dm1` to walk around in.

`game/` is a frozen copy of the game's DECORATE, MAPINFO, MODELDEF and `range.map`. The engine
tests (weapons, movement, the server, pickups) run on it, so they check exact numbers without
failing every time a gun, a player class or the map is changed in `public/game`. Only change it to
test something new in the engine. `tests/content.test.ts` is the one that checks the real files,
and only for things that hold whatever the numbers are.
