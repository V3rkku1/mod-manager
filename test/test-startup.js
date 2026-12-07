// Minecraft startup time from the game log: ModernFix's line, else first line -> "Sound engine started" (also past midnight). Offline.
const assert = require('assert'), { startupSecs } = require('../core')
assert.equal(startupSecs('[12:00:01] [main/INFO]: Loading Minecraft 1.20.1 with Fabric Loader\n[12:00:30] [Render thread/INFO]: x\n[12:00:43] [Render thread/INFO]: Sound engine started\n'), 42)
assert.equal(startupSecs('[23:59:50] [main/INFO]: start\n[00:00:20] [Render thread/INFO]: Sound engine started'), 30)
assert.equal(startupSecs('[10:00:00] [main/INFO]: a\n[Render thread/INFO]: [ModernFix/]: Game took 27.6 seconds to start'), 28)
assert.equal(startupSecs('[10:00:00] [main/INFO]: crashed before the menu'), null)
console.log('startup ok')
