import { createApp } from './server/app.mjs';
import { createDatabase } from './server/db.mjs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const openBrowser = process.argv.includes('--open');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为 1–65535 的整数');

const db = createDatabase();
const server = createApp({
  db,
  cacheDir: fileURLToPath(new URL('./.cache/covers/', import.meta.url))
});

server.listen(port, host, async () => {
  const url = `http://${host}:${port}`;
  console.log(`Album Wall: ${url}`);
  try {
    const info = await db.ping();
    console.log(`PostgreSQL connected: ${info.version} (database: ${info.current_db}, schema: ${info.current_schema})`);
  } catch (error) {
    console.warn(`[db] PostgreSQL 尚未连接（${error.message}）。请启动 PostgreSQL 并运行 npm.cmd run db:init`);
  }
  if (openBrowser && process.platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true }, () => {});
  }
});

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用，请调整 PORT。` : error.message);
  process.exitCode = 1;
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => db.close().finally(() => process.exit(0)));
  });
}
