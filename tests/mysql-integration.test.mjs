import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { createApp } from '../server/app.mjs';
import { createDatabase, runSqlScriptFile } from '../server/db.mjs';
import { findMysqldExecutable } from '../scripts/local-mysql.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sqlDir = resolve(root, 'sql');

async function waitForPort(port, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const conn = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: '' });
      await conn.query('SELECT 1');
      await conn.end();
      return;
    } catch {
      await new Promise(r => setTimeout(r, 300));
    }
  }
  throw new Error(`Test MySQL server did not become ready on port ${port}`);
}

async function startTempMySQL() {
  const mysqld = findMysqldExecutable();
  const dataDir = await mkdtemp(join(tmpdir(), 'album-wall-mysql-'));
  const port = 33070 + Math.floor(Math.random() * 400);

  const init = spawnSync(mysqld, ['--initialize-insecure', `--datadir=${dataDir}`], {
    encoding: 'utf8',
    timeout: 60000
  });
  if (init.status !== 0) {
    await rm(dataDir, { recursive: true, force: true });
    throw new Error(`mysqld --initialize-insecure failed: ${init.stderr || init.stdout}`);
  }

  const child = spawn(mysqld, [
    `--datadir=${dataDir}`,
    `--port=${port}`,
    '--bind-address=127.0.0.1',
    '--mysqlx=0',
    '--skip-log-bin'
  ], { stdio: 'ignore' });

  try {
    await waitForPort(port);
  } catch (error) {
    child.kill('SIGKILL');
    await new Promise(resolveExit => {
      if (child.exitCode !== null) return resolveExit();
      child.once('exit', () => resolveExit());
      setTimeout(resolveExit, 3000);
    });
    await rm(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }).catch(() => {});
    throw error;
  }

  return {
    config: { host: '127.0.0.1', port, user: 'root', password: '', database: 'album_wall_test' },
    async stop() {
      try {
        const conn = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: '' });
        await conn.query('SHUTDOWN');
        await conn.end();
      } catch {
        child.kill('SIGTERM');
      }
      await new Promise(resolveExit => {
        if (child.exitCode !== null) return resolveExit();
        child.once('exit', () => resolveExit());
        setTimeout(() => { child.kill('SIGKILL'); resolveExit(); }, 5000);
      });
      await rm(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }).catch(() => {});
    }
  };
}

