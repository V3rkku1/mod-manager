# Mod Manager: full guide

Windows mod manager with a Discord-style UI and one-paste profile sharing. Sources: **Thunderstore**, **Steam Workshop** (any game), **mod.io**, **Terraria** (tModLoader, Steam Workshop), **Minecraft** (Modrinth mods + modpacks, CurseForge), **CurseForge**, **Nexus Mods**, **GameBanana**.

**First time? See [SETUP.md](SETUP.md)** (also in the app: Settings → Setup).

## Download

Get the latest from [Releases](https://github.com/V3rkku1/mod-manager/releases/latest):

- Windows: `ModManager-Setup-x.y.z.exe` (recommended, auto-updates) or `ModManager-x.y.z-portable.exe` (no install, no auto-update)

The installed app checks GitHub Releases on start and every hour, downloads new versions in the background, and shows a green **Update ready — restart** button in the title bar.

## Release a new version

1. Bump `version` in `package.json`.
2. Commit and push to the default branch: a version with no release yet is released automatically. (A `v*` tag or **Actions → Build → Run workflow** also works.)

GitHub Actions builds the Windows installer + portable exe and publishes the release. Everyone on the installer build gets it automatically.

## Run from source

```bash
npm install
npm start
```

Build locally: `npm run dist` (installer needs Windows or Wine; `npx electron-builder --win portable` works anywhere).

## Use

1. **+** → Minecraft → Custom → **Horizon** plays Minecraft 26.3 rewritten in Rust ([Horizon](https://github.com/horizon-rust/horizon)): the app downloads its signed build, prepares it from your own game files and starts it signed in. Resource packs and shaders only.
1. **+** → pick a source and a game (or Minecraft version + loader), pick a Modrinth modpack (**Modpacks**: any Minecraft version, makes a ready instance), or **Import** a code / `.mmpack` file.
2. **Browse** → search, sort, install. Click a mod for its description, screenshots and older versions.
3. **Installed** → select several for bulk update/enable/disable/remove, pin versions, add notes, see which mod needs which dependency (unused ones are offered for removal), conflict warnings.
   toggle mods on/off (or **Disable all** to play the unmodded game), update one or all, remove.
   Browse has category chips, sections (Thunderstore) and page numbers.
   Select all / Shift-click a range, sort the view (name, newest, updates first, disabled last), drag mods to change which one wins file conflicts.
   **Paste list**: mod names, Modrinth/Thunderstore links or IDs, one per line, installed in one go.
   **Deadlock** (GameBanana): the target is found as `game/citadel/addons`; Deploy names each mod's VPK `pak01_dir.vpk`, `pak02_dir.vpk`… (lowest in the list wins) and adds the addons folder to `gameinfo.gi` (original kept as `gameinfo.gi.mm-backup`).
4. Target folder: the target icon finds the game in your Steam libraries; the pencil picks it by hand.
5. **Deploy** copies enabled mods there. **Play** deploys and starts the game (Steam or Minecraft Launcher).
6. **Share**:
   - *Mod list code* (`MM1…`): short, paste in Discord.
   - *Code with configs* (Thunderstore): uploads your BepInEx configs; also works in r2modman.
   - *Save as file* (`.mmpack`): mods + configs, send the file.

## Safety & convenience

- History (Installed tab): snapshots of the mod list before Update all, syncing and bulk removals; restore re-downloads those exact versions.
- Failed updates keep the old version; removing a mod shows Undo.
- "What's new" changelog before updating (Modrinth, Thunderstore, CurseForge), also per version in mod details.
- Favorites (star on any mod, star button next to search).
- Update channel per mod (Modrinth, CurseForge): mod details → Versions → Updates: newest of any kind, releases and betas, or releases only.
- Incompatible mods: **Fix** in the problem banner installs the newest version that works with the other mod and pins it.
- **Fix everything** (problem banner, or the warning before Play): one checklist that turns on switched-off dependencies, installs missing ones, fixes incompatible pairs, switches off duplicate copies and downloads damaged or missing mod files again. A History snapshot is taken first.
- **Configs** tab (Minecraft, Thunderstore, Terraria): every mod config as a form (switches, numbers, choices) with descriptions, allowed ranges and defaults read from the file. Search all settings at once. Changes are written in place (comments kept); "Changed by you, was …" with Undo. Files that aren't forms open as text.
- Hover "Needed by" to see why a dependency is installed (Create → Flywheel → Ponder).
- Adding a local jar warns when it's made for another loader or Minecraft version.
- Background update check every 6 hours with badges on the profile icons and a desktop notification.

## Customize

Settings (gear, or Ctrl+,) has sections: Appearance, Accounts, Minecraft, Mod sites, App.

- Themes: Midnight (default, extra dark), AMOLED black, Classic dark, Light; live preview.
- Accent color (8 presets or any color), Comfortable / Compact layout, interface size 80–130%, animations on/off, hide mod descriptions.
- Reopen the last profile and tab on start; the window remembers its size and position.
- Drag profiles on the left bar to reorder them; dropping next to a grouped profile moves it into that group.
- Options → Disk space: profile size, and Clean up removes leftovers of failed or cancelled installs. Leftovers and unused shared files untouched for a week are also removed automatically a minute after start.
- Shortcuts: Ctrl+K switch profile, Ctrl+F search, Ctrl+1–5 tabs, Ctrl+, settings.

## Skyrim, Fallout & other Nexus games (Vortex-style)

- **Own folder per mod.** Two mods can ship the same file. Lower in the Installed list wins; the conflict banner has "Use …" buttons to change the winner.
- **FOMOD installers.** Archives with `fomod/ModuleConfig.xml` open a step-by-step installer (options, pictures, conditions).
- **Data/ folder fix.** Archives that start with `Data/` (Bethesda) or `Mods/` (Stardew, Witcher 3) are unpacked to the right place.
- **Load order.** Options → Plugin load order: drag up/down, turn plugins on/off. Written to `plugins.txt` on Deploy.
- **Tools.** Options → Add tool (LOOT, xEdit, SKSE…), then Run.
- **Purge.** Options → Purge removes every deployed file from the game folder.
- **Hard links.** Settings → App → Deploy with hard links (fast, no extra space; same drive only, falls back to copying).
- **Collections.** Nexus profiles: Options → Browse collections → Install. Needs Nexus Premium for automatic downloads.
- **Endorse** mods from the mod details window (needs your Nexus API key).
- **Epic and GOG** games are found as well as Steam.

## Sharing with friends

- **Share tab → Copy link**: one link, friends click it and get the same mods (no account). Or they copy it and press Ctrl+V anywhere in the app. Friends click it in Discord and the app imports the profile. (Needs GitHub Pages on this repo: Settings > Pages > deploy from branch, folder `/docs`.)
- **Live share**: Share > Publish (needs a GitHub token with `gist` scope in Settings). Friends who open the link follow your profile and get your update automatically the next time they press Play (or Sync now right away; undo in History).
- **Pack website**: https://v3rkku1.github.io/mod-manager/ lets anyone look up a GitHub username, see their published packs and mods, install with one click, and keep a friends list (saved in the browser). Browsing needs no account; only publishing needs a GitHub token.
- **Import preview**: pasting a code shows the pack and lets you sync it into an existing profile, with a list of new / changed / extra mods.

## Friends and shared groups

Needs a GitHub token with `gist` scope (Settings → Mod sites). Everything is stored in public gists on each person's own GitHub; there is no server.

- **Friends** (top of the left bar): add GitHub usernames. Friends who add you back show online / last seen / what they're playing (turn off under Add friend). Updates every 30 seconds; unchanged data costs no GitHub rate limit. An expired GitHub sign-in is forgotten and the Friends window offers Sign in with GitHub.
- **Version locks sync**: a mod pinned (🔑) by anyone in a shared group is pinned for everyone; share codes, links and live share bring the owner's pins along.
- **Shared group**: profile → Share tab → Make shared group, then invite friends. The tab shows members (online, playing, invited), an activity feed of who changed what, and all share links and codes. Everyone in the group can add, remove, update and switch off any mod; every member's app keeps the same list (last change per mod wins). Invites appear in the friend's Friends window with a Join button. Play syncs the group first. Leaving or being removed keeps the profile as a normal one.
- **Modrinth modpacks in a group**: the group carries the modpack itself (project + version). Friends install that same pack version, so they also get its jars that are not on Modrinth (CurseForge-only mods, files in the pack) and its configs. When anyone updates the modpack, the others follow on their next sync. Jars you added yourself as files, and CurseForge modpack zips, still reach friends only if Modrinth or CurseForge knows them.
- **Mods a modpack can't include**: some Modrinth packs (e.g. Homestead with FTB Quests) link CurseForge-only mods for you to download by hand. Mod Manager finds those links in the pack and shows "N mods this modpack can't include" in Installed. **Get them** installs them with a CurseForge API key; without one it opens each file's download page in the built-in CurseForge browser, keeps the download as that CurseForge mod and moves on to the next. A shared group then gets them too.

## Minecraft server

Server tab (Minecraft profiles), a self-hosting panel similar to SquidServers:

- First time: one setup screen (what to run, memory picked for your mod count, who can join, EULA) and Start. Settings save as you change them.

- Start / Stop / Restart on this PC: Vanilla, Fabric, Forge or NeoForge, Java installed automatically.
- Modpacks: the server gets the profile's mods minus client-only ones. Every jar is checked on Modrinth by SHA1, so this works for modpacks, CurseForge and local files too.
- **Public address on start** (Server → Settings → Automatic): gets the public address by itself every time the server starts (and after automatic restarts).
- No port forwarding: "Get public address" uses playit.gg when you link a free account (Settings > Accounts; stable address, also Bedrock/Geyser and Simple Voice Chat over UDP), otherwise a free bore.pub tunnel (Java only). "Copy invite link" sends friends the mods + server address.
- Bedrock crossplay: Geyser + Floodgate (Fabric/NeoForge), Bedrock address shown (LAN; UDP).
- Console with commands, Players (online list, op/kick/ban, whitelist), Settings (startup + server.properties editor: game mode, difficulty, PvP, seed, max players, whitelist…), Backups (back up now, back up on stop, restore, delete).
- Auto-restart after crashes (max 3 in 10 minutes).
- Live graphs while running: memory, CPU and TPS (TPS on Paper/Purpur, Forge, NeoForge and 1.20.3+), last 10 minutes.
- Players: play time, joins and last seen per player.
- **Pregenerate world** (Console): adds Chunky to the server and generates the area around spawn, so exploring doesn't lag.
- "Get public address" checks the address from the internet the way a friend's game connects (Minecraft status ping) and says whether friends can join; also under Diagnostics.
- Server types: this profile (mods), Paper or Purpur (plugins from Modrinth and Hangar), or Bedrock Dedicated Server.
- **Server pack** (the modpack's own server zip): Server → **Mods** lists its jars (switch off, remove, add a `.jar`, or search Modrinth for server-side mods matching the loader and version; client-only mods are refused, downloads hash-checked; the server must be stopped). Server → **Configs** is the config editor (forms, search, undo) on the server's own `config/` folder; changes apply on the next start.  World sync carries these mods and configs too, so whoever in the group hosts runs the same set (everyone picks the same server pack zip once).
- Scheduler: backups every N hours, restarts every N hours, commands on start and on stop.
- Startup problem finder (port in use, missing dependency, client-only mod, wrong Java, out of memory) and one-click log sharing (mclo.gs).
- Players: bulk op / whitelist / kick / ban, reset a player's inventory, stats and advancements.
- Server icon, MOTD with color preview, resource pack URL with SHA1, force game mode.
- Loader updater (and Fabric API), memory slider with warning, port conflict check, diagnostics (internet, Mojang, tunnel, port, memory).
- App settings: start with Windows, turn automatic updates off.
- Closing the window while a server runs keeps it running in the tray.

## FiveM servers (GTA 5, Windows)
- **+ → Servers → FiveM** makes a server (own folder, own port: 30120, 30121, …) with its own icon on the left bar; clicking it opens its page. More server kinds can be added to the Servers list (`SERVER_KINDS` in app.js). All instances share one FiveM server build, downloaded on the first start and kept on the recommended version.
- **Settings**: name, server-list name, description, tags, license key (free at portal.cfx.re, stored encrypted), max players, port, OneSync, game build, hide from the server list, restart after a crash (max 3 in 10 minutes). The app writes `server.cfg` from these on every start; your own lines go in `custom.cfg`.
- **Resources**: the standard ones (chat, spawn, map manager…) download on the first start. Turn resources on/off (applied live while running), restart one, or **Add resource** from a .zip (every folder with an `fxmanifest.lua` is added and turned on).
- **Players**: who is online with ID, ping and identifiers; **Kick** with a reason.
- **Console** with commands, Start / Stop / Restart, open the server folder.
- **Public address**: a playit.gg tunnel with TCP and UDP on the server's port (link a free account in Settings → Accounts). Settings → **Public address on start** gets it by itself every start. Friends press F8 in FiveM and type `connect <address>`.
- **MySQL database** (Settings → Database): for ESX, QBCore and other frameworks. On the next start the app downloads MariaDB (MySQL-compatible, portable, checksum-checked) and the oxmysql resource, creates a `fivem` database with a random root password, writes `mysql_connection_string` and starts the database with the server (stopped cleanly with it, kept running through restarts). Reachable only from this PC (127.0.0.1); each server gets its own port from 3306 up. **Copy login** gives host, port, user and password for txAdmin's setup or HeidiSQL.
- **Manage with txAdmin** (Settings): hands the instance to FiveM's web panel instead (recipes like QBCore and ESX, bans, admins). Only one txAdmin server runs at a time.
- Closing the window keeps running servers in the tray, like the Minecraft server.
- **Router port forwarding (UPnP)**: Settings → Accounts → Public address for servers → Router (UPnP). "Get public address" / "Public address" then asks the router to forward the server's port (FiveM: TCP and UDP; Minecraft: TCP, plus UDP for Bedrock/Geyser and voice chat) and friends join your own public IP. The router confirms the forward points at this PC. Forwards are 1-hour leases renewed while the server runs, so a crash leaves nothing open for long; routers that only allow permanent forwards get them listed in `upnp.json` and removed on the next app start. Removed when the server stops. Needs UPnP on in the router and a public IP of your own: a shared provider IP (CGNAT) is detected and explained.

## World sync (host when you're not around)

Two ways to share the world:

- **Sync with my group** (built-in, nothing to install): needs a shared group (Share tab → Play this pack together). Everyone in the group presses it once under Server → World sync. Mod Manager runs Syncthing hidden in the background (downloaded once, checksum-pinned), and the world goes straight between your PCs, encrypted. Device ids are exchanged through your status gists. It moves only while two of you are online at the same time; closing the app while a friend is still receiving keeps it in the tray until the world is sent. Syncthing's public discovery and relay servers see device ids and IP addresses, not the world.
- **A cloud folder**: Server > World sync: pick a folder inside Google Drive, OneDrive or Dropbox that you share with your friends. Everyone picks that folder in a profile with the same mods.

- Start: downloads the newest shared world (your old copy goes to Backups) and takes the host lock.
- While hosting: friends see "X is hosting this world now" with the address and a Join button. The world is uploaded every 30 minutes.
- Stop: the world (plus server.properties, ops, whitelist, bans, icon) is uploaded as a new version and the lock is released, so the next friend can host.
- Only changed files are uploaded: each file is stored once by content (`objects/` + `world.json`), so a cloud app sends just the region files that changed. A download builds the new world next to yours and swaps it in at the end, so a failed download never breaks your copy. Folders from older versions (`world.zip`) still load; everyone should update so all of you use the new format.
- Only one host at a time; a lock older than 3 minutes counts as abandoned.

## Minecraft launcher

Minecraft profiles launch the game themselves: Vanilla, Fabric, Quilt, Forge, NeoForge, any version incl. snapshots. Java is downloaded automatically (Mojang runtimes).

- Tabs: Browse (Modrinth/CurseForge, categories, client/server filter, Following), Installed (drag and drop local files), Worlds (quick play worlds/servers), Logs (live + old logs, crash reports), Options (memory, Java, JVM args, env vars, window size, fullscreen, pre-launch/wrapper/post-exit hooks, repair, export .mrpack, duplicate).
- Import: .mrpack files and Prism/MultiMC, CurseForge, ATLauncher, GDLauncher instance folders.
- Right-click a profile: duplicate, change icon, group, open folder, delete.
- Play time is tracked per profile.
- Worlds tab shows your screenshots; click one to open it.
- **Singleplayer world → server** (server icon on a world in Worlds): e.g. a world you played together with e4mc or Open to LAN becomes the server world. The server's old world is backed up first; friends keep their items, and the host's own items, position and XP come along too.
- Settings → Accounts → **Skin & cape**: upload a skin (classic / slim), reset it, pick a cape.
- Out of memory with automatic memory: the next Play gets 2 GB more (up to 75% of RAM).
- Crash finder → Find it automatically: each round plays by itself; reaching the main menu counts as worked, a crash as crashed.

### Microsoft login

Microsoft requires every launcher to have its own app ID:

1. Register an app at https://portal.azure.com (App registrations, "Personal Microsoft accounts only", enable "Allow public client flows").
2. Request Minecraft API access for that app ID: https://aka.ms/mce-reviewappid (Mojang approves it; can take days).
3. Paste the client ID in Settings, then "Add Microsoft account".

## API keys (Settings, gear icon)

- **CurseForge**: free key from console.curseforge.com.
- **Nexus Mods**: personal key from Account → API access. Premium accounts download directly; free accounts turn on "Handle Nexus Mod Manager Download buttons" and click that button on the Nexus site.

## Steam Workshop (any game)

+ → Steam Workshop → pick a game (your installed Steam games are listed; type to search the store). Browse and install Workshop items; each one goes into its own folder (`<item id>/`) in the target folder, so point the target at the game's mods folder. Downloads come from Steam itself if you subscribed there, otherwise from Valve's steamcmd (anonymous, Windows). Games that block anonymous downloads open the item in Steam: press Subscribe, then Install again.

## mod.io

+ → mod.io → pick a game (Baldur's Gate 3, SnowRunner, Deep Rock Galactic…). Needs a free API key from mod.io/me/access in Settings → Mod sites. Mods are unpacked into the target folder; dependencies install too.

## Terraria

Terraria profiles use tModLoader mods from the Steam Workshop. The app downloads Valve's steamcmd on first install and fetches mods anonymously into `Documents/My Games/Terraria/tModLoader/Mods`, then writes `enabled.json`. Play starts tModLoader through Steam. Mods enabled outside this profile get turned off on Deploy.

## Notes

- Thunderstore mods use the BepInEx layout. Games with other loaders aren't handled.
- CurseForge (non-Minecraft), Nexus and GameBanana mods are unpacked as-is into the target folder: point it at the game's mods folder.
- Nexus has no dependency info in its API; install requirements yourself.
- Deploy overwrites same-named files in the target folder; the game's own file is kept in the profile's `originals/` folder and put back when the mod is turned off, removed or purged.

`npm test` runs a live check against both APIs.
