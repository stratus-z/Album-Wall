import { app, BrowserWindow, shell, ipcMain, dialog, Menu } from 'electron';
import { writeFile } from 'node:fs/promises';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { createDatabase } from '../server/db.mjs';
import { nodeHttpsFetch } from '../server/node-https.mjs';

let server;
let db;
let mainWindow;
let serverPort;
let quitting = false;
let windowClosing = false;
const root = fileURLToPath(new URL('../', import.meta.url));

// Load local .env into process.env when launched directly via Electron / start-app.cmd
try {
  const envText = readFileSync(join(root, '.env'), 'utf8');
  for (const rawLine of envText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = val;
  }
} catch { /* .env is optional if PG* variables are set in system environment */ }

app.setName('Album Wall');
app.setPath('userData', join(app.getPath('appData'), 'AlbumWall'));
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
else app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

function listen(serverInstance) {
  return new Promise((resolve, reject) => {
    serverInstance.once('error', reject);
    serverInstance.listen(0, '127.0.0.1', () => resolve(serverInstance.address().port));
  });
}

async function createWindow(port) {
  const apiOrigin = 'http://127.0.0.1:' + port;
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 760,
    minHeight: 580,
    show: false,
    backgroundColor: '#f5f6f7',
    autoHideMenuBar: true,
    title: '唱片墙 · Album Wall (PostgreSQL)',
    icon: join(root, 'desktop/icon.png'),
    webPreferences: { preload: join(root, 'desktop/preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  mainWindow = window;
  window.on('close', () => { windowClosing = true; });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://musicbrainz.org/') || url.startsWith('https://coverartarchive.org/') || url.startsWith('https://music.apple.com/')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(apiOrigin + '/')) event.preventDefault();
  });
  const canFullscreen = (webContents, permission) => permission === 'fullscreen' &&
    webContents === window.webContents && webContents.getURL().startsWith(apiOrigin + '/');
  window.webContents.session.setPermissionCheckHandler(canFullscreen);
  window.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => callback(canFullscreen(webContents, permission)));
  window.on('closed', () => { if (mainWindow === window) mainWindow = null; });
  window.once('ready-to-show', () => { if (!window.isDestroyed()) window.show(); });
  try {
    await window.loadURL(`${apiOrigin}/`);
  } catch (error) {
    if (window.isDestroyed() || windowClosing || quitting || app.isQuitting) return;
    throw error;
  }
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  try { unlinkSync(join(app.getPath('userData'), 'startup-error.log')); } catch {}
  Menu.setApplicationMenu(null);
  db = createDatabase();
  server = createApp({ db, neteaseFetchImpl: nodeHttpsFetch, cacheDir: join(app.getPath('userData'), 'covers') });
  const port = await listen(server);
  serverPort = port;

  ipcMain.handle('save-file', async (event, { bytes, filename } = {}) => {
    if (event.sender !== mainWindow?.webContents || !event.senderFrame?.url?.startsWith(`http://127.0.0.1:${serverPort}/`) ||
      !(bytes instanceof ArrayBuffer) || bytes.byteLength > 50000000 ||
      typeof filename !== 'string' || !/\.(png|json)$/i.test(filename)) throw new Error('无效的导出请求');
    const extension = filename.endsWith('.png') ? 'png' : 'json';
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '保存唱片墙',
      defaultPath: join(app.getPath('pictures'), basename(filename)),
      filters: [{ name: extension === 'png' ? 'PNG 图片' : 'JSON 备份', extensions: [extension] }]
    });
    if (result.canceled || !result.filePath) return { saved: false };
    await writeFile(result.filePath, Buffer.from(bytes));
    return { saved: true };
  });

  await createWindow(port);
}).catch(error => {
  console.error('[desktop]', error);
  if (quitting || app.isQuitting || String(error?.message || '').toLowerCase().includes('destroyed')) { app.quit(); return; }
  try { writeFileSync(join(app.getPath('userData'), 'startup-error.log'), String(error?.stack || error), 'utf8'); } catch {}
  dialog.showErrorBox('唱片墙启动失败', error.message);
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && serverPort) createWindow(serverPort);
});

app.on('before-quit', () => {
  quitting = true;
  if (server) { server.closeAllConnections(); server.close(); }
  if (db) { db.close().catch(() => {}); }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
