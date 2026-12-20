import { ApiError } from './musicbrainz.mjs';

const VALID_ALBUM_TYPES = new Set(['album', 'ep', 'single', 'compilation', 'other']);

export function normalizeAlbumType(value) {
  const raw = String(value ?? 'album').trim().toLowerCase();
  if (VALID_ALBUM_TYPES.has(raw)) return raw;
  if (raw === '专辑' || raw === '录音室专辑' || raw === 'lp') return 'album';
  if (raw === '迷你专辑') return 'ep';
  if (raw === '单曲') return 'single';
  if (raw === '精选' || raw === '合辑') return 'compilation';
  return 'other';
}

export function normalizeCollectionStatus(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'wanted') return 'wish';
  return raw;
}

function cleanStr(value, maxLen = 500) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s) return null;
  return s.slice(0, maxLen);
}

function cleanRequiredStr(value, label, maxLen = 300) {
  const s = cleanStr(value, maxLen);
  if (!s) throw new ApiError(400, `${label}不能为空`);
  return s;
}

function cleanCountry(value) {
  const s = cleanStr(value, 10);
  if (!s) return null;
  const code = s.toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw new ApiError(400, '国家/地区代码须为 2 位英文字母（如 CN、US、JP、GB）');
  return code;
}

function cleanYear(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1000 || num > 2100) {
    throw new ApiError(400, '首发年份须为 1000–2100 之间的整数');
  }
  return num;
}

function cleanPositiveInt(value, label) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) throw new ApiError(400, `${label}必须为正整数`);
  return num;
}

function cleanNonNegInt(value, label) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) throw new ApiError(400, `${label}必须为非负整数`);
  return num;
}

function cleanExternalPair(source, id) {
  const s = cleanStr(source, 64);
  const i = cleanStr(id, 128);
  if (!s && !i) return { external_source: null, external_id: null };
  if (!s || !i) throw new ApiError(400, '外部来源与外部标识必须同时提供或同时留空');
  return { external_source: s, external_id: i };
}

function cleanRating(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) throw new ApiError(400, '评分必须为有效数字');
  return Math.round(num * 10) / 10;
}

// ============================================================================
// E2: 艺人 Artist CRUD（PostgreSQL 原生 SQL）
// ============================================================================

function buildCatalogOrderBy(sortMap, sortBy, sortDir, fallbackSql) {
  const key = String(sortBy || '').trim().toLowerCase();
  const builder = sortMap[key];
  if (!builder) return fallbackSql;
  const dir = String(sortDir || '').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  return builder(dir);
}

const ARTIST_SORT_MAP = {
  id: dir => `ar.artist_id ${dir}`,
  name: dir => `LOWER(ar.primary_name) ${dir}, ar.artist_id ASC`,
  country: dir => `ar.country ${dir} NULLS LAST, ar.artist_id ASC`,
  albums: dir => `album_count ${dir}, LOWER(ar.primary_name) ASC, ar.artist_id ASC`
};

const LABEL_SORT_MAP = {
  id: dir => `rl.label_id ${dir}`,
  name: dir => `LOWER(rl.name) ${dir}, rl.label_id ASC`,
  country: dir => `rl.country ${dir} NULLS LAST, rl.label_id ASC`,
  albums: dir => `album_count ${dir}, LOWER(rl.name) ASC, rl.label_id ASC`
};

const SONG_SORT_MAP = {
  id: dir => `s.song_id ${dir}`,
  title: dir => `LOWER(s.title) ${dir}, s.song_id ASC`,
  language: dir => `LOWER(s.language) ${dir} NULLS LAST, s.song_id ASC`,
  appearances: dir => `appearance_count ${dir}, s.song_id ASC`
};

const ALBUM_SORT_MAP = {
  id: dir => `v.album_id ${dir}`,
  title: dir => `LOWER(v.title) ${dir}, v.album_id ASC`,
  type: dir => `v.album_type ${dir}, v.album_id ASC`,
  year: dir => `v.first_release_year ${dir} NULLS LAST, v.album_id ASC`,
  artist: dir => `LOWER(v.artist_names) ${dir} NULLS LAST, v.album_id ASC`,
  label: dir => `LOWER(v.label_names) ${dir} NULLS LAST, v.album_id ASC`,
  tracks: dir => `v.track_count ${dir}, v.album_id ASC`,
  source: dir => `COALESCE(v.external_source, 'local') ${dir}, v.album_id ASC`
};

export async function listArtists(db, { q = '', limit = 200, sortBy = '', sortDir = '' } = {}) {
  const term = String(q || '').trim();
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const orderSql = buildCatalogOrderBy(ARTIST_SORT_MAP, sortBy, sortDir, 'album_count DESC, ar.primary_name ASC');
  if (term) {
    return db.query(
      `SELECT
         ar.artist_id, ar.primary_name, ar.local_name, ar.sort_name, ar.country,
         ar.external_source, ar.external_id, ar.created_at, ar.updated_at,
         (SELECT COUNT(DISTINCT aa.album_id) FROM album_artist aa WHERE aa.artist_id = ar.artist_id) AS album_count
       FROM artist ar
       WHERE ar.primary_name ILIKE $1 OR COALESCE(ar.local_name, '') ILIKE $1 OR COALESCE(ar.sort_name, '') ILIKE $1
       ORDER BY ${orderSql}
       LIMIT $2`,
      [`%${term}%`, safeLimit]
    );
  }
  return db.query(
    `SELECT
       ar.artist_id, ar.primary_name, ar.local_name, ar.sort_name, ar.country,
       ar.external_source, ar.external_id, ar.created_at, ar.updated_at,
       (SELECT COUNT(DISTINCT aa.album_id) FROM album_artist aa WHERE aa.artist_id = ar.artist_id) AS album_count
     FROM artist ar
     ORDER BY ${orderSql}
     LIMIT $1`,
    [safeLimit]
  );
}

export async function getArtistDetail(db, artistId) {
  const id = cleanPositiveInt(artistId, '艺人 ID');
  const artist = await db.queryOne(
    `SELECT artist_id, primary_name, local_name, sort_name, country,
            external_source, external_id, created_at, updated_at
     FROM artist WHERE artist_id = $1`,
    [id]
  );
  if (!artist) throw new ApiError(404, '艺人不存在');
  const albums = await db.query(
    `SELECT a.album_id, a.title, a.album_type, a.first_release_year, a.cover_url,
            a.external_source, a.external_id, aa.role
     FROM album_artist aa
     JOIN album a ON a.album_id = aa.album_id
     WHERE aa.artist_id = $1
     ORDER BY a.first_release_year DESC NULLS LAST, a.album_id ASC`,
    [id]
  );
  return { ...artist, albums };
}

export async function createArtist(db, body) {
  const primary_name = cleanRequiredStr(body?.primary_name ?? body?.name, '艺人名称', 200);
  const local_name = cleanStr(body?.local_name, 200);
  const sort_name = cleanStr(body?.sort_name, 200);
  const country = cleanCountry(body?.country);
  const { external_source, external_id } = cleanExternalPair(body?.external_source, body?.external_id);
  const created = await db.queryOne(
    `INSERT INTO artist (primary_name, local_name, sort_name, country, external_source, external_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING artist_id`,
    [primary_name, local_name, sort_name, country, external_source, external_id]
  );
  return getArtistDetail(db, created.artist_id);
}

export async function updateArtist(db, artistId, body) {
  const id = cleanPositiveInt(artistId, '艺人 ID');
  const primary_name = cleanRequiredStr(body?.primary_name ?? body?.name, '艺人名称', 200);
  const local_name = cleanStr(body?.local_name, 200);
  const sort_name = cleanStr(body?.sort_name, 200);
  const country = cleanCountry(body?.country);
  const res = await db.execute(
    `UPDATE artist
     SET primary_name = $1, local_name = $2, sort_name = $3, country = $4
     WHERE artist_id = $5`,
    [primary_name, local_name, sort_name, country, id]
  );
  if (res.rowCount === 0) throw new ApiError(404, '艺人不存在');
  return getArtistDetail(db, id);
}

export async function deleteArtist(db, artistId) {
  const id = cleanPositiveInt(artistId, '艺人 ID');
  const res = await db.execute('DELETE FROM artist WHERE artist_id = $1', [id]);
  if (res.rowCount === 0) throw new ApiError(404, '艺人不存在');
  return { deleted: true, artist_id: id };
}

// ============================================================================
// E4: 唱片公司 RecordLabel CRUD（PostgreSQL 原生 SQL）
// ============================================================================

