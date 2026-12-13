const { app, BrowserWindow } = require('electron');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    webPreferences: { contextIsolation: true }
  });
  const devUrl = process.env.ELECTRON_START_URL || 'http://localhost:5173';
  const prodIndex = path.join(__dirname, '../web/dist/index.html');
  if (process.env.NODE_ENV === 'production') {
    win.loadFile(prodIndex);
  } else {
    win.loadURL(devUrl).catch(() => win.loadFile(prodIndex));
  }
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
