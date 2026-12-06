## What's new in 0.37.3

**World sync fixes**
- Friends now get the world you saved when you stop the server. The server shows "Saving world…" until the upload is done, and quitting Mod Manager (window, tray or taskbar) waits until a friend has received it.
- A friend starting the server waits for your newest world instead of starting an older copy; if it can't arrive, they're told who needs to open Mod Manager.
- "Syncthing stopped while starting … Failed to acquire lock": a Syncthing left running from earlier is now found and stopped reliably.
- Server tab: switching between Console, Mods, Configs, Settings… no longer waits for Syncthing (it was very slow).

**Shared groups**
- Re-sync no longer unpins every mod (or switches off-mods back on) for the whole group. If your group lost its pins, pin them again once.

Everyone in the group should update.
