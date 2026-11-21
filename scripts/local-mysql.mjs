import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { runSqlScriptFile } from '../server/db.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dataDir = resolve(root, '.mysql-data');
const port = Number(process.env.MYSQL_PORT || 3306);

export function findMysqldExecutable() {
  const candidates = [
    process.env.MYSQLD_PATH,
    process.env.MYSQL_BIN_DIR && join(process.env.MYSQL_BIN_DIR, 'mysqld.exe'),
    'D:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysqld.exe',
    'C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysqld.exe',
    'D:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqld.exe',
    'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqld.exe'
  ].filter(Boolean);

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return 'mysqld';
}

async function waitForMySQL(targetPort, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const conn = await mysql.createConnection({ host: '127.0.0.1', port: targetPort, user: 'root', password: '' });
      await conn.query('SELECT 1');
      await conn.end();
      return true;
    } catch {
      await new Promise(r => setTimeout(r, 400));
    }
  }
  throw new Error(`MySQL 未在 ${timeoutMs}ms 内就绪（端口 ${targetPort}）`);
}

async function main() {
  const mysqld = findMysqldExecutable();
  const isFresh = !existsSync(join(dataDir, 'mysql'));

  if (isFresh) {
    mkdirSync(dataDir, { recursive: true });
    console.log(`[local-mysql] Initializing data directory at ${dataDir} ...`);
    const init = spawnSync(mysqld, ['--initialize-insecure', `--datadir=${dataDir}`], { stdio: 'inherit' });
    if (init.status !== 0) throw new Error('mysqld --initialize-insecure 失败');
  }

  console.log(`[local-mysql] Starting ${mysqld} on 127.0.0.1:${port} ...`);
  const child = spawn(mysqld, [
    `--datadir=${dataDir}`,
    `--port=${port}`,
    '--bind-address=127.0.0.1',
    '--mysqlx=0',
    '--console'
  ], { stdio: 'inherit' });

  const shutdown = () => {
    if (!child.killed) child.kill('SIGTERM');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await waitForMySQL(port);
  console.log(`[local-mysql] Ready on 127.0.0.1:${port}`);

  if (isFresh) {
    const cfg = { host: '127.0.0.1', port, user: 'root', password: '', database: 'album_wall' };
    await runSqlScriptFile(resolve(root, 'sql/01_schema.sql'), cfg);
    await runSqlScriptFile(resolve(root, 'sql/02_routines.sql'), cfg, { useDatabase: true });
    await runSqlScriptFile(resolve(root, 'sql/03_seed.sql'), cfg, { useDatabase: true });
    console.log('[local-mysql] Schema, routines and seed initialized automatically.');
  }

  child.on('exit', code => process.exit(code ?? 0));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error('[local-mysql] Error:', err.message);
    process.exitCode = 1;
  });
}
