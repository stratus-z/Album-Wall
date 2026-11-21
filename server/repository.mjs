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

function safeJsonParse(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return value; }
}

// ============================================================================
// E2: 艺人 Artist CRUD（原生 SQL）
// ============================================================================

export async function listArtists(db, { q = '', limit = 200 } = {}) {
  const term = String(q || '').trim();
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const where = term
    ? 'WHERE ar.primary_name LIKE ? OR ar.local_name LIKE ? OR ar.sort_name LIKE ?'
    : '';
  const params = term ? [`%${term}%`, `%${term}%`, `%${term}%`, safeLimit] : [safeLimit];
  return db.query(
    `SELECT
       ar.artist_id, ar.primary_name, ar.local_name, ar.sort_name, ar.country,
       ar.external_source, ar.external_id, ar.created_at, ar.updated_at,
       (SELECT COUNT(DISTINCT aa.album_id) FROM album_artist aa WHERE aa.artist_id = ar.artist_id) AS album_count
     FROM artist ar
     ${where}
     ORDER BY album_count DESC, ar.primary_name ASC
     LIMIT ?`,
    params
  );
}

export async function getArtistDetail(db, artistId) {
  const id = cleanPositiveInt(artistId, '艺人 ID');
  const artist = await db.queryOne(
    `SELECT artist_id, primary_name, local_name, sort_name, country,
            external_source, external_id, created_at, updated_at
     FROM artist WHERE artist_id = ?`,
    [id]
  );
  if (!artist) throw new ApiError(404, '艺人不存在');
  const albums = await db.query(
    `SELECT a.album_id, a.title, a.album_type, a.first_release_year, a.cover_url,
            a.external_source, a.external_id, aa.role
     FROM album_artist aa
     JOIN album a ON a.album_id = aa.album_id
     WHERE aa.artist_id = ?
     ORDER BY a.first_release_year DESC, a.album_id ASC`,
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
  const res = await db.execute(
    `INSERT INTO artist (primary_name, local_name, sort_name, country, external_source, external_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [primary_name, local_name, sort_name, country, external_source, external_id]
  );
  return getArtistDetail(db, res.insertId);
}

export async function updateArtist(db, artistId, body) {
  const id = cleanPositiveInt(artistId, '艺人 ID');
  const primary_name = cleanRequiredStr(body?.primary_name ?? body?.name, '艺人名称', 200);
  const local_name = cleanStr(body?.local_name, 200);
  const sort_name = cleanStr(body?.sort_name, 200);
  const country = cleanCountry(body?.country);
  const res = await db.execute(
    `UPDATE artist
     SET primary_name = ?, local_name = ?, sort_name = ?, country = ?
     WHERE artist_id = ?`,
    [primary_name, local_name, sort_name, country, id]
  );
  if (res.affectedRows === 0) throw new ApiError(404, '艺人不存在');
  return getArtistDetail(db, id);
}

export async function deleteArtist(db, artistId) {
  const id = cleanPositiveInt(artistId, '艺人 ID');
  const res = await db.execute('DELETE FROM artist WHERE artist_id = ?', [id]);
  if (res.affectedRows === 0) throw new ApiError(404, '艺人不存在');
  return { deleted: true, artist_id: id };
}

// ============================================================================
// E4: 唱片公司 RecordLabel CRUD（原生 SQL）
// ============================================================================

export async function listLabels(db, { q = '', limit = 200 } = {}) {
  const term = String(q || '').trim();
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const where = term ? 'WHERE rl.name LIKE ? OR rl.country LIKE ?' : '';
  const params = term ? [`%${term}%`, `%${term}%`, safeLimit] : [safeLimit];
  return db.query(
    `SELECT
       rl.label_id, rl.name, rl.country, rl.website,
       rl.external_source, rl.external_id, rl.created_at, rl.updated_at,
       (SELECT COUNT(DISTINCT al.album_id) FROM album_label al WHERE al.label_id = rl.label_id) AS album_count
     FROM record_label rl
     ${where}
     ORDER BY album_count DESC, rl.name ASC
     LIMIT ?`,
    params
  );
}

export async function getLabelDetail(db, labelId) {
  const id = cleanPositiveInt(labelId, '唱片公司 ID');
  const label = await db.queryOne(
    `SELECT label_id, name, country, website, external_source, external_id, created_at, updated_at
     FROM record_label WHERE label_id = ?`,
    [id]
  );
  if (!label) throw new ApiError(404, '唱片公司不存在');
  const albums = await db.query(
    `SELECT a.album_id, a.title, a.album_type, a.first_release_year, al.label_role
     FROM album_label al
     JOIN album a ON a.album_id = al.album_id
     WHERE al.label_id = ?
     ORDER BY a.first_release_year DESC, a.album_id ASC`,
    [id]
  );
  return { ...label, albums };
}

export async function createLabel(db, body) {
  const name = cleanRequiredStr(body?.name, '唱片公司名称', 200);
  const country = cleanCountry(body?.country);
  const website = cleanStr(body?.website, 500);
  const { external_source, external_id } = cleanExternalPair(body?.external_source, body?.external_id);
  const res = await db.execute(
    `INSERT INTO record_label (name, country, website, external_source, external_id)
     VALUES (?, ?, ?, ?, ?)`,
    [name, country, website, external_source, external_id]
  );
  return getLabelDetail(db, res.insertId);
}

export async function updateLabel(db, labelId, body) {
  const id = cleanPositiveInt(labelId, '唱片公司 ID');
  const name = cleanRequiredStr(body?.name, '唱片公司名称', 200);
  const country = cleanCountry(body?.country);
  const website = cleanStr(body?.website, 500);
  const res = await db.execute(
    `UPDATE record_label SET name = ?, country = ?, website = ? WHERE label_id = ?`,
    [name, country, website, id]
  );
  if (res.affectedRows === 0) throw new ApiError(404, '唱片公司不存在');
  return getLabelDetail(db, id);
}

export async function deleteLabel(db, labelId) {
  const id = cleanPositiveInt(labelId, '唱片公司 ID');
  const res = await db.execute('DELETE FROM record_label WHERE label_id = ?', [id]);
  if (res.affectedRows === 0) throw new ApiError(404, '唱片公司不存在');
  return { deleted: true, label_id: id };
}

// ============================================================================
// E5: 歌曲作品 Song CRUD（原生 SQL）
// ============================================================================

export async function listSongs(db, { q = '', limit = 200 } = {}) {
  const term = String(q || '').trim();
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const where = term ? 'WHERE s.title LIKE ? OR s.composer LIKE ? OR s.lyricist LIKE ?' : '';
  const params = term ? [`%${term}%`, `%${term}%`, `%${term}%`, safeLimit] : [safeLimit];
  return db.query(
    `SELECT
       s.song_id, s.title, s.composer, s.lyricist, s.language,
       s.external_source, s.external_id, s.created_at, s.updated_at,
       (SELECT COUNT(*) FROM album_song x WHERE x.song_id = s.song_id) AS appearance_count
     FROM song s
     ${where}
     ORDER BY appearance_count DESC, s.song_id DESC
     LIMIT ?`,
    params
  );
}

export async function getSongDetail(db, songId) {
  const id = cleanPositiveInt(songId, '歌曲 ID');
  const song = await db.queryOne(
    `SELECT song_id, title, composer, lyricist, language,
            external_source, external_id, created_at, updated_at
     FROM song WHERE song_id = ?`,
    [id]
  );
  if (!song) throw new ApiError(404, '歌曲不存在');
  const appearances = await db.query(
    `SELECT x.album_id, a.title AS album_title, a.first_release_year,
            x.disc_no, x.track_no, x.duration_sec
     FROM album_song x
     JOIN album a ON a.album_id = x.album_id
     WHERE x.song_id = ?
     ORDER BY a.first_release_year DESC, x.album_id ASC, x.disc_no ASC, x.track_no ASC`,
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
  const res = await db.execute(
    `INSERT INTO song (title, composer, lyricist, language, external_source, external_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [title, composer, lyricist, language, external_source, external_id]
  );
  return getSongDetail(db, res.insertId);
}

export async function updateSong(db, songId, body) {
  const id = cleanPositiveInt(songId, '歌曲 ID');
  const title = cleanRequiredStr(body?.title, '歌曲标题', 300);
  const composer = cleanStr(body?.composer, 500);
  const lyricist = cleanStr(body?.lyricist, 500);
  const language = cleanStr(body?.language, 32);
  const res = await db.execute(
    `UPDATE song SET title = ?, composer = ?, lyricist = ?, language = ? WHERE song_id = ?`,
    [title, composer, lyricist, language, id]
  );
  if (res.affectedRows === 0) throw new ApiError(404, '歌曲不存在');
  return getSongDetail(db, id);
}

export async function deleteSong(db, songId) {
  const id = cleanPositiveInt(songId, '歌曲 ID');
  const res = await db.execute('DELETE FROM song WHERE song_id = ?', [id]);
  if (res.affectedRows === 0) throw new ApiError(404, '歌曲不存在');
  return { deleted: true, song_id: id };
}

// ============================================================================
// E3: 逻辑专辑 Album + 关联联系（album_artist / album_label / album_song）
// ============================================================================

export async function listAlbums(db, userId, filters = {}) {
  const conditions = [];
  const params = [];

  const q = String(filters.q || '').trim();
  if (q) {
    conditions.push(
      `(v.title LIKE ? OR COALESCE(v.artist_names, '') LIKE ? OR COALESCE(v.label_names, '') LIKE ? OR COALESCE(v.description, '') LIKE ?)`
    );
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (filters.artistId) {
    conditions.push('EXISTS (SELECT 1 FROM album_artist aa WHERE aa.album_id = v.album_id AND aa.artist_id = ?)');
    params.push(cleanPositiveInt(filters.artistId, '艺人 ID'));
  }
  if (filters.labelId) {
    conditions.push('EXISTS (SELECT 1 FROM album_label al WHERE al.album_id = v.album_id AND al.label_id = ?)');
    params.push(cleanPositiveInt(filters.labelId, '唱片公司 ID'));
  }
  if (filters.albumType) {
    conditions.push('v.album_type = ?');
    params.push(normalizeAlbumType(filters.albumType));
  }
  if (filters.yearFrom !== undefined && filters.yearFrom !== '') {
    conditions.push('v.first_release_year >= ?');
    params.push(cleanYear(filters.yearFrom));
  }
  if (filters.yearTo !== undefined && filters.yearTo !== '') {
    conditions.push('v.first_release_year <= ?');
    params.push(cleanYear(filters.yearTo));
  }

  const whereSql = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const safeLimit = Math.min(Math.max(Number(filters.limit) || 200, 1), 500);
  const safeOffset = Math.max(Number(filters.offset) || 0, 0);

  const selectCollection = userId
    ? ', c.status AS my_status, c.rating AS my_rating, c.review AS my_review, c.added_at AS my_added_at, c.listened_at AS my_listened_at'
    : ', NULL AS my_status, NULL AS my_rating, NULL AS my_review, NULL AS my_added_at, NULL AS my_listened_at';
  const joinCollection = userId
    ? 'LEFT JOIN collection_record c ON c.album_id = v.album_id AND c.user_id = ?'
    : '';
  const finalParams = userId ? [userId, ...params, safeLimit, safeOffset] : [...params, safeLimit, safeOffset];

  return db.query(
    `SELECT
       v.album_id, v.title, v.album_type, v.first_release_year, v.cover_url, v.description,
       v.external_source, v.external_id, v.artist_names, v.label_names,
       v.track_count, v.total_duration_sec, v.created_at, v.updated_at
       ${selectCollection}
     FROM v_album_catalog v
     ${joinCollection}
     ${whereSql}
     ORDER BY v.album_id DESC
     LIMIT ? OFFSET ?`,
    finalParams
  );
}

export async function getAlbumDetail(db, albumId, userId = null) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const album = await db.queryOne(
    `SELECT album_id, title, album_type, first_release_year, cover_url, description,
            external_source, external_id, created_at, updated_at,
            fn_album_duration_sec(album_id) AS total_duration_sec
     FROM album WHERE album_id = ?`,
    [id]
  );
  if (!album) throw new ApiError(404, '专辑不存在');

  const [artists, labels, tracks, collection, lists] = await Promise.all([
    db.query(
      `SELECT ar.artist_id, ar.primary_name, ar.local_name, ar.sort_name, ar.country,
              ar.external_source, ar.external_id, aa.role
       FROM album_artist aa
       JOIN artist ar ON ar.artist_id = aa.artist_id
       WHERE aa.album_id = ?
       ORDER BY CASE aa.role WHEN 'primary' THEN 0 ELSE 1 END, ar.primary_name ASC`,
      [id]
    ),
    db.query(
      `SELECT rl.label_id, rl.name, rl.country, rl.website, al.label_role
       FROM album_label al
       JOIN record_label rl ON rl.label_id = al.label_id
       WHERE al.album_id = ?
       ORDER BY rl.name ASC, al.label_role ASC`,
      [id]
    ),
    db.query(
      `SELECT x.disc_no, x.track_no, x.duration_sec,
              s.song_id, s.title, s.composer, s.lyricist, s.language,
              s.external_source, s.external_id
       FROM album_song x
       JOIN song s ON s.song_id = x.song_id
       WHERE x.album_id = ?
       ORDER BY x.disc_no ASC, x.track_no ASC`,
      [id]
    ),
    userId
      ? db.queryOne(
          `SELECT user_id, album_id, status, rating, review, added_at, listened_at, updated_at
           FROM collection_record WHERE user_id = ? AND album_id = ?`,
          [userId, id]
        )
      : Promise.resolve(null),
    userId
      ? db.query(
          `SELECT l.list_id, l.name, li.display_order
           FROM album_list l
           JOIN album_list_item li ON li.list_id = l.list_id
           WHERE l.user_id = ? AND li.album_id = ?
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
    const res = await tx.execute(
      `INSERT INTO album (title, album_type, first_release_year, cover_url, description, external_source, external_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [title, album_type, first_release_year, cover_url, description, external_source, external_id]
    );
    const newAlbumId = res.insertId;

    if (Array.isArray(body?.artists)) {
      for (const item of body.artists) {
        const role = cleanStr(item.role, 40) || 'primary';
        let artistId = item.artist_id ? cleanPositiveInt(item.artist_id, '艺人 ID') : null;
        if (!artistId && item.primary_name) {
          const name = cleanRequiredStr(item.primary_name, '艺人名称', 200);
          const existing = await tx.queryOne('SELECT artist_id FROM artist WHERE primary_name = ? LIMIT 1', [name]);
          if (existing) artistId = existing.artist_id;
          else {
            const arRes = await tx.execute('INSERT INTO artist (primary_name, country) VALUES (?, ?)', [name, cleanCountry(item.country)]);
            artistId = arRes.insertId;
          }
        }
        if (artistId) {
          await tx.execute('INSERT IGNORE INTO album_artist (album_id, artist_id, role) VALUES (?, ?, ?)', [newAlbumId, artistId, role]);
        }
      }
    }

    if (Array.isArray(body?.labels)) {
      for (const item of body.labels) {
        const labelRole = cleanStr(item.label_role, 40) || 'release';
        let labelId = item.label_id ? cleanPositiveInt(item.label_id, '唱片公司 ID') : null;
        if (!labelId && item.name) {
          const name = cleanRequiredStr(item.name, '唱片公司名称', 200);
          const existing = await tx.queryOne('SELECT label_id FROM record_label WHERE name = ? LIMIT 1', [name]);
          if (existing) labelId = existing.label_id;
          else {
            const lbRes = await tx.execute('INSERT INTO record_label (name, country) VALUES (?, ?)', [name, cleanCountry(item.country)]);
            labelId = lbRes.insertId;
          }
        }
        if (labelId) {
          await tx.execute('INSERT IGNORE INTO album_label (album_id, label_id, label_role) VALUES (?, ?, ?)', [newAlbumId, labelId, labelRole]);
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
          const songRes = await tx.execute(
            'INSERT INTO song (title, composer, lyricist, language) VALUES (?, ?, ?, ?)',
            [songTitle, cleanStr(t.composer, 500), cleanStr(t.lyricist, 500), cleanStr(t.language, 32)]
          );
          songId = songRes.insertId;
        }
        await tx.execute(
          'INSERT INTO album_song (album_id, song_id, disc_no, track_no, duration_sec) VALUES (?, ?, ?, ?, ?)',
          [newAlbumId, songId, discNo, trackNo, durationSec]
        );
      }
    }

    if (body?.collection && userId) {
      const status = normalizeCollectionStatus(body.collection.status);
      const rating = cleanRating(body.collection.rating);
      const review = cleanStr(body.collection.review, 5000);
      await tx.query('CALL sp_set_collection(?, ?, ?, ?, ?)', [userId, newAlbumId, status, rating, review]);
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
     SET title = ?, album_type = ?, first_release_year = ?, cover_url = ?, description = ?
     WHERE album_id = ?`,
    [title, album_type, first_release_year, cover_url, description, id]
  );
  if (res.affectedRows === 0) throw new ApiError(404, '专辑不存在');
  return getAlbumDetail(db, id, userId);
}

export async function deleteAlbum(db, albumId) {
  const id = cleanPositiveInt(albumId, '专辑 ID');
  const res = await db.execute('DELETE FROM album WHERE album_id = ?', [id]);
  if (res.affectedRows === 0) throw new ApiError(404, '专辑不存在');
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
      const existing = await tx.queryOne('SELECT artist_id FROM artist WHERE primary_name = ? LIMIT 1', [name]);
      if (existing) artistId = existing.artist_id;
      else {
        const created = await tx.execute('INSERT INTO artist (primary_name, country) VALUES (?, ?)', [name, cleanCountry(body?.country)]);
        artistId = created.insertId;
      }
    }
    await tx.execute('INSERT INTO album_artist (album_id, artist_id, role) VALUES (?, ?, ?)', [id, artistId, role]);
  });
  return getAlbumDetail(db, id, userId);
}

export async function removeAlbumArtist(db, albumId, artistId, role, userId = null) {
  const aId = cleanPositiveInt(albumId, '专辑 ID');
  const arId = cleanPositiveInt(artistId, '艺人 ID');
  const cleanRole = cleanRequiredStr(role || 'primary', '参与角色', 40);
  await db.execute(
    'DELETE FROM album_artist WHERE album_id = ? AND artist_id = ? AND role = ?',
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
      const existing = await tx.queryOne('SELECT label_id FROM record_label WHERE name = ? LIMIT 1', [name]);
      if (existing) labelId = existing.label_id;
      else {
        const created = await tx.execute('INSERT INTO record_label (name, country, website) VALUES (?, ?, ?)', [
          name, cleanCountry(body?.country), cleanStr(body?.website, 500)
        ]);
        labelId = created.insertId;
      }
    }
    await tx.execute('INSERT INTO album_label (album_id, label_id, label_role) VALUES (?, ?, ?)', [id, labelId, labelRole]);
  });
  return getAlbumDetail(db, id, userId);
}

export async function removeAlbumLabel(db, albumId, labelId, labelRole, userId = null) {
  const aId = cleanPositiveInt(albumId, '专辑 ID');
  const lId = cleanPositiveInt(labelId, '唱片公司 ID');
  const cleanRole = cleanRequiredStr(labelRole || 'release', '厂牌角色', 40);
  await db.execute(
    'DELETE FROM album_label WHERE album_id = ? AND label_id = ? AND label_role = ?',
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
      const created = await tx.execute(
        'INSERT INTO song (title, composer, lyricist, language) VALUES (?, ?, ?, ?)',
        [title, cleanStr(body?.composer, 500), cleanStr(body?.lyricist, 500), cleanStr(body?.language, 32)]
      );
      songId = created.insertId;
    }
    await tx.execute(
      'INSERT INTO album_song (album_id, song_id, disc_no, track_no, duration_sec) VALUES (?, ?, ?, ?, ?)',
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
      'SELECT song_id FROM album_song WHERE album_id = ? AND disc_no = ? AND track_no = ?',
      [id, oDisc, oTrack]
    );
    if (!existing) throw new ApiError(404, '该曲目位置不存在');
    const songId = body?.song_id ? cleanPositiveInt(body.song_id, '歌曲 ID') : existing.song_id;

    if (body?.title !== undefined) {
      const title = cleanRequiredStr(body.title, '曲目标题', 300);
      await tx.execute(
        'UPDATE song SET title = ?, composer = ?, lyricist = ?, language = ? WHERE song_id = ?',
        [title, cleanStr(body?.composer, 500), cleanStr(body?.lyricist, 500), cleanStr(body?.language, 32), songId]
      );
    }

    await tx.execute(
      `UPDATE album_song
       SET song_id = ?, disc_no = ?, track_no = ?, duration_sec = ?
       WHERE album_id = ? AND disc_no = ? AND track_no = ?`,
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
    'DELETE FROM album_song WHERE album_id = ? AND disc_no = ? AND track_no = ?',
    [id, d, t]
  );
  if (res.affectedRows === 0) throw new ApiError(404, '该曲目位置不存在');
  return getAlbumDetail(db, id, userId);
}

// ============================================================================
// 多表原子事务导入：从外部音乐源（MusicBrainz / Apple Music）写入 6 张相关表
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
      'SELECT artist_id FROM artist WHERE external_source = ? AND external_id = ?',
      [extSource, extId]
    );
    if (found) return found.artist_id;
  } else {
    const foundByName = await tx.queryOne(
      'SELECT artist_id FROM artist WHERE primary_name = ? AND external_source IS NULL LIMIT 1',
      [primaryName]
    );
    if (foundByName) return foundByName.artist_id;
  }

  const res = await tx.execute(
    `INSERT INTO artist (primary_name, local_name, sort_name, country, external_source, external_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [primaryName, localName, sortName, country, extSource && extId ? extSource : null, extSource && extId ? extId : null]
  );
  return res.insertId;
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
      'SELECT label_id FROM record_label WHERE external_source = ? AND external_id = ?',
      [extSource, extId]
    );
    if (found) return found.label_id;
  } else {
    const foundByName = await tx.queryOne(
      'SELECT label_id FROM record_label WHERE name = ? LIMIT 1',
      [name]
    );
    if (foundByName) return foundByName.label_id;
  }

  const res = await tx.execute(
    `INSERT INTO record_label (name, country, website, external_source, external_id)
     VALUES (?, ?, ?, ?, ?)`,
    [name, country, website, extSource && extId ? extSource : null, extSource && extId ? extId : null]
  );
  return res.insertId;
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
      'SELECT song_id FROM song WHERE external_source = ? AND external_id = ?',
      [extSource, extId]
    );
    if (found) return found.song_id;
  }

  const res = await tx.execute(
    `INSERT INTO song (title, composer, lyricist, language, external_source, external_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [title, composer, lyricist, language, extSource && extId ? extSource : null, extSource && extId ? extId : null]
  );
  return res.insertId;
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
        'SELECT album_id FROM album WHERE external_source = ? AND external_id = ?',
        [extSource, extId]
      );
      if (existing) albumId = existing.album_id;
    }

    if (!albumId) {
      const albumRes = await tx.execute(
        `INSERT INTO album (title, album_type, first_release_year, cover_url, description, external_source, external_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [title, albumType, year, coverUrl, description, hasExternal ? extSource : null, hasExternal ? extId : null]
      );
      albumId = albumRes.insertId;
      imported = true;
    }

    // 写入艺人及 album_artist 联系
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
        'INSERT IGNORE INTO album_artist (album_id, artist_id, role) VALUES (?, ?, ?)',
        [albumId, artistId, role]
      );
    }

    // 写入唱片公司及 album_label 联系
    if (Array.isArray(payload?.labels)) {
      for (const lb of payload.labels) {
        if (!lb?.name) continue;
        const labelId = await findOrCreateLabelInTx(tx, lb);
        const labelRole = cleanStr(lb.label_role, 40) || 'release';
        await tx.execute(
          'INSERT IGNORE INTO album_label (album_id, label_id, label_role) VALUES (?, ?, ?)',
          [albumId, labelId, labelRole]
        );
      }
    }

    // 写入代表发行版曲目及 album_song（若本地专辑尚无曲目，避免合并不同地区版本曲序）
    if (Array.isArray(payload?.tracks) && payload.tracks.length) {
      const existingTracks = await tx.queryOne('SELECT COUNT(*) AS cnt FROM album_song WHERE album_id = ?', [albumId]);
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
          const durationSec = Number.isFinite(Number(track.duration_sec)) && Number(track.duration_sec) >= 0
            ? Math.round(Number(track.duration_sec))
            : null;
          const songId = await findOrCreateSongInTx(tx, track);
          await tx.execute(
            'INSERT INTO album_song (album_id, song_id, disc_no, track_no, duration_sec) VALUES (?, ?, ?, ?, ?)',
            [albumId, songId, discNo, trackNo, durationSec]
          );
        }
      }
    }

    // 若同时携带收藏意图，则在同一事务内调用存储过程 sp_set_collection
    if (collectionIntent && userId) {
      const status = normalizeCollectionStatus(collectionIntent.status || 'wish');
      const rating = cleanRating(collectionIntent.rating);
      const review = cleanStr(collectionIntent.review, 5000);
      await tx.query('CALL sp_set_collection(?, ?, ?, ?, ?)', [userId, albumId, status, rating, review]);
    }

    return { albumId, imported };
  });

  const album = await getAlbumDetail(db, result.albumId, userId);
  return { imported: result.imported, album };
}

