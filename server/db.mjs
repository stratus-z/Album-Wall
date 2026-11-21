import { readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';
import { ApiError } from './musicbrainz.mjs';

export function dbConfigFromEnv(overrides = {}) {
  return {
    host: overrides.host ?? process.env.MYSQL_HOST ?? '127.0.0.1',
    port: Number(overrides.port ?? process.env.MYSQL_PORT ?? 3306),
    user: overrides.user ?? process.env.MYSQL_USER ?? 'root',
    password: overrides.password ?? process.env.MYSQL_PASSWORD ?? '',
    database: overrides.database ?? process.env.MYSQL_DATABASE ?? 'album_wall',
    charset: 'utf8mb4',
    decimalNumbers: true,
    dateStrings: true,
    waitForConnections: true,
    connectionLimit: Number(overrides.connectionLimit ?? 10),
    queueLimit: 0,
    multipleStatements: false
  };
}

// Parse MySQL SQL scripts supporting DELIMITER changes (e.g. triggers, procedures, functions).
export function splitSqlStatements(sqlText) {
  const lines = String(sqlText || '').replace(/\r\n/g, '\n').split('\n');
  let delimiter = ';';
  let buffer = '';
  const statements = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('--')) continue;
    const delimMatch = /^DELIMITER\s+(\S+)$/i.exec(trimmed);
    if (delimMatch) {
      if (buffer.trim()) {
        statements.push(buffer.trim());
        buffer = '';
      }
      delimiter = delimMatch[1];
      continue;
    }
    buffer += rawLine + '\n';
    if (delimiter === ';') {
      if (trimmed.endsWith(';')) {
        const stmt = buffer.trim().slice(0, -1).trim();
        if (stmt) statements.push(stmt);
        buffer = '';
      }
    } else if (trimmed.endsWith(delimiter)) {
      const idx = buffer.lastIndexOf(delimiter);
      const stmt = buffer.slice(0, idx).trim();
      if (stmt) statements.push(stmt);
      buffer = '';
    }
  }
  if (buffer.trim()) {
    const stmt = buffer.trim().endsWith(delimiter)
      ? buffer.trim().slice(0, -delimiter.length).trim()
      : buffer.trim();
    if (stmt) statements.push(stmt);
  }
  return statements;
}

export function mapMysqlError(error) {
  if (error instanceof ApiError) return error;
  const code = error?.errno || error?.code;
  const message = String(error?.sqlMessage || error?.message || '');

  if (code === 1644 || error?.sqlState === '45000') {
    return new ApiError(400, message || '业务规则校验未通过');
  }
  if (code === 1062 || code === 'ER_DUP_ENTRY') {
    if (message.includes('uq_app_user_username')) return new ApiError(409, '该用户名已被注册');
    if (message.includes('uq_list_user_name')) return new ApiError(409, '你已经创建过同名专题清单');
    if (message.includes('uq_list_item_order')) return new ApiError(409, '专题清单内展示顺序冲突');
    if (message.includes('album_list_item.PRIMARY')) return new ApiError(409, '该专辑已存在于此专题清单中');
    if (message.includes('album_song.PRIMARY')) return new ApiError(409, '该专辑的同一碟号与曲序位置已存在曲目');
    if (message.includes('album_artist.PRIMARY')) return new ApiError(409, '该艺人在此专辑的相同角色已存在');
    if (message.includes('album_label.PRIMARY')) return new ApiError(409, '该唱片公司在此专辑的相同角色已存在');
    if (message.includes('collection_record.PRIMARY')) return new ApiError(409, '该专辑已在你的收藏记录中');
    if (message.includes('uq_album_external')) return new ApiError(409, '该外部来源专辑已导入本地数据库');
    if (message.includes('uq_artist_external')) return new ApiError(409, '该外部来源艺人已存在');
    if (message.includes('uq_label_external')) return new ApiError(409, '该外部来源唱片公司已存在');
    if (message.includes('uq_song_external')) return new ApiError(409, '该外部来源歌曲作品已存在');
    return new ApiError(409, '数据唯一性约束冲突：记录已存在');
  }
  if (code === 1451 || code === 'ER_ROW_IS_REFERENCED_2') {
    if (message.includes('fk_cr_album')) return new ApiError(409, '该专辑已被用户收藏引用（外键 RESTRICT 保护），无法删除');
    if (message.includes('fk_ali_album')) return new ApiError(409, '该专辑已被专题清单引用（外键 RESTRICT 保护），无法删除');
    if (message.includes('fk_aa_artist')) return new ApiError(409, '该艺人仍关联有专辑资料（外键 RESTRICT 保护），无法删除');
    if (message.includes('fk_al_label')) return new ApiError(409, '该唱片公司仍关联有专辑资料（外键 RESTRICT 保护），无法删除');
    if (message.includes('fk_as_song')) return new ApiError(409, '该歌曲仍被专辑曲目表收录（外键 RESTRICT 保护），无法删除');
    return new ApiError(409, '该记录仍被其他业务数据引用（外键 RESTRICT 保护），无法直接删除');
  }
  if (code === 1452 || code === 'ER_NO_REFERENCED_ROW_2') {
    return new ApiError(404, '关联的目标记录不存在（外键校验失败）');
  }
  if (code === 3819 || code === 'ER_CHECK_CONSTRAINT_VIOLATED') {
    if (message.includes('chk_cr_status_consistency')) return new ApiError(400, '收藏状态约束冲突：想听（wish）状态不可评分且听过时间必须为空，听过状态必须有听过时间');
    if (message.includes('chk_cr_rating_range')) return new ApiError(400, '评分必须在 0.0 至 10.0 之间且以 0.5 为步进');
    if (message.includes('chk_album_year')) return new ApiError(400, '首发年份必须在 1000 至 2100 之间');
    if (message.includes('chk_album_type')) return new ApiError(400, '专辑类型必须为 album / ep / single / compilation / other');
    if (message.includes('chk_as_disc_pos') || message.includes('chk_as_track_pos')) return new ApiError(400, '碟号与曲序必须为正整数');
    if (message.includes('chk_as_duration_nonneg')) return new ApiError(400, '曲目时长不能为负数');
    if (message.includes('nonblank')) return new ApiError(400, '必填名称或标题不能为空白字符');
    if (message.includes('ext_pair')) return new ApiError(400, '外部来源与外部标识必须同时为空或同时非空');
    return new ApiError(400, '数据库 CHECK 约束校验未通过：' + message);
  }
  if (code === 'ECONNREFUSED' || code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_BAD_DB_ERROR') {
    return new ApiError(503, `数据库连接不可用（${code}）：请确认 MySQL 8.4 服务已启动并已执行建库脚本`);
  }
  return error;
}

