## What's new in 0.20.1

**Modpacks (.mrpack)**
- Fixed: big modpacks could get stuck while importing and never create the instance. Stalled downloads are now retried, and a single progress row shows how many pack files are done.
- A failed import no longer leaves an empty instance behind.
- Drop a friend's newer .mrpack on an instance to update it: mods you already have are not downloaded again, newer versions replace old ones, mods removed from the pack are removed. Your own mods and disabled mods stay as they are.
- An older pack never downgrades your mods: if you already have a newer version of a mod, yours is kept.
- After an update you see what changed (new, updated, removed, unchanged).
- Downloaded pack files are checked against the pack, so a broken download is fetched again instead of crashing the game.
- Drop a .mrpack with no profile open to create a new instance from it.