export async function listLabels(db, { q = '', limit = 200, sortBy = '', sortDir = '' } = {}) {
  const term = String(q || '').trim();
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const orderSql = buildCatalogOrderBy(LABEL_SORT_MAP, sortBy, sortDir, 'album_count DESC, rl.name ASC');
  if (term) {
    return db.query(
      `SELECT
         rl.label_id, rl.name, rl.country, rl.website,
         rl.external_source, rl.external_id, rl.created_at, rl.updated_at,
         (SELECT COUNT(DISTINCT al.album_id) FROM album_label al WHERE al.label_id = rl.label_id) AS album_count
       FROM record_label rl
       WHERE rl.name ILIKE $1 OR COALESCE(rl.country, '') ILIKE $1
       ORDER BY ${orderSql}
       LIMIT $2`,
      [`%${term}%`, safeLimit]
    );
  }
  return db.query(
    `SELECT
       rl.label_id, rl.name, rl.country, rl.website,
       rl.external_source, rl.external_id, rl.created_at, rl.updated_at,
       (SELECT COUNT(DISTINCT al.album_id) FROM album_label al WHERE al.label_id = rl.label_id) AS album_count
     FROM record_label rl
     ORDER BY ${orderSql}
     LIMIT $1`,
    [safeLimit]
  );
}

export async function getLabelDetail(db, labelId) {
  const id = cleanPositiveInt(labelId, '唱片公司 ID');
  const label = await db.queryOne(
    `SELECT label_id, name, country, website, external_source, external_id, created_at, updated_at
     FROM record_label WHERE label_id = $1`,
    [id]
  );
  if (!label) throw new ApiError(404, '唱片公司不存在');
  const albums = await db.query(
    `SELECT a.album_id, a.title, a.album_type, a.first_release_year, al.label_role
     FROM album_label al
     JOIN album a ON a.album_id = al.album_id
     WHERE al.label_id = $1
     ORDER BY a.first_release_year DESC NULLS LAST, a.album_id ASC`,
    [id]
  );
  return { ...label, albums };
}

export async function createLabel(db, body) {
  const name = cleanRequiredStr(body?.name, '唱片公司名称', 200);
  const country = cleanCountry(body?.country);
  const website = cleanStr(body?.website, 500);
  const { external_source, external_id } = cleanExternalPair(body?.external_source, body?.external_id);
  const created = await db.queryOne(
    `INSERT INTO record_label (name, country, website, external_source, external_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING label_id`,
    [name, country, website, external_source, external_id]
  );
  return getLabelDetail(db, created.label_id);
}

export async function updateLabel(db, labelId, body) {
  const id = cleanPositiveInt(labelId, '唱片公司 ID');
  const name = cleanRequiredStr(body?.name, '唱片公司名称', 200);
  const country = cleanCountry(body?.country);
  const website = cleanStr(body?.website, 500);
  const res = await db.execute(
    'UPDATE record_label SET name = $1, country = $2, website = $3 WHERE label_id = $4',
    [name, country, website, id]
  );
  if (res.rowCount === 0) throw new ApiError(404, '唱片公司不存在');
  return getLabelDetail(db, id);
}

export async function deleteLabel(db, labelId) {
  const id = cleanPositiveInt(labelId, '唱片公司 ID');
  const res = await db.execute('DELETE FROM record_label WHERE label_id = $1', [id]);
  if (res.rowCount === 0) throw new ApiError(404, '唱片公司不存在');
  return { deleted: true, label_id: id };
}

// ============================================================================
// E5: 歌曲作品 Song CRUD（PostgreSQL 原生 SQL）
// ============================================================================

export async function listSongs(db, { q = '', limit = 200, sortBy = '', sortDir = '' } = {}) {
  const term = String(q || '').trim();
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const orderSql = buildCatalogOrderBy(SONG_SORT_MAP, sortBy, sortDir, 'appearance_count DESC, s.song_id DESC');
  if (term) {
    return db.query(
      `SELECT
         s.song_id, s.title, s.composer, s.lyricist, s.language,
         s.external_source, s.external_id, s.created_at, s.updated_at,
         (SELECT COUNT(*) FROM album_song x WHERE x.song_id = s.song_id) AS appearance_count
       FROM song s
       WHERE s.title ILIKE $1 OR COALESCE(s.composer, '') ILIKE $1 OR COALESCE(s.lyricist, '') ILIKE $1
       ORDER BY ${orderSql}
       LIMIT $2`,
      [`%${term}%`, safeLimit]
    );
  }
  return db.query(
    `SELECT
       s.song_id, s.title, s.composer, s.lyricist, s.language,
       s.external_source, s.external_id, s.created_at, s.updated_at,
       (SELECT COUNT(*) FROM album_song x WHERE x.song_id = s.song_id) AS appearance_count
     FROM song s
     ORDER BY ${orderSql}
     LIMIT $1`,
    [safeLimit]
  );
}

export async function getSongDetail(db, songId) {
  const id = cleanPositiveInt(songId, '歌曲 ID');
  const song = await db.queryOne(
    `SELECT song_id, title, composer, lyricist, language,
            external_source, external_id, created_at, updated_at
     FROM song WHERE song_id = $1`,
    [id]
  );
  if (!song) throw new ApiError(404, '歌曲不存在');
  const appearances = await db.query(
    `SELECT x.album_id, a.title AS album_title, a.first_release_year,
            x.disc_no, x.track_no, x.duration_sec
     FROM album_song x
     JOIN album a ON a.album_id = x.album_id
     WHERE x.song_id = $1
     ORDER BY a.first_release_year DESC NULLS LAST, x.album_id ASC, x.disc_no ASC, x.track_no ASC`,
    [id]
  );
  return { ...song, appearances };
}

export async function createSong(db, body) {
  const title = cleanRequiredStr(body?.title, '歌曲标题', 300);
  const composer = cleanStr(body?.composer, 500);
  const lyricist = cleanStr(body?.lyricist, 500);
  const language = cleanStr(body?.language, 32);
  const { external_source, external_id } = cleanExternalPair(body?.external_source, body?.external_id);
  const created = await db.queryOne(
    `INSERT INTO song (title, composer, lyricist, language, external_source, external_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING song_id`,
    [title, composer, lyricist, language, external_source, external_id]
  );
  return getSongDetail(db, created.song_id);
}

export async function updateSong(db, songId, body) {
  const id = cleanPositiveInt(songId, '歌曲 ID');
  const title = cleanRequiredStr(body?.title, '歌曲标题', 300);
  const composer = cleanStr(body?.composer, 500);
  const lyricist = cleanStr(body?.lyricist, 500);
  const language = cleanStr(body?.language, 32);
  const res = await db.execute(
    'UPDATE song SET title = $1, composer = $2, lyricist = $3, language = $4 WHERE song_id = $5',
    [title, composer, lyricist, language, id]
  );
  if (res.rowCount === 0) throw new ApiError(404, '歌曲不存在');
  return getSongDetail(db, id);
}

export async function deleteSong(db, songId) {
  const id = cleanPositiveInt(songId, '歌曲 ID');
  const res = await db.execute('DELETE FROM song WHERE song_id = $1', [id]);
  if (res.rowCount === 0) throw new ApiError(404, '歌曲不存在');
  return { deleted: true, song_id: id };
}

// ============================================================================
// E3: 逻辑专辑 Album + 关联联系（album_artist / album_label / album_song）
// ============================================================================

export async function listAlbums(db, userId, filters = {}) {
  const conditions = [];
  const params = [];
  const push = val => {
    params.push(val);
    return `$${params.length}`;
  };

  let joinCollection = '';
  let selectCollection = ', NULL::text AS my_status, NULL::numeric AS my_rating, NULL::text AS my_review, NULL::timestamptz AS my_added_at, NULL::timestamptz AS my_listened_at';
  if (userId) {
    const pUid = push(userId);
    joinCollection = `LEFT JOIN collection_record c ON c.album_id = v.album_id AND c.user_id = ${pUid}`;
    selectCollection = ', c.status AS my_status, c.rating AS my_rating, c.review AS my_review, c.added_at AS my_added_at, c.listened_at AS my_listened_at';
  }

  const q = String(filters.q || '').trim();
  if (q) {
    const pQ = push(`%${q}%`);
    conditions.push(`(v.title ILIKE ${pQ} OR COALESCE(v.artist_names, '') ILIKE ${pQ} OR COALESCE(v.label_names, '') ILIKE ${pQ} OR COALESCE(v.description, '') ILIKE ${pQ})`);
  }
  if (filters.artistId) {
    const p = push(cleanPositiveInt(filters.artistId, '艺人 ID'));
    conditions.push(`EXISTS (SELECT 1 FROM album_artist aa WHERE aa.album_id = v.album_id AND aa.artist_id = ${p})`);
  }
  if (filters.labelId) {
    const p = push(cleanPositiveInt(filters.labelId, '唱片公司 ID'));
    conditions.push(`EXISTS (SELECT 1 FROM album_label al WHERE al.album_id = v.album_id AND al.label_id = ${p})`);
  }
  if (filters.albumType) {
    const p = push(normalizeAlbumType(filters.albumType));
    conditions.push(`v.album_type = ${p}`);
  }
  if (filters.yearFrom !== undefined && filters.yearFrom !== '') {
    const p = push(cleanYear(filters.yearFrom));
    conditions.push(`v.first_release_year >= ${p}`);
  }
  if (filters.yearTo !== undefined && filters.yearTo !== '') {
    const p = push(cleanYear(filters.yearTo));
    conditions.push(`v.first_release_year <= ${p}`);
  }

  const whereSql = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const orderSql = buildCatalogOrderBy(ALBUM_SORT_MAP, filters.sortBy, filters.sortDir, 'v.album_id DESC');
  const pLimit = push(Math.min(Math.max(Number(filters.limit) || 200, 1), 500));
  const pOffset = push(Math.max(Number(filters.offset) || 0, 0));

  return db.query(
    `SELECT
       v.album_id, v.title, v.album_type, v.first_release_year, v.cover_url, v.description,
       v.external_source, v.external_id, v.artist_names, v.label_names,
       v.track_count, v.total_duration_sec, v.created_at, v.updated_at
       ${selectCollection}
     FROM v_album_catalog v
     ${joinCollection}
     ${whereSql}
     ORDER BY ${orderSql}
     LIMIT ${pLimit} OFFSET ${pOffset}`,
    params
  );
}

