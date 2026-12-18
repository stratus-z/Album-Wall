const configuredOrigin = new URLSearchParams(globalThis.location?.search || '').get('apiOrigin') || '';
const API_ORIGIN = /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(configuredOrigin) ? configuredOrigin : '';

export function apiUrl(path) {
  return API_ORIGIN ? API_ORIGIN + path : path;
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(apiUrl(path), {
    credentials: 'same-origin',
    ...options,
    headers,
    body: options.body !== undefined && typeof options.body !== 'string' ? JSON.stringify(options.body) : options.body
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  if (!response.ok) {
    const error = new Error(data.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function toQuery(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const str = sp.toString();
  return str ? `?${str}` : '';
}

export const catalogApi = {
  search({ query, field, kind = 'studio', offset = 0, signal }) {
    const params = new URLSearchParams({ q: query, field, kind, offset: String(offset), limit: '20' });
    return request(`/api/search?${params}`, { signal });
  }
};

export const authApi = {
  me: () => request('/api/auth/me'),
  login: (username, password) => request('/api/auth/login', { method: 'POST', body: { username, password } }),
  register: (username, password) => request('/api/auth/register', { method: 'POST', body: { username, password } }),
  updateMe: payload => request('/api/auth/me', { method: 'PUT', body: payload }),
  deleteMe: password => request('/api/auth/me', { method: 'DELETE', body: { password } }),
  logout: () => request('/api/auth/logout', { method: 'POST' })
};

export const dbApi = {
  status: () => request('/api/db/status'),
  config: () => request('/api/config'),
  importBackup: data => request('/api/backup/import', { method: 'POST', body: data }),
  importBuiltinBackup: () => request('/api/backup/import-builtin', { method: 'POST' }),
  exportBackup: () => request('/api/backup/export')
};

export const collectionApi = {
  list: (filters = {}) => request(`/api/collections${toQuery(filters)}`),
  upsert: (albumId, payload) => request(`/api/collections/${albumId}`, { method: 'PUT', body: payload }),
  remove: albumId => request(`/api/collections/${albumId}`, { method: 'DELETE' }),
  history: (limit = 50) => request(`/api/collections/history?limit=${limit}`),
  stats: () => request('/api/stats')
};

export const albumApi = {
  list: (filters = {}) => request(`/api/albums${toQuery(filters)}`),
  get: albumId => request(`/api/albums/${albumId}`),
  create: payload => request('/api/albums', { method: 'POST', body: payload }),
  importExternal: (album, collection = null, fetchDetails = true) =>
    request('/api/albums/import', { method: 'POST', body: { album, collection, fetchDetails } }),
  update: (albumId, payload) => request(`/api/albums/${albumId}`, { method: 'PUT', body: payload }),
  remove: albumId => request(`/api/albums/${albumId}`, { method: 'DELETE' }),
  addArtist: (albumId, payload) => request(`/api/albums/${albumId}/artists`, { method: 'POST', body: payload }),
  removeArtist: (albumId, artistId, role) =>
    request(`/api/albums/${albumId}/artists/${artistId}${toQuery({ role })}`, { method: 'DELETE' }),
  addLabel: (albumId, payload) => request(`/api/albums/${albumId}/labels`, { method: 'POST', body: payload }),
  removeLabel: (albumId, labelId, role) =>
    request(`/api/albums/${albumId}/labels/${labelId}${toQuery({ role })}`, { method: 'DELETE' }),
  addTrack: (albumId, payload) => request(`/api/albums/${albumId}/tracks`, { method: 'POST', body: payload }),
  updateTrack: (albumId, discNo, trackNo, payload) =>
    request(`/api/albums/${albumId}/tracks/${discNo}/${trackNo}`, { method: 'PUT', body: payload }),
  removeTrack: (albumId, discNo, trackNo) =>
    request(`/api/albums/${albumId}/tracks/${discNo}/${trackNo}`, { method: 'DELETE' })
};

function listQuery(input) {
  return typeof input === 'string' ? toQuery({ q: input }) : toQuery(input || {});
}

export const artistApi = {
  list: (params = '') => request(`/api/artists${listQuery(params)}`),
  get: id => request(`/api/artists/${id}`),
  create: payload => request('/api/artists', { method: 'POST', body: payload }),
  update: (id, payload) => request(`/api/artists/${id}`, { method: 'PUT', body: payload }),
  remove: id => request(`/api/artists/${id}`, { method: 'DELETE' })
};

export const labelApi = {
  list: (params = '') => request(`/api/labels${listQuery(params)}`),
  get: id => request(`/api/labels/${id}`),
  create: payload => request('/api/labels', { method: 'POST', body: payload }),
  update: (id, payload) => request(`/api/labels/${id}`, { method: 'PUT', body: payload }),
  remove: id => request(`/api/labels/${id}`, { method: 'DELETE' })
};

export const songApi = {
  list: (params = '') => request(`/api/songs${listQuery(params)}`),
  get: id => request(`/api/songs/${id}`),
  create: payload => request('/api/songs', { method: 'POST', body: payload }),
  update: (id, payload) => request(`/api/songs/${id}`, { method: 'PUT', body: payload }),
  remove: id => request(`/api/songs/${id}`, { method: 'DELETE' })
};

export const listApi = {
  list: () => request('/api/lists'),
  get: id => request(`/api/lists/${id}`),
  create: payload => request('/api/lists', { method: 'POST', body: payload }),
  update: (id, payload) => request(`/api/lists/${id}`, { method: 'PUT', body: payload }),
  remove: id => request(`/api/lists/${id}`, { method: 'DELETE' }),
  addItem: (listId, albumId) => request(`/api/lists/${listId}/items`, { method: 'POST', body: { album_id: albumId } }),
  removeItem: (listId, albumId) => request(`/api/lists/${listId}/items/${albumId}`, { method: 'DELETE' }),
  swap: (listId, albumIdA, albumIdB) =>
    request(`/api/lists/${listId}/swap`, { method: 'POST', body: { album_id_a: albumIdA, album_id_b: albumIdB } })
};