// ============================================================================
// 个人收藏 CollectionRecord + 触发器审计（全部原生 SQL）
// ============================================================================

export async function queryUserCollections(db, userId, filters = {}) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const conditions = ['v.user_id = ?'];
  const params = [uid];

  const status = filters.status && filters.status !== 'all' ? normalizeCollectionStatus(filters.status) : '';
  if (status) {
    conditions.push('v.status = ?');
    params.push(status);
  }
  if (filters.artistId) {
    conditions.push('EXISTS (SELECT 1 FROM album_artist aa WHERE aa.album_id = v.album_id AND aa.artist_id = ?)');
    params.push(cleanPositiveInt(filters.artistId, '艺人 ID'));
  }
  if (filters.labelId) {
    conditions.push('EXISTS (SELECT 1 FROM album_label al WHERE al.album_id = v.album_id AND al.label_id = ?)');
    params.push(cleanPositiveInt(filters.labelId, '唱片公司 ID'));
  }
  if (filters.listId) {
    conditions.push(
      `EXISTS (
        SELECT 1 FROM album_list_item li
        JOIN album_list l ON l.list_id = li.list_id
        WHERE li.album_id = v.album_id AND li.list_id = ? AND l.user_id = ?
      )`
    );
    params.push(cleanPositiveInt(filters.listId, '专题清单 ID'), uid);
  }
  if (filters.yearFrom !== undefined && filters.yearFrom !== '') {
    conditions.push('v.first_release_year >= ?');
    params.push(cleanYear(filters.yearFrom));
  }
  if (filters.yearTo !== undefined && filters.yearTo !== '') {
    conditions.push('v.first_release_year <= ?');
    params.push(cleanYear(filters.yearTo));
  }

  const hasMin = filters.minRating !== undefined && filters.minRating !== '';
  const hasMax = filters.maxRating !== undefined && filters.maxRating !== '';
  const includeUnrated = filters.includeUnrated === true || filters.includeUnrated === 'true' || filters.includeUnrated === '1';

  if (hasMin || hasMax) {
    const ratingClauses = [];
    if (hasMin) {
      ratingClauses.push('v.rating >= ?');
      params.push(Number(filters.minRating));
    }
    if (hasMax) {
      ratingClauses.push('v.rating <= ?');
      params.push(Number(filters.maxRating));
    }
    const rangeExpr = '(' + ratingClauses.join(' AND ') + ')';
    if (includeUnrated) {
      conditions.push(`(v.rating IS NULL OR ${rangeExpr})`);
    } else {
      conditions.push(`(v.rating IS NOT NULL AND ${rangeExpr})`);
    }
  }

  const q = String(filters.q || '').trim();
  if (q) {
    conditions.push(
      `(v.title LIKE ? OR COALESCE(v.artist_names, '') LIKE ? OR COALESCE(v.label_names, '') LIKE ? OR COALESCE(v.review, '') LIKE ?)`
    );
    params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }

  let orderBy = 'v.added_at DESC, v.album_id ASC';
  if (filters.sort === 'title') orderBy = 'v.title ASC, v.album_id ASC';
  else if (filters.sort === 'rating') orderBy = '(v.rating IS NULL) ASC, v.rating DESC, v.added_at DESC, v.album_id ASC';
  else if (filters.sort === 'year') orderBy = '(v.first_release_year IS NULL) ASC, v.first_release_year DESC, v.album_id ASC';

  const rows = await db.query(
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

  return rows;
}

