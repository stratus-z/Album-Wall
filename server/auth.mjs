import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { ApiError } from './musicbrainz.mjs';

const COOKIE_NAME = 'aw_session';
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashPassword(password) {
  const plain = String(password ?? '');
  if (plain.length < 4 || plain.length > 128) {
    throw new ApiError(400, '密码长度须为 4–128 位');
  }
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(plain, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const actual = scryptSync(String(password ?? ''), salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function getSecret(override) {
  return String(override || process.env.SESSION_SECRET || 'album-wall-dev-session-secret-change-me');
}

export function signSessionToken(user, { secret, now = Date.now() } = {}) {
  const payload = Buffer.from(JSON.stringify({
    uid: Number(user.user_id),
    username: String(user.username),
    exp: now + TOKEN_TTL_MS
  })).toString('base64url');
  const sig = createHmac('sha256', getSecret(secret)).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token, { secret, now = Date.now() } = {}) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = createHmac('sha256', getSecret(secret)).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!Number.isInteger(parsed.uid) || parsed.uid <= 0 || typeof parsed.exp !== 'number' || parsed.exp <= now) {
      return null;
    }
    return { userId: parsed.uid, username: String(parsed.username || '') };
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const result = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try { result[key] = decodeURIComponent(val); } catch { result[key] = val; }
  }
  return result;
}

export function extractSession(req, { secret } = {}) {
  const auth = String(req.headers.authorization || '');
  if (auth.startsWith('Bearer ')) {
    const parsed = verifySessionToken(auth.slice(7).trim(), { secret });
    if (parsed) return parsed;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[COOKIE_NAME]) {
    return verifySessionToken(cookies[COOKIE_NAME], { secret });
  }
  return null;
}

export function buildSessionCookie(token) {
  const maxAge = Math.floor(TOKEN_TTL_MS / 1000);
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

export function buildClearSessionCookie() {
  return `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export function validateUsername(value) {
  const username = String(value ?? '').trim();
  if (username.length < 2 || username.length > 64) {
    throw new ApiError(400, '用户名长度须为 2–64 个字符');
  }
  if (!/^[\p{L}\p{N}_.-]+$/u.test(username)) {
    throw new ApiError(400, '用户名仅支持中英文、数字、下划线、点或连字符');
  }
  return username;
}

export async function registerUser(db, { username, password }) {
  const cleanName = validateUsername(username);
  const hash = hashPassword(password);
  return db.queryOne(
    `INSERT INTO app_user (username, password_hash)
     VALUES ($1, $2)
     RETURNING user_id, username, created_at, updated_at`,
    [cleanName, hash]
  );
}

export async function authenticateUser(db, { username, password }) {
  const cleanName = String(username ?? '').trim();
  if (!cleanName || !password) throw new ApiError(400, '请输入用户名和密码');
  const row = await db.queryOne(
    `SELECT user_id, username, password_hash, created_at, updated_at
     FROM app_user WHERE username = $1`,
    [cleanName]
  );
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new ApiError(401, '用户名或密码不正确');
  }
  return {
    user_id: row.user_id,
    username: row.username,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

export async function getUserById(db, userId) {
  return db.queryOne(
    'SELECT user_id, username, created_at, updated_at FROM app_user WHERE user_id = $1',
    [userId]
  );
}

export async function updateUserProfile(db, userId, { username, currentPassword, newPassword }) {
  const existing = await db.queryOne(
    'SELECT user_id, username, password_hash FROM app_user WHERE user_id = $1',
    [userId]
  );
  if (!existing) throw new ApiError(404, '用户不存在');

  const nextUsername = username !== undefined && String(username).trim() !== ''
    ? validateUsername(username)
    : existing.username;

  let nextHash = existing.password_hash;
  if (newPassword !== undefined && String(newPassword) !== '') {
    if (!currentPassword || !verifyPassword(currentPassword, existing.password_hash)) {
      throw new ApiError(401, '修改密码时必须提供正确的当前密码');
    }
    nextHash = hashPassword(newPassword);
  }

  return db.queryOne(
    `UPDATE app_user
     SET username = $1, password_hash = $2
     WHERE user_id = $3
     RETURNING user_id, username, created_at, updated_at`,
    [nextUsername, nextHash, userId]
  );
}

export async function deleteUserAccount(db, userId, { password }) {
  const existing = await db.queryOne(
    'SELECT user_id, password_hash FROM app_user WHERE user_id = $1',
    [userId]
  );
  if (!existing) throw new ApiError(404, '用户不存在');
  if (!password || !verifyPassword(password, existing.password_hash)) {
    throw new ApiError(401, '密码验证未通过，已取消注销账号');
  }
  await db.execute('DELETE FROM app_user WHERE user_id = $1', [userId]);
  return { deleted: true, user_id: userId };
}
