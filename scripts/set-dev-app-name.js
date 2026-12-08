// Renames the development copy of Electron (node_modules) so the Dock and menu bar
// show "Axis Launcher" instead of "Electron" with `npm start`. Run by `postinstall`,
// because reinstalling Electron restores the default name. The packaged app is not
// affected: it gets its name from electron-forge.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const APP_NAME = 'Axis Launcher';
const PLIST_BUDDY = '/usr/libexec/PlistBuddy';
const PLIST = path.join(__dirname, '../node_modules/electron/dist/Electron.app/Contents/Info.plist');

function setKey(key) {
    try {
        execFileSync(PLIST_BUDDY, ['-c', `Set :${key} '${APP_NAME}'`, PLIST], { stdio: 'ignore' });
    } catch (error) {
        execFileSync(PLIST_BUDDY, ['-c', `Add :${key} string '${APP_NAME}'`, PLIST], { stdio: 'ignore' });
    }
}

if (process.platform === 'darwin' && fs.existsSync(PLIST)) {
    try {
        setKey('CFBundleName');
        setKey('CFBundleDisplayName');
        console.log(`Dev Electron renamed to "${APP_NAME}"`);
    } catch (error) {
        // Cosmetic only: never fail an install over it.
        console.warn(`Could not rename dev Electron: ${error.message}`);
    }
}