export async function upsertUserCollection(db, userId, albumId, body) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const aid = cleanPositiveInt(albumId, '专辑 ID');
  const status = normalizeCollectionStatus(body?.status);
  const rating = cleanRating(body?.rating);
  const review = cleanStr(body?.review ?? body?.note, 5000);

  await db.withTransaction(async tx => {
    const album = await tx.queryOne('SELECT album_id FROM album WHERE album_id = ?', [aid]);
    if (!album) throw new ApiError(404, '目标专辑不存在');
    await tx.query('CALL sp_set_collection(?, ?, ?, ?, ?)', [uid, aid, status, rating, review]);
  });

  return db.queryOne(
    `SELECT user_id, album_id, status, rating, review, added_at, listened_at, updated_at,
            title, album_type, first_release_year, cover_url, external_source, external_id,
            artist_names, label_names, track_count, total_duration_sec
     FROM v_user_collection_wall
     WHERE user_id = ? AND album_id = ?`,
    [uid, aid]
  );
}

export async function deleteUserCollection(db, userId, albumId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const aid = cleanPositiveInt(albumId, '专辑 ID');
  const res = await db.execute(
    'DELETE FROM collection_record WHERE user_id = ? AND album_id = ?',
    [uid, aid]
  );
  if (res.affectedRows === 0) throw new ApiError(404, '收藏记录不存在');
  return { deleted: true, album_id: aid };
}