export async function getAlbumDetail(db, albumId, userId = null) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const album = await db.queryOne(
    `SELECT album_id, title, album_type, first_release_year, cover_url, description,
            external_source, external_id, created_at, updated_at,
            fn_album_duration_sec(album_id) AS total_duration_sec
     FROM album WHERE album_id = $1`,
    [id]
  );
  if (!album) throw new ApiError(404, '专辑不存在');

  const [artists, labels, tracks, collection, lists] = await Promise.all([
    db.query(
      `SELECT ar.artist_id, ar.primary_name, ar.local_name, ar.sort_name, ar.country,
              ar.external_source, ar.external_id, aa.role
       FROM album_artist aa
       JOIN artist ar ON ar.artist_id = aa.artist_id
       WHERE aa.album_id = $1
       ORDER BY CASE aa.role WHEN 'primary' THEN 0 ELSE 1 END, ar.primary_name ASC`,
      [id]
    ),
    db.query(
      `SELECT rl.label_id, rl.name, rl.country, rl.website, al.label_role
       FROM album_label al
       JOIN record_label rl ON rl.label_id = al.label_id
       WHERE al.album_id = $1
       ORDER BY rl.name ASC, al.label_role ASC`,
      [id]
    ),
    db.query(
      `SELECT x.disc_no, x.track_no, x.duration_sec,
              s.song_id, s.title, s.composer, s.lyricist, s.language,
              s.external_source, s.external_id
       FROM album_song x
       JOIN song s ON s.song_id = x.song_id
       WHERE x.album_id = $1
       ORDER BY x.disc_no ASC, x.track_no ASC`,
      [id]
    ),
    userId
      ? db.queryOne(
          `SELECT user_id, album_id, status, rating, review, added_at, listened_at, updated_at
           FROM collection_record WHERE user_id = $1 AND album_id = $2`,
          [userId, id]
        )
      : Promise.resolve(null),
    userId
      ? db.query(
          `SELECT l.list_id, l.name, li.display_order
           FROM album_list l
           JOIN album_list_item li ON li.list_id = l.list_id
           WHERE l.user_id = $1 AND li.album_id = $2
           ORDER BY l.name ASC`,
          [userId, id]
        )
      : Promise.resolve([])
  ]);

  return {
    ...album,
    artist_names: [...new Set(artists.map(a => a.primary_name))].join(' / ') || '未知艺人',
    label_names: [...new Set(labels.map(l => l.name))].join(' / ') || '',
    artists,
    labels,
    tracks,
    collection,
    lists
  };
}

export async function createAlbum(db, body, userId = null) {
  const title = cleanRequiredStr(body?.title, '专辑标题', 300);
  const album_type = normalizeAlbumType(body?.album_type ?? body?.type ?? 'album');
  const first_release_year = cleanYear(body?.first_release_year ?? body?.year);
  const cover_url = cleanStr(body?.cover_url, 1000);
  const description = cleanStr(body?.description, 5000);
  const { external_source, external_id } = cleanExternalPair(body?.external_source, body?.external_id);

  const albumId = await db.withTransaction(async tx => {
    const created = await tx.queryOne(
      `INSERT INTO album (title, album_type, first_release_year, cover_url, description, external_source, external_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING album_id`,
      [title, album_type, first_release_year, cover_url, description, external_source, external_id]
    );
    const newAlbumId = created.album_id;

    if (Array.isArray(body?.artists)) {
      for (const item of body.artists) {
        const role = cleanStr(item.role, 40) || 'primary';
        let artistId = item.artist_id ? cleanPositiveInt(item.artist_id, '艺人 ID') : null;
        if (!artistId && item.primary_name) {
          const name = cleanRequiredStr(item.primary_name, '艺人名称', 200);
          const existing = await tx.queryOne('SELECT artist_id FROM artist WHERE primary_name = $1 LIMIT 1', [name]);
          if (existing) artistId = existing.artist_id;
          else {
            const arRes = await tx.queryOne(
              'INSERT INTO artist (primary_name, country) VALUES ($1, $2) RETURNING artist_id',
              [name, cleanCountry(item.country)]
            );
            artistId = arRes.artist_id;
          }
        }
        if (artistId) {
          await tx.execute(
            'INSERT INTO album_artist (album_id, artist_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [newAlbumId, artistId, role]
          );
        }
      }
    }

    if (Array.isArray(body?.labels)) {
      for (const item of body.labels) {
        const labelRole = cleanStr(item.label_role, 40) || 'release';
        let labelId = item.label_id ? cleanPositiveInt(item.label_id, '唱片公司 ID') : null;
        if (!labelId && item.name) {
          const name = cleanRequiredStr(item.name, '唱片公司名称', 200);
          const existing = await tx.queryOne('SELECT label_id FROM record_label WHERE name = $1 LIMIT 1', [name]);
          if (existing) labelId = existing.label_id;
          else {
            const lbRes = await tx.queryOne(
              'INSERT INTO record_label (name, country) VALUES ($1, $2) RETURNING label_id',
              [name, cleanCountry(item.country)]
            );
            labelId = lbRes.label_id;
          }
        }
        if (labelId) {
          await tx.execute(
            'INSERT INTO album_label (album_id, label_id, label_role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [newAlbumId, labelId, labelRole]
          );
        }
      }
    }

    if (Array.isArray(body?.tracks)) {
      for (let i = 0; i < body.tracks.length; i++) {
        const t = body.tracks[i];
        const discNo = cleanPositiveInt(t.disc_no ?? 1, '碟号');
        const trackNo = cleanPositiveInt(t.track_no ?? (i + 1), '曲序');
        const durationSec = cleanNonNegInt(t.duration_sec, '时长');
        let songId = t.song_id ? cleanPositiveInt(t.song_id, '歌曲 ID') : null;
        if (!songId) {
          const songTitle = cleanRequiredStr(t.title, '曲目标题', 300);
          const songRes = await tx.queryOne(
            'INSERT INTO song (title, composer, lyricist, language) VALUES ($1, $2, $3, $4) RETURNING song_id',
            [songTitle, cleanStr(t.composer, 500), cleanStr(t.lyricist, 500), cleanStr(t.language, 32)]
          );
          songId = songRes.song_id;
        }
        await tx.execute(
          'INSERT INTO album_song (album_id, song_id, disc_no, track_no, duration_sec) VALUES ($1, $2, $3, $4, $5)',
          [newAlbumId, songId, discNo, trackNo, durationSec]
        );
      }
    }

    if (body?.collection && userId) {
      const status = normalizeCollectionStatus(body.collection.status);
      const rating = cleanRating(body.collection.rating);
      const review = cleanStr(body.collection.review, 5000);
      await tx.execute('CALL set_collection($1::bigint, $2::bigint, $3::text, $4::numeric, $5::text)', [
        userId, newAlbumId, status, rating, review
      ]);
    }

    return newAlbumId;
  });

  return getAlbumDetail(db, albumId, userId);
}

export async function updateAlbum(db, albumId, body, userId = null) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const title = cleanRequiredStr(body?.title, '专辑标题', 300);
  const album_type = normalizeAlbumType(body?.album_type ?? body?.type ?? 'album');
  const first_release_year = cleanYear(body?.first_release_year ?? body?.year);
  const cover_url = cleanStr(body?.cover_url, 1000);
  const description = cleanStr(body?.description, 5000);
  const res = await db.execute(
    `UPDATE album
     SET title = $1, album_type = $2, first_release_year = $3, cover_url = $4, description = $5
     WHERE album_id = $6`,
    [title, album_type, first_release_year, cover_url, description, id]
  );
  if (res.rowCount === 0) throw new ApiError(404, '专辑不存在');
  return getAlbumDetail(db, id, userId);
}

export async function deleteAlbum(db, albumId) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const res = await db.execute('DELETE FROM album WHERE album_id = $1', [id]);
  if (res.rowCount === 0) throw new ApiError(404, '专辑不存在');
  return { deleted: true, album_id: id };
}

