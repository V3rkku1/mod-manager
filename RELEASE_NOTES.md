## What's new in 0.37.1

**Shared groups with Modrinth modpacks**
- Friends now get every file of the modpack, also jars that are not on Modrinth (CurseForge-only mods, files inside the pack) and its configs. The group shares the modpack itself; each friend's app installs the same pack version, then the group's own changes on top.
- When anyone updates the modpack, the others follow on their next sync.
- Everyone in the group needs this update.

**Fixes**
- "Syncthing stopped while starting": a Syncthing left running by an earlier app run (crash, force close, update) is now stopped and started again. Only Mod Manager's own copy is touched. If it still fails, the error shows Syncthing's own message.
