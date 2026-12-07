import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { ApiError } from './musicbrainz.mjs';

// Parse PostgreSQL bigint (OID 20) and numeric (OID 1700) into JS numbers for clean JSON serialization.
pg.types.setTypeParser(20, val => (val === null ? null : Number(val)));
pg.types.setTypeParser(1700, val => (val === null ? null : Number(val)));

const { Pool, Client } = pg;

export function dbConfigFromEnv(overrides = {}) {
  const schema = String(overrides.schema ?? process.env.PGSCHEMA ?? 'album_wall').replace(/[^a-zA-Z0-9_]/g, '') || 'album_wall';
  return {
    host: overrides.host ?? process.env.PGHOST ?? '127.0.0.1',
    port: Number(overrides.port ?? process.env.PGPORT ?? 5432),
    user: overrides.user ?? process.env.PGUSER ?? 'postgres',
    password: overrides.password ?? process.env.PGPASSWORD ?? '',
    database: overrides.database ?? process.env.PGDATABASE ?? 'album_wall',
    schema,
    max: Number(overrides.max ?? 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    options: `-c search_path=${schema},public`
  };
}

export function mapPgError(error) {
  if (error instanceof ApiError) return error;
  const code = String(error?.code || '');
  const constraint = String(error?.constraint || '');
  const detail = String(error?.detail || '');
  const message = String(error?.message || '');

  // Stored procedure / parameter validation errors
  if (code === '22023' || code === 'P0001') {
    return new ApiError(400, message || '业务规则校验未通过');
  }

  // Unique constraint violations
  if (code === '23505') {
    if (constraint.includes('username')) return new ApiError(409, '该用户名已被注册');
    if (constraint.includes('uq_list_user_name')) return new ApiError(409, '你已经创建过同名专题清单');
    if (constraint.includes('album_list_item_order_unique')) return new ApiError(409, '专题清单内展示顺序冲突');
    if (constraint.includes('album_list_item_pkey')) return new ApiError(409, '该专辑已存在于此专题清单中');
    if (constraint.includes('album_song_pkey')) return new ApiError(409, '该专辑的同一碟号与曲序位置已存在曲目');
    if (constraint.includes('album_artist_pkey')) return new ApiError(409, '该艺人在此专辑的相同角色已存在');
    if (constraint.includes('album_label_pkey')) return new ApiError(409, '该唱片公司在此专辑的相同角色已存在');
    if (constraint.includes('collection_record_pkey')) return new ApiError(409, '该专辑已在你的收藏记录中');
    if (constraint.includes('uq_album_external')) return new ApiError(409, '该外部来源专辑已导入本地数据库');
    if (constraint.includes('uq_artist_external')) return new ApiError(409, '该外部来源艺人已存在');
    if (constraint.includes('uq_label_external')) return new ApiError(409, '该外部来源唱片公司已存在');
    if (constraint.includes('uq_song_external')) return new ApiError(409, '该外部来源歌曲作品已存在');
    return new ApiError(409, '数据唯一性约束冲突：记录已存在');
  }

  // Foreign key violations (distinguish RESTRICT on DELETE vs missing parent on INSERT/UPDATE)
  if (code === '23503') {
    const isDeleteRestrict = detail.includes('is still referenced') || message.includes('update or delete on table');
    if (isDeleteRestrict) {
      if (constraint.includes('collection_record_album_id')) return new ApiError(409, '该专辑已被用户收藏引用（外键 RESTRICT 保护），无法删除');
      if (constraint.includes('album_list_item_album_id')) return new ApiError(409, '该专辑已被专题清单引用（外键 RESTRICT 保护），无法删除');
      if (constraint.includes('album_artist_artist_id')) return new ApiError(409, '该艺人仍关联有专辑资料（外键 RESTRICT 保护），无法删除');
      if (constraint.includes('album_label_label_id')) return new ApiError(409, '该唱片公司仍关联有专辑资料（外键 RESTRICT 保护），无法删除');
      if (constraint.includes('album_song_song_id')) return new ApiError(409, '该歌曲仍被专辑曲目表收录（外键 RESTRICT 保护），无法删除');
      return new ApiError(409, '该记录仍被其他业务数据引用（外键 RESTRICT 保护），无法直接删除');
    }
    return new ApiError(404, '关联的目标记录不存在（外键校验失败）');
  }

  // CHECK constraint violations
  if (code === '23514') {
    if (constraint.includes('collection_status_consistency')) {
      return new ApiError(400, '收藏状态约束冲突：想听（wish）状态不可评分且听过时间必须为空，听过状态必须有听过时间');
    }
    if (constraint.includes('chk_cr_rating_range')) {
      return new ApiError(400, '评分必须在 0.0 至 10.0 之间且以 0.5 为步进');
    }
    if (constraint.includes('chk_album_year')) return new ApiError(400, '首发年份必须在 1000 至 2100 之间');
    if (constraint.includes('chk_album_type')) return new ApiError(400, '专辑类型必须为 album / ep / single / compilation / other');
    if (constraint.includes('chk_as_disc_pos') || constraint.includes('chk_as_track_pos')) return new ApiError(400, '碟号与曲序必须为正整数');
    if (constraint.includes('chk_as_duration_nonneg')) return new ApiError(400, '曲目时长不能为负数');
    if (constraint.includes('chk_artist_country') || constraint.includes('chk_label_country')) {
      return new ApiError(400, '国家/地区代码须为 2 位大写英文字母（如 CN、US、JP、GB）');
    }
    if (constraint.includes('ext_pair') || constraint.includes('ext_nonblank')) {
      return new ApiError(400, '外部来源与外部标识必须同时为空或同时非空且非空白');
    }
    return new ApiError(400, '数据库 CHECK 约束校验未通过：' + (constraint || message));
  }

  // Invalid numeric / text syntax
  if (code === '22P02') {
    return new ApiError(400, '输入参数数据类型格式不正确');
  }

  // Connection / auth / missing DB errors
  if (code === 'ECONNREFUSED' || code === '28P01' || code === '3D000' || code === '42P01') {
    return new ApiError(503, `PostgreSQL 数据库不可用（${code}）：请确认 PostgreSQL 16/17 服务已启动、.env 密码正确并已运行 npm.cmd run db:init`);
  }

  return error;
}

export function createDatabase(configOverrides = {}) {
  const config = dbConfigFromEnv(configOverrides);
  const pool = new Pool(config);
  pool.on('error', err => {
    console.warn('[pg-pool]', err.message);
  });

  async function query(sql, params = []) {
    try {
      const res = await pool.query(sql, params);
      return res.rows;
    } catch (error) {
      throw mapPgError(error);
    }
  }

  async function queryOne(sql, params = []) {
    const rows = await query(sql, params);
    return rows[0] ?? null;
  }

  async function execute(sql, params = []) {
    try {
      const res = await pool.query(sql, params);
      return { rowCount: res.rowCount ?? 0, rows: res.rows };
    } catch (error) {
      throw mapPgError(error);
    }
  }

  async function withTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tx = {
        async query(sql, params = []) {
          try {
            const res = await client.query(sql, params);
            return res.rows;
          } catch (error) {
            throw mapPgError(error);
          }
        },
        async queryOne(sql, params = []) {
          const rows = await tx.query(sql, params);
          return rows[0] ?? null;
        },
        async execute(sql, params = []) {
          try {
            const res = await client.query(sql, params);
            return { rowCount: res.rowCount ?? 0, rows: res.rows };
          } catch (error) {
            throw mapPgError(error);
          }
        },
        client
      };
      const value = await fn(tx);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* ignore secondary rollback error */ }
      throw mapPgError(error);
    } finally {
      client.release();
    }
  }

  async function ping() {
    const row = await queryOne(
      'SELECT version() AS full_version, current_setting(\'server_version\') AS version, current_database() AS current_db, current_schema() AS current_schema'
    );
    return row;
  }

  async function schemaOverview() {
    const info = await ping();
    const tables = [
      'app_user', 'artist', 'album', 'record_label', 'song', 'album_list',
      'album_artist', 'album_label', 'album_song', 'collection_record', 'album_list_item',
      'collection_history'
    ];
    const counts = {};
    for (const table of tables) {
      const row = await queryOne(`SELECT COUNT(*)::bigint AS cnt FROM ${config.schema}.${table}`);
      counts[table] = Number(row?.cnt || 0);
    }
    return {
      dbms: 'PostgreSQL',
      version: info?.version || '',
      fullVersion: info?.full_version || '',
      database: info?.current_db || config.database,
      schema: info?.current_schema || config.schema,
      entityCount: 6,
      businessTableCount: 11,
      auditTableCount: 1,
      counts
    };
  }

  async function close() {
    await pool.end();
  }

  return { config, pool, query, queryOne, execute, withTransaction, ping, schemaOverview, close };
}

export async function ensureDatabaseExists(configOverrides = {}) {
  const cfg = dbConfigFromEnv(configOverrides);
  const dbName = cfg.database;
  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error(`非法数据库名称：${dbName}`);
  }
  const adminClient = new Client({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: 'postgres'
  });
  await adminClient.connect();
  try {
    const exists = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (exists.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE "${dbName}" ENCODING 'UTF8'`);
      return { created: true, database: dbName };
    }
    return { created: false, database: dbName };
  } finally {
    await adminClient.end();
  }
}

export async function runSqlScriptFile(filePath, configOverrides = {}) {
  const cfg = dbConfigFromEnv(configOverrides);
  const sqlText = await readFile(filePath, 'utf8');
  const client = new Client({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    options: cfg.options
  });
  await client.connect();
  try {
    const res = await client.query(sqlText);
    return Array.isArray(res) ? res : [res];
  } finally {
    await client.end();
  }
}