export async function getUserCollectionHistory(db, userId, { limit = 50 } = {}) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const rows = await db.query(
    `SELECT
       h.history_id, h.user_id, h.album_id, h.operation,
       h.old_data, h.new_data, h.changed_at,
       a.title AS album_title
     FROM collection_history h
     LEFT JOIN album a ON a.album_id = h.album_id
     WHERE h.user_id = ?
     ORDER BY h.changed_at DESC, h.history_id DESC
     LIMIT ?`,
    [uid, safeLimit]
  );
  return rows.map(row => ({
    ...row,
    old_data: safeJsonParse(row.old_data),
    new_data: safeJsonParse(row.new_data)
  }));
}

// ============================================================================
// E6: 专题清单 AlbumList + AlbumListItem（严格按 user_id 隔离所有权）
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
     WHERE l.user_id = ?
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
     FROM album_list WHERE list_id = ? AND user_id = ?`,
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
     LEFT JOIN collection_record c ON c.album_id = li.album_id AND c.user_id = ?
     WHERE li.list_id = ?
     ORDER BY li.display_order ASC`,
    [uid, lid]
  );

  return { ...list, items };
}

export async function createAlbumList(db, userId, body) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const name = cleanRequiredStr(body?.name, '清单名称', 100);
  const description = cleanStr(body?.description, 2000);
  const res = await db.execute(
    'INSERT INTO album_list (user_id, name, description) VALUES (?, ?, ?)',
    [uid, name, description]
  );
  return getUserAlbumListDetail(db, uid, res.insertId);
}

