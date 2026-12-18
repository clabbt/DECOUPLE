/* DECOUPLE — Electron desktop shell.
 * Wraps the offline renderer in a native sandboxed window, provides a native
 * "save as" flow for exported images through a narrow IPC bridge, opens
 * external links in the default browser, and locks navigation to the app page.
 */
'use strict';

const { app, BrowserWindow, Menu, session, shell, screen, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const APP_NAME = 'DECOUPLE';
const APP_ID = 'local.decouple.desktop';
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

const ROOT = path.join(__dirname, '..');
const INDEX_PATH = path.join(ROOT, 'index.html');
const INDEX_URL = pathToFileURL(INDEX_PATH).href;
const RESOURCE_ICON_PATH = path.join(process.resourcesPath, 'icon.ico');
const ICON_PATH = fs.existsSync(RESOURCE_ICON_PATH) ? RESOURCE_ICON_PATH : path.join(ROOT, 'build', 'icon.ico');

const SavePolicy = require('./save-policy.js');
const MAX_EXPORT_BYTES = 256 * 1024 * 1024;

let mainWindow = null;

function isSafeInternal(url) {
  if (!url) return false;
  const base = String(url).split('#')[0];
  return base === INDEX_URL;
}

function openExternalIfWeb(url) {
  if (/^https?:\/\//i.test(url)) {
    shell.openExternal(url).catch(function () {});
  }
}

function registerSaveHandler() {
  ipcMain.handle('decouple:save-image', async function (event, payload) {
    try {
      const frame = event.senderFrame;
      if (!frame || !isSafeInternal(frame.url)) {
        return { canceled: false, error: 'sender not allowed' };
      }
      if (!payload || typeof payload.filename !== 'string') {
        return { canceled: false, error: 'invalid export payload' };
      }
      const suggested = SavePolicy.validateSuggestedName(payload.filename);
      if (!suggested.ok) return { canceled: false, error: suggested.error };
      const filename = suggested.filename;
      const ext = suggested.ext;
      const bytes = payload.bytes;
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        return { canceled: false, error: 'empty export payload' };
      }
      if (bytes.byteLength > MAX_EXPORT_BYTES) {
        return { canceled: false, error: 'export too large' };
      }
      const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

      let targetPath = null;
      const testDir = process.env.DECOUPLE_TEST_DOWNLOAD_DIR;
      if (testDir) {
        fs.mkdirSync(testDir, { recursive: true });
        targetPath = path.join(testDir, filename);
      } else {
        let restoreTop = false;
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
          if (typeof mainWindow.moveTop === 'function') mainWindow.moveTop();
          if (!mainWindow.isAlwaysOnTop()) {
            mainWindow.setAlwaysOnTop(true);
            restoreTop = true;
          }
        }
        let picked;
        try {
          picked = await dialog.showSaveDialog(mainWindow, {
            title: '保存图片',
            defaultPath: path.join(app.getPath('downloads'), filename),
            filters: [
              { name: '图片', extensions: ext === '.jpg' || ext === '.jpeg' ? ['jpg', 'jpeg'] : [ext.slice(1)] },
              { name: '所有文件', extensions: ['*'] }
            ]
          });
        } finally {
          if (restoreTop && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.setAlwaysOnTop(false);
          }
        }
        if (picked.canceled || !picked.filePath) {
          return { canceled: true, filename: filename };
        }
        targetPath = picked.filePath;
      }
      /* The Save As dialog offers an "all files" filter, so the path actually
       * chosen by the user can differ from the sanitised payload filename.
       * Validate the FINAL path, not just the suggested name. */
      const targetCheck = SavePolicy.validateTargetPath(targetPath);
      if (!targetCheck.ok) return { canceled: false, error: targetCheck.error };
      await fs.promises.writeFile(targetPath, buffer);
      return { canceled: false, filename: filename, savedPath: targetPath, bytes: buffer.length };
    } catch (err) {
      return { canceled: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

function createWindow() {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(1440, Math.max(960, workArea.width - 40));
  const height = Math.min(1000, Math.max(680, workArea.height - 40));

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: Math.min(1080, width),
    minHeight: Math.min(720, height),
    show: false,
    backgroundColor: '#f4ead3',
    title: 'DECOUPLE',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      /* DevTools stay available in development but are off in packaged builds
       * unless explicitly requested for support/debugging. */
      devTools: process.env.DECOUPLE_DEVTOOLS === '1' || (!app.isPackaged && process.env.NODE_ENV !== 'production')
    }
  });

  mainWindow.once('ready-to-show', function () {
    mainWindow.show();
  });
  mainWindow.on('closed', function () { mainWindow = null; });

  mainWindow.loadFile(INDEX_PATH).catch(function (err) {
    console.error('failed to load DECOUPLE renderer:', err);
  });

  // Block any new window; open http(s) links in the user's normal browser.
  // Navigation is intercepted once, globally, by the web-contents-created handler.
  mainWindow.webContents.setWindowOpenHandler(function (details) {
    openExternalIfWeb(details.url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-attach-webview', function (event) {
    event.preventDefault();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', function () {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(function () {
    Menu.setApplicationMenu(null);
    registerSaveHandler();

    // Deny every unnecessary web permission; keep clipboard writes only.
    session.defaultSession.setPermissionRequestHandler(function (_wc, permission, callback) {
      callback(permission === 'clipboard-sanitized-write');
    });
    session.defaultSession.setPermissionCheckHandler(function (_wc, permission) {
      return permission === 'clipboard-sanitized-write';
    });

    createWindow();
  });

  app.on('web-contents-created', function (_event, contents) {
    contents.on('will-navigate', function (event, url) {
      if (!isSafeInternal(url)) {
        event.preventDefault();
        openExternalIfWeb(url);
      }
    });
  });

  app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}
