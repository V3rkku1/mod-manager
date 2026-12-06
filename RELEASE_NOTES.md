## What's new in 0.36.0

**FiveM servers (GTA 5, Windows)** — new server icon on the left bar
- Host FiveM servers from Mod Manager: **New server** makes an instance with its own folder and port. The FiveM server program downloads on the first start and stays on the recommended build.
- Sidebar tabs like a profile: **Console** (live output and commands), **Players** (ID, ping, Kick), **Resources** (turn on/off live, restart one, add from a .zip), **Settings**.
- Settings: server-list name, description, tags, license key (free at portal.cfx.re, stored encrypted), max players, port, OneSync, game build, hide from the server list, restart after a crash. Your own lines go in `custom.cfg`.
- **MySQL database** for ESX, QBCore and other frameworks: one switch downloads MariaDB and oxmysql, creates the database and connects it. Runs only on this PC; **Copy login** for txAdmin or HeidiSQL.
- **Public address** through playit.gg (TCP and UDP), so friends join with F8 → `connect <address>` without router setup.
- **Manage with txAdmin** hands a server to FiveM's own web panel (QBCore/ESX recipes, bans, admins) instead.
- Servers keep running in the tray when you close the window.
- New: please report anything that doesn't work.

**Minecraft server**
- New server type: run a modpack's own server pack (zip).
- **Delete server** (Server → Settings) removes the server files and world; backups stay.
- CPU graph works on Windows in every language (was NaN% on e.g. Finnish).

**Look**
- Mods without an icon show their first letter instead of a black square.
- Row buttons (link, pin, note, remove) show on hover; pinned mods stay marked.
- Open tab marked with an accent bar; softer buttons and dialogs.
- Short and narrow windows: sidebar tabs and tags no longer cut off; the Browse bar wraps instead of squeezing.