export async function updateAlbumList(db, userId, listId, body) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const name = cleanRequiredStr(body?.name, '清单名称', 100);
  const description = cleanStr(body?.description, 2000);
  const res = await db.execute(
    'UPDATE album_list SET name = ?, description = ? WHERE list_id = ? AND user_id = ?',
    [name, description, lid, uid]
  );
  if (res.affectedRows === 0) throw new ApiError(404, '专题清单不存在或无权修改');
  return getUserAlbumListDetail(db, uid, lid);
}

export async function deleteAlbumList(db, userId, listId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const res = await db.execute(
    'DELETE FROM album_list WHERE list_id = ? AND user_id = ?',
    [lid, uid]
  );
  if (res.affectedRows === 0) throw new ApiError(404, '专题清单不存在或无权删除');
  return { deleted: true, list_id: lid };
}

export async function addAlbumToList(db, userId, listId, albumId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const aid = cleanPositiveInt(albumId, '专辑 ID');
  await db.withTransaction(async tx => {
    await tx.query('CALL sp_add_album_to_list(?, ?, ?)', [uid, lid, aid]);
  });
  return getUserAlbumListDetail(db, uid, lid);
}

export async function removeAlbumFromList(db, userId, listId, albumId) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const aid = cleanPositiveInt(albumId, '专辑 ID');
  const res = await db.execute(
    `DELETE li FROM album_list_item li
     JOIN album_list l ON l.list_id = li.list_id
     WHERE li.list_id = ? AND l.user_id = ? AND li.album_id = ?`,
    [lid, uid, aid]
  );
  if (res.affectedRows === 0) throw new ApiError(404, '清单条目不存在或无权操作');
  return getUserAlbumListDetail(db, uid, lid);
}

