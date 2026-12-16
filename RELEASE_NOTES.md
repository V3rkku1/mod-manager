## What's new in 0.45.2

**Deadlock**
- Fixed: Deadlock said it could not find the default keybinds after Deploy. The game used the addons folder as its own folder, because `gameinfo.gi` has no `Mod` or `Write` line. Deploy now adds `Mod citadel` and `Write citadel` above the addons line, as Deadlock Mod Manager does. Press Deploy or Play once to fix your file.
