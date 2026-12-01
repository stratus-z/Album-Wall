import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, ensureDatabaseExists, runSqlScriptFile } from '../server/db.mjs';
import { importJsonBackupToDb } from '../server/repository.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sqlDir = resolve(root, 'sql');
const command = process.argv[2] || 'help';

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
      if (r.command === 'SELECT' && Array.isArray(r.rows)) {
        idx += 1;
        console.log(`\n--- Query #${idx} (${r.rows.length} rows) ---`);
        console.table(r.rows);
      }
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

  console.log('Usage: node scripts/db-cli.mjs <init|seed|queries|check|import-backup [username] [file]>');
  process.exitCode = 1;
}

main().catch(error => {
  console.error('[db-cli] Error:', error.message);
  process.exitCode = 1;
});
