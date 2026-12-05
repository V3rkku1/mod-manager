## What's new in 0.35.0

**Create a profile, redesigned**
- Three choices instead of ten tabs: **Minecraft** (Modpacks or Custom), **Other games** (the mod sites as small buttons) and **Import**.
- Modpacks: a clean list with loader, Minecraft version and downloads; filter by Minecraft version and loader; pick which pack version to install.
- Custom Minecraft: loader buttons, "Start with" cards (Empty, Performance, Vanilla+), and the Snapshots switch next to the version.

**Modrinth modpacks**
- Pack updates stay on your channel (a release install isn't offered betas), never offer an older version, and show the changelog.
- When an update moves to another Minecraft version you're warned, and your worlds are backed up first.
- A desktop notification when one of your modpacks has an update.
- Modpacks use their own icon and banner.

**Minecraft icons**
- Every Minecraft profile without a picture gets its own pixel-art block icon (grass, stone, ores, planks, bricks and more).

**Horizon (new)**
- Minecraft → Custom → **Horizon**: plays Minecraft 26.3 rewritten in Rust. The app downloads Horizon's signed build, prepares it from your own game files and starts it signed in. Resource packs and shaders work; Java mods don't. Needs a Microsoft account added in Settings → Accounts.

**Deadlock (new)**
- GameBanana Deadlock profiles find the `game\citadel\addons` folder, give each mod its own `pakNN_dir.vpk` on Deploy (lowest in the list wins) and add the addons folder to `gameinfo.gi` (the original is kept as `gameinfo.gi.mm-backup`).
