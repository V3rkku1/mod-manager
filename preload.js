const { contextBridge, ipcRenderer, webUtils } = require('electron')
const names = ['listProfiles', 'getProfile', 'createProfile', 'updateProfile', 'deleteProfile', 'getSettings', 'saveSettings',
  'games', 'modpacks', 'modpackVersions', 'installModpack', 'modpackUpdate', 'updateModpack', 'cfNeeds', 'cfNeedsInstall', 'mcVersions', 'search', 'details', 'pageUrl', 'install', 'uninstall', 'setDisabled', 'checkUpdates', 'update', 'updateMany',
  'deploy', 'findGame', 'launch', 'exportCode', 'exportR2', 'exportFile', 'importFile', 'importCode', 'handleNxm',
  'accounts', 'loginStart', 'loginFinish', 'loginCancel', 'loginWindow', 'setActiveAccount', 'removeAccount', 'running', 'getLog', 'stop', 'play', 'repair',
  'worlds', 'logFiles', 'readLog', 'addLocal', 'exportMrpack', 'importInstance', 'duplicate', 'unlinkPack', 'splitPack', 'setAllDisabled', 'modCats', 'filters',
  'updateMod', 'orphans', 'conflicts', 'preview', 'sync', 'publish', 'follow', 'unfollow', 'checkFollow', 'analyzeCrash', 'javaList',
  'serverStatus', 'serversState', 'serverMods', 'setServerMod', 'packMods', 'packModSet', 'packModRemove', 'packModAdd', 'serverCmd', 'serverStop', 'serverStart', 'serverShare', 'inviteCode', 'serverRestart', 'serverProps', 'setServerProps',
  'serverPlayers', 'playerAction', 'backups', 'backup', 'restoreBackup', 'deleteBackup',
  'setServerKind', 'importServerPack', 'deleteServer', 'setServerIcon', 'sha1Url', 'resetPlayer', 'pluginSearch', 'pluginInstall', 'pluginRemove', 'shareLog', 'updateLoader', 'diagnostics',
  'pickFolder', 'siteOpen', 'importSteam', 'sharePending', 'steamStatus', 'steamLogout', 'steamSync', 'steamCollections', 'steamCollectionItems', 'steamCollectionSet', 'steamCollectionFill', 'steamCollectionInstall', 'steamState', 'diskOverview', 'diskClean', 'bisectStart', 'bisectResult', 'bisectStop', 'bisectDismiss', 'saveFile', 'openFile', 'openProfileFolder', 'openExternal', 'installUpdate', 'appVersion', 'debugInfo', 'checkUpdate', 'downloadUpdate', 'titlebar', 'playitStatus', 'playitLinkStart', 'playitLinkFinish', 'playitUnlink', 'syncStatus', 'syncWithGroup', 'setSyncDir', 'syncNow', 'syncPull', 'snapshot', 'snapshots', 'restoreSnapshot', 'changelog', 'setupStatus', 'playCustom', 'addServer', 'worldBackups', 'worldBackup', 'backupWorlds', 'worldRestore', 'removeServer',
  'moveMod', 'purge', 'fomodFinish', 'fomodCancel', 'loadOrder', 'setLoadOrder', 'setTools', 'runTool', 'collections', 'collectionMods', 'endorse', 'diskUsage', 'cleanup',
  'githubStatus', 'githubLogin', 'githubLoginFinish', 'githubLogout', 'friends', 'friendAdd', 'friendRemove', 'presenceTick', 'ignoreInvite', 'ignoreRequest', 'groupCreate', 'groupSync', 'groupInvite', 'groupCheck', 'groupResync', 'groupKick', 'groupLeave', 'groupJoin', 'unpublish',
  'resolveConflict', 'serverPregen', 'skinGet', 'skinSet', 'skinPng', 'skinByName', 'skinReset', 'capeSet', 'screenshots', 'openScreenshot',
  'fixPlan', 'fixApply', 'setServerOpts', 'worldToServer', 'configs', 'configRead', 'configSave', 'configSearch',
  'fivemList', 'fivemCreate', 'fivemUpdate', 'fivemRemove', 'fivemStatus', 'fivemStart', 'fivemStop', 'fivemRestart', 'fivemCmd', 'fivemPlayers', 'fivemKick', 'fivemResources', 'fivemSetResource', 'fivemRestartResource', 'fivemAddResource', 'fivemShare', 'fivemBuilds', 'fivemDbInfo', 'fivemConfigs', 'fivemConfigRead', 'fivemConfigSave', 'fivemPanel', 'fivemFolder',
  'acevoList', 'acevoCreate', 'acevoUpdate', 'acevoRemove', 'acevoStatus', 'acevoStart', 'acevoStop', 'acevoRestart', 'acevoShare', 'acevoCatalog', 'acevoFolder', 'acevoInstall']
contextBridge.exposeInMainWorld('api', Object.fromEntries(names.map(n => [n, (...a) => ipcRenderer.invoke(n, ...a)])))
contextBridge.exposeInMainWorld('platform', process.platform)
contextBridge.exposeInMainWorld('filePath', f => webUtils.getPathForFile(f))
contextBridge.exposeInMainWorld('onUpdateReady', cb => ipcRenderer.on('updateReady', (_, v, notes) => cb(v, notes)))
contextBridge.exposeInMainWorld('onLink', cb => ipcRenderer.on('link', (_, l) => cb(l)))
contextBridge.exposeInMainWorld('onNxm', cb => ipcRenderer.on('nxm', (_, l) => cb(l)))
contextBridge.exposeInMainWorld('onEvent', cb => ipcRenderer.on('event', (_, e, d) => cb(e, d)))
