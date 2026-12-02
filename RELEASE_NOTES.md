## What's new in 0.33.1

**Fix: Steam game groups (Garry's Mod and others)**
- An expired Steam sign-in in the app could remove every Workshop addon from the profile and, in a shared group, from your friends too ("removed by …"). It no longer can: a logged-out or error page from Steam now changes nothing.
- If most addons seem to disappear at once, the app keeps them (a Steam glitch, not you unsubscribing).
- A History snapshot is taken before anything is removed because of Steam or a group sync, so it can be undone.
- A group sync on a PC that isn't signed in to Steam no longer stops halfway.

**Got hit by this?** Nothing was unsubscribed in Steam. Sign in with Steam again (Settings → Accounts), open the profile's Installed tab (the addons come back), then Share → Sync now.
