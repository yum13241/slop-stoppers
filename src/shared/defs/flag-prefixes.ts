// Flags that UZDoom's ZScript only knows by their full name: the ones a class declares with
// "flagdef" (Inventory's, Weapon's, PlayerPawn's, ...), written +CLASS.NAME. DECORATE also takes them
// short (+NOALERT); a ZScript class doesn't (UZDoom's FindFlag, strict, skips names marked
// decorateOnly), so in a "class" they have to be written out (+WEAPON.NOALERT). Actor's own flags
// (+SOLID) are short in both. From the flagdef lines in UZDoom's wadsrc/static/zscript/actors
// (inventory/inventory.zs, inventory/weapons.zs, inventory/armor.zs, player/player.zs,
// shared/dynlights.zs), leaving out NeverRespawn and AlwaysRespawn, which are Actor flags too.

/** The class each flag belongs to, by the flag's short name in lowercase. */
export const PREFIXED_FLAGS: ReadonlyMap<string, string> = new Map(Object.entries({
	Inventory: "Quiet Autoactivate Undroppable Invbar HubPower Untossable AdditiveTime FancyPickupSound BigPowerup KeepDepleted IgnoreSkill NoAttenPickupSound PersistentPower RestrictAbsolutely NoScreenFlash Tossed Transfer NoTeleportFreeze NoScreenBlink IsArmor IsHealth AlwaysPickup Unclearable NeverLocal IsKeyItem ForceRespawnInSurvival PickupFlash InterHubStrip",
	Weapon: "NoAutoFire ReadySndHalf DontBob AxeBlood NoAlert Ammo_Optional Alt_Ammo_Optional Primary_Uses_Both Alt_Uses_Both Wimpy_Weapon Powered_Up Ammo_CheckBoth No_Auto_Switch Staff2_Kickback NoAutoaim MeleeWeapon NoDeathDeselect NoDeathInput CheatNotWeapon NoAutoSwitchTo BFG Explosive NoLMS Allow_With_Respawn_Invul",
	PlayerPawn: "NoThrustWhenInvul CanSuperMorph CrouchableMorph WeaponLevel2Ended MakeFootsteps",
	BasicArmor: "AltSemantics",
	DynamicLight: "subtractive additive dontlightself attenuate noshadowmap dontlightactors spot dontlightothers dontlightmap",
}).flatMap(([owner, names]) => names.split(" ").map((name): [string, string] => [name.toLowerCase(), owner])));