async function apiJson(base, path, { method = 'GET', token = '', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await res.json();
  return { status: res.status, data, headers: res.headers };
}

test('MySQL 8.4 native SQL schema, routines, checks, CRUD, transactions & isolation', { timeout: 120000 }, async t => {
  const instance = await startTempMySQL();
  t.after(() => instance.stop());

  // 1. Execute native SQL scripts in required order
  await runSqlScriptFile(resolve(sqlDir, '01_schema.sql'), instance.config);
  await runSqlScriptFile(resolve(sqlDir, '02_routines.sql'), instance.config, { useDatabase: true });
  await runSqlScriptFile(resolve(sqlDir, '03_seed.sql'), instance.config, { useDatabase: true });
  await runSqlScriptFile(resolve(sqlDir, '04_queries.sql'), instance.config, { useDatabase: true });
  const checkResults = await runSqlScriptFile(resolve(sqlDir, '05_check.sql'), instance.config, { useDatabase: true });

  const checkOutput = checkResults
    .flatMap(r => Array.isArray(r.rows) ? r.rows.flat() : [])
    .find(row => row && typeof row === 'object' && 'check_result' in row);
  assert.ok(checkOutput, '05_check.sql should emit check_result');
  assert.match(checkOutput.check_result, /ALL CHECKS PASSED/);

  const db = createDatabase(instance.config);
  t.after(() => db.close());

  // 2. Verify schema inventory (6 entities + 5 M:N tables + 1 audit table = 12 base tables, 3 views, 5 triggers, 5 routines)
  const baseTables = await db.query(
    `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'`,
    [instance.config.database]
  );
  assert.equal(baseTables.length, 12);

  const views = await db.query(
    `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'VIEW'`,
    [instance.config.database]
  );
  assert.equal(views.length, 3);

  const triggers = await db.query(
    `SELECT TRIGGER_NAME FROM INFORMATION_SCHEMA.TRIGGERS WHERE TRIGGER_SCHEMA = ?`,
    [instance.config.database]
  );
  assert.equal(triggers.length, 5);

  const routines = await db.query(
    `SELECT ROUTINE_NAME, ROUTINE_TYPE FROM INFORMATION_SCHEMA.ROUTINES WHERE ROUTINE_SCHEMA = ?`,
    [instance.config.database]
  );
  assert.equal(routines.filter(r => r.ROUTINE_TYPE === 'PROCEDURE').length, 3);
  assert.equal(routines.filter(r => r.ROUTINE_TYPE === 'FUNCTION').length, 2);

  // 3. Spin up HTTP server against real MySQL 8.4
  const mockCatalog = {
    async search() { return { source: 'mock', total: 0, results: [] }; },
    async lookupDetails(album) {
      if (album.id === '11111111-2222-3333-4444-555555555555') {
        return {
          ...album,
          external_source: 'musicbrainz',
          external_id: album.id,
          labels: [{ name: 'XL Recordings', country: 'GB', external_source: 'musicbrainz', external_id: 'lbl-xl', label_role: 'release' }],
          tracks: [
            { disc_no: 1, track_no: 1, title: '15 Step', duration_sec: 237, work_external_source: 'musicbrainz-work', work_external_id: 'wrk-15step' },
            { disc_no: 1, track_no: 2, title: 'Bodysnatchers', duration_sec: 242 }
          ]
        };
      }
      return null;
    }
  };
  const server = createApp({ db, catalog: mockCatalog, sessionSecret: 'test-secret-key' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;

  // 4. DB status & unauthenticated protection
  const dbStatus = await apiJson(base, '/api/db/status');
  assert.equal(dbStatus.status, 200);
  assert.equal(dbStatus.data.entityCount, 6);
  assert.equal(dbStatus.data.businessTableCount, 11);
  assert.equal(dbStatus.data.counts.album, 6);

  assert.equal((await apiJson(base, '/api/collections')).status, 401);
  assert.equal((await apiJson(base, '/api/lists')).status, 401);

  // 5. Login as seeded user demo_zhou & verify seed stats
  const loginZhou = await apiJson(base, '/api/auth/login', {
    method: 'POST',
    body: { username: 'demo_zhou', password: 'albumwall' }
  });
  assert.equal(loginZhou.status, 200);
  const zhouToken = loginZhou.data.token;
  assert.equal(loginZhou.data.user.username, 'demo_zhou');

  const zhouStats = await apiJson(base, '/api/stats', { token: zhouToken });
  assert.equal(zhouStats.status, 200);
  assert.equal(zhouStats.data.summary.total, 4);
  assert.equal(zhouStats.data.summary.listened, 3);
  assert.equal(zhouStats.data.summary.rated, 2);
  assert.equal(zhouStats.data.summary.average, 9);

  // 6. Multi-user registration & strict ownership isolation (T12)
  const regAlice = await apiJson(base, '/api/auth/register', {
    method: 'POST',
    body: { username: 'test_alice', password: 'password123' }
  });
  assert.equal(regAlice.status, 201);
  const aliceToken = regAlice.data.token;

  assert.equal((await apiJson(base, '/api/lists/1', { token: aliceToken })).status, 404);
  assert.equal((await apiJson(base, '/api/lists/1/swap', {
    method: 'POST', token: aliceToken, body: { album_id_a: 1, album_id_b: 2 }
  })).status, 400);

  // 7. Collection rules: wish cannot rate, 0.5 step enforced, trigger fills listened_at, audit records preserved
  const badWish = await apiJson(base, '/api/collections/5', {
    method: 'PUT', token: zhouToken, body: { status: 'wish', rating: 8.5 }
  });
  assert.equal(badWish.status, 400);

  const badStep = await apiJson(base, '/api/collections/5', {
    method: 'PUT', token: zhouToken, body: { status: 'listened', rating: 8.3 }
  });
  assert.equal(badStep.status, 400);

  const addListened = await apiJson(base, '/api/collections/5', {
    method: 'PUT', token: zhouToken, body: { status: 'listened', rating: null, review: '听完暂不评分' }
  });
  assert.equal(addListened.status, 200);
  assert.ok(addListened.data.record.listened_at, 'trigger should populate listened_at');

  const rateListened = await apiJson(base, '/api/collections/5', {
    method: 'PUT', token: zhouToken, body: { status: 'listened', rating: 9.0, review: '补打 9.0 分' }
  });
  assert.equal(rateListened.status, 200);
  assert.equal(rateListened.data.record.rating, 9);
  assert.equal(rateListened.data.record.listened_at, addListened.data.record.listened_at);

  const backToWish = await apiJson(base, '/api/collections/5', {
    method: 'PUT', token: zhouToken, body: { status: 'wish', rating: null, review: '改为想听' }
  });
  assert.equal(backToWish.status, 200);
  assert.equal(backToWish.data.record.rating, null);
  assert.equal(backToWish.data.record.listened_at, null);

  assert.equal((await apiJson(base, '/api/collections/5', { method: 'DELETE', token: zhouToken })).status, 200);
  const history = await apiJson(base, '/api/collections/history', { token: zhouToken });
  const album5Ops = history.data.items.filter(h => h.album_id === 5).map(h => h.operation);
  assert.deepEqual(album5Ops, ['DELETE', 'UPDATE', 'UPDATE', 'INSERT']);

  // 8. Full CRUD for Artist / Label / Song / Album + FK RESTRICT protection
  const ar = await apiJson(base, '/api/artists', {
    method: 'POST', token: zhouToken, body: { primary_name: '测试乐队', local_name: '测试乐队', country: 'CN' }
  });
  assert.equal(ar.status, 201);
  const artistId = ar.data.artist.artist_id;

  const lb = await apiJson(base, '/api/labels', {
    method: 'POST', token: zhouToken, body: { name: '独立厂牌X', country: 'CN', website: 'https://label-x.invalid' }
  });
  assert.equal(lb.status, 201);
  const labelId = lb.data.label.label_id;

  const sg = await apiJson(base, '/api/songs', {
    method: 'POST', token: zhouToken, body: { title: '重逢之歌', composer: '测试作曲', lyricist: '测试作词', language: 'zh' }
  });
  assert.equal(sg.status, 201);
  const songId = sg.data.song.song_id;

  const alb = await apiJson(base, '/api/albums', {
    method: 'POST',
    token: zhouToken,
    body: {
      title: '测试逻辑专辑',
      album_type: 'ep',
      first_release_year: 2026,
      artists: [{ artist_id: artistId, role: 'primary' }, { artist_id: artistId, role: 'producer' }],
      labels: [{ label_id: labelId, label_role: 'release' }],
      tracks: [
        { song_id: songId, disc_no: 1, track_no: 1, duration_sec: 200 },
        { song_id: songId, disc_no: 1, track_no: 2, duration_sec: 245 }
      ]
    }
  });
  assert.equal(alb.status, 201);
  const albumId = alb.data.album.album_id;
  assert.equal(alb.data.album.tracks.length, 2);
  assert.equal(alb.data.album.total_duration_sec, 445);

  // Duplicate track position rejected by PK
  assert.equal((await apiJson(base, `/api/albums/${albumId}/tracks`, {
    method: 'POST', token: zhouToken, body: { song_id: songId, disc_no: 1, track_no: 1, duration_sec: 100 }
  })).status, 409);

  // Referenced entities protected by FK RESTRICT
  assert.equal((await apiJson(base, `/api/artists/${artistId}`, { method: 'DELETE', token: zhouToken })).status, 409);
  assert.equal((await apiJson(base, `/api/labels/${labelId}`, { method: 'DELETE', token: zhouToken })).status, 409);
  assert.equal((await apiJson(base, `/api/songs/${songId}`, { method: 'DELETE', token: zhouToken })).status, 409);

  // Deleting uncollected/unlisted album cascades its associations, unlocking entity deletion
  assert.equal((await apiJson(base, `/api/albums/${albumId}`, { method: 'DELETE', token: zhouToken })).status, 200);
  assert.equal((await apiJson(base, `/api/artists/${artistId}`, { method: 'DELETE', token: zhouToken })).status, 200);
  assert.equal((await apiJson(base, `/api/labels/${labelId}`, { method: 'DELETE', token: zhouToken })).status, 200);
  assert.equal((await apiJson(base, `/api/songs/${songId}`, { method: 'DELETE', token: zhouToken })).status, 200);

  // Collected album cannot be deleted (FK RESTRICT)
  assert.equal((await apiJson(base, '/api/albums/1', { method: 'DELETE', token: zhouToken })).status, 409);

  // 9. AlbumList CRUD + atomic order swap via sp_swap_list_items
  const newList = await apiJson(base, '/api/lists', {
    method: 'POST', token: zhouToken, body: { name: '深夜爵士', description: '可为空的专题清单' }
  });
  assert.equal(newList.status, 201);
  const listId = newList.data.list.list_id;
  assert.equal(newList.data.list.items.length, 0);

  await apiJson(base, `/api/lists/${listId}/items`, { method: 'POST', token: zhouToken, body: { album_id: 6 } });
  await apiJson(base, `/api/lists/${listId}/items`, { method: 'POST', token: zhouToken, body: { album_id: 4 } });
  const swapped = await apiJson(base, `/api/lists/${listId}/swap`, {
    method: 'POST', token: zhouToken, body: { album_id_a: 6, album_id_b: 4 }
  });
  assert.equal(swapped.status, 200);
  assert.deepEqual(swapped.data.list.items.map(i => i.album_id), [4, 6]);
  assert.equal((await apiJson(base, `/api/lists/${listId}`, { method: 'DELETE', token: zhouToken })).status, 200);

  // 10. Multi-table external import transaction (atomic commit + deduplication + atomic rollback on error)
  const imported = await apiJson(base, '/api/albums/import', {
    method: 'POST',
    token: zhouToken,
    body: {
      album: {
        id: '11111111-2222-3333-4444-555555555555',
        source: 'musicbrainz',
        title: 'In Rainbows',
        year: '2007',
        type: 'Album',
        artist: 'Radiohead',
        artists: [{ id: 'mb-rh', name: 'Radiohead' }]
      },
      collection: { status: 'listened', rating: 10, review: '神专' }
    }
  });
  assert.equal(imported.status, 201);
  assert.equal(imported.data.album.labels[0].name, 'XL Recordings');
  assert.equal(imported.data.album.tracks.length, 2);
  assert.equal(imported.data.album.tracks[0].external_source, 'musicbrainz-work');
  assert.equal(imported.data.album.tracks[1].external_source, null);

  // Importing again with same external_id deduplicates without duplicating album
  const reimport = await apiJson(base, '/api/albums/import', {
    method: 'POST',
    token: zhouToken,
    body: {
      album: {
        id: '11111111-2222-3333-4444-555555555555',
        source: 'musicbrainz',
        title: 'In Rainbows',
        year: '2007',
        type: 'Album',
        artist: 'Radiohead',
        artists: [{ id: 'mb-rh', name: 'Radiohead' }]
      }
    }
  });
  assert.equal(reimport.status, 200);
  assert.equal(reimport.data.imported, false);
  assert.equal(reimport.data.album.album_id, imported.data.album.album_id);

  // Rollback check: invalid collection rating inside multi-table import rolls back newly inserted album & artist
  const failedImport = await apiJson(base, '/api/albums/import', {
    method: 'POST',
    token: zhouToken,
    body: {
      fetchDetails: false,
      album: {
        id: '99999999-2222-3333-4444-555555555555',
        source: 'musicbrainz',
        title: 'Should Rollback Album',
        year: '2025',
        type: 'Album',
        artists: [{ name: 'Should Rollback Artist' }],
        labels: [{ name: 'Should Rollback Label' }],
        tracks: [{ disc_no: 1, track_no: 1, title: 'Should Rollback Track', duration_sec: 180 }]
      },
      collection: { status: 'wish', rating: 9.0 }
    }
  });
  assert.equal(failedImport.status, 400);
  const residual = await db.queryOne("SELECT album_id FROM album WHERE title = 'Should Rollback Album'");
  assert.equal(residual, null, 'failed import transaction must leave zero residual rows');

  // 11. Builtin 170-album JSON backup atomic import into test_alice
  const backupRes = await apiJson(base, '/api/backup/import-builtin', { method: 'POST', token: aliceToken });
  assert.equal(backupRes.status, 200);
  assert.equal(backupRes.data.importedCollections, 170);

  const aliceWall = await apiJson(base, '/api/collections?minRating=9&sort=rating', { token: aliceToken });
  assert.equal(aliceWall.status, 200);
  assert.ok(aliceWall.data.items.length > 10);
  assert.ok(aliceWall.data.items.every(item => item.rating >= 9));
});