export async function swapAlbumListItems(db, userId, listId, albumIdA, albumIdB) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const lid = cleanPositiveInt(listId, '专题清单 ID');
  const a = cleanPositiveInt(albumIdA, '专辑 A ID');
  const b = cleanPositiveInt(albumIdB, '专辑 B ID');
  await db.withTransaction(async tx => {
    await tx.query('CALL sp_swap_list_items(?, ?, ?, ?)', [uid, lid, a, b]);
  });
  return getUserAlbumListDetail(db, uid, lid);
}

// ============================================================================
// 组合统计、排行与筛选选项（全部原生 SQL 聚合与 CTE 去重）
// ============================================================================

export async function getUserStatsAndRankings(db, userId) {
  const uid = cleanPositiveInt(userId, '用户 ID');

  const [summaryRow, artistCountRow, bucketsRows, artistRankings, labelRankings, listRankings, filterArtists, filterLabels, filterLists] =
    await Promise.all([
      db.queryOne(
        `SELECT collection_count, listened_count, wish_count, rated_count,
                average_rating, fn_user_avg_rating(user_id) AS fn_avg_rating
         FROM v_user_stats WHERE user_id = ?`,
        [uid]
      ),
      db.queryOne(
        `SELECT COUNT(DISTINCT aa.artist_id) AS artist_count
         FROM collection_record c
         JOIN album_artist aa ON aa.album_id = c.album_id
         WHERE c.user_id = ?`,
        [uid]
      ),
      db.query(
        `SELECT
           SUM(CASE WHEN rating >= 0.0 AND rating < 2.0 THEN 1 ELSE 0 END) AS b0,
           SUM(CASE WHEN rating >= 2.0 AND rating < 4.0 THEN 1 ELSE 0 END) AS b1,
           SUM(CASE WHEN rating >= 4.0 AND rating < 6.0 THEN 1 ELSE 0 END) AS b2,
           SUM(CASE WHEN rating >= 6.0 AND rating < 8.0 THEN 1 ELSE 0 END) AS b3,
           SUM(CASE WHEN rating >= 8.0 AND rating < 9.0 THEN 1 ELSE 0 END) AS b4,
           SUM(CASE WHEN rating >= 9.0 AND rating <= 10.0 THEN 1 ELSE 0 END) AS b5
         FROM collection_record
         WHERE user_id = ? AND rating IS NOT NULL`,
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
           SUM(CASE WHEN c.status = 'listened' THEN 1 ELSE 0 END) AS listened,
           COUNT(c.rating) AS rated,
           ROUND(AVG(c.rating), 2) AS average
         FROM collection_record c
         JOIN participants p ON p.album_id = c.album_id
         JOIN artist ar ON ar.artist_id = p.artist_id
         WHERE c.user_id = ?
         GROUP BY ar.artist_id, ar.primary_name
         ORDER BY albums DESC, average DESC, ar.primary_name ASC
         LIMIT 50`,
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
           SUM(CASE WHEN c.status = 'listened' THEN 1 ELSE 0 END) AS listened,
           COUNT(c.rating) AS rated,
           ROUND(AVG(c.rating), 2) AS average
         FROM collection_record c
         JOIN album_labels_distinct ld ON ld.album_id = c.album_id
         JOIN record_label rl ON rl.label_id = ld.label_id
         WHERE c.user_id = ?
         GROUP BY rl.label_id, rl.name
         ORDER BY albums DESC, average DESC, rl.name ASC
         LIMIT 30`,
        [uid]
      ),
      listUserAlbumLists(db, uid),
      db.query(
        `SELECT DISTINCT ar.artist_id, ar.primary_name
         FROM collection_record c
         JOIN album_artist aa ON aa.album_id = c.album_id
         JOIN artist ar ON ar.artist_id = aa.artist_id
         WHERE c.user_id = ?
         ORDER BY ar.primary_name ASC`,
        [uid]
      ),
      db.query(
        `SELECT DISTINCT rl.label_id, rl.name
         FROM collection_record c
         JOIN album_label al ON al.album_id = c.album_id
         JOIN record_label rl ON rl.label_id = al.label_id
         WHERE c.user_id = ?
         ORDER BY rl.name ASC`,
        [uid]
      ),
      db.query(
        `SELECT list_id, name FROM album_list WHERE user_id = ? ORDER BY name ASC`,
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
  const b = bucketsRows?.[0] || {};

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

export async function importJsonBackupToDb(db, userId, backupJson) {
  const uid = cleanPositiveInt(userId, '用户 ID');
  const records = Array.isArray(backupJson?.records) ? backupJson.records : null;
  if (!records || records.length > 20000) {
    throw new ApiError(400, '不是受支持的唱片墙 JSON 备份格式');
  }

  let importedAlbums = 0;
  let importedCollections = 0;
  let skippedDeleted = 0;

  await db.withTransaction(async tx => {
    for (const rec of records) {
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
          'SELECT album_id FROM album WHERE external_source = ? AND external_id = ?',
          [extSource, extId]
        );
        if (existing) albumId = existing.album_id;
      }
      if (!albumId) {
        const inserted = await tx.execute(
          `INSERT INTO album (title, album_type, first_release_year, cover_url, description, external_source, external_id)
           VALUES (?, ?, ?, NULL, ?, ?, ?)`,
          [
            cleanRequiredStr(a.title, '专辑标题', 300),
            albumType,
            year,
            Array.isArray(a.titleAliases) && a.titleAliases.length ? `别名：${a.titleAliases.join(' / ')}` : null,
            extSource,
            extId
          ]
        );
        albumId = inserted.insertId;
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
          external_source: arExtSource,
          external_id: arExtId
        });
        await tx.execute(
          'INSERT IGNORE INTO album_artist (album_id, artist_id, role) VALUES (?, ?, ?)',
          [albumId, artistId, 'primary']
        );
      }

      const status = normalizeCollectionStatus(rec.status || 'wish');
      // 遵守数据库 CHECK 约束：wish 状态不可携带评分
      const rating = status === 'listened' ? cleanRating(rec.rating) : null;
      const review = cleanStr(rec.note ?? rec.review, 5000);
      await tx.query('CALL sp_set_collection(?, ?, ?, ?, ?)', [uid, albumId, status, rating, review]);
      importedCollections += 1;
    }
  });

  return { importedAlbums, importedCollections, skippedDeleted };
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
    schema: 'album_wall_mysql_3nf',
    collections,
    lists: listDetails
  };
}
