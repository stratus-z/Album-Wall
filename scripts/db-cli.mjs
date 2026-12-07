import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDatabase, dbConfigFromEnv, ensureDatabaseExists, runSqlScriptFile } from '../server/db.mjs';
import { importJsonBackupToDb } from '../server/repository.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sqlDir = resolve(root, 'sql');
const command = process.argv[2] || 'help';

function findPgDump() {
  const candidates = [
    process.env.PG_BIN_DIR && join(process.env.PG_BIN_DIR, 'pg_dump.exe'),
    'D:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe',
    'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe',
    'D:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe',
    'C:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe'
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return 'pg_dump';
}

async function main() {
  if (command === 'init') {
    const dbCheck = await ensureDatabaseExists();
    if (dbCheck.created) console.log(`Created database "${dbCheck.database}" (UTF8).`);
    console.log('Executing sql/01_schema.sql ...');
    await runSqlScriptFile(resolve(sqlDir, '01_schema.sql'));
    console.log('Executing sql/02_routines.sql ...');
    await runSqlScriptFile(resolve(sqlDir, '02_routines.sql'));
    console.log('Done: PostgreSQL schema, indexes, views, triggers, procedures and functions initialized.');
    return;
  }

  if (command === 'seed') {
    console.log('Executing sql/03_seed.sql ...');
    await runSqlScriptFile(resolve(sqlDir, '03_seed.sql'));
    console.log('Done: demo seed loaded (demo_zhou / demo_sun / demo_zeng, password: albumwall).');
    return;
  }

  if (command === 'queries') {
    console.log('Executing sql/04_queries.sql ...');
    const results = await runSqlScriptFile(resolve(sqlDir, '04_queries.sql'));
    let idx = 0;
    for (const r of results) {
      if ((r.command === 'SELECT' || r.command === 'EXPLAIN') && Array.isArray(r.rows)) {
        idx += 1;
        console.log(`\n--- Result #${idx} (${r.command}, ${r.rows.length} rows) ---`);
        console.table(r.rows);
      }
    }
    return;
  }

  if (command === 'explain') {
    const db = createDatabase();
    try {
      const plans = [
        {
          title: '1. 按用户+状态+评分筛选（idx_collection_user_status_rating）',
          sql: `EXPLAIN (ANALYZE, BUFFERS)
                SELECT album_id, status, rating FROM collection_record
                WHERE user_id = 1 AND status = 'listened' AND rating >= 8.0`
        },
        {
          title: '2. 按艺人反查专辑（idx_album_artist_artist）',
          sql: `EXPLAIN (ANALYZE, BUFFERS)
                SELECT a.album_id, a.title, aa.role FROM album_artist aa
                JOIN album a ON a.album_id = aa.album_id WHERE aa.artist_id = 1`
        },
        {
          title: '3. 按歌曲反查收录专辑（idx_album_song_song）',
          sql: `EXPLAIN (ANALYZE, BUFFERS)
                SELECT a.album_id, a.title, x.disc_no, x.track_no FROM album_song x
                JOIN album a ON a.album_id = x.album_id WHERE x.song_id = 2`
        },
        {
          title: '4. 标题任意子串模糊检索（pg_trgm GIN 索引）',
          sql: `EXPLAIN (ANALYZE, BUFFERS)
                SELECT album_id, title, first_release_year FROM album WHERE title ILIKE '%清晨%'`
        }
      ];
      for (const p of plans) {
        console.log(`\n=== ${p.title} ===`);
        const rows = await db.query(p.sql);
        for (const r of rows) console.log(r['QUERY PLAN']);
      }
    } finally {
      await db.close();
    }
    return;
  }

  if (command === 'check') {
    console.log('Executing sql/05_check.sql ...');
    const results = await runSqlScriptFile(resolve(sqlDir, '05_check.sql'));
    for (const r of results) {
      if (Array.isArray(r.rows)) {
        for (const row of r.rows) {
          if (row && typeof row === 'object' && 'check_result' in row) {
            console.log(row.check_result);
          }
        }
      }
    }
    return;
  }

  if (command === 'import-backup') {
    const username = process.argv[3] || 'demo_zhou';
    const backupPath = process.argv[4] || resolve(root, 'backups/album-wall.json');
    const db = createDatabase();
    try {
      const user = await db.queryOne('SELECT user_id, username FROM app_user WHERE username = $1', [username]);
      if (!user) throw new Error(`用户 ${username} 不存在，请先运行 npm.cmd run db:seed`);
      const backup = JSON.parse(await readFile(backupPath, 'utf8'));
      const summary = await importJsonBackupToDb(db, user.user_id, backup);
      console.log(`Imported backup into ${user.username}:`, summary);
    } finally {
      await db.close();
    }
    return;
  }

  if (command === 'dump') {
    const cfg = dbConfigFromEnv();
    const outPath = resolve(root, process.argv[3] || 'sql/album_wall_dump.sql');
    const pgDump = findPgDump();
    const res = spawnSync(
      pgDump,
      ['-h', cfg.host, '-p', String(cfg.port), '-U', cfg.user, '-n', cfg.schema, '--no-owner', '--no-privileges', '-f', outPath, cfg.database],
      { encoding: 'utf8', env: { ...process.env, PGPASSWORD: cfg.password } }
    );
    if (res.status !== 0) {
      throw new Error(`pg_dump 导出失败：${res.stderr || res.stdout || '请确认 PostgreSQL 工具在 PATH 中'}`);
    }
    console.log(`Database dump exported to: ${outPath}`);
    return;
  }

  console.log('Usage: node scripts/db-cli.mjs <init|seed|queries|explain|check|import-backup|dump>');
  process.exitCode = 1;
}

main().catch(error => {
  console.error('[db-cli] Error:', error.message);
  process.exitCode = 1;
});
