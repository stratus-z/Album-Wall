import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, createMusicBrainz, parseSearch } from './musicbrainz.mjs';
import { createCoverService } from './covers.mjs';
import { createAppleCatalog, parseAppleId } from './apple.mjs';
import { createCatalog } from './catalog.mjs';
import { createArtworkProviders } from './artwork-providers.mjs';
import { createDatabase } from './db.mjs';
import {
  authenticateUser,
  buildClearSessionCookie,
  buildSessionCookie,
  deleteUserAccount,
  extractSession,
  getUserById,
  registerUser,
  signSessionToken,
  updateUserProfile
} from './auth.mjs';
import * as repo from './repository.mjs';

const workspaceRoot = fileURLToPath(new URL('../public/', import.meta.url));
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml'
};

const MAX_BODY_BYTES = 8 * 1024 * 1024;

function json(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req) {
  let total = 0;
  const chunks = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new ApiError(413, '请求体过大（上限 8 MB）');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') throw new Error('invalid');
    return parsed;
  } catch {
    throw new ApiError(400, '请求体必须为有效的 JSON 对象');
  }
}

function coverSourceHeader(source) {
  return source === '网易云音乐'
    ? 'NetEase Music'
    : String(source || 'unknown').replace(/[^\x20-\x7e]/g, '').trim() || 'unknown';
}