export function createDatabase(configOverrides = {}) {
  const config = dbConfigFromEnv(configOverrides);
  const pool = mysql.createPool(config);

  async function query(sql, params = []) {
    try {
      const [rows] = await pool.query(sql, params);
      return rows;
    } catch (error) {
      throw mapMysqlError(error);
    }
  }

  async function queryOne(sql, params = []) {
    const rows = await query(sql, params);
    return Array.isArray(rows) ? (rows[0] ?? null) : null;
  }

  async function execute(sql, params = []) {
    try {
      const [result] = await pool.execute(sql, params);
      return result;
    } catch (error) {
      throw mapMysqlError(error);
    }
  }

  async function withTransaction(fn) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const tx = {
        async query(sql, params = []) {
          try {
            const [rows] = await conn.query(sql, params);
            return rows;
          } catch (error) {
            throw mapMysqlError(error);
          }
        },
        async queryOne(sql, params = []) {
          const rows = await tx.query(sql, params);
          return Array.isArray(rows) ? (rows[0] ?? null) : null;
        },
        async execute(sql, params = []) {
          try {
            const [result] = await conn.execute(sql, params);
            return result;
          } catch (error) {
            throw mapMysqlError(error);
          }
        },
        connection: conn
      };
      const value = await fn(tx);
      await conn.commit();
      return value;
    } catch (error) {
      try { await conn.rollback(); } catch { /* ignore rollback secondary error */ }
      throw mapMysqlError(error);
    } finally {
      conn.release();
    }
  }

  async function ping() {
    const row = await queryOne('SELECT VERSION() AS version, DATABASE() AS current_db');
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
      const row = await queryOne(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
      counts[table] = Number(row?.cnt || 0);
    }
    return {
      dbms: 'MySQL',
      version: info?.version || '',
      database: info?.current_db || config.database,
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

// Execute a raw SQL script file against MySQL (optionally without specifying database yet, e.g. 01_schema.sql).
export async function runSqlScriptFile(filePath, configOverrides = {}, { useDatabase = false } = {}) {
  const baseConfig = dbConfigFromEnv(configOverrides);
  const connConfig = {
    host: baseConfig.host,
    port: baseConfig.port,
    user: baseConfig.user,
    password: baseConfig.password,
    charset: 'utf8mb4',
    decimalNumbers: true,
    dateStrings: true,
    ...(useDatabase ? { database: baseConfig.database } : {})
  };
  const sqlText = await readFile(filePath, 'utf8');
  const targetDb = baseConfig.database;
  // Support running scripts against a custom test database name cleanly.
  const rewritten = targetDb && targetDb !== 'album_wall'
    ? sqlText
        .replace(/CREATE DATABASE IF NOT EXISTS album_wall/gi, `CREATE DATABASE IF NOT EXISTS \`${targetDb}\``)
        .replace(/USE album_wall;/gi, `USE \`${targetDb}\`;`)
    : sqlText;
  const statements = splitSqlStatements(rewritten);
  const conn = await mysql.createConnection(connConfig);
  const results = [];
  try {
    for (const stmt of statements) {
      try {
        const [rows] = await conn.query(stmt);
        results.push({ sql: stmt.slice(0, 120), rows });
      } catch (error) {
        // Ignore duplicate index errors when re-running 01_schema.sql idempotently
        if (error?.errno === 1061 && /^CREATE INDEX/i.test(stmt)) continue;
        throw error;
      }
    }
    return results;
  } finally {
    await conn.end();
  }
}
