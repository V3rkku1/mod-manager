## What's new in 0.29.0

**Mods**
- Update channel per mod (Modrinth, CurseForge): mod details → Versions → Updates: newest of any kind, releases and betas, or releases only. Betas and alphas are marked in the versions list.
- Incompatible mods: **Fix** in the problem banner installs the newest version that works with the other mod and pins it.
- Hover "Needed by" to see why a dependency is installed (Create → Flywheel → Ponder).
- Adding a local jar warns when it's made for another loader or Minecraft version.
- Game files a mod overwrites are kept and put back when the mod is turned off, removed or purged.
- Steam games: a warning when Steam updated the game since your last Deploy (a common cause of crashes right after).
- Update all updates 6 mods at once; mods keep their place, and a failed one keeps its old version.
- Deploy copies 8 files at a time.

**Minecraft**
- Worlds tab shows your screenshots; click one to open it.
- Settings → Accounts → **Skin & cape**: upload a skin (classic / slim), reset it, pick a cape.
- Faster Play: a repeat launch skips re-checking thousands of asset files (Repair still checks them all).
- Crash finder → Find it automatically: each round plays by itself.
- Out of memory with automatic memory: the next Play gets 2 GB more.
- Followed packs sync before Play without asking (undo in History).

**Server**
- Live graphs while running: memory, CPU and TPS, last 10 minutes.
- Players: play time, joins and last seen per player.
- **Pregenerate world** (Console): adds Chunky to the server and generates the area around spawn, so exploring doesn't lag.
- Get public address checks that friends can actually join (also under Diagnostics).
- Faster start: only changed mod jars are copied.

**World sync**
- **Sync with my group**: built-in Syncthing sends the world straight between your PCs, nothing to install.
- Cloud folders upload only the files that changed, and a failed download never breaks your world.

**Friends**
- Friends refresh every 30 seconds without using up GitHub's limit.
- An expired GitHub sign-in shows Sign in with GitHub instead of errors.

**Other**
- Smoother long mod lists; switching mods on/off, pins and notes show at once.
- Leftovers, unused shared files and deleted profiles older than a week are cleaned up automatically.
- playit.gg linking can be cancelled while it waits.
