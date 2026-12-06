## What's new in 0.37.0

**Servers in one place**
- **+ → Servers → FiveM** makes a new server. Each hosted server gets its own icon on the left bar (green dot while running); click it to open. More server kinds can be added to this list later.
- Limits fixed: name, ports and player counts are checked before saving.

**Router port forwarding (UPnP)**
- Settings → Accounts → Public address for servers → **Router (UPnP)**. "Get public address" asks your router to forward the port, and friends join your own public IP. Works for Minecraft (Java, Bedrock/Geyser, voice chat) and FiveM.
- The router confirms the forward points at this PC. Forwards are removed when the server stops, renewed hourly while it runs, and cleaned up after a crash.
- A shared provider IP (CGNAT) is detected and explained; use playit.gg then.

**Minecraft server packs**
- **Server → Mods**: see the pack's mods, switch off, remove, add a `.jar`, or add server mods from Modrinth (matching loader and version; client-only mods refused; downloads checked).
- **Server → Configs**: the config editor (forms, search, undo) on the server's own configs.
- **World sync** now carries the pack's mods and configs too: whoever in the group hosts next runs the same set.

**Fixes**
- Two friends starting the same synced world at once: the host lock is no longer taken over, and both get a warning to stop and join one server.
- Plugin search results no longer push the Install button off-screen.