// 专辑关联维护：艺人、唱片公司、曲目
export async function addAlbumArtist(db, albumId, body, userId = null) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const role = cleanRequiredStr(body?.role || 'primary', '参与角色', 40);
  await db.withTransaction(async tx => {
    let artistId = body?.artist_id ? cleanPositiveInt(body.artist_id, '艺人 ID') : null;
    if (!artistId) {
      const name = cleanRequiredStr(body?.primary_name ?? body?.name, '艺人名称', 200);
      const existing = await tx.queryOne('SELECT artist_id FROM artist WHERE primary_name = $1 LIMIT 1', [name]);
      if (existing) artistId = existing.artist_id;
      else {
        const created = await tx.queryOne(
          'INSERT INTO artist (primary_name, country) VALUES ($1, $2) RETURNING artist_id',
          [name, cleanCountry(body?.country)]
        );
        artistId = created.artist_id;
      }
    }
    await tx.execute('INSERT INTO album_artist (album_id, artist_id, role) VALUES ($1, $2, $3)', [id, artistId, role]);
  });
  return getAlbumDetail(db, id, userId);
}

export async function removeAlbumArtist(db, albumId, artistId, role, userId = null) {
  const aId = cleanPositiveInt(albumId, '专辑 ID');
  const arId = cleanPositiveInt(artistId, '艺人 ID');
  const cleanRole = cleanRequiredStr(role || 'primary', '参与角色', 40);
  await db.execute(
    'DELETE FROM album_artist WHERE album_id = $1 AND artist_id = $2 AND role = $3',
    [aId, arId, cleanRole]
  );
  return getAlbumDetail(db, aId, userId);
}

export async function addAlbumLabel(db, albumId, body, userId = null) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const labelRole = cleanRequiredStr(body?.label_role || 'release', '厂牌角色', 40);
  await db.withTransaction(async tx => {
    let labelId = body?.label_id ? cleanPositiveInt(body.label_id, '唱片公司 ID') : null;
    if (!labelId) {
      const name = cleanRequiredStr(body?.name, '唱片公司名称', 200);
      const existing = await tx.queryOne('SELECT label_id FROM record_label WHERE name = $1 LIMIT 1', [name]);
      if (existing) labelId = existing.label_id;
      else {
        const created = await tx.queryOne(
          'INSERT INTO record_label (name, country, website) VALUES ($1, $2, $3) RETURNING label_id',
          [name, cleanCountry(body?.country), cleanStr(body?.website, 500)]
        );
        labelId = created.label_id;
      }
    }
    await tx.execute('INSERT INTO album_label (album_id, label_id, label_role) VALUES ($1, $2, $3)', [id, labelId, labelRole]);
  });
  return getAlbumDetail(db, id, userId);
}

export async function removeAlbumLabel(db, albumId, labelId, labelRole, userId = null) {
  const aId = cleanPositiveInt(albumId, '专辑 ID');
  const lId = cleanPositiveInt(labelId, '唱片公司 ID');
  const cleanRole = cleanRequiredStr(labelRole || 'release', '厂牌角色', 40);
  await db.execute(
    'DELETE FROM album_label WHERE album_id = $1 AND label_id = $2 AND label_role = $3',
    [aId, lId, cleanRole]
  );
  return getAlbumDetail(db, aId, userId);
}

export async function addAlbumTrack(db, albumId, body, userId = null) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const discNo = cleanPositiveInt(body?.disc_no ?? 1, '碟号');
  const trackNo = cleanPositiveInt(body?.track_no, '曲序');
  const durationSec = cleanNonNegInt(body?.duration_sec, '时长');

  await db.withTransaction(async tx => {
    let songId = body?.song_id ? cleanPositiveInt(body.song_id, '歌曲 ID') : null;
    if (!songId) {
      const title = cleanRequiredStr(body?.title, '曲目标题', 300);
      const created = await tx.queryOne(
        'INSERT INTO song (title, composer, lyricist, language) VALUES ($1, $2, $3, $4) RETURNING song_id',
        [title, cleanStr(body?.composer, 500), cleanStr(body?.lyricist, 500), cleanStr(body?.language, 32)]
      );
      songId = created.song_id;
    }
    await tx.execute(
      'INSERT INTO album_song (album_id, song_id, disc_no, track_no, duration_sec) VALUES ($1, $2, $3, $4, $5)',
      [id, songId, discNo, trackNo, durationSec]
    );
  });
  return getAlbumDetail(db, id, userId);
}

export async function updateAlbumTrack(db, albumId, oldDiscNo, oldTrackNo, body, userId = null) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const oDisc = cleanPositiveInt(oldDiscNo, '原碟号');
  const oTrack = cleanPositiveInt(oldTrackNo, '原曲序');
  const newDisc = cleanPositiveInt(body?.disc_no ?? oDisc, '碟号');
  const newTrack = cleanPositiveInt(body?.track_no ?? oTrack, '曲序');
  const durationSec = cleanNonNegInt(body?.duration_sec, '时长');

  await db.withTransaction(async tx => {
    const existing = await tx.queryOne(
      'SELECT song_id FROM album_song WHERE album_id = $1 AND disc_no = $2 AND track_no = $3',
      [id, oDisc, oTrack]
    );
    if (!existing) throw new ApiError(404, '该曲目位置不存在');
    const songId = body?.song_id ? cleanPositiveInt(body.song_id, '歌曲 ID') : existing.song_id;

    if (body?.title !== undefined) {
      const title = cleanRequiredStr(body.title, '曲目标题', 300);
      await tx.execute(
        'UPDATE song SET title = $1, composer = $2, lyricist = $3, language = $4 WHERE song_id = $5',
        [title, cleanStr(body?.composer, 500), cleanStr(body?.lyricist, 500), cleanStr(body?.language, 32), songId]
      );
    }

    await tx.execute(
      `UPDATE album_song
       SET song_id = $1, disc_no = $2, track_no = $3, duration_sec = $4
       WHERE album_id = $5 AND disc_no = $6 AND track_no = $7`,
      [songId, newDisc, newTrack, durationSec, id, oDisc, oTrack]
    );
  });
  return getAlbumDetail(db, id, userId);
}

export async function deleteAlbumTrack(db, albumId, discNo, trackNo, userId = null) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const d = cleanPositiveInt(discNo, '碟号');
  const t = cleanPositiveInt(trackNo, '曲序');
  const res = await db.execute(
    'DELETE FROM album_song WHERE album_id = $1 AND disc_no = $2 AND track_no = $3',
    [id, d, t]
  );
  if (res.rowCount === 0) throw new ApiError(404, '该曲目位置不存在');
  return getAlbumDetail(db, id, userId);
}

// ============================================================================
// 多表原子事务导入：从外部音乐源（MusicBrainz / Apple Music）写入 6+ 张相关表
// ============================================================================

async function findOrCreateArtistInTx(tx, artistInput) {
  const primaryName = cleanRequiredStr(artistInput?.primary_name || artistInput?.name, '艺人名称', 200);
  const localName = cleanStr(artistInput?.local_name || artistInput?.aliases?.[0], 200);
  const sortName = cleanStr(artistInput?.sort_name, 200);
  const country = (() => {
    try { return cleanCountry(artistInput?.country); } catch { return null; }
  })();
  const extSource = cleanStr(artistInput?.external_source, 64);
  const extId = cleanStr(artistInput?.external_id, 128);

  if (extSource && extId) {
    const found = await tx.queryOne(
      'SELECT artist_id FROM artist WHERE external_source = $1 AND external_id = $2',
      [extSource, extId]
    );
    if (found) {
      if (localName || sortName || country) {
        await tx.execute(
          `UPDATE artist
           SET local_name = COALESCE(local_name, $1::varchar),
               sort_name = COALESCE(sort_name, $2::varchar),
               country = COALESCE(country, $3::char(2))
           WHERE artist_id = $4
             AND ((local_name IS NULL AND $1::varchar IS NOT NULL)
               OR (sort_name IS NULL AND $2::varchar IS NOT NULL)
               OR (country IS NULL AND $3::char(2) IS NOT NULL))`,
          [localName, sortName, country, found.artist_id]
        );
      }
      return found.artist_id;
    }
  } else {
    const foundByName = await tx.queryOne(
      'SELECT artist_id FROM artist WHERE primary_name = $1 AND external_source IS NULL LIMIT 1',
      [primaryName]
    );
    if (foundByName) {
      if (localName || sortName || country) {
        await tx.execute(
          `UPDATE artist
           SET local_name = COALESCE(local_name, $1::varchar),
               sort_name = COALESCE(sort_name, $2::varchar),
               country = COALESCE(country, $3::char(2))
           WHERE artist_id = $4
             AND ((local_name IS NULL AND $1::varchar IS NOT NULL)
               OR (sort_name IS NULL AND $2::varchar IS NOT NULL)
               OR (country IS NULL AND $3::char(2) IS NOT NULL))`,
          [localName, sortName, country, foundByName.artist_id]
        );
      }
      return foundByName.artist_id;
    }
  }

  const created = await tx.queryOne(
    `INSERT INTO artist (primary_name, local_name, sort_name, country, external_source, external_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING artist_id`,
    [primaryName, localName, sortName, country, extSource && extId ? extSource : null, extSource && extId ? extId : null]
  );
  return created.artist_id;
}