export function createApp({
  catalog,
  db: providedDb,
  dbConfig,
  sessionSecret,
  fetchImpl = fetch,
  neteaseFetchImpl = fetchImpl,
  cacheDir,
  providerOptions = {}
} = {}) {
  const providers = createArtworkProviders({ ...providerOptions, fetchImpl, neteaseFetchImpl });
  const covers = createCoverService({ fetchImpl, neteaseFetchImpl, cacheDir, providers });
  const apple = createAppleCatalog({ fetchImpl, cacheDir, providers, covers });
  const searchCatalog = catalog || createCatalog({ musicBrainz: createMusicBrainz({ fetchImpl }), apple });

  let lazyDb = providedDb || null;
  let ownsDb = false;
  function getDb() {
    if (!lazyDb) {
      lazyDb = createDatabase(dbConfig);
      ownsDb = true;
    }
    return lazyDb;
  }

  function requireAuth(req) {
    const session = extractSession(req, { secret: sessionSecret });
    if (!session) throw new ApiError(401, '请先登录账号后再执行此操作');
    return session;
  }

  function optionalAuth(req) {
    return extractSession(req, { secret: sessionSecret });
  }

  const server = http.createServer(async (req, res) => {
    const controller = new AbortController();
    const disconnect = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', disconnect);
    const signal = controller.signal;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' blob: data: https: http:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    );

    try {
      const url = new URL(req.url, 'http://localhost');
      const method = req.method || 'GET';
      const path = url.pathname;

      // ---- 基础健康检查与配置 ----
      if (path === '/api/health' && (method === 'GET' || method === 'HEAD')) {
        return json(res, 200, { ok: true, service: 'album-wall', version: '2.0.0', dbms: 'PostgreSQL' });
      }
      if (path === '/api/config' && (method === 'GET' || method === 'HEAD')) {
        return json(res, 200, {
          storage: 'postgresql',
          database: {
            engine: 'PostgreSQL 16/17',
            nativeSql: true,
            ormUsed: false,
            entities: 6,
            businessTables: 11,
            auditTables: 1
          }
        });
      }

      // ---- 外部检索与多源封面代理（完整保留队友核心能力） ----
      if (path === '/api/search' && (method === 'GET' || method === 'HEAD')) {
        return json(res, 200, await searchCatalog.search({ ...parseSearch(url.searchParams), signal }));
      }
      if (path.startsWith('/api/apple-cover/') && (method === 'GET' || method === 'HEAD')) {
        const parsed = parseAppleId('apple-' + path.slice('/api/apple-cover/'.length).replace('/', '-'));
        if (!parsed) throw new ApiError(400, '无效的 Apple Music 唱片 ID');
        const cover = await apple.getCover(parsed.country, parsed.collectionId, { signal });
        if (cover) {
          res.writeHead(200, { 'Content-Type': cover.type, 'Cache-Control': 'public, max-age=86400', 'X-Cover-Source': coverSourceHeader(cover.source) });
          return res.end(method === 'HEAD' ? undefined : cover.body);
        }
        res.writeHead(404, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Cover-Source': 'placeholder' });
        return res.end(method === 'HEAD' ? undefined : await readFile(resolve(workspaceRoot, 'cover-placeholder.svg')));
      }
      if (path.startsWith('/api/cover/') && (method === 'GET' || method === 'HEAD')) {
        const id = path.slice('/api/cover/'.length);
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new ApiError(400, '无效的 MusicBrainz ID');
        const title = (url.searchParams.get('title') || '').slice(0, 1000);
        const artist = (url.searchParams.get('artist') || '').slice(0, 1000);
        const aliases = url.searchParams.getAll('artistAlias').slice(0, 15).map(alias => alias.slice(0, 200));
        const titleAliases = url.searchParams.getAll('titleAlias').slice(0, 8).map(alias => alias.slice(0, 200));
        const year = (url.searchParams.get('year') || '').slice(0, 4);
        const cover = await covers.get(id, title, artist, aliases, { year, titleAliases }, { signal });
        if (cover) {
          res.writeHead(200, { 'Content-Type': cover.type, 'Cache-Control': 'public, max-age=86400', 'X-Cover-Source': coverSourceHeader(cover.source) });
          return res.end(method === 'HEAD' ? undefined : cover.body);
        }
        res.writeHead(404, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Cover-Source': 'placeholder' });
        return res.end(method === 'HEAD' ? undefined : await readFile(resolve(workspaceRoot, 'cover-placeholder.svg')));
      }

      // ---- PostgreSQL 数据库状态总览 ----
      if (path === '/api/db/status' && method === 'GET') {
        const overview = await getDb().schemaOverview();
        return json(res, 200, { ok: true, ...overview });
      }

      // ---- E1: 用户注册、登录、退出与身份校验 ----
      if (path === '/api/auth/register' && method === 'POST') {
        const body = await readJsonBody(req);
        const user = await registerUser(getDb(), body);
        const token = signSessionToken(user, { secret: sessionSecret });
        return json(res, 201, { user, token }, { 'Set-Cookie': buildSessionCookie(token) });
      }
      if (path === '/api/auth/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const user = await authenticateUser(getDb(), body);
        const token = signSessionToken(user, { secret: sessionSecret });
        return json(res, 200, { user, token }, { 'Set-Cookie': buildSessionCookie(token) });
      }
      if (path === '/api/auth/logout' && method === 'POST') {
        req.resume();
        return json(res, 200, { ok: true }, { 'Set-Cookie': buildClearSessionCookie() });
      }
      if (path === '/api/auth/me' && method === 'GET') {
        const session = optionalAuth(req);
        if (!session) return json(res, 200, { authenticated: false, user: null });
        const user = await getUserById(getDb(), session.userId);
        if (!user) return json(res, 200, { authenticated: false, user: null }, { 'Set-Cookie': buildClearSessionCookie() });
        return json(res, 200, { authenticated: true, user });
      }
      if (path === '/api/auth/me' && method === 'PUT') {
        const session = requireAuth(req);
        const body = await readJsonBody(req);
        const user = await updateUserProfile(getDb(), session.userId, body);
        const token = signSessionToken(user, { secret: sessionSecret });
        return json(res, 200, { user, token }, { 'Set-Cookie': buildSessionCookie(token) });
      }
      if (path === '/api/auth/me' && method === 'DELETE') {
        const session = requireAuth(req);
        const body = await readJsonBody(req);
        const result = await deleteUserAccount(getDb(), session.userId, body);
        return json(res, 200, result, { 'Set-Cookie': buildClearSessionCookie() });
      }

      // ---- 个人收藏、组合查询、统计排行与审计日志（全部绑定会话 userId） ----
      if (path === '/api/collections' && method === 'GET') {
        const session = requireAuth(req);
        const items = await repo.queryUserCollections(getDb(), session.userId, {
          q: url.searchParams.get('q') || '',
          status: url.searchParams.get('status') || 'all',
          artistId: url.searchParams.get('artistId') || '',
          labelId: url.searchParams.get('labelId') || '',
          listId: url.searchParams.get('listId') || '',
          yearFrom: url.searchParams.get('yearFrom') || '',
          yearTo: url.searchParams.get('yearTo') || '',
          minRating: url.searchParams.get('minRating') || '',
          maxRating: url.searchParams.get('maxRating') || '',
          includeUnrated: url.searchParams.get('includeUnrated') || '',
          sort: url.searchParams.get('sort') || 'recent'
        });
        return json(res, 200, { items, total: items.length });
      }
      if (path === '/api/collections/history' && method === 'GET') {
        const session = requireAuth(req);
        const items = await repo.getUserCollectionHistory(getDb(), session.userId, {
          limit: url.searchParams.get('limit') || 50
        });
        return json(res, 200, { items });
      }
      const collectionMatch = /^\/api\/collections\/(\d+)$/.exec(path);
      if (collectionMatch) {
        const session = requireAuth(req);
        const albumId = Number(collectionMatch[1]);
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const record = await repo.upsertUserCollection(getDb(), session.userId, albumId, body);
          return json(res, 200, { record });
        }
        if (method === 'DELETE') {
          const result = await repo.deleteUserCollection(getDb(), session.userId, albumId);
          return json(res, 200, result);
        }
      }

      if (path === '/api/stats' && method === 'GET') {
        const session = requireAuth(req);
        const stats = await repo.getUserStatsAndRankings(getDb(), session.userId);
        return json(res, 200, stats);
      }

      // ---- 备份导入（兼容旧版 170 条 JSON）与导出 ----
      if (path === '/api/backup/import' && method === 'POST') {
        const session = requireAuth(req);
        const body = await readJsonBody(req);
        const summary = await repo.importJsonBackupToDb(getDb(), session.userId, body);
        return json(res, 200, summary);
      }
      if (path === '/api/backup/import-builtin' && method === 'POST') {
        const session = requireAuth(req);
        req.resume();
        const raw = await readFile(resolve(projectRoot, 'backups/album-wall.json'), 'utf8');
        const summary = await repo.importJsonBackupToDb(getDb(), session.userId, JSON.parse(raw));
        return json(res, 200, summary);
      }
      if (path === '/api/backup/export' && method === 'GET') {
        const session = requireAuth(req);
        const data = await repo.exportUserBackupFromDb(getDb(), session.userId);
        return json(res, 200, data);
      }

      // ---- E3: 逻辑专辑 + 外部事务导入 + 艺人/厂牌/曲目关联维护 ----
      if (path === '/api/albums' && method === 'GET') {
        const session = optionalAuth(req);
        const q = url.searchParams.get('q') || '';
        const items = await repo.listAlbums(getDb(), session?.userId || null, {
          q,
          artistId: url.searchParams.get('artistId') || '',
          labelId: url.searchParams.get('labelId') || '',
          albumType: url.searchParams.get('albumType') || '',
          yearFrom: url.searchParams.get('yearFrom') || '',
          yearTo: url.searchParams.get('yearTo') || '',
          sortBy: url.searchParams.get('sortBy') || '',
          sortDir: url.searchParams.get('sortDir') || '',
          limit: url.searchParams.get('limit') || 200,
          offset: url.searchParams.get('offset') || 0
        });
        const totalRow = !q.trim() && !url.searchParams.get('artistId') && !url.searchParams.get('labelId') && !url.searchParams.get('albumType') && !url.searchParams.get('yearFrom') && !url.searchParams.get('yearTo')
          ? await getDb().queryOne('SELECT COUNT(*)::int AS cnt FROM album')
          : null;
        return json(res, 200, { items, total: totalRow ? totalRow.cnt : items.length });
      }
      if (path === '/api/albums' && method === 'POST') {
        const session = requireAuth(req);
        const body = await readJsonBody(req);
        const album = await repo.createAlbum(getDb(), body, session.userId);
        return json(res, 201, { album });
      }
      if (path === '/api/albums/import' && method === 'POST') {
        const session = requireAuth(req);
        const body = await readJsonBody(req);
        const albumInput = body?.album || body;
        let enriched = albumInput;
        // 在开启数据库事务前完成外部 HTTP 详情拉取（曲目 + 唱片公司），避免长事务持锁
        if (body?.fetchDetails !== false && typeof searchCatalog.lookupDetails === 'function' && ['musicbrainz', 'apple'].includes(albumInput?.source)) {
          const detailed = await searchCatalog.lookupDetails(albumInput, { signal });
          if (detailed) {
            enriched = {
              ...albumInput,
              ...detailed,
              title: albumInput.title || detailed.title,
              year: albumInput.year || detailed.year,
              artists: albumInput.artists?.length ? albumInput.artists : detailed.artists,
              labels: detailed.labels?.length ? detailed.labels : albumInput.labels,
              tracks: detailed.tracks?.length ? detailed.tracks : albumInput.tracks
            };
          }
        }
        const imported = await repo.importAlbumAtomic(getDb(), session.userId, enriched, body?.collection || null);
        return json(res, imported.imported ? 201 : 200, imported);
      }

      const albumMatch = /^\/api\/albums\/(\d+)$/.exec(path);
      if (albumMatch) {
        const albumId = Number(albumMatch[1]);
        if (method === 'GET') {
          const session = optionalAuth(req);
          const album = await repo.getAlbumDetail(getDb(), albumId, session?.userId || null);
          return json(res, 200, { album });
        }
        if (method === 'PUT') {
          const session = requireAuth(req);
          const body = await readJsonBody(req);
          const album = await repo.updateAlbum(getDb(), albumId, body, session.userId);
          return json(res, 200, { album });
        }
        if (method === 'DELETE') {
          requireAuth(req);
          const result = await repo.deleteAlbum(getDb(), albumId);
          return json(res, 200, result);
        }
      }

      const albumArtistsMatch = /^\/api\/albums\/(\d+)\/artists(?:\/(\d+))?$/.exec(path);
      if (albumArtistsMatch) {
        const session = requireAuth(req);
        const albumId = Number(albumArtistsMatch[1]);
        if (method === 'POST' && !albumArtistsMatch[2]) {
          const body = await readJsonBody(req);
          const album = await repo.addAlbumArtist(getDb(), albumId, body, session.userId);
          return json(res, 201, { album });
        }
        if (method === 'DELETE' && albumArtistsMatch[2]) {
          const artistId = Number(albumArtistsMatch[2]);
          const role = url.searchParams.get('role') || 'primary';
          const album = await repo.removeAlbumArtist(getDb(), albumId, artistId, role, session.userId);
          return json(res, 200, { album });
        }
      }

      const albumLabelsMatch = /^\/api\/albums\/(\d+)\/labels(?:\/(\d+))?$/.exec(path);
      if (albumLabelsMatch) {
        const session = requireAuth(req);
        const albumId = Number(albumLabelsMatch[1]);
        if (method === 'POST' && !albumLabelsMatch[2]) {
          const body = await readJsonBody(req);
          const album = await repo.addAlbumLabel(getDb(), albumId, body, session.userId);
          return json(res, 201, { album });
        }
        if (method === 'DELETE' && albumLabelsMatch[2]) {
          const labelId = Number(albumLabelsMatch[2]);
          const role = url.searchParams.get('role') || 'release';
          const album = await repo.removeAlbumLabel(getDb(), albumId, labelId, role, session.userId);
          return json(res, 200, { album });
        }
      }

      const albumTracksMatch = /^\/api\/albums\/(\d+)\/tracks(?:\/(\d+)\/(\d+))?$/.exec(path);
      if (albumTracksMatch) {
        const session = requireAuth(req);
        const albumId = Number(albumTracksMatch[1]);
        if (method === 'POST' && !albumTracksMatch[2]) {
          const body = await readJsonBody(req);
          const album = await repo.addAlbumTrack(getDb(), albumId, body, session.userId);
          return json(res, 201, { album });
        }
        if (method === 'PUT' && albumTracksMatch[2] && albumTracksMatch[3]) {
          const body = await readJsonBody(req);
          const album = await repo.updateAlbumTrack(
            getDb(), albumId, Number(albumTracksMatch[2]), Number(albumTracksMatch[3]), body, session.userId
          );
          return json(res, 200, { album });
        }
        if (method === 'DELETE' && albumTracksMatch[2] && albumTracksMatch[3]) {
          const album = await repo.deleteAlbumTrack(
            getDb(), albumId, Number(albumTracksMatch[2]), Number(albumTracksMatch[3]), session.userId
          );
          return json(res, 200, { album });
        }
      }

      // ---- E2: 艺人 CRUD ----
      if (path === '/api/artists' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const items = await repo.listArtists(getDb(), {
          q,
          limit: url.searchParams.get('limit'),
          sortBy: url.searchParams.get('sortBy') || '',
          sortDir: url.searchParams.get('sortDir') || ''
        });
        const totalRow = !q.trim() ? await getDb().queryOne('SELECT COUNT(*)::int AS cnt FROM artist') : null;
        return json(res, 200, { items, total: totalRow ? totalRow.cnt : items.length });
      }
      if (path === '/api/artists' && method === 'POST') {
        requireAuth(req);
        const artist = await repo.createArtist(getDb(), await readJsonBody(req));
        return json(res, 201, { artist });
      }
      const artistMatch = /^\/api\/artists\/(\d+)$/.exec(path);
      if (artistMatch) {
        const id = Number(artistMatch[1]);
        if (method === 'GET') return json(res, 200, { artist: await repo.getArtistDetail(getDb(), id) });
        if (method === 'PUT') {
          requireAuth(req);
          return json(res, 200, { artist: await repo.updateArtist(getDb(), id, await readJsonBody(req)) });
        }
        if (method === 'DELETE') {
          requireAuth(req);
          return json(res, 200, await repo.deleteArtist(getDb(), id));
        }
      }

      // ---- E4: 唱片公司 CRUD ----
      if (path === '/api/labels' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const items = await repo.listLabels(getDb(), {
          q,
          limit: url.searchParams.get('limit'),
          sortBy: url.searchParams.get('sortBy') || '',
          sortDir: url.searchParams.get('sortDir') || ''
        });
        const totalRow = !q.trim() ? await getDb().queryOne('SELECT COUNT(*)::int AS cnt FROM record_label') : null;
        return json(res, 200, { items, total: totalRow ? totalRow.cnt : items.length });
      }
      if (path === '/api/labels' && method === 'POST') {
        requireAuth(req);
        const label = await repo.createLabel(getDb(), await readJsonBody(req));
        return json(res, 201, { label });
      }
      const labelMatch = /^\/api\/labels\/(\d+)$/.exec(path);
      if (labelMatch) {
        const id = Number(labelMatch[1]);
        if (method === 'GET') return json(res, 200, { label: await repo.getLabelDetail(getDb(), id) });
        if (method === 'PUT') {
          requireAuth(req);
          return json(res, 200, { label: await repo.updateLabel(getDb(), id, await readJsonBody(req)) });
        }
        if (method === 'DELETE') {
          requireAuth(req);
          return json(res, 200, await repo.deleteLabel(getDb(), id));
        }
      }

      // ---- E5: 歌曲作品 CRUD ----
      if (path === '/api/songs' && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const items = await repo.listSongs(getDb(), {
          q,
          limit: url.searchParams.get('limit'),
          sortBy: url.searchParams.get('sortBy') || '',
          sortDir: url.searchParams.get('sortDir') || ''
        });
        const totalRow = !q.trim() ? await getDb().queryOne('SELECT COUNT(*)::int AS cnt FROM song') : null;
        return json(res, 200, { items, total: totalRow ? totalRow.cnt : items.length });
      }
      if (path === '/api/songs' && method === 'POST') {
        requireAuth(req);
        const song = await repo.createSong(getDb(), await readJsonBody(req));
        return json(res, 201, { song });
      }
      const songMatch = /^\/api\/songs\/(\d+)$/.exec(path);
      if (songMatch) {
        const id = Number(songMatch[1]);
        if (method === 'GET') return json(res, 200, { song: await repo.getSongDetail(getDb(), id) });
        if (method === 'PUT') {
          requireAuth(req);
          return json(res, 200, { song: await repo.updateSong(getDb(), id, await readJsonBody(req)) });
        }
        if (method === 'DELETE') {
          requireAuth(req);
          return json(res, 200, await repo.deleteSong(getDb(), id));
        }
      }

      // ---- E6: 专题清单与清单条目（严格用户隔离 + 存储过程顺序交换） ----
      if (path === '/api/lists' && method === 'GET') {
        const session = requireAuth(req);
        const items = await repo.listUserAlbumLists(getDb(), session.userId);
        return json(res, 200, { items });
      }
      if (path === '/api/lists' && method === 'POST') {
        const session = requireAuth(req);
        const list = await repo.createAlbumList(getDb(), session.userId, await readJsonBody(req));
        return json(res, 201, { list });
      }
      const listMatch = /^\/api\/lists\/(\d+)$/.exec(path);
      if (listMatch) {
        const session = requireAuth(req);
        const listId = Number(listMatch[1]);
        if (method === 'GET') return json(res, 200, { list: await repo.getUserAlbumListDetail(getDb(), session.userId, listId) });
        if (method === 'PUT') return json(res, 200, { list: await repo.updateAlbumList(getDb(), session.userId, listId, await readJsonBody(req)) });
        if (method === 'DELETE') return json(res, 200, await repo.deleteAlbumList(getDb(), session.userId, listId));
      }
      const listItemsMatch = /^\/api\/lists\/(\d+)\/items(?:\/(\d+))?$/.exec(path);
      if (listItemsMatch) {
        const session = requireAuth(req);
        const listId = Number(listItemsMatch[1]);
        if (method === 'POST' && !listItemsMatch[2]) {
          const body = await readJsonBody(req);
          const list = await repo.addAlbumToList(getDb(), session.userId, listId, body?.album_id ?? body?.albumId);
          return json(res, 201, { list });
        }
        if (method === 'DELETE' && listItemsMatch[2]) {
          const list = await repo.removeAlbumFromList(getDb(), session.userId, listId, Number(listItemsMatch[2]));
          return json(res, 200, { list });
        }
      }
      const listSwapMatch = /^\/api\/lists\/(\d+)\/swap$/.exec(path);
      if (listSwapMatch && method === 'POST') {
        const session = requireAuth(req);
        const listId = Number(listSwapMatch[1]);
        const body = await readJsonBody(req);
        const list = await repo.swapAlbumListItems(
          getDb(), session.userId, listId, body?.album_id_a ?? body?.albumIdA, body?.album_id_b ?? body?.albumIdB
        );
        return json(res, 200, { list });
      }

      if (path.startsWith('/api/')) return json(res, 404, { error: '接口不存在' });

      // ---- 静态资源服务（仅允许 GET / HEAD） ----
      if (!['GET', 'HEAD'].includes(method)) {
        res.setHeader('Allow', 'GET, HEAD');
        return json(res, 405, { error: '不支持此请求方法' });
      }

      let pathname;
      try { pathname = decodeURIComponent(path); } catch { throw new ApiError(400, '无效路径'); }
      if (pathname.includes('\\') || pathname.includes('\0') || pathname.split('/').some(part => part.startsWith('.'))) {
        throw new ApiError(404, '文件不存在');
      }
      const file = resolve(workspaceRoot, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!file.startsWith(workspaceRoot.replace(/[\\/]$/, '') + sep) || !mime[extname(file)]) {
        throw new ApiError(404, '文件不存在');
      }
      let body;
      try { body = await readFile(file); } catch { throw new ApiError(404, '文件不存在'); }
      res.writeHead(200, { 'Content-Type': mime[extname(file)], 'Cache-Control': 'no-cache' });
      res.end(method === 'HEAD' ? undefined : body);
    } catch (error) {
      if (signal.aborted || res.destroyed) return;
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      if (!(error instanceof ApiError)) console.error('[api]', error.message);
      json(res, error.status || 500, { error: error.status ? error.message : '服务暂时不可用，请稍后重试' });
    } finally {
      res.removeListener('close', disconnect);
    }
  });

  server.on('close', () => {
    if (ownsDb && lazyDb) {
      lazyDb.close().catch(() => {});
      lazyDb = null;
      ownsDb = false;
    }
  });

  return server;
}
