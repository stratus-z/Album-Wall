import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { createDatabase, ensureDatabaseExists, runSqlScriptFile } from '../server/db.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sqlDir = resolve(root, 'sql');

function findPgBinDir() {
  const candidates = [
    process.env.PG_BIN_DIR,
    'D:\\Program Files\\PostgreSQL\\17\\bin',
    'C:\\Program Files\\PostgreSQL\\17\\bin',
    'D:\\Program Files\\PostgreSQL\\16\\bin',
    'C:\\Program Files\\PostgreSQL\\16\\bin',
    'D:\\Program Files\\PostgreSQL\\18\\bin',
    'C:\\Program Files\\PostgreSQL\\18\\bin'
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, 'initdb.exe')) && existsSync(join(dir, 'pg_ctl.exe'))) return dir;
  }
  return '';
}

async function startTempPostgres() {
  const binDir = findPgBinDir();
  const initdb = binDir ? join(binDir, 'initdb.exe') : 'initdb';
  const pgCtl = binDir ? join(binDir, 'pg_ctl.exe') : 'pg_ctl';
  const dataDir = await mkdtemp(join(tmpdir(), 'album-wall-pg-'));
  const logFile = join(dataDir, 'postgres.log');
  const port = 54370 + Math.floor(Math.random() * 400);

  const init = spawnSync(initdb, ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], {
    encoding: 'utf8',
    timeout: 60000
  });
  if (init.status !== 0) {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }).catch(() => {});
    throw new Error(`initdb failed: ${init.stderr || init.stdout}`);
  }

  const start = spawnSync(
    pgCtl,
    ['-D', dataDir, '-l', logFile, '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start'],
    { encoding: 'utf8', timeout: 30000 }
  );
  if (start.status !== 0) {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }).catch(() => {});
    throw new Error(`pg_ctl start failed: ${start.stderr || start.stdout}`);
  }

  const config = {
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: '',
    database: 'album_wall_test',
    schema: 'album_wall'
  };

  try {
    await ensureDatabaseExists(config);
  } catch (error) {
    spawnSync(pgCtl, ['-D', dataDir, '-m', 'immediate', '-w', 'stop'], { encoding: 'utf8', timeout: 10000 });
    await rm(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }).catch(() => {});
    throw error;
  }

  return {
    config,
    async stop() {
      spawnSync(pgCtl, ['-D', dataDir, '-m', 'fast', '-w', 'stop'], { encoding: 'utf8', timeout: 15000 });
      await rm(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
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

test('PostgreSQL 17 native SQL schema, DEFERRABLE swap, JSONB audit, CRUD, transactions & isolation', { timeout: 120000 }, async t => {
  let server = null;
  let db = null;
  const instance = await startTempPostgres();
  t.after(async () => {
    if (server) { server.closeAllConnections(); server.close(); }
    if (db) await db.close();
    await instance.stop();
  });

  // 1. Execute all 5 native PostgreSQL scripts in order (and verify 01_schema.sql idempotently upgrades older tables)
  await runSqlScriptFile(resolve(sqlDir, '01_schema.sql'), instance.config);
  db = createDatabase(instance.config);
  await db.execute('ALTER TABLE artist DROP CONSTRAINT chk_artist_country');
  await db.execute('ALTER TABLE record_label DROP CONSTRAINT chk_label_country');
  await runSqlScriptFile(resolve(sqlDir, '01_schema.sql'), instance.config);
  await runSqlScriptFile(resolve(sqlDir, '02_routines.sql'), instance.config);
  await runSqlScriptFile(resolve(sqlDir, '03_seed.sql'), instance.config);
  await runSqlScriptFile(resolve(sqlDir, '04_queries.sql'), instance.config);
  const checkResults = await runSqlScriptFile(resolve(sqlDir, '05_check.sql'), instance.config);

  const checkOutput = checkResults
    .flatMap(r => Array.isArray(r.rows) ? r.rows : [])
    .find(row => row && typeof row === 'object' && 'check_result' in row);
  assert.ok(checkOutput, '05_check.sql should emit check_result');
  assert.match(checkOutput.check_result, /ALL CHECKS PASSED/);

  // 2. Verify schema inventory (6 entities + 5 M:N tables + 1 JSONB audit table = 12 base tables, 3 views, 8 triggers, 3 procs, 2 funcs, DEFERRABLE unique)
  const baseTables = await db.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'album_wall' AND table_type = 'BASE TABLE'`
  );
  assert.equal(baseTables.length, 12);

  const views = await db.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'album_wall' AND table_type = 'VIEW'`
  );
  assert.equal(views.length, 3);

  const triggers = await db.query(
    `SELECT t.tgname
     FROM pg_trigger t
     JOIN pg_class c ON c.oid = t.tgrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'album_wall' AND NOT t.tgisinternal`
  );
  assert.equal(triggers.length, 8);

  const routines = await db.query(
    `SELECT p.proname, p.prokind
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'album_wall'`
  );
  assert.equal(routines.filter(r => r.prokind === 'p').length, 3);
  assert.ok(routines.filter(r => r.prokind === 'f').length >= 5);

  const deferrable = await db.queryOne(
    `SELECT condeferrable FROM pg_constraint WHERE conname = 'album_list_item_order_unique'`
  );
  assert.equal(deferrable?.condeferrable, true, 'album_list_item_order_unique must be DEFERRABLE');

  // 3. Spin up HTTP server against real PostgreSQL 17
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
  server = createApp({ db, catalog: mockCatalog, sessionSecret: 'test-secret-key' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  // 4. DB status & unauthenticated protection
  const dbStatus = await apiJson(base, '/api/db/status');
  assert.equal(dbStatus.status, 200);
  assert.equal(dbStatus.data.dbms, 'PostgreSQL');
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

  // 7. Collection rules: wish cannot rate, 0.5 step enforced, trigger fills listened_at, JSONB audit records preserved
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

  // 8. Full CRUD for Artist / Label / Song / Album + association edits + reverse lookups + FK RESTRICT & CASCADE
  assert.equal((await apiJson(base, '/api/artists', {
    method: 'POST', token: zhouToken, body: { primary_name: 'Bad Country Artist', country: '1a' }
  })).status, 400);
  assert.equal((await apiJson(base, '/api/labels', {
    method: 'POST', token: zhouToken, body: { name: 'Bad Country Label', country: 'CHN' }
  })).status, 400);

  const ar = await apiJson(base, '/api/artists', {
    method: 'POST', token: zhouToken, body: { primary_name: '测试乐队', local_name: '测试乐队', country: 'CN' }
  });
  assert.equal(ar.status, 201);
  const artistId = ar.data.artist.artist_id;

  const arUpd = await apiJson(base, `/api/artists/${artistId}`, {
    method: 'PUT', token: zhouToken, body: { primary_name: '测试乐队（修订）', local_name: '测试乐队', sort_name: 'CeShiYueDui', country: 'CN' }
  });
  assert.equal(arUpd.status, 200);
  assert.equal(arUpd.data.artist.primary_name, '测试乐队（修订）');

  const lb = await apiJson(base, '/api/labels', {
    method: 'POST', token: zhouToken, body: { name: '独立厂牌X', country: 'CN', website: 'https://label-x.invalid' }
  });
  assert.equal(lb.status, 201);
  const labelId = lb.data.label.label_id;

  const lbUpd = await apiJson(base, `/api/labels/${labelId}`, {
    method: 'PUT', token: zhouToken, body: { name: '独立厂牌X（修订）', country: 'JP', website: 'https://label-x2.invalid' }
  });
  assert.equal(lbUpd.status, 200);
  assert.equal(lbUpd.data.label.country, 'JP');

  const sg = await apiJson(base, '/api/songs', {
    method: 'POST', token: zhouToken, body: { title: '重逢之歌', composer: '测试作曲', lyricist: '测试作词', language: 'zh' }
  });
  assert.equal(sg.status, 201);
  const songId = sg.data.song.song_id;

  const sgUpd = await apiJson(base, `/api/songs/${songId}`, {
    method: 'PUT', token: zhouToken, body: { title: '重逢之歌（修订）', composer: '测试作曲B', lyricist: '测试作词B', language: 'zh' }
  });
  assert.equal(sgUpd.status, 200);
  assert.equal(sgUpd.data.song.composer, '测试作曲B');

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

  const albUpd = await apiJson(base, `/api/albums/${albumId}`, {
    method: 'PUT',
    token: zhouToken,
    body: { title: '测试逻辑专辑（修订）', album_type: 'album', first_release_year: 2025, description: '更新说明' }
  });
  assert.equal(albUpd.status, 200);
  assert.equal(albUpd.data.album.title, '测试逻辑专辑（修订）');

  // Indexed reverse lookups for Artist / Label / Song
  const arDetail = await apiJson(base, `/api/artists/${artistId}`);
  assert.equal(arDetail.status, 200);
  assert.equal(arDetail.data.artist.albums.length, 2); // primary + producer roles
  const lbDetail = await apiJson(base, `/api/labels/${labelId}`);
  assert.equal(lbDetail.status, 200);
  assert.equal(lbDetail.data.label.albums.length, 1);
  const sgDetail = await apiJson(base, `/api/songs/${songId}`);
  assert.equal(sgDetail.status, 200);
  assert.equal(sgDetail.data.song.appearances.length, 2);

  // Association CRUD: album_artist / album_label / album_song update & delete
  const unlinkProducer = await apiJson(base, `/api/albums/${albumId}/artists/${artistId}?role=producer`, {
    method: 'DELETE', token: zhouToken
  });
  assert.equal(unlinkProducer.status, 200);
  assert.equal(unlinkProducer.data.album.artists.length, 1);

  const addProdLabel = await apiJson(base, `/api/albums/${albumId}/labels`, {
    method: 'POST', token: zhouToken, body: { label_id: labelId, label_role: 'production' }
  });
  assert.equal(addProdLabel.status, 201);
  assert.equal(addProdLabel.data.album.labels.length, 2);
  const delProdLabel = await apiJson(base, `/api/albums/${albumId}/labels/${labelId}?role=production`, {
    method: 'DELETE', token: zhouToken
  });
  assert.equal(delProdLabel.status, 200);
  assert.equal(delProdLabel.data.album.labels.length, 1);

  const updTrack = await apiJson(base, `/api/albums/${albumId}/tracks/1/2`, {
    method: 'PUT',
    token: zhouToken,
    body: { disc_no: 1, track_no: 3, duration_sec: 260, title: '重逢之歌（终版）', composer: '测试作曲C', language: 'zh' }
  });
  assert.equal(updTrack.status, 200);
  assert.equal(updTrack.data.album.total_duration_sec, 460);
  assert.equal(updTrack.data.album.tracks[1].track_no, 3);
  assert.equal(updTrack.data.album.tracks[1].title, '重逢之歌（终版）');

  const delTrack = await apiJson(base, `/api/albums/${albumId}/tracks/1/3`, {
    method: 'DELETE', token: zhouToken
  });
  assert.equal(delTrack.status, 200);
  assert.equal(delTrack.data.album.tracks.length, 1);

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

  // 9. AlbumList CRUD + DEFERRABLE atomic order swap via swap_list_items
  const newList = await apiJson(base, '/api/lists', {
    method: 'POST', token: zhouToken, body: { name: '深夜爵士', description: '可为空的专题清单' }
  });
  assert.equal(newList.status, 201);
  const listId = newList.data.list.list_id;
  assert.equal(newList.data.list.items.length, 0);

  const renamedList = await apiJson(base, `/api/lists/${listId}`, {
    method: 'PUT', token: zhouToken, body: { name: '深夜爵士精选', description: '已修订清单说明' }
  });
  assert.equal(renamedList.status, 200);
  assert.equal(renamedList.data.list.name, '深夜爵士精选');

  await apiJson(base, `/api/lists/${listId}/items`, { method: 'POST', token: zhouToken, body: { album_id: 6 } });
  await apiJson(base, `/api/lists/${listId}/items`, { method: 'POST', token: zhouToken, body: { album_id: 4 } });
  const swapped = await apiJson(base, `/api/lists/${listId}/swap`, {
    method: 'POST', token: zhouToken, body: { album_id_a: 6, album_id_b: 4 }
  });
  assert.equal(swapped.status, 200);
  assert.deepEqual(swapped.data.list.items.map(i => i.album_id), [4, 6]);
  const removedFromList = await apiJson(base, `/api/lists/${listId}/items/6`, {
    method: 'DELETE', token: zhouToken
  });
  assert.equal(removedFromList.status, 200);
  assert.deepEqual(removedFromList.data.list.items.map(i => i.album_id), [4]);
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

  // Deduplication on repeat import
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

  // Rollback check: invalid collection rating inside multi-table import rolls back album/artist/label/song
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

  // 11. Builtin 170-album JSON backup atomic import into test_alice (including enriched labels, tracks & artist metadata)
  const backupRes = await apiJson(base, '/api/backup/import-builtin', { method: 'POST', token: aliceToken });
  assert.equal(backupRes.status, 200);
  assert.equal(backupRes.data.importedCollections, 170);

  const enrichedCounts = await db.queryOne(`
    SELECT
      (SELECT COUNT(*)::int FROM record_label) AS labels,
      (SELECT COUNT(*)::int FROM album_label) AS album_labels,
      (SELECT COUNT(*)::int FROM album_song) AS tracks,
      (SELECT COUNT(*)::int FROM artist WHERE country IS NOT NULL) AS artists_with_country
  `);
  assert.ok(enrichedCounts.labels >= 100, `expected >= 100 record labels after builtin import, got ${enrichedCounts.labels}`);
  assert.ok(enrichedCounts.album_labels >= 170, `expected >= 170 album-label links, got ${enrichedCounts.album_labels}`);
  assert.ok(enrichedCounts.tracks >= 1800, `expected >= 1800 tracks, got ${enrichedCounts.tracks}`);
  assert.ok(enrichedCounts.artists_with_country >= 100, `expected >= 100 artists with country, got ${enrichedCounts.artists_with_country}`);

  const aliceWall = await apiJson(base, '/api/collections?minRating=9&sort=rating', { token: aliceToken });
  assert.equal(aliceWall.status, 200);
  assert.ok(aliceWall.data.items.length > 10);
  assert.ok(aliceWall.data.items.every(item => item.rating >= 9));

  // Verify rankings are NOT artificially truncated at 50 artists / 30 labels and match summary artist count
  const aliceStats = await apiJson(base, '/api/stats', { token: aliceToken });
  assert.equal(aliceStats.status, 200);
  assert.equal(aliceStats.data.artistRankings.length, aliceStats.data.summary.artists);
  assert.ok(aliceStats.data.artistRankings.length > 50, 'artistRankings should include all collected artists without LIMIT 50 truncation');
  assert.ok(aliceStats.data.labelRankings.length > 30, 'labelRankings should include all collected labels without LIMIT 30 truncation');

  // Verify /api/songs reports true total count even when paginated by default limit=200
  const songsPage = await apiJson(base, '/api/songs');
  assert.equal(songsPage.status, 200);
  assert.equal(songsPage.data.items.length, 200);
  assert.ok(songsPage.data.total >= 1800, `expected true total songs >= 1800, got ${songsPage.data.total}`);

  // 12. E1 app_user UPDATE (username + password) & DELETE (ON DELETE CASCADE while preserving shared albums + collection_history)
  const regTemp = await apiJson(base, '/api/auth/register', {
    method: 'POST',
    body: { username: 'temp_user_1', password: 'old_password' }
  });
  assert.equal(regTemp.status, 201);
  const tempUserId = regTemp.data.user.user_id;
  let tempToken = regTemp.data.token;

  const updTemp = await apiJson(base, '/api/auth/me', {
    method: 'PUT',
    token: tempToken,
    body: { username: 'temp_user_renamed', currentPassword: 'old_password', newPassword: 'new_password' }
  });
  assert.equal(updTemp.status, 200);
  assert.equal(updTemp.data.user.username, 'temp_user_renamed');
  tempToken = updTemp.data.token;

  assert.equal((await apiJson(base, '/api/auth/login', {
    method: 'POST',
    body: { username: 'temp_user_renamed', password: 'old_password' }
  })).status, 401);
  assert.equal((await apiJson(base, '/api/auth/login', {
    method: 'POST',
    body: { username: 'temp_user_renamed', password: 'new_password' }
  })).status, 200);

  await apiJson(base, '/api/collections/1', {
    method: 'PUT', token: tempToken, body: { status: 'listened', rating: 9.5, review: '注销前收藏' }
  });
  const tempList = await apiJson(base, '/api/lists', {
    method: 'POST', token: tempToken, body: { name: '临时清单', description: '将随账号注销级联清理' }
  });
  assert.equal(tempList.status, 201);
  await apiJson(base, `/api/lists/${tempList.data.list.list_id}/items`, {
    method: 'POST', token: tempToken, body: { album_id: 1 }
  });

  // Wrong password rejected
  assert.equal((await apiJson(base, '/api/auth/me', {
    method: 'DELETE', token: tempToken, body: { password: 'wrong_password' }
  })).status, 401);
  // Right password cascades personal data while retaining shared album & history
  assert.equal((await apiJson(base, '/api/auth/me', {
    method: 'DELETE', token: tempToken, body: { password: 'new_password' }
  })).status, 200);

  const remainCol = await db.queryOne('SELECT COUNT(*)::int AS c FROM collection_record WHERE user_id = $1', [tempUserId]);
  const remainLists = await db.queryOne('SELECT COUNT(*)::int AS c FROM album_list WHERE user_id = $1', [tempUserId]);
  const remainHist = await db.queryOne('SELECT COUNT(*)::int AS c FROM collection_history WHERE user_id = $1', [tempUserId]);
  const sharedAlbum1 = await db.queryOne('SELECT album_id FROM album WHERE album_id = 1');
  assert.equal(remainCol.c, 0);
  assert.equal(remainLists.c, 0);
  assert.ok(remainHist.c >= 2, 'INSERT + CASCADE DELETE audit snapshots should remain in collection_history');
  assert.ok(sharedAlbum1, 'shared album #1 must remain intact after user deletion');

  // 13. Physical design verification: EXPLAIN (ANALYZE, BUFFERS) produces real query execution plan
  await db.execute('ANALYZE');
  const explainRows = await db.query(
    `EXPLAIN (ANALYZE, BUFFERS)
     SELECT album_id, status, rating
     FROM collection_record
     WHERE user_id = $1 AND status = 'listened' AND rating >= 9.0
     ORDER BY rating DESC`,
    [regAlice.data.user.user_id]
  );
  const planText = explainRows.map(r => r['QUERY PLAN']).join('\n');
  assert.match(planText, /Execution Time:/);

  // 14. Catalog SQL sorting across E2/E3/E4/E5 + SQL injection fallback check
  const albumsIdAsc = await apiJson(base, '/api/albums?sortBy=id&sortDir=asc&limit=50');
  assert.equal(albumsIdAsc.status, 200);
  assert.ok(albumsIdAsc.data.items.length >= 6);
  for (let i = 1; i < albumsIdAsc.data.items.length; i++) {
    assert.ok(albumsIdAsc.data.items[i].album_id >= albumsIdAsc.data.items[i - 1].album_id);
  }
  const albumsYearDesc = await apiJson(base, '/api/albums?sortBy=year&sortDir=desc&limit=50');
  assert.equal(albumsYearDesc.status, 200);
  const nonNullYears = albumsYearDesc.data.items.map(a => a.first_release_year).filter(y => y !== null);
  for (let i = 1; i < nonNullYears.length; i++) {
    assert.ok(nonNullYears[i] <= nonNullYears[i - 1]);
  }
  const albumsTracksDesc = await apiJson(base, '/api/albums?sortBy=tracks&sortDir=desc&limit=50');
  assert.equal(albumsTracksDesc.status, 200);
  assert.ok(albumsTracksDesc.data.items[0].track_count >= albumsTracksDesc.data.items.at(-1).track_count);
  // Unknown / hostile sortBy safely falls back to default album_id DESC
  const hostileSort = await apiJson(base, '/api/albums?sortBy=1;DROP%20TABLE%20album--&sortDir=asc&limit=10');
  assert.equal(hostileSort.status, 200);
  assert.ok(hostileSort.data.items[0].album_id >= hostileSort.data.items.at(-1).album_id);

  const artistsIdAsc = await apiJson(base, '/api/artists?sortBy=id&sortDir=asc&limit=20');
  assert.equal(artistsIdAsc.status, 200);
  assert.ok(artistsIdAsc.data.items[0].artist_id <= artistsIdAsc.data.items.at(-1).artist_id);

  const labelsIdAsc = await apiJson(base, '/api/labels?sortBy=id&sortDir=asc&limit=20');
  assert.equal(labelsIdAsc.status, 200);
  assert.ok(labelsIdAsc.data.items[0].label_id <= labelsIdAsc.data.items.at(-1).label_id);

  const songsIdAsc = await apiJson(base, '/api/songs?sortBy=id&sortDir=asc&limit=20');
  assert.equal(songsIdAsc.status, 200);
  assert.ok(songsIdAsc.data.items[0].song_id <= songsIdAsc.data.items.at(-1).song_id);

  // 15. Rating filter validation (reject NaN / out-of-range) & strict [minRating, maxRating] + includeUnrated semantics
  assert.equal((await apiJson(base, '/api/collections?minRating=abc', { token: aliceToken })).status, 400);
  assert.equal((await apiJson(base, '/api/collections?maxRating=12', { token: aliceToken })).status, 400);
  assert.equal((await apiJson(base, '/api/collections?minRating=-0.5', { token: aliceToken })).status, 400);

  const rangeStrict = await apiJson(base, '/api/collections?minRating=8&maxRating=9&includeUnrated=false', { token: aliceToken });
  assert.equal(rangeStrict.status, 200);
  assert.ok(rangeStrict.data.items.length > 0);
  assert.ok(rangeStrict.data.items.every(it => it.rating !== null && it.rating >= 8 && it.rating <= 9));

  const rangeWithUnrated = await apiJson(base, '/api/collections?minRating=8&maxRating=9&includeUnrated=true', { token: aliceToken });
  assert.equal(rangeWithUnrated.status, 200);
  assert.ok(rangeWithUnrated.data.items.every(it => it.rating === null || (it.rating >= 8 && it.rating <= 9)));
  assert.ok(rangeWithUnrated.data.items.length >= rangeStrict.data.items.length);

  // 16. V2 JSON export -> import round-trip (collections + lists + shared album reuse + brand-new album creation)
  const exportedZhou = await apiJson(base, '/api/backup/export', { token: zhouToken });
  assert.equal(exportedZhou.status, 200);
  assert.equal(exportedZhou.data.version, 2);
  assert.ok(Array.isArray(exportedZhou.data.collections) && exportedZhou.data.collections.length >= 2);
  assert.ok(Array.isArray(exportedZhou.data.lists) && exportedZhou.data.lists.length >= 1);

  const regRoundtrip = await apiJson(base, '/api/auth/register', {
    method: 'POST',
    body: { username: 'test_roundtrip', password: 'roundtrip_password' }
  });
  assert.equal(regRoundtrip.status, 201);
  const roundtripToken = regRoundtrip.data.token;

  const v2ImportRes = await apiJson(base, '/api/backup/import', {
    method: 'POST',
    token: roundtripToken,
    body: exportedZhou.data
  });
  assert.equal(v2ImportRes.status, 200);
  assert.equal(v2ImportRes.data.importedAlbums, 0, 'existing catalog albums should be reused without duplication');
  assert.equal(v2ImportRes.data.importedCollections, exportedZhou.data.collections.length);
  assert.equal(v2ImportRes.data.importedLists, exportedZhou.data.lists.length);

  const rtCollections = await apiJson(base, '/api/collections', { token: roundtripToken });
  assert.equal(rtCollections.data.items.length, exportedZhou.data.collections.length);
  const rtLists = await apiJson(base, '/api/lists', { token: roundtripToken });
  assert.equal(rtLists.data.items.length, exportedZhou.data.lists.length);

  // Also verify v2 import creates brand-new local albums + artists + labels + lists atomically
  const v2NewImport = await apiJson(base, '/api/backup/import', {
    method: 'POST',
    token: roundtripToken,
    body: {
      version: 2,
      collections: [
        {
          title: 'V2 新恢复专辑',
          album_type: 'ep',
          first_release_year: 2024,
          artist_names: 'AC/DC / 恢复测试艺人',
          label_names: '恢复测试厂牌',
          status: 'listened',
          rating: 8.5,
          review: 'v2 回环导入验证'
        }
      ],
      lists: [
        {
          name: 'V2 恢复清单',
          description: '包含新创建专辑的清单',
          items: [
            {
              title: 'V2 新恢复专辑',
              album_type: 'ep',
              first_release_year: 2024,
              display_order: 1
            }
          ]
        }
      ]
    }
  });
  assert.equal(v2NewImport.status, 200);
  assert.equal(v2NewImport.data.importedAlbums, 1);
  assert.equal(v2NewImport.data.importedCollections, 1);
  assert.equal(v2NewImport.data.importedLists, 1);

  // Invalid backup format still rejected with 400
  const invalidBackup = await apiJson(base, '/api/backup/import', {
    method: 'POST',
    token: roundtripToken,
    body: { version: 99, foo: 'bar' }
  });
  assert.equal(invalidBackup.status, 400);

  // 17. Re-run 05_check.sql AFTER heavy real-world mutations (must stay self-contained & leave zero residue)
  const postMutationCheck = await runSqlScriptFile(resolve(sqlDir, '05_check.sql'), instance.config);
  const postCheckOutput = postMutationCheck
    .flatMap(r => Array.isArray(r.rows) ? r.rows : [])
    .find(row => row && typeof row === 'object' && 'check_result' in row);
  assert.ok(postCheckOutput, '05_check.sql must pass even after arbitrary normal operations');
  assert.match(postCheckOutput.check_result, /ALL CHECKS PASSED/);
  const leftoverChk = await db.queryOne(`SELECT COUNT(*)::int AS c FROM app_user WHERE username LIKE '__chk_%'`);
  assert.equal(leftoverChk.c, 0, '05_check.sql must roll back all temporary fixtures');
});