async function findOrCreateLabelInTx(tx, labelInput) {
  const name = cleanRequiredStr(labelInput?.name, '唱片公司名称', 200);
  const country = (() => {
    try { return cleanCountry(labelInput?.country); } catch { return null; }
  })();
  const website = cleanStr(labelInput?.website, 500);
  const extSource = cleanStr(labelInput?.external_source, 64);
  const extId = cleanStr(labelInput?.external_id, 128);

  if (extSource && extId) {
    const found = await tx.queryOne(
      'SELECT label_id FROM record_label WHERE external_source = $1 AND external_id = $2',
      [extSource, extId]
    );
    if (found) {
      if (country || website) {
        await tx.execute(
          `UPDATE record_label
           SET country = COALESCE(country, $1::char(2)),
               website = COALESCE(website, $2::text)
           WHERE label_id = $3
             AND ((country IS NULL AND $1::char(2) IS NOT NULL)
               OR (website IS NULL AND $2::text IS NOT NULL))`,
          [country, website, found.label_id]
        );
      }
      return found.label_id;
    }
  } else {
    const foundByName = await tx.queryOne(
      'SELECT label_id FROM record_label WHERE name = $1 LIMIT 1',
      [name]
    );
    if (foundByName) {
      if (country || website) {
        await tx.execute(
          `UPDATE record_label
           SET country = COALESCE(country, $1::char(2)),
               website = COALESCE(website, $2::text)
           WHERE label_id = $3
             AND ((country IS NULL AND $1::char(2) IS NOT NULL)
               OR (website IS NULL AND $2::text IS NOT NULL))`,
          [country, website, foundByName.label_id]
        );
      }
      return foundByName.label_id;
    }
  }

  const created = await tx.queryOne(
    `INSERT INTO record_label (name, country, website, external_source, external_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING label_id`,
    [name, country, website, extSource && extId ? extSource : null, extSource && extId ? extId : null]
  );
  return created.label_id;
}

async function findOrCreateSongInTx(tx, trackInput) {
  const title = cleanRequiredStr(trackInput?.title, '曲目标题', 300);
  const composer = cleanStr(trackInput?.composer, 500);
  const lyricist = cleanStr(trackInput?.lyricist, 500);
  const language = cleanStr(trackInput?.language, 32);
  // 严格遵守设计原则：仅当具备真正的作品 work ID 时写入 external_source/external_id，绝不混用 recording ID
  const extSource = cleanStr(trackInput?.work_external_source, 64);
  const extId = cleanStr(trackInput?.work_external_id, 128);

  if (extSource && extId) {
    const found = await tx.queryOne(
      'SELECT song_id FROM song WHERE external_source = $1 AND external_id = $2',
      [extSource, extId]
    );
    if (found) return found.song_id;
  }

  const created = await tx.queryOne(
    `INSERT INTO song (title, composer, lyricist, language, external_source, external_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING song_id`,
    [title, composer, lyricist, language, extSource && extId ? extSource : null, extSource && extId ? extId : null]
  );
  return created.song_id;
}

export async function importAlbumAtomic(db, userId, payload, collectionIntent = null) {
  const title = cleanRequiredStr(payload?.title, '专辑标题', 300);
  const albumType = normalizeAlbumType(payload?.album_type ?? payload?.type ?? 'album');
  const year = (() => {
    try { return cleanYear(payload?.first_release_year ?? payload?.year); } catch { return null; }
  })();
  const coverUrl = cleanStr(payload?.cover_url, 1000);
  const description = cleanStr(payload?.description, 5000);
  const extSource = cleanStr(payload?.external_source ?? payload?.source, 64);
  const extId = cleanStr(payload?.external_id ?? payload?.id, 128);
  const hasExternal = Boolean(extSource && extId && extSource !== 'local');

  const result = await db.withTransaction(async tx => {
    let albumId = null;
    let imported = false;

    if (hasExternal) {
      const existing = await tx.queryOne(
        'SELECT album_id FROM album WHERE external_source = $1 AND external_id = $2',
        [extSource, extId]
      );
      if (existing) albumId = existing.album_id;
    }

    if (!albumId) {
      const created = await tx.queryOne(
        `INSERT INTO album (title, album_type, first_release_year, cover_url, description, external_source, external_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING album_id`,
        [title, albumType, year, coverUrl, description, hasExternal ? extSource : null, hasExternal ? extId : null]
      );
      albumId = created.album_id;
      imported = true;
    }

    const artistsInput = Array.isArray(payload?.artists) && payload.artists.length
      ? payload.artists
      : (payload?.artist ? [{ name: payload.artist }] : []);

    for (const ar of artistsInput) {
      if (!ar?.name && !ar?.primary_name) continue;
      const arExtSource = ar.external_source || (ar.id && hasExternal ? extSource : null);
      const arExtId = ar.external_id || (ar.id && hasExternal ? String(ar.id) : null);
      const artistId = await findOrCreateArtistInTx(tx, {
        primary_name: ar.primary_name || ar.name,
        local_name: ar.local_name || (Array.isArray(ar.aliases) ? ar.aliases.find(a => a && a !== (ar.primary_name || ar.name)) : null),
        sort_name: ar.sort_name || null,
        country: ar.country || null,
        external_source: arExtSource,
        external_id: arExtId
      });
      const role = cleanStr(ar.role, 40) || 'primary';
      await tx.execute(
        'INSERT INTO album_artist (album_id, artist_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [albumId, artistId, role]
      );
    }

    if (Array.isArray(payload?.labels)) {
      for (const lb of payload.labels) {
        if (!lb?.name) continue;
        const labelId = await findOrCreateLabelInTx(tx, lb);
        const labelRole = cleanStr(lb.label_role, 40) || 'release';
        await tx.execute(
          'INSERT INTO album_label (album_id, label_id, label_role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [albumId, labelId, labelRole]
        );
      }
    }

    if (Array.isArray(payload?.tracks) && payload.tracks.length) {
      const existingTracks = await tx.queryOne('SELECT COUNT(*) AS cnt FROM album_song WHERE album_id = $1', [albumId]);
      if (Number(existingTracks?.cnt || 0) === 0) {
        const seenPositions = new Set();
        for (let idx = 0; idx < payload.tracks.length; idx++) {
          const track = payload.tracks[idx];
          if (!track?.title) continue;
          const discNo = Number.isInteger(Number(track.disc_no)) && Number(track.disc_no) > 0 ? Number(track.disc_no) : 1;
          const trackNo = Number.isInteger(Number(track.track_no)) && Number(track.track_no) > 0 ? Number(track.track_no) : (idx + 1);
          const posKey = `${discNo}:${trackNo}`;
          if (seenPositions.has(posKey)) continue;
          seenPositions.add(posKey);
          const durationSec = track.duration_sec !== null && track.duration_sec !== undefined && Number.isFinite(Number(track.duration_sec)) && Number(track.duration_sec) >= 0
            ? Math.round(Number(track.duration_sec))
            : null;
          const songId = await findOrCreateSongInTx(tx, track);
          await tx.execute(
            'INSERT INTO album_song (album_id, song_id, disc_no, track_no, duration_sec) VALUES ($1, $2, $3, $4, $5)',
            [albumId, songId, discNo, trackNo, durationSec]
          );
        }
      }
    }

    if (collectionIntent && userId) {
      const status = normalizeCollectionStatus(collectionIntent.status || 'wish');
      const rating = cleanRating(collectionIntent.rating);
      const review = cleanStr(collectionIntent.review, 5000);
      await tx.execute('CALL set_collection($1::bigint, $2::bigint, $3::text, $4::numeric, $5::text)', [
        userId, albumId, status, rating, review
      ]);
    }

    return { albumId, imported };
  });

  const album = await getAlbumDetail(db, result.albumId, userId);
  return { imported: result.imported, album };
}

// ============================================================================
// 个人收藏 CollectionRecord + JSONB 触发器审计（PostgreSQL 原生 SQL）
// ============================================================================

