# Mod Manager

Windows mod manager with one-paste profile sharing. Install mods, play, and send friends the same setup.

## Download

Get `ModManager-Setup-x.y.z.exe` from [Releases](https://github.com/V3rkku1/mod-manager/releases/latest). It updates itself. The portable `.exe` needs no install, but does not update.

First time? Follow [SETUP.md](SETUP.md).

## Works with

Thunderstore, Steam Workshop, Minecraft (Modrinth and CurseForge), CurseForge, Nexus Mods, GameBanana, mod.io and Terraria (tModLoader).

## Quick start

1. Press **+** and pick a source and a game.
2. **Browse** and install mods.
3. Press **Play**. It puts the mods in place and starts the game.
4. Open **Share** to send a link or code to friends.

## What it does

- **Profiles**: separate mod sets, with history and undo
- **Fix everything**: finds missing, broken and clashing mods and repairs them
- **Shared groups**: everyone keeps the same mod list
- **Minecraft launcher**: every version and loader, Java included
- **Servers**: host Minecraft or FiveM from your PC, without port forwarding
- **World sync**: friends can host the same world when you're away
- **Nexus games**: FOMOD installers, load order, tools and collections

## Build

Needs Node.

```sh
npm install
npm start
npm test
npm run dist   # installer
```

Every feature, API keys, Microsoft login and how to release: [GUIDE.md](GUIDE.md)
