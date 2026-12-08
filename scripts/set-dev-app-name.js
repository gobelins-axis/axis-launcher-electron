// Renames the development copy of Electron (node_modules) so the Dock and menu bar
// show "Axis Launcher" instead of "Electron" with `npm start`. Run by `postinstall`,
// because reinstalling Electron restores the default name. The packaged app is not
// affected: it gets its name from electron-forge.
//
// The Dock label is the bundle's file name, so the bundle itself is renamed
// (Electron.app → Axis Launcher.app) and `path.txt`, which tells the `electron`
// package where its executable is, is updated to match. The Info.plist names cover
// the menu bar.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const APP_NAME = 'Axis Launcher';
const PLIST_BUDDY = '/usr/libexec/PlistBuddy';
const ELECTRON_DIR = path.join(__dirname, '../node_modules/electron');
const DEFAULT_BUNDLE = path.join(ELECTRON_DIR, 'dist/Electron.app');
const BUNDLE = path.join(ELECTRON_DIR, `dist/${APP_NAME}.app`);
const PLIST = path.join(BUNDLE, 'Contents/Info.plist');
const PATH_FILE = path.join(ELECTRON_DIR, 'path.txt');

function setKey(key) {
    try {
        execFileSync(PLIST_BUDDY, ['-c', `Set :${key} '${APP_NAME}'`, PLIST], { stdio: 'ignore' });
    } catch (error) {
        execFileSync(PLIST_BUDDY, ['-c', `Add :${key} string '${APP_NAME}'`, PLIST], { stdio: 'ignore' });
    }
}

function rename() {
    if (fs.existsSync(DEFAULT_BUNDLE)) {
        // A reinstall brings Electron.app back next to the renamed copy: keep the fresh one.
        fs.rmSync(BUNDLE, { recursive: true, force: true });
        fs.renameSync(DEFAULT_BUNDLE, BUNDLE);
    }

    if (!fs.existsSync(BUNDLE)) return false;

    fs.writeFileSync(PATH_FILE, `${APP_NAME}.app/Contents/MacOS/Electron`);
    setKey('CFBundleName');
    setKey('CFBundleDisplayName');
    return true;
}

if (process.platform === 'darwin') {
    try {
        if (rename()) console.log(`Dev Electron renamed to "${APP_NAME}"`);
    } catch (error) {
        // Cosmetic only: never fail an install over it.
        console.warn(`Could not rename dev Electron: ${error.message}`);
    }
}