export async function queryUserCollections(db, userId, filters = {}) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const params = [uid];
  const push = val => {
    params.push(val);
    return `$${params.length}`;
  };
  const conditions = ['v.user_id = $1'];

  const status = filters.status && filters.status !== 'all' ? normalizeCollectionStatus(filters.status) : '';
  if (status) {
    conditions.push(`v.status = ${push(status)}`);
  }
  if (filters.artistId) {
    const p = push(cleanPositiveInt(filters.artistId, '艺人 ID'));
    conditions.push(`EXISTS (SELECT 1 FROM album_artist aa WHERE aa.album_id = v.album_id AND aa.artist_id = ${p})`);
  }
  if (filters.labelId) {
    const p = push(cleanPositiveInt(filters.labelId, '唱片公司 ID'));
    conditions.push(`EXISTS (SELECT 1 FROM album_label al WHERE al.album_id = v.album_id AND al.label_id = ${p})`);
  }
  if (filters.listId) {
    const pList = push(cleanPositiveInt(filters.listId, '专题清单 ID'));
    conditions.push(
      `EXISTS (
        SELECT 1 FROM album_list_item li
        JOIN album_list l ON l.list_id = li.list_id
        WHERE li.album_id = v.album_id AND li.list_id = ${pList} AND l.user_id = $1
      )`
    );
  }
  if (filters.yearFrom !== undefined && filters.yearFrom !== '') {
    conditions.push(`v.first_release_year >= ${push(cleanYear(filters.yearFrom))}`);
  }
  if (filters.yearTo !== undefined && filters.yearTo !== '') {
    conditions.push(`v.first_release_year <= ${push(cleanYear(filters.yearTo))}`);
  }

  const hasMin = filters.minRating !== undefined && filters.minRating !== null && String(filters.minRating).trim() !== '';
  const hasMax = filters.maxRating !== undefined && filters.maxRating !== null && String(filters.maxRating).trim() !== '';
  const includeUnrated = filters.includeUnrated === true || filters.includeUnrated === 'true' || filters.includeUnrated === '1';

  if (hasMin || hasMax) {
    const ratingClauses = [];
    if (hasMin) {
      const minVal = cleanRating(filters.minRating);
      if (minVal < 0 || minVal > 10) throw new ApiError(400, '最低评分须在 0.0 至 10.0 之间');
      ratingClauses.push(`v.rating >= ${push(minVal)}`);
    }
    if (hasMax) {
      const maxVal = cleanRating(filters.maxRating);
      if (maxVal < 0 || maxVal > 10) throw new ApiError(400, '最高评分须在 0.0 至 10.0 之间');
      ratingClauses.push(`v.rating <= ${push(maxVal)}`);
    }
    const rangeExpr = '(' + ratingClauses.join(' AND ') + ')';
    conditions.push(includeUnrated ? `(v.rating IS NULL OR ${rangeExpr})` : `(v.rating IS NOT NULL AND ${rangeExpr})`);
  }

  const q = String(filters.q || '').trim();
  if (q) {
    const pQ = push(`%${q}%`);
    conditions.push(`(v.title ILIKE ${pQ} OR COALESCE(v.artist_names, '') ILIKE ${pQ} OR COALESCE(v.label_names, '') ILIKE ${pQ} OR COALESCE(v.review, '') ILIKE ${pQ})`);
  }

  let orderBy = 'v.added_at DESC, v.album_id ASC';
  if (filters.sort === 'title') orderBy = 'v.title ASC, v.album_id ASC';
  else if (filters.sort === 'rating') orderBy = 'v.rating DESC NULLS LAST, v.added_at DESC, v.album_id ASC';
  else if (filters.sort === 'year') orderBy = 'v.first_release_year DESC NULLS LAST, v.album_id ASC';

  return db.query(
    `SELECT
       v.user_id, v.album_id, v.status, v.rating, v.review,
       v.added_at, v.listened_at, v.updated_at,
       v.title, v.album_type, v.first_release_year, v.cover_url, v.description,
       v.external_source, v.external_id, v.artist_names, v.label_names,
       v.track_count, v.total_duration_sec
     FROM v_user_collection_wall v
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${orderBy}`,
    params
  );
}

export async function upsertUserCollection(db, userId, albumId, body) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const aid = cleanPositiveInt(albumId, '专辑 ID');
  const status = normalizeCollectionStatus(body?.status);
  const rating = cleanRating(body?.rating);
  const review = cleanStr(body?.review ?? body?.note, 5000);

  await db.withTransaction(async tx => {
    const album = await tx.queryOne('SELECT album_id FROM album WHERE album_id = $1', [aid]);
    if (!album) throw new ApiError(404, '目标专辑不存在');
    await tx.execute('CALL set_collection($1::bigint, $2::bigint, $3::text, $4::numeric, $5::text)', [
      uid, aid, status, rating, review
    ]);
  });

  return db.queryOne(
    `SELECT user_id, album_id, status, rating, review, added_at, listened_at, updated_at,
            title, album_type, first_release_year, cover_url, external_source, external_id,
            artist_names, label_names, track_count, total_duration_sec
     FROM v_user_collection_wall
     WHERE user_id = $1 AND album_id = $2`,
    [uid, aid]
  );
}

export async function deleteUserCollection(db, userId, albumId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const aid = cleanPositiveInt(albumId, '专辑 ID');
  const res = await db.execute(
    'DELETE FROM collection_record WHERE user_id = $1 AND album_id = $2',
    [uid, aid]
  );
  if (res.rowCount === 0) throw new ApiError(404, '收藏记录不存在');
  return { deleted: true, album_id: aid };
}

export async function getUserCollectionHistory(db, userId, { limit = 50 } = {}) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return db.query(
    `SELECT
       h.history_id, h.user_id, h.album_id, h.operation,
       h.old_data, h.new_data, h.changed_at,
       a.title AS album_title
     FROM collection_history h
     LEFT JOIN album a ON a.album_id = h.album_id
     WHERE h.user_id = $1
     ORDER BY h.changed_at DESC, h.history_id DESC
     LIMIT $2`,
    [uid, safeLimit]
  );
}

// ============================================================================
// E6: 专题清单 AlbumList + AlbumListItem（DEFERRABLE 延迟唯一约束换序）
// ============================================================================

export async function listUserAlbumLists(db, userId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  return db.query(
    `SELECT
       l.list_id, l.user_id, l.name, l.description, l.created_at, l.updated_at,
       COUNT(li.album_id) AS item_count,
       COUNT(c.album_id) AS collected_count,
       COUNT(c.rating) AS rated_count,
       ROUND(AVG(c.rating), 2) AS average_rating
     FROM album_list l
     LEFT JOIN album_list_item li ON li.list_id = l.list_id
     LEFT JOIN collection_record c ON c.album_id = li.album_id AND c.user_id = l.user_id
     WHERE l.user_id = $1
     GROUP BY l.list_id, l.user_id, l.name, l.description, l.created_at, l.updated_at
     ORDER BY l.created_at DESC, l.list_id DESC`,
    [uid]
  );
}

export async function getUserAlbumListDetail(db, userId, listId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const list = await db.queryOne(
    `SELECT list_id, user_id, name, description, created_at, updated_at
     FROM album_list WHERE list_id = $1 AND user_id = $2`,
    [lid, uid]
  );
  if (!list) throw new ApiError(404, '专题清单不存在或无权访问');

  const items = await db.query(
    `SELECT
       li.list_id, li.album_id, li.display_order, li.added_at AS list_added_at,
       v.title, v.album_type, v.first_release_year, v.cover_url,
       v.external_source, v.external_id, v.artist_names, v.label_names, v.track_count,
       c.status, c.rating, c.review, c.listened_at
     FROM album_list_item li
     JOIN v_album_catalog v ON v.album_id = li.album_id
     LEFT JOIN collection_record c ON c.album_id = li.album_id AND c.user_id = $1
     WHERE li.list_id = $2
     ORDER BY li.display_order ASC`,
    [uid, lid]
  );

  return { ...list, items };
}

export async function createAlbumList(db, userId, body) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const name = cleanRequiredStr(body?.name, '清单名称', 100);
  const description = cleanStr(body?.description, 2000);
  const created = await db.queryOne(
    'INSERT INTO album_list (user_id, name, description) VALUES ($1, $2, $3) RETURNING list_id',
    [uid, name, description]
  );
  return getUserAlbumListDetail(db, uid, created.list_id);
}

export async function updateAlbumList(db, userId, listId, body) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const name = cleanRequiredStr(body?.name, '清单名称', 100);
  const description = cleanStr(body?.description, 2000);
  const res = await db.execute(
    'UPDATE album_list SET name = $1, description = $2 WHERE list_id = $3 AND user_id = $4',
    [name, description, lid, uid]
  );
  if (res.rowCount === 0) throw new ApiError(404, '专题清单不存在或无权修改');
  return getUserAlbumListDetail(db, uid, lid);
}

export async function deleteAlbumList(db, userId, listId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const res = await db.execute(
    'DELETE FROM album_list WHERE list_id = $1 AND user_id = $2',
    [lid, uid]
  );
  if (res.rowCount === 0) throw new ApiError(404, '专题清单不存在或无权删除');
  return { deleted: true, list_id: lid };
}

export async function addAlbumToList(db, userId, listId, albumId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const aid = cleanPositiveInt(albumId, '专辑 ID');
  await db.withTransaction(async tx => {
    await tx.execute('CALL add_album_to_list($1::bigint, $2::bigint, $3::bigint)', [uid, lid, aid]);
  });
  return getUserAlbumListDetail(db, uid, lid);
}

