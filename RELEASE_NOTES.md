## What's new in 0.42.2

**Fixes**
- Microsoft sign-in: on some PCs the code disappeared after a few seconds, then "TypeError: fetch failed". The app now connects the same way your browser does (system proxy, Windows certificates, antivirus HTTPS scanning), so sign-in, mod downloads and other online features work there too.
- A short network drop while you enter the sign-in code no longer cancels the sign-in.
