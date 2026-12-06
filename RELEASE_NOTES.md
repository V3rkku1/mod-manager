## What's new in 0.38.0

**World sync**
- Starting the server always waits for the newest world first.
- "Nobody is hosting" while a friend hosts: the Sync tab now shows who hosts even before Syncthing has passed it on, and Start / Download latest tell you to join them instead.
- After you stop, you get "<friend> has your newest world"; your friend gets "<you>'s newest world is here. You can host now."
- Downloading a newer world is faster: unchanged files are no longer copied.
- The console no longer repeats "Getting the newest world… N%" every 2 seconds, and waiting for a friend's world shows the time left.

**Shared groups**
- Play no longer runs two group syncs in a row. The Play button shows "Syncing group 3/12" with progress, and tells you when the sync fails or a mod couldn't install.

**Hosting**
- Press "Get public address" once: every later start and restart gets it automatically (Minecraft and FiveM).
- UPnP finds more routers (all network adapters, IGD v1 and v2). "No router answered" now mentions VPN, firewall and second routers.
- Choosing Router/UPnP no longer looks unsaved while an install or sync runs.
- Server uses G1 GC with a fixed heap size; the console shows how long file preparation took.
- playit: the agent's rate-limited ping errors are hidden (the tunnel was unaffected).

Everyone in the group should update.