export async function removeAlbumFromList(db, userId, listId, albumId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const aid = cleanPositiveInt(albumId, '专辑 ID');
  const res = await db.execute(
    `DELETE FROM album_list_item li
     USING album_list l
     WHERE li.list_id = l.list_id AND l.list_id = $1 AND l.user_id = $2 AND li.album_id = $3`,
    [lid, uid, aid]
  );
  if (res.rowCount === 0) throw new ApiError(404, '清单条目不存在或无权操作');
  return getUserAlbumListDetail(db, uid, lid);
}

export async function swapAlbumListItems(db, userId, listId, albumIdA, albumIdB) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const a = cleanPositiveInt(albumIdA, '专辑 A ID');
  const b = cleanPositiveInt(albumIdB, '专辑 B ID');
  await db.withTransaction(async tx => {
    await tx.execute('CALL swap_list_items($1::bigint, $2::bigint, $3::bigint, $4::bigint)', [uid, lid, a, b]);
  });
  return getUserAlbumListDetail(db, uid, lid);
}

// ============================================================================
// 组合统计、排行与筛选选项（PostgreSQL FILTER 聚合 + CTE 去重）
// ============================================================================

export async function getUserStatsAndRankings(db, userId) {
  const uid = cleanPositiveInt(userId, '用户 ID');

  const [summaryRow, artistCountRow, bucketsRow, artistRankings, labelRankings, listRankings, filterArtists, filterLabels, filterLists] =
    await Promise.all([
      db.queryOne(
        `SELECT collection_count, listened_count, wish_count, rated_count,
                average_rating, fn_user_avg_rating(user_id) AS fn_avg_rating
         FROM v_user_stats WHERE user_id = $1`,
        [uid]
      ),
      db.queryOne(
        `SELECT COUNT(DISTINCT aa.artist_id) AS artist_count
         FROM collection_record c
         JOIN album_artist aa ON aa.album_id = c.album_id
         WHERE c.user_id = $1`,
        [uid]
      ),
      db.queryOne(
        `SELECT
           COUNT(*) FILTER (WHERE rating >= 0.0 AND rating < 2.0) AS b0,
           COUNT(*) FILTER (WHERE rating >= 2.0 AND rating < 4.0) AS b1,
           COUNT(*) FILTER (WHERE rating >= 4.0 AND rating < 6.0) AS b2,
           COUNT(*) FILTER (WHERE rating >= 6.0 AND rating < 8.0) AS b3,
           COUNT(*) FILTER (WHERE rating >= 8.0 AND rating < 9.0) AS b4,
           COUNT(*) FILTER (WHERE rating >= 9.0 AND rating <= 10.0) AS b5
         FROM collection_record
         WHERE user_id = $1 AND rating IS NOT NULL`,
        [uid]
      ),
      db.query(
        `WITH participants AS (
           SELECT DISTINCT album_id, artist_id FROM album_artist
         )
         SELECT
           ar.artist_id,
           ar.primary_name AS name,
           COUNT(*) AS albums,
           COUNT(*) FILTER (WHERE c.status = 'listened') AS listened,
           COUNT(c.rating) AS rated,
           ROUND(AVG(c.rating), 2) AS average
         FROM collection_record c
         JOIN participants p ON p.album_id = c.album_id
         JOIN artist ar ON ar.artist_id = p.artist_id
         WHERE c.user_id = $1
         GROUP BY ar.artist_id, ar.primary_name
         ORDER BY albums DESC, average DESC NULLS LAST, ar.primary_name ASC`,
        [uid]
      ),
      db.query(
        `WITH album_labels_distinct AS (
           SELECT DISTINCT album_id, label_id FROM album_label
         )
         SELECT
           rl.label_id,
           rl.name,
           COUNT(*) AS albums,
           COUNT(*) FILTER (WHERE c.status = 'listened') AS listened,
           COUNT(c.rating) AS rated,
           ROUND(AVG(c.rating), 2) AS average
         FROM collection_record c
         JOIN album_labels_distinct ld ON ld.album_id = c.album_id
         JOIN record_label rl ON rl.label_id = ld.label_id
         WHERE c.user_id = $1
         GROUP BY rl.label_id, rl.name
         ORDER BY albums DESC, average DESC NULLS LAST, rl.name ASC`,
        [uid]
      ),
      listUserAlbumLists(db, uid),
      db.query(
        `SELECT DISTINCT ar.artist_id, ar.primary_name
         FROM collection_record c
         JOIN album_artist aa ON aa.album_id = c.album_id
         JOIN artist ar ON ar.artist_id = aa.artist_id
         WHERE c.user_id = $1
         ORDER BY ar.primary_name ASC`,
        [uid]
      ),
      db.query(
        `SELECT DISTINCT rl.label_id, rl.name
         FROM collection_record c
         JOIN album_label al ON al.album_id = c.album_id
         JOIN record_label rl ON rl.label_id = al.label_id
         WHERE c.user_id = $1
         ORDER BY rl.name ASC`,
        [uid]
      ),
      db.query(
        'SELECT list_id, name FROM album_list WHERE user_id = $1 ORDER BY name ASC',
        [uid]
      )
    ]);

  const total = Number(summaryRow?.collection_count || 0);
  const listened = Number(summaryRow?.listened_count || 0);
  const wish = Number(summaryRow?.wish_count || 0);
  const rated = Number(summaryRow?.rated_count || 0);
  const avg = summaryRow?.average_rating !== null && summaryRow?.average_rating !== undefined
    ? Number(summaryRow.average_rating)
    : null;
  const b = bucketsRow || {};

  return {
    summary: {
      total,
      listened,
      wish,
      rated,
      percent: total ? Math.round((listened / total) * 100) : 0,
      average: avg,
      artists: Number(artistCountRow?.artist_count || 0)
    },
    ratingDistribution: [
      { label: '0–2', count: Number(b.b0 || 0) },
      { label: '2–4', count: Number(b.b1 || 0) },
      { label: '4–6', count: Number(b.b2 || 0) },
      { label: '6–8', count: Number(b.b3 || 0) },
      { label: '8–9', count: Number(b.b4 || 0) },
      { label: '9–10', count: Number(b.b5 || 0) }
    ],
    artistRankings,
    labelRankings,
    listRankings,
    filters: {
      artists: filterArtists,
      labels: filterLabels,
      lists: filterLists
    }
  };
}

// ============================================================================
// 备份导入与导出（兼容队友原有 backups/album-wall.json 的 170 条记录）
// ============================================================================

async function resolveOrCreateV2AlbumInTx(tx, item) {
  const title = cleanStr(item?.title, 300);
  if (!title) return { albumId: null, created: false };

  const extSource = item.external_source && item.external_source !== 'local'
    ? cleanStr(item.external_source, 64)
    : null;
  const extId = extSource ? cleanStr(item.external_id, 128) : null;
  const albumType = normalizeAlbumType(item.album_type || 'album');
  const year = (() => {
    try { return cleanYear(item.first_release_year); } catch { return null; }
  })();
  const coverUrl = cleanStr(item.cover_url, 1000);
  const description = cleanStr(item.description, 5000);

  if (extSource && extId) {
    const existing = await tx.queryOne(
      'SELECT album_id FROM album WHERE external_source = $1 AND external_id = $2',
      [extSource, extId]
    );
    if (existing) return { albumId: existing.album_id, created: false };
  } else {
    const hintedId = Number(item.album_id);
    if (Number.isInteger(hintedId) && hintedId > 0) {
      const byId = await tx.queryOne(
        'SELECT album_id FROM album WHERE album_id = $1 AND LOWER(title) = LOWER($2)',
        [hintedId, title]
      );
      if (byId) return { albumId: byId.album_id, created: false };
    }
    const byMeta = await tx.queryOne(
      `SELECT album_id FROM album
       WHERE LOWER(title) = LOWER($1)
         AND external_source IS NULL
         AND ((first_release_year IS NULL AND $2::smallint IS NULL) OR first_release_year = $2::smallint)
       LIMIT 1`,
      [title, year]
    );
    if (byMeta) return { albumId: byMeta.album_id, created: false };
  }

  const created = await tx.queryOne(
    `INSERT INTO album (title, album_type, first_release_year, cover_url, description, external_source, external_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING album_id`,
    [title, albumType, year, coverUrl, description, extSource && extId ? extSource : null, extSource && extId ? extId : null]
  );
  const albumId = created.album_id;

  const artistNames = Array.isArray(item.artists) && item.artists.length
    ? item.artists.map(ar => (typeof ar === 'string' ? ar : (ar?.primary_name || ar?.name))).filter(Boolean)
    : String(item.artist_names || '')
        .split(/\s+\/\s+/)
        .map(s => s.trim())
        .filter(s => s && s !== '未知艺人');

  for (const name of artistNames) {
    const artistId = await findOrCreateArtistInTx(tx, { primary_name: name });
    await tx.execute(
      'INSERT INTO album_artist (album_id, artist_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [albumId, artistId, 'primary']
    );
  }

  const labelNames = Array.isArray(item.labels) && item.labels.length
    ? item.labels.map(lb => (typeof lb === 'string' ? lb : lb?.name)).filter(Boolean)
    : String(item.label_names || '')
        .split(/\s+\/\s+/)
        .map(s => s.trim())
        .filter(Boolean);

  for (const name of labelNames) {
    const labelId = await findOrCreateLabelInTx(tx, { name });
    await tx.execute(
      'INSERT INTO album_label (album_id, label_id, label_role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [albumId, labelId, 'release']
    );
  }

  return { albumId, created: true };
}

