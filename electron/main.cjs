const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { execFileSync, spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const API_PORT = Number(process.env.VIBECHECK_PORT || 3456);
const API_URL = `http://127.0.0.1:${API_PORT}`;

function detectWindowsSystemProxy() {
  if (process.platform !== 'win32' || process.env.HTTPS_PROXY || process.env.HTTP_PROXY) {
    return null;
  }
  try {
    const out = execFileSync(
      'reg',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
        '/v',
        'ProxyEnable',
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    if (!/0x1/i.test(out)) return null;
    const srvOut = execFileSync(
      'reg',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
        '/v',
        'ProxyServer',
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    const m = srvOut.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/i);
    if (!m) return null;
    const raw = m[1].trim();
    if (!raw || raw.includes('=')) return null;
    return raw.startsWith('http') ? raw : `http://${raw}`;
  } catch {
    return null;
  }
}

let mainWindow = null;
let serverProc = null;

function checkHealth() {
  return new Promise((resolve) => {
    const req = http.get(`${API_URL}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureBackendRunning() {
  if (await checkHealth()) {
    return;
  }

  // Launch the local VibeCheck Express backend silently as a child process
  const sysProxy = detectWindowsSystemProxy();
  const childEnv = {
    ...process.env,
    PORT: String(API_PORT),
    ELECTRON_RUN_AS_NODE: '1',
    NODE_USE_ENV_PROXY: '1',
    VIBECHECK_DIST_DIR: app.isPackaged
      ? path.join(process.resourcesPath, 'dist')
      : path.join(ROOT_DIR, 'dist'),
    VIBECHECK_RESOURCES_DIR: app.isPackaged ? process.resourcesPath : ROOT_DIR,
    VIBECHECK_DATA_DIR: app.isPackaged
      ? path.join(app.getPath('userData'), 'data')
      : path.join(ROOT_DIR, '.vibecheck-data'),
  };
  if (sysProxy) {
    childEnv.HTTPS_PROXY = sysProxy;
    childEnv.HTTP_PROXY = sysProxy;
  }

  const spawnArgs = app.isPackaged
    ? [path.join(process.resourcesPath, 'dist-server', 'index.cjs')]
    : [
        path.join(ROOT_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
        path.join(ROOT_DIR, 'server', 'index.ts'),
      ];

  serverProc = spawn(process.execPath, spawnArgs, {
    cwd: app.isPackaged ? app.getPath('userData') : ROOT_DIR,
    env: childEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProc.stdout?.on('data', (d) => process.stdout.write(`[Backend] ${d}`));
  serverProc.stderr?.on('data', (d) => process.stderr.write(`[Backend ERR] ${d}`));

  // Wait up to 15s for backend readiness
  for (let i = 0; i < 60; i++) {
    if (await checkHealth()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('VibeCheck 本地分析引擎启动超时');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    backgroundColor: '#07080a',
    title: 'VibeCheck',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#111216',
      symbolColor: '#8b909a',
      height: 43,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const targetUrl = process.env.VIBECHECK_DEV_URL || API_URL;
  mainWindow.loadURL(targetUrl);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('dialog:openDirectory', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择要审查的本地 Git 代码仓库',
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
});

app.whenReady().then(async () => {
  try {
    await ensureBackendRunning();
    createWindow();
  } catch (err) {
    dialog.showErrorBox('VibeCheck 启动失败', String(err && err.message ? err.message : err));
    app.quit();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

function stopBackendTree() {
  if (!serverProc || serverProc.killed) return;
  const pid = serverProc.pid;
  serverProc = null;
  if (process.platform === 'win32' && pid) {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    } catch {
      // ignore if already exited
    }
  } else if (pid) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // ignore
    }
  }
}

app.on('before-quit', () => {
  stopBackendTree();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
