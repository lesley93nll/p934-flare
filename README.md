# p934-flare

A red distress flare for ArcaneMP (Hogwarts Legacy multiplayer) roleplay servers. A living player who finds
a dead body presses **G** next to it, and a red flare goes up above the body and hangs there for 5 minutes,
so the healer or matron can find it from far away.

**Standalone.** Only the built-in ArcaneMP API is used: no HMP Foundations, no database, no other resource.
Drop the `p934-flare` folder into `resources\` and start it.

## What players see
- Next to a dead player, **[G] Fire flare** appears at the bottom of the screen.
- Press **G**. Your character casts, **"Periculum!"** appears above your head for players within 30 m, and a
  red flare shoots up from your wand with a glowing trail and a soft streak behind it.
- 60 m above the body it bursts into red fireworks and hangs there: a flickering, glowing red core with
  falling embers, red fire, smoke and a red light. It sways gently and sinks a little.
- In its last 30 seconds it dims and sputters, so help can see it is about to go out.
- The glowing core and embers are drawn by each player's own game in HDR colour, so the red stays visible
  from up to 2 km away.

## Rules (all checked by the server)
- Only next to a **real dead body**: never your own, never while you are dead yourself.
- There is no command and no spell that fires a flare. The key next to a body is the only way.
- **1 flare per body**, **1 burning flare per player**, at least **20 s** between two flares of one player.
- At most **6 flares** in the sky at once on the whole server. When it is full, the player is told how long
  until one burns out.
- **Outdoors only**: not on other maps (dungeons, caves) and not in indoor regions (the castle, Hogsmeade
  shops). See `indoorRegions`.
- The flare disappears when:
  - its 5 minutes are up,
  - the dead player is back up (revived or respawned),
  - the dead player **or** the player who fired it goes offline,
  - the resource or the server restarts. Nothing is saved.

## Installation
1. Copy the `p934-flare` folder into the server's `resources\` folder.
2. Start it (`ensure p934-flare` in the server console, or add it to your start list).
3. On the first start it writes `data\p934-flare.json` with the default settings. Change what you like and
   `restart p934-flare`.

## Testing on a test server
The test dummy is a fake body to fire at. It only works with `"testMode": true` in `data\p934-flare.json`.
**Leave `testMode` off on a live server.**

1. Set `"testMode": true` and `restart p934-flare`.
2. Join, type `flare players` in the server console to see your id, then `flare setup <id>`. You may now use
   `/flare` in game until you disconnect.
3. `/flare dummy`: a dummy lies down 2 m in front of you. It disappears after 10 minutes.
4. Walk up to it and press **G**.

| Command (console: `flare ...`, in game: `/flare ...` after `setup`) | |
|---|---|
| `status` | Burning flares (minutes left), bodies and dummies. |
| `where` | The map and region you stand in, and whether flares are allowed there. Use it to tune `indoorRegions`. |
| `dummy` (console: `dummy <id>`) | Places a test dummy in front of you. Needs `testMode`. |
| `dummy remove` | Removes all dummies and their flares. |
| `clear` | Removes every flare. |
| `setup <id>`, `players` | Console only. |

## Settings (`data\p934-flare.json`)

**Gameplay**

| Key | Default | |
|---|---|---|
| `key` | `"g"` | The key that fires the flare. |
| `fireRangeCm` | `300` | How close to the body you must be (3 m). |
| `durationSec` | `300` | How long the flare burns (5 min). |
| `cooldownSec` | `20` | Minimum time between two flares of one player. |
| `maxFlares` | `6` | Flares in the sky at once on the whole server. |
| `areaId` | `"Overland"` | The map where flares work. |
| `indoorRegions` | `["Hogwarts", "HOG_*", "HM_*"]` | No flares in these game regions. `x*` matches every region starting with x (case ignored). |
| `outdoorRegions` | `[]` | Exceptions that count as outdoors anyway, such as an open courtyard. |
| `hintText` | `"Fire flare"` | Text next to the key in the hint. |
| `incantation` | `"Periculum!"` | Text above the caster's head. `""` = none. |
| `incantationSec` / `incantationCm` | `2.5` / `3000` | How long it shows, and for players within how many cm. |
| `testMode` | `false` | Test servers only: allows `/flare dummy`. |

**Look**

| Key | Default | |
|---|---|---|
| `heightCm` | `6000` | Height above the body (60 m). |
| `flightMs` | `1800` | How long the flare takes to rise. |
| `viewCm` | `200000` | Players this close see the glowing core (2 km). |
| `coreRadiusCm` | `9` | Size of the glowing core. Keep it small: a big ball looks flat instead of glowing. |
| `embers` | `24` | Falling sparks around the core. `0` = none. |
| `swayCm` / `dropCm` | `70` / `250` | How far it sways, and how far it sinks over its life. |
| `smokeSec` | `0.7` | The launch streak: how far behind the flare (in seconds) its bottom end follows. `0` = none. |
| `sputterSec` | `30` | The last seconds it dims and sputters. `0` = never. |
| `fadeMs` | `1500` | Fade-out at the very end. |
| `fx` | fireworks, portal fire, smoke | Native effects at the top: `burst`, `core`, `smoke`, each with `path` and `scale`. An optional `sparks` entry (`path`, `scale`, `everySec`) repeats; it is off by default because every repeat is a line in the engine's log. |
| `light` | red, 60000, 140 m | The red light at the flare: `color`, `intensity`, `radius`, `volumetric`. |
| `sounds` | firework launch / explode | `launch` and `burst`. `""` = none. |
| `castClip` | Episkey cast | Animation on the player who fires (everyone sees it). `""` = none. |
| `flashFx` | Lumos flash | Flash at the wand. `""` = none. |
| `castAbility` | `""` | Optional ability played by the firer's own game. Usually leave empty. |
| `dummyCharacterId`, `dummyPose`, `dummyMinutes` | NoreenBlainey, lying pose, `10` | The test dummy. |

## Load and logging
- The server checks every 0.5 s and works out who sees which flare once a second. Players are only sent a
  message when a flare starts or stops for them.
- The glowing core, trail, streak and embers are drawn by each player's own game: they cost the server
  nothing.
- Per flare: about 4 native effects and 2 log lines (`flare up over ...` and `... removed`).
- Warnings appear only for a problem, once per player (for example a game that cannot draw the glow).

## Known limits
- **Deaths must be held.** With auto-respawn on (`mod.autoRespawn: true` in `server.json`) a dead player
  respawns after a few seconds and their flare disappears with them. Turn it off, or hold deaths with
  another resource. The log warns once when auto-respawn is on.
- **Region names.** The default `indoorRegions` follow the game's naming (`HOG_` castle rooms, `HM_`
  Hogsmeade shops). Walk around with `/flare where` and adjust the lists for your server.
- Another resource that also uses the `/flare` command (such as `regis-periculum`) should not run at the
  same time.

## Credits
The flare's look (the client-drawn HDR core, trail and embers, the red fireworks and portal fire) is based
on Regis's Periculum resource, used with permission.

Made for Platform 9¾.