export async function importJsonBackupToDb(db, userId, backupJson) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const isV1 = Array.isArray(backupJson?.records);
  const isV2 = !isV1 && Array.isArray(backupJson?.collections);

  if (!isV1 && !isV2) {
    throw new ApiError(400, '不是受支持的唱片墙 JSON 备份格式');
  }
  if (isV1 && backupJson.records.length > 20000) {
    throw new ApiError(400, '不是受支持的唱片墙 JSON 备份格式');
  }
  if (isV2) {
    if (backupJson.collections.length > 20000) {
      throw new ApiError(400, '不是受支持的唱片墙 JSON 备份格式');
    }
    if (backupJson.lists !== undefined && (!Array.isArray(backupJson.lists) || backupJson.lists.length > 2000)) {
      throw new ApiError(400, '不是受支持的唱片墙 JSON 备份格式');
    }
  }

  let importedAlbums = 0;
  let importedCollections = 0;
  let importedLists = 0;
  let skippedDeleted = 0;

  await db.withTransaction(async tx => {
    if (isV1) {
      for (const rec of backupJson.records) {
        if (rec?.deletedAt) {
          skippedDeleted += 1;
          continue;
        }
        const a = rec?.album;
        if (!a?.title) continue;

        const extSource = a.source && a.source !== 'local' ? cleanStr(a.source, 64) : null;
        const extId = extSource ? cleanStr(a.id, 128) : null;
        const albumType = normalizeAlbumType(a.type || 'album');
        const year = (() => {
          try { return cleanYear(a.year); } catch { return null; }
        })();

        let albumId = null;
        if (extSource && extId) {
          const existing = await tx.queryOne(
            'SELECT album_id FROM album WHERE external_source = $1 AND external_id = $2',
            [extSource, extId]
          );
          if (existing) albumId = existing.album_id;
        }
        if (!albumId) {
          const created = await tx.queryOne(
            `INSERT INTO album (title, album_type, first_release_year, cover_url, description, external_source, external_id)
             VALUES ($1, $2, $3, NULL, $4, $5, $6)
             RETURNING album_id`,
            [
              cleanRequiredStr(a.title, '专辑标题', 300),
              albumType,
              year,
              Array.isArray(a.titleAliases) && a.titleAliases.length ? `别名：${a.titleAliases.join(' / ')}` : null,
              extSource,
              extId
            ]
          );
          albumId = created.album_id;
          importedAlbums += 1;
        }

        const artistsInput = Array.isArray(a.artists) && a.artists.length
          ? a.artists
          : (a.artist ? [{ name: a.artist }] : []);

        for (const ar of artistsInput) {
          if (!ar?.name) continue;
          const arExtSource = extSource && ar.id ? extSource : null;
          const arExtId = arExtSource ? cleanStr(ar.id, 128) : null;
          const artistId = await findOrCreateArtistInTx(tx, {
            primary_name: ar.name,
            local_name: Array.isArray(ar.aliases) ? ar.aliases.find(alias => alias && alias !== ar.name) : null,
            sort_name: ar.sortName ?? ar.sort_name ?? null,
            country: ar.country ?? null,
            external_source: arExtSource,
            external_id: arExtId
          });
          await tx.execute(
            'INSERT INTO album_artist (album_id, artist_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [albumId, artistId, 'primary']
          );
        }

        if (Array.isArray(a.labels) && a.labels.length) {
          for (const lb of a.labels) {
            if (!lb?.name) continue;
            const labelId = await findOrCreateLabelInTx(tx, lb);
            const labelRole = cleanStr(lb.label_role, 40) || 'release';
            await tx.execute(
              'INSERT INTO album_label (album_id, label_id, label_role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
              [albumId, labelId, labelRole]
            );
          }
        }

        if (Array.isArray(a.tracks) && a.tracks.length) {
          const existingTracks = await tx.queryOne(
            'SELECT COUNT(*)::int AS cnt FROM album_song WHERE album_id = $1',
            [albumId]
          );
          if ((existingTracks?.cnt || 0) === 0) {
            const seenPositions = new Set();
            for (let idx = 0; idx < a.tracks.length; idx++) {
              const track = a.tracks[idx];
              if (!track?.title) continue;
              const discNo = Number.isInteger(Number(track.disc_no)) && Number(track.disc_no) > 0 ? Number(track.disc_no) : 1;
              const trackNo = Number.isInteger(Number(track.track_no)) && Number(track.track_no) > 0 ? Number(track.track_no) : (idx + 1);
              const posKey = `${discNo}:${trackNo}`;
              if (seenPositions.has(posKey)) continue;
              seenPositions.add(posKey);
              const durationSec = track.duration_sec !== null && track.duration_sec !== undefined && Number.isFinite(Number(track.duration_sec)) && Number(track.duration_sec) >= 0
                ? Math.round(Number(track.duration_sec))
                : null;
              const songId = await findOrCreateSongInTx(tx, track);
              await tx.execute(
                'INSERT INTO album_song (album_id, song_id, disc_no, track_no, duration_sec) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
                [albumId, songId, discNo, trackNo, durationSec]
              );
            }
          }
        }

        const status = normalizeCollectionStatus(rec.status || 'wish');
        const rating = status === 'listened' ? cleanRating(rec.rating) : null;
        const review = cleanStr(rec.note ?? rec.review, 5000);
        await tx.execute('CALL set_collection($1::bigint, $2::bigint, $3::text, $4::numeric, $5::text)', [
          uid, albumId, status, rating, review
        ]);
        importedCollections += 1;
      }
      return;
    }

    // V2 format exported by exportUserBackupFromDb ({ version: 2, collections, lists })
    for (const rec of backupJson.collections) {
      const { albumId, created } = await resolveOrCreateV2AlbumInTx(tx, rec);
      if (!albumId) continue;
      if (created) importedAlbums += 1;

      const status = normalizeCollectionStatus(rec.status || 'wish');
      const rating = status === 'listened' ? cleanRating(rec.rating) : null;
      const review = cleanStr(rec.review ?? rec.note, 5000);
      await tx.execute('CALL set_collection($1::bigint, $2::bigint, $3::text, $4::numeric, $5::text)', [
        uid, albumId, status, rating, review
      ]);
      importedCollections += 1;
    }

    if (Array.isArray(backupJson.lists)) {
      for (const lst of backupJson.lists) {
        const listName = cleanStr(lst?.name, 100);
        if (!listName) continue;
        const listDesc = cleanStr(lst?.description, 2000);

        let listId = null;
        const existingList = await tx.queryOne(
          'SELECT list_id FROM album_list WHERE user_id = $1 AND name = $2',
          [uid, listName]
        );
        if (existingList) {
          listId = existingList.list_id;
          if (listDesc !== null) {
            await tx.execute(
              'UPDATE album_list SET description = $1 WHERE list_id = $2 AND user_id = $3',
              [listDesc, listId, uid]
            );
          }
        } else {
          const createdList = await tx.queryOne(
            'INSERT INTO album_list (user_id, name, description) VALUES ($1, $2, $3) RETURNING list_id',
            [uid, listName, listDesc]
          );
          listId = createdList.list_id;
          importedLists += 1;
        }

        if (Array.isArray(lst.items)) {
          const orderedItems = [...lst.items].sort(
            (a, b) => (Number(a?.display_order) || 0) - (Number(b?.display_order) || 0)
          );
          for (const li of orderedItems) {
            const { albumId, created } = await resolveOrCreateV2AlbumInTx(tx, li);
            if (!albumId) continue;
            if (created) importedAlbums += 1;
            const existsItem = await tx.queryOne(
              'SELECT 1 FROM album_list_item WHERE list_id = $1 AND album_id = $2',
              [listId, albumId]
            );
            if (!existsItem) {
              await tx.execute('CALL add_album_to_list($1::bigint, $2::bigint, $3::bigint)', [
                uid, listId, albumId
              ]);
            }
          }
        }
      }
    }
  });

  return { importedAlbums, importedCollections, importedLists, skippedDeleted };
}

export async function exportUserBackupFromDb(db, userId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const [collections, lists] = await Promise.all([
    queryUserCollections(db, uid, {}),
    listUserAlbumLists(db, uid)
  ]);

  const listDetails = [];
  for (const l of lists) {
    listDetails.push(await getUserAlbumListDetail(db, uid, l.list_id));
  }

  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    schema: 'album_wall_postgresql_3nf',
    collections,
    lists: listDetails
  };
}
