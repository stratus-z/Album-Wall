import { createApp } from './server/app.mjs';
import { createDatabase } from './server/db.mjs';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为 1–65535 的整数');

const db = createDatabase();
const server = createApp({
  db,
  cacheDir: fileURLToPath(new URL('./.cache/covers/', import.meta.url))
});

server.listen(port, host, async () => {
  console.log(`Album Wall: http://${host}:${port}`);
  try {
    const info = await db.ping();
    console.log(`MySQL connected: ${info.version} (database: ${info.current_db})`);
  } catch (error) {
    console.warn(`[db] MySQL 尚未连接（${error.message}）。请启动 MySQL 8.4 并运行 npm run db:init`);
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
