## What's new in 0.31.0

**Configs tab** (Minecraft, Thunderstore, Terraria)
- Edit mod configs as a normal form: switches, numbers, choices, with each mod's own descriptions.
- Allowed ranges and defaults are read from the file; out-of-range values are refused.
- "Changed by you, was …" with Undo, and Reset to default.
- Search every setting in every config at once.
- Saving changes only that value: comments and layout stay. Other files open as text.

**Fix everything**
- One button in the problem banner (and in the warning before Play) fixes it all: turns on switched-off dependencies, installs missing ones, fixes incompatible mods, switches off duplicate copies and downloads damaged or missing mod files again.
- Untick anything you don't want. A History snapshot is taken first, so you can undo.
- Damaged or missing mod files now show up as problems.

**Server**
- First time: one setup screen (what to run, memory, who can join, EULA) and Start.
- Memory is picked from how many mods you have.
- Settings tab redesigned as cards with short explanations.
- Starting shows the console right away instead of looking stuck.

**Fixes**
- Server settings (port, memory, backups…) were lost unless you pressed Start; they now save as you change them.
- A mod file damaged on disk could come back damaged after downloading it again; the shared copy is now checked.
