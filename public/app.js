import {
  albumApi,
  artistApi,
  authApi,
  catalogApi,
  collectionApi,
  dbApi,
  labelApi,
  listApi,
  songApi
} from './api.js';
import { createWall, coverUrl } from './wall.js';
import { attachCoverImages, setCoverImage } from './cover-loader.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const PLACEHOLDER = new URL('./cover-placeholder.svg', import.meta.url).href;

const esc = value =>
  String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function formatDuration(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(Number(sec))) return '—';
  const total = Math.max(0, Math.round(Number(sec)));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatAlbumType(type) {
  return { album: '录音室专辑', ep: '迷你专辑', single: '单曲', compilation: '精选/合辑', other: '其他' }[type] || type || '录音室专辑';
}

function formatArtistRole(role) {
  return { primary: '主要艺人', featured: '客串', producer: '制作人' }[role] || role || '主要艺人';
}

function formatLabelRole(role) {
  return { release: '发行', production: '制作' }[role] || role || '发行';
}

function formatSourceLabel(src) {
  return { musicbrainz: 'MusicBrainz', apple: 'Apple Music', local: '本地' }[src] || src || '本地';
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 3600);
}

function createDefaultCollectionFilters(status = 'all') {
  return {
    status,
    artistId: '',
    labelId: '',
    listId: '',
    minRating: '',
    yearFrom: '',
    yearTo: '',
    q: '',
    sort: 'recent'
  };
}

function createDefaultDisplayFilters() {
  return {
    status: 'all',
    artistId: '',
    labelId: '',
    listId: '',
    minRating: '',
    maxRating: '',
    includeUnrated: false,
    yearFrom: '',
    yearTo: '',
    q: ''
  };
}

function createDefaultPanelFilters() {
  return {
    status: 'all',
    artistId: '',
    labelId: '',
    listId: '',
    minRating: '0',
    maxRating: '10',
    includeUnrated: true,
    yearFrom: '',
    yearTo: '',
    q: ''
  };
}

function createDefaultCatalogSort() {
  return {
    albums: { by: 'id', dir: 'desc' },
    artists: { by: 'albums', dir: 'desc' },
    labels: { by: 'albums', dir: 'desc' },
    songs: { by: 'appearances', dir: 'desc' }
  };
}

function createDefaultSearchState() {
  return { phase: 'idle', items: [], total: 0, nextOffset: 0, query: '', field: 'all', kind: 'studio', error: '' };
}

const state = {
  user: null,
  dbOnline: true,
  dbError: '',
  view: 'home',
  discoverMode: 'external', // 'external' | 'local'
  catalogTab: 'albums',     // 'albums' | 'artists' | 'labels' | 'songs'
  catalogQuery: '',
  catalogSort: createDefaultCatalogSort(),
  // Collection view filters
  filters: createDefaultCollectionFilters(),
  // Wall display filters (kept independent yet syncable via "展示筛选结果")
  displayFilters: createDefaultDisplayFilters(),
  // Dual-thumb range filter panel
  panelFilters: createDefaultPanelFilters(),
  rankingMetric: 'albums',
  // Loaded server data
  stats: null,
  collections: [],
  filteredCollections: [],
  localAlbums: [],
  lists: [],
  activeListId: null,
  activeListDetail: null,
  history: [],
  catalogItems: [],
  allSongs: [],
  // External search state
  discoveryQuery: '',
  search: createDefaultSearchState(),
  requestId: 0,
  renderSeq: 0,
  controller: null,
  // Interactive state
  quickRatingAlbumId: null,
  editingDetail: null,
  authMode: 'login',
  entityModal: null
};

let activeRangeControl = null;
let searchDebounce = null;
const welcomeWall = createWall($('#welcomeCanvas'), { welcome: true });
const displayWall = createWall($('#displayCanvas'));

function syncFilterControlsToState() {
  const setVal = (sel, val) => { const el = $(sel); if (el) el.value = val; };
  setVal('#searchInput', state.filters.q);
  setVal('#searchField', 'all');
  setVal('#searchKind', 'studio');
  setVal('#artistFilter', state.filters.artistId);
  setVal('#labelFilter', state.filters.labelId);
  setVal('#listFilter', state.filters.listId);
  setVal('#ratingFilter', state.filters.minRating);
  setVal('#yearFromFilter', state.filters.yearFrom);
  setVal('#yearToFilter', state.filters.yearTo);
  setVal('#sortSelect', state.filters.sort);

  setVal('#wallStatusFilter', state.displayFilters.status);
  setVal('#wallArtistFilter', state.displayFilters.artistId);
  setVal('#wallLabelFilter', state.displayFilters.labelId);
  setVal('#wallListFilter', state.displayFilters.listId);
  setVal('#wallRatingFilter', state.displayFilters.minRating);
  setVal('#wallYearFrom', state.displayFilters.yearFrom);
  setVal('#wallYearTo', state.displayFilters.yearTo);
  setVal('#wallQueryFilter', state.displayFilters.q);

  setVal('#panelStatusFilter', state.panelFilters.status);
  setVal('#panelArtistFilter', state.panelFilters.artistId);
  setVal('#panelLabelFilter', state.panelFilters.labelId);
  setVal('#panelListFilter', state.panelFilters.listId);
  setVal('#panelYearFrom', state.panelFilters.yearFrom);
  setVal('#panelYearTo', state.panelFilters.yearTo);
  setVal('#panelQueryFilter', state.panelFilters.q);
  setVal('#filterMinRating', state.panelFilters.minRating);
  setVal('#filterMaxRating', state.panelFilters.maxRating);
  const unratedEl = $('#filterIncludeUnrated');
  if (unratedEl) unratedEl.checked = state.panelFilters.includeUnrated;

  setVal('#rankingMetric', state.rankingMetric);
  setVal('#catalogSearchInput', state.catalogQuery);
}

function resetAllFilters({ preserveDisplayFilters = false, resetCatalogSort = false } = {}) {
  clearTimeout(searchDebounce);
  cancelSearch();
  state.filters = createDefaultCollectionFilters();
  if (!preserveDisplayFilters) {
    state.displayFilters = createDefaultDisplayFilters();
  }
  state.panelFilters = createDefaultPanelFilters();
  state.rankingMetric = 'albums';
  state.catalogQuery = '';
  if (resetCatalogSort) {
    state.catalogSort = createDefaultCatalogSort();
  }
  state.discoverMode = 'external';
  state.discoveryQuery = '';
  state.search = createDefaultSearchState();
  state.quickRatingAlbumId = null;
  syncFilterControlsToState();
}

function resetStateForAccountSwitch() {
  resetAllFilters({ preserveDisplayFilters: false, resetCatalogSort: true });
  state.catalogTab = 'albums';
  state.stats = null;
  state.collections = [];
  state.filteredCollections = [];
  state.lists = [];
  state.activeListId = null;
  state.activeListDetail = null;
  state.history = [];
  state.editingDetail = null;
  populateFilterDropdowns({ artists: [], labels: [], lists: [] });
}

// ============================================================================
// Auth & DB Status Helpers
// ============================================================================

function updateAuthUI() {
  const user = state.user;
  $('#authBtn').textContent = user ? `${user.username} · 切换账号` : '未登录 · 登录';
  $('#sidebarUser').textContent = user ? user.username : '未登录';
  $('#sidebarAvatar').textContent = user ? user.username.slice(0, 1).toUpperCase() : '◉';
  $('#welcomeAuthBtn').hidden = Boolean(user);
  $('#authSignedInBox').hidden = !user;
  if (user) {
    $('#authCurrentName').textContent = user.username;
    $('#authCurrentId').textContent = String(user.user_id);
    if ($('#profileNewUsername')) $('#profileNewUsername').value = user.username;
    if ($('#profileCurrentPassword')) $('#profileCurrentPassword').value = '';
    if ($('#profileNewPassword')) $('#profileNewPassword').value = '';
    if ($('#profileError')) $('#profileError').hidden = true;
  }
}

async function checkDbStatus() {
  try {
    const status = await dbApi.status();
    state.dbOnline = true;
    state.dbError = '';
    $('#dbStatusPill').classList.remove('offline');
    $('#dbStatusLabel').textContent = `PostgreSQL ${status.version.split(' ')[0] || '17'}`;
    $('#sidebarDbState').textContent = `${status.database}.${status.schema || 'album_wall'} · ${status.counts.album} 专辑`;
    $('#storageWarning').hidden = true;
    return status;
  } catch (error) {
    state.dbOnline = false;
    state.dbError = error.message;
    $('#dbStatusPill').classList.add('offline');
    $('#dbStatusLabel').textContent = '数据库未连接';
    $('#sidebarDbState').textContent = 'PostgreSQL 离线';
    $('#storageWarning').hidden = false;
    $('#storageWarning').textContent = `数据库连接失败：${error.message}。请确认本地 PostgreSQL 服务已启动、.env 密码正确并运行 npm.cmd run db:init`;
    return null;
  }
}

async function refreshSession() {
  try {
    const res = await authApi.me();
    state.user = res.authenticated ? res.user : null;
  } catch {
    state.user = null;
  }
  updateAuthUI();
}

async function refreshStats() {
  if (!state.user) {
    state.stats = null;
    $('#statTotal').textContent = '0';
    $('#statPlayed').textContent = '0';
    $('#statPercent').textContent = '0%';
    $('#statRating').textContent = '—';
    $('#statRatedNote').textContent = '/ 10';
    $('#statArtists').textContent = '0';
    return null;
  }
  try {
    const stats = await collectionApi.stats();
    state.stats = stats;
    const s = stats.summary;
    $('#statTotal').textContent = s.total;
    $('#statPlayed').textContent = s.listened;
    $('#statPercent').textContent = `${s.percent}%`;
    $('#statRating').textContent = s.average !== null ? Number(s.average).toFixed(1) : '—';
    $('#statRatedNote').textContent = `/ 10（${s.rated} 张已评）`;
    $('#statArtists').textContent = s.artists;
    populateFilterDropdowns(stats.filters);
    return stats;
  } catch (error) {
    toast('统计加载失败：' + error.message);
    return null;
  }
}

function fillSelect(selector, items, idKey, labelKey, placeholder, selectedValue) {
  const el = $(selector);
  if (!el) return '';
  const options = `<option value="">${placeholder}</option>` +
    items.map(it => `<option value="${esc(it[idKey])}">${esc(it[labelKey])}</option>`).join('');
  el.innerHTML = options;
  const valStr = String(selectedValue ?? '');
  const exists = items.some(it => String(it[idKey]) === valStr);
  el.value = exists ? valStr : '';
  return el.value;
}

function populateFilterDropdowns(filters) {
  if (!filters) return;
  state.filters.artistId = fillSelect('#artistFilter', filters.artists, 'artist_id', 'primary_name', '所有艺人', state.filters.artistId);
  state.filters.labelId = fillSelect('#labelFilter', filters.labels, 'label_id', 'name', '所有厂牌', state.filters.labelId);
  state.filters.listId = fillSelect('#listFilter', filters.lists, 'list_id', 'name', '全部清单', state.filters.listId);

  state.displayFilters.artistId = fillSelect('#wallArtistFilter', filters.artists, 'artist_id', 'primary_name', '所有艺人', state.displayFilters.artistId);
  state.displayFilters.labelId = fillSelect('#wallLabelFilter', filters.labels, 'label_id', 'name', '所有厂牌', state.displayFilters.labelId);
  state.displayFilters.listId = fillSelect('#wallListFilter', filters.lists, 'list_id', 'name', '全部清单', state.displayFilters.listId);

  state.panelFilters.artistId = fillSelect('#panelArtistFilter', filters.artists, 'artist_id', 'primary_name', '所有艺人', state.panelFilters.artistId);
  state.panelFilters.labelId = fillSelect('#panelLabelFilter', filters.labels, 'label_id', 'name', '所有厂牌', state.panelFilters.labelId);
  state.panelFilters.listId = fillSelect('#panelListFilter', filters.lists, 'list_id', 'name', '全部清单', state.panelFilters.listId);
}

// ============================================================================
// Album Cards (Local DB Albums & External Search Results)
// ============================================================================

function dbAlbumCard(item, { showQuickActions = true } = {}) {
  const albumId = item.album_id;
  const status = item.status ?? item.my_status ?? null;
  const rating = item.rating ?? item.my_rating ?? null;
  const artistText = item.artist_names || '未知艺人';
  const yearText = item.first_release_year || '年份未知';
  const coverSrc = coverUrl(item);

  return `
    <article class="album-card">
      <button class="cover-wrap cover-button" data-open-db="${albumId}" aria-label="查看 ${esc(item.title)}">
        <img class="cover" src="${esc(PLACEHOLDER)}" data-cover="${esc(coverSrc)}" alt="${esc(item.title)} 封面" loading="lazy">
        ${status === 'listened' ? '<span class="played-dot" title="已听过">✓</span>' : ''}
        <span class="quick">${status ? '编辑收藏与曲目' : '查看专辑详情'}</span>
      </button>
      <div class="album-title" title="${esc(item.title)}">${esc(item.title)}</div>
      <div class="album-artist" title="${esc(artistText)}">${esc(artistText)}</div>
      <div class="card-meta">
        <span>${esc(yearText)}</span><span>·</span>
        ${rating !== null && rating !== undefined
          ? `<span class="star">★ ${Number(rating).toFixed(1)}</span>`
          : `<span>${esc(status === 'listened' ? '听过 · 未评分' : status === 'wish' ? '想听' : (item.album_type || 'album'))}</span>`}
        ${item.track_count ? `<span>· ${item.track_count}首</span>` : ''}
      </div>
      ${showQuickActions ? `
        <div class="listening-actions" role="group" aria-label="${esc(item.title)} 聆听状态">
          <button class="listen-action" data-db-mark="${albumId}" data-mark-status="wish" aria-pressed="${status === 'wish'}">♡ 想听</button>
          <button class="listen-action" data-db-mark="${albumId}" data-mark-status="listened" aria-pressed="${status === 'listened'}">✓ 听过</button>
        </div>
        ${status === 'listened' && state.quickRatingAlbumId === albumId ? `
          <div class="quick-rating">
            <label for="quick-rating-${albumId}">★ 评分</label>
            <div class="rating-slider">
              <input id="quick-rating-${albumId}" type="range" min="0" max="10" step="0.5" value="${rating ?? 8}" data-db-rate="${albumId}">
              <output data-rate-preview="${albumId}">${rating === null ? '8.0' : Number(rating).toFixed(1)}</output>
            </div>
            <button type="button" data-rate-close aria-label="关闭快速评分">×</button>
          </div>
        ` : ''}
      ` : ''}
    </article>`;
}

function externalAlbumCard(album, index) {
  const coverSrc = coverUrl(album);
  return `
    <article class="album-card">
      <button class="cover-wrap cover-button" data-ext-import="${index}" data-ext-status="" aria-label="导入 ${esc(album.title)}">
        <img class="cover" src="${esc(PLACEHOLDER)}" data-cover="${esc(coverSrc)}" alt="${esc(album.title)} 封面" loading="lazy">
        <span class="quick">导入到曲库</span>
      </button>
      <div class="album-title" title="${esc(album.title)}">${esc(album.title)}</div>
      <div class="album-artist" title="${esc(album.artist)}">${esc(album.artist)}</div>
      <div class="card-meta"><span>${esc(album.year || '年份未知')}</span><span>·</span><span>${esc(album.source === 'apple' ? 'Apple' : 'MusicBrainz')}</span></div>
      <div class="listening-actions" role="group">
        <button class="listen-action" data-ext-import="${index}" data-ext-status="wish">♡ 导入并想听</button>
        <button class="listen-action" data-ext-import="${index}" data-ext-status="listened">✓ 导入并听过</button>
      </div>
    </article>`;
}

function bindGrid(root = $('#albumGrid')) {
  if (!root) return;
  attachCoverImages(root);

  root.querySelectorAll('[data-open-db]').forEach(btn =>
    btn.addEventListener('click', () => openAlbumModal(Number(btn.dataset.openDb)))
  );

  root.querySelectorAll('[data-db-mark]').forEach(btn =>
    btn.addEventListener('click', () => quickMarkDbAlbum(Number(btn.dataset.dbMark), btn.dataset.markStatus))
  );

  root.querySelectorAll('[data-db-rate]').forEach(slider => {
    const syncVisual = () => {
      const val = Number(slider.value);
      const output = root.querySelector(`[data-rate-preview="${slider.dataset.dbRate}"]`);
      if (output) output.textContent = val.toFixed(1);
      slider.style.setProperty('--rating-progress', `${val * 10}%`);
    };
    slider.addEventListener('input', syncVisual);
    slider.addEventListener('change', () => quickRateDbAlbum(Number(slider.dataset.dbRate), Number(slider.value)));
    syncVisual();
  });

  root.querySelectorAll('[data-rate-close]').forEach(btn =>
    btn.addEventListener('click', () => { state.quickRatingAlbumId = null; renderCurrentView(); })
  );

  root.querySelectorAll('[data-ext-import]').forEach(btn =>
    btn.addEventListener('click', () => importExternalResult(Number(btn.dataset.extImport), btn.dataset.extStatus))
  );

  root.querySelectorAll('[data-discover]').forEach(btn =>
    btn.addEventListener('click', () => setView('discover'))
  );

  root.querySelectorAll('[data-suggestion]').forEach(btn =>
    btn.addEventListener('click', () => {
      $('#searchInput').value = btn.dataset.suggestion;
      $('#searchField').value = 'artist';
      runExternalSearch(false);
    })
  );

  root.querySelector('#retryBtn')?.addEventListener('click', () => runExternalSearch(state.search.items.length > 0));
}

function findKnownCollectionRecord(albumId) {
  const sources =
    state.view === 'filters'
      ? [state.filteredCollections, state.collections, state.localAlbums]
      : state.view === 'discover'
        ? [state.localAlbums, state.collections, state.filteredCollections]
        : [state.collections, state.filteredCollections, state.localAlbums];

  for (const list of sources) {
    const item = list.find(x => x.album_id === albumId);
    if (!item) continue;
    const status = item.status ?? item.my_status ?? null;
    if (!status) return null;
    return {
      status,
      rating: item.rating ?? item.my_rating ?? null,
      review: item.review ?? item.my_review ?? null
    };
  }
  return null;
}

async function quickMarkDbAlbum(albumId, status) {
  if (!state.user) { openAuthModal(); toast('请先登录账号后再维护个人收藏'); return; }
  const existing = findKnownCollectionRecord(albumId);
  if (existing && existing.status === status) {
    if (status === 'listened') {
      state.quickRatingAlbumId = albumId;
      renderCurrentView();
    }
    return;
  }
  try {
    // 遵守数据库规则：wish 状态 rating 必须为 null；listened 保留原评分或 null
    const rating = status === 'wish' ? null : (existing?.rating ?? null);
    const review = existing?.review ?? null;
    await collectionApi.upsert(albumId, { status, rating, review });
    state.quickRatingAlbumId = status === 'listened' ? albumId : null;
    toast(status === 'wish' ? '已标记为想听' : '已标记为听过');
    await Promise.all([refreshStats(), renderCurrentView()]);
  } catch (error) {
    toast('操作失败：' + error.message);
  }
}

async function quickRateDbAlbum(albumId, rating) {
  if (!state.user) return;
  const existing = findKnownCollectionRecord(albumId);
  try {
    await collectionApi.upsert(albumId, { status: 'listened', rating, review: existing?.review ?? null });
    state.quickRatingAlbumId = null;
    toast(`已保存评分 ${rating.toFixed(1)} / 10`);
    await Promise.all([refreshStats(), renderCurrentView()]);
  } catch (error) {
    toast('评分保存失败：' + error.message);
  }
}

async function importExternalResult(index, desiredStatus) {
  if (!state.user) { openAuthModal(); toast('请先登录账号后再导入专辑至本地数据库'); return; }
  const album = state.search.items[index];
  if (!album) return;
  toast(`正在获取《${album.title}》信息并导入…`);
  try {
    const collectionIntent = desiredStatus ? { status: desiredStatus, rating: null, review: null } : null;
    const res = await albumApi.importExternal(album, collectionIntent, true);
    const trackCount = res.album.tracks?.length || 0;
    const labelCount = res.album.labels?.length || 0;
    toast(
      `${res.imported ? '已导入' : '曲库中已存在'}《${res.album.title}》（${trackCount} 首曲目 · ${labelCount} 家唱片公司）` +
      (desiredStatus ? ` · 已加入${desiredStatus === 'wish' ? '想听' : '听过'}` : '')
    );
    await Promise.all([refreshStats(), checkDbStatus()]);
    if (!desiredStatus) {
      await openAlbumModal(res.album.album_id);
    } else if (desiredStatus === 'listened') {
      state.quickRatingAlbumId = res.album.album_id;
    }
  } catch (error) {
    toast('导入失败：' + error.message);
  }
}

// ============================================================================
// Views Rendering
// ============================================================================

async function renderWelcome() {
  const seq = ++state.renderSeq;
  await refreshStats();
  if (seq !== state.renderSeq) return;
  let albums = [];
  if (state.user) {
    try {
      const res = await collectionApi.list({ sort: 'rating' });
      if (seq !== state.renderSeq) return;
      state.collections = res.items || [];
      albums = state.collections;
    } catch { albums = []; }
  } else {
    try {
      const res = await albumApi.list({ limit: 40 });
      if (seq !== state.renderSeq) return;
      albums = res.items || [];
    } catch { albums = []; }
  }
  if (seq !== state.renderSeq) return;
  welcomeWall.setAlbums(albums);
  $('#welcomeCaption').textContent = state.user
    ? `${state.user.username} 的收藏 · ${albums.length} 张唱片`
    : (albums.length ? `本地曲库预览 · ${albums.length} 张专辑` : '登录后开始收集唱片');
  welcomeWall.show(albums.length > 0);
}

async function renderLibrary() {
  const seq = ++state.renderSeq;
  if (!state.user) {
    $('#loginGate').hidden = false;
    $('#librarySection').hidden = true;
    return;
  }
  $('#loginGate').hidden = true;
  $('#librarySection').hidden = false;
  await refreshStats();
  if (seq !== state.renderSeq) return;

  // Sync filter inputs
  $$('#filterRow [data-status]').forEach(btn => {
    const active = btn.dataset.status === state.filters.status;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  $('#ratingFilter').value = state.filters.minRating;
  $('#yearFromFilter').value = state.filters.yearFrom;
  $('#yearToFilter').value = state.filters.yearTo;
  $('#sortSelect').value = state.filters.sort;

  try {
    const res = await collectionApi.list(state.filters);
    if (seq !== state.renderSeq) return;
    state.collections = res.items || [];
    $('#resultCount').textContent = `${state.collections.length} 张`;
    $('#pagination').hidden = true;
    if (!state.collections.length && !hasActiveCollectionFilters()) {
      $('#albumGrid').innerHTML = `
        <div class="empty onboarding">
          <img src="${esc(PLACEHOLDER)}" alt="" class="empty-record">
          <h2>还没有收藏唱片</h2>
          <p>去“发现与导入”搜索喜爱的唱片，或点击右上角“数据库与备份”导入备份。</p>
          <div class="button-row center-row">
            <button class="primary" data-discover>发现并导入唱片 ↗</button>
          </div>
        </div>`;
    } else if (!state.collections.length) {
      $('#albumGrid').innerHTML = '<div class="empty"><h2>没有符合条件的收藏唱片</h2><p>试试放宽筛选条件、年份或评分限制。</p></div>';
    } else {
      $('#albumGrid').innerHTML = state.collections.map(item => dbAlbumCard(item)).join('');
    }
    bindGrid();
  } catch (error) {
    if (seq !== state.renderSeq) return;
    $('#albumGrid').innerHTML = `<div class="empty"><h2>查询失败</h2><p>${esc(error.message)}</p></div>`;
  }
}

function hasActiveCollectionFilters() {
  const f = state.filters;
  return f.status !== 'all' || f.artistId || f.labelId || f.listId || f.minRating !== '' || f.yearFrom || f.yearTo || f.q.trim();
}

async function renderDiscover() {
  const seq = ++state.renderSeq;
  $('#loginGate').hidden = true;
  $('#librarySection').hidden = false;
  $$('[data-discover-mode]').forEach(btn => btn.classList.toggle('active', btn.dataset.discoverMode === state.discoverMode));
  $('#sectionTitle').firstChild.textContent = state.discoverMode === 'local' ? '本地曲库 ' : '在线检索结果 ';

  if (state.discoverMode === 'local') {
    $('#searchField').hidden = true;
    $('#searchKind').hidden = true;
    $('#searchBtn').hidden = true;
    $('#searchInput').placeholder = '搜索本地专辑、艺人或唱片公司…';
    $('#pagination').hidden = true;
    $('#libraryCaption').textContent = '';
    try {
      const res = await albumApi.list({ q: $('#searchInput').value.trim(), limit: 500 });
      if (seq !== state.renderSeq) return;
      state.localAlbums = res.items || [];
      $('#resultCount').textContent = `${state.localAlbums.length} 张本地专辑`;
      $('#albumGrid').innerHTML = state.localAlbums.length
        ? state.localAlbums.map(item => dbAlbumCard(item)).join('')
        : '<div class="empty"><h2>本地曲库暂无匹配的专辑</h2><p>可切换到“在线检索导入”搜索专辑，或点击“手动录入专辑”。</p></div>';
      bindGrid();
    } catch (error) {
      if (seq !== state.renderSeq) return;
      $('#albumGrid').innerHTML = `<div class="empty"><h2>本地曲库加载失败</h2><p>${esc(error.message)}</p></div>`;
    }
    return;
  }

  // External MusicBrainz + Apple Music discovery
  $('#searchField').hidden = false;
  $('#searchKind').hidden = false;
  $('#searchBtn').hidden = false;
  $('#searchInput').placeholder = '搜索专辑或艺人，如：王菲、In Rainbows';
  $('#libraryCaption').textContent = '';

  const result = state.search;
  $('#resultCount').textContent = result.phase === 'idle' ? 'MusicBrainz / Apple Music' : `${result.total} 个结果`;
  $('#pagination').hidden = result.phase !== 'ready' || result.nextOffset >= Math.min(result.total, 10000);
  $('#searchBtn').textContent = result.phase === 'loading' ? '搜索中…' : '搜索';

  if (result.phase === 'idle') {
    $('#albumGrid').innerHTML = `
      <div class="empty discovery-empty">
        <h2>搜索并导入唱片</h2>
        <p>从 MusicBrainz 与 Apple Music 检索专辑，一键导入曲目与唱片公司信息。</p>
        <div class="suggestions">
          ${['Radiohead', '王菲', 'Miles Davis', '万能青年旅店', '坂本龍一'].map(n => `<button class="filter" data-suggestion="${esc(n)}">${esc(n)} ↗</button>`).join('')}
        </div>
      </div>`;
  } else {
    let html = result.items.map((album, idx) => externalAlbumCard(album, idx)).join('');
    if (result.phase === 'loading') html += '<div class="loading"><span class="spinner"></span>正在检索公开目录…</div>';
    if (result.phase === 'error') html += `<div class="empty"><p>${esc(result.error)}</p><button class="secondary" id="retryBtn">重试</button></div>`;
    if (result.phase === 'ready' && !result.items.length) html = '<div class="empty"><h2>没有找到相关唱片</h2><p>试试更短的名称、英文名，或切换发行类型。</p></div>';
    $('#albumGrid').innerHTML = html;
  }
  bindGrid();
}

function cancelSearch() {
  clearTimeout(runExternalSearch.timer);
  state.controller?.abort();
  state.requestId += 1;
  if (state.search.phase === 'loading') state.search.phase = state.search.items.length ? 'ready' : 'idle';
}

async function runExternalSearch(loadMore = false) {
  const query = $('#searchInput').value.trim();
  if (query.length < 2) { toast('请输入至少 2 个字符'); return; }
  cancelSearch();
  const reqId = state.requestId;
  const field = $('#searchField').value;
  const kind = $('#searchKind').value;
  if (query !== state.search.query || field !== state.search.field || kind !== state.search.kind) loadMore = false;
  const offset = loadMore ? state.search.nextOffset : 0;
  state.discoveryQuery = query;
  state.controller = new AbortController();
  state.search = {
    ...state.search,
    phase: 'loading',
    query,
    field,
    kind,
    error: '',
    ...(loadMore ? {} : { items: [], total: 0, nextOffset: 0 })
  };
  renderDiscover();
  try {
    const data = await catalogApi.search({ query, field, kind, offset, signal: state.controller.signal });
    if (reqId !== state.requestId || state.view !== 'discover' || state.discoverMode !== 'external') return;
    const merged = [...state.search.items, ...data.results];
    state.search = {
      ...state.search,
      phase: 'ready',
      items: [...new Map(merged.map(a => [a.id, a])).values()],
      total: data.total,
      nextOffset: offset + data.results.length
    };
    if (!data.results.length) state.search.nextOffset = data.total;
  } catch (error) {
    if (reqId !== state.requestId || error.name === 'AbortError') return;
    state.search.phase = 'error';
    state.search.error = error.message;
  }
  if (reqId === state.requestId && state.view === 'discover') renderDiscover();
}

// ============================================================================
// E6: 专题清单视图（album_list + album_list_item + sp_swap_list_items）
// ============================================================================

async function renderListsView() {
  const seq = ++state.renderSeq;
  if (!state.user) {
    $('#loginGate').hidden = false;
    $('#listsSection').hidden = true;
    return;
  }
  $('#loginGate').hidden = true;
  $('#listsSection').hidden = false;
  await refreshStats();
  if (seq !== state.renderSeq) return;

  try {
    const [listsRes, albumsRes] = await Promise.all([listApi.list(), albumApi.list({ limit: 500 })]);
    if (seq !== state.renderSeq) return;
    state.lists = listsRes.items || [];
    state.localAlbums = albumsRes.items || [];
    $('#listsTotalCount').textContent = `${state.lists.length} 个`;

    if (!state.lists.length) {
      $('#listsIndex').innerHTML = '<div class="empty"><p>还没有专题清单，点击“新建清单”创建你的第一个清单。</p></div>';
      state.activeListId = null;
      state.activeListDetail = null;
      $('#listDetailEmpty').hidden = false;
      $('#listDetailBody').hidden = true;
      return;
    }

    if (!state.activeListId || !state.lists.some(l => l.list_id === state.activeListId)) {
      state.activeListId = state.lists[0].list_id;
    }

    $('#listsIndex').innerHTML = state.lists.map(l => `
      <button class="list-card ${l.list_id === state.activeListId ? 'active' : ''}" data-select-list="${l.list_id}">
        <strong>${esc(l.name)}</strong>
        <span>${l.item_count} 张专辑 · ${l.collected_count} 张已收藏${l.average_rating !== null ? ` · 均分 ${Number(l.average_rating).toFixed(1)}` : ''}</span>
      </button>
    `).join('');

    $('#listsIndex').querySelectorAll('[data-select-list]').forEach(btn =>
      btn.addEventListener('click', () => {
        state.activeListId = Number(btn.dataset.selectList);
        renderListsView();
      })
    );

    const detailRes = await listApi.get(state.activeListId);
    if (seq !== state.renderSeq) return;
    const detail = detailRes.list;
    state.activeListDetail = detail;

    $('#listDetailEmpty').hidden = true;
    $('#listDetailBody').hidden = false;
    $('#activeListName').textContent = detail.name;
    $('#activeListDesc').textContent = detail.description || '暂无清单说明';

    const existingIds = new Set(detail.items.map(i => i.album_id));
    const availableAlbums = state.localAlbums.filter(a => !existingIds.has(a.album_id));
    $('#addAlbumToListSelect').innerHTML = availableAlbums.length
      ? availableAlbums.map(a => `<option value="${a.album_id}">${esc(a.title)} — ${esc(a.artist_names || '未知艺人')}${a.my_status ? '' : '（未收藏）'}</option>`).join('')
      : '<option value="">全部本地专辑均已在此清单中</option>';
    $('#addAlbumToListSelect').disabled = !availableAlbums.length;
    $('#addAlbumToListForm button[type="submit"]').disabled = !availableAlbums.length;

    if (!detail.items.length) {
      $('#listItemsContainer').innerHTML = '<div class="empty"><p>清单暂无专辑，可从上方选择专辑加入。</p></div>';
    } else {
      $('#listItemsContainer').innerHTML = detail.items.map((item, idx) => `
        <div class="list-item-row">
          <div class="list-order-num">#${item.display_order}</div>
          <img class="list-item-thumb" src="${esc(PLACEHOLDER)}" data-cover="${esc(coverUrl(item))}" alt="" data-open-db="${item.album_id}">
          <div class="list-item-meta">
            <strong data-open-db="${item.album_id}">${esc(item.title)}</strong>
            <span>${esc(item.artist_names || '未知艺人')} · ${item.first_release_year || '年份未知'} · ${
              item.status === 'listened'
                ? `听过${item.rating !== null ? ` ★ ${Number(item.rating).toFixed(1)}` : ' · 未评分'}`
                : item.status === 'wish' ? '想听' : '本地未收藏'
            }</span>
          </div>
          <div class="list-item-actions">
            <button class="secondary small-btn" data-swap-up="${idx}" ${idx === 0 ? 'disabled' : ''} title="上移">↑</button>
            <button class="secondary small-btn" data-swap-down="${idx}" ${idx === detail.items.length - 1 ? 'disabled' : ''} title="下移">↓</button>
            <button class="secondary small-btn danger-outline" data-remove-from-list="${item.album_id}" title="移出清单">移除</button>
          </div>
        </div>
      `).join('');

      attachCoverImages($('#listItemsContainer'));
      $('#listItemsContainer').querySelectorAll('[data-open-db]').forEach(el =>
        el.addEventListener('click', () => openAlbumModal(Number(el.dataset.openDb)))
      );
      $('#listItemsContainer').querySelectorAll('[data-swap-up]').forEach(btn =>
        btn.addEventListener('click', async () => {
          const i = Number(btn.dataset.swapUp);
          const items = state.activeListDetail.items;
          if (i <= 0) return;
          try {
            await listApi.swap(detail.list_id, items[i - 1].album_id, items[i].album_id);
            toast('已调整清单顺序');
            renderListsView();
          } catch (error) { toast(error.message); }
        })
      );
      $('#listItemsContainer').querySelectorAll('[data-swap-down]').forEach(btn =>
        btn.addEventListener('click', async () => {
          const i = Number(btn.dataset.swapDown);
          const items = state.activeListDetail.items;
          if (i >= items.length - 1) return;
          try {
            await listApi.swap(detail.list_id, items[i].album_id, items[i + 1].album_id);
            toast('已调整清单顺序');
            renderListsView();
          } catch (error) { toast(error.message); }
        })
      );
      $('#listItemsContainer').querySelectorAll('[data-remove-from-list]').forEach(btn =>
        btn.addEventListener('click', async () => {
          try {
            await listApi.removeItem(detail.list_id, Number(btn.dataset.removeFromList));
            toast('已从清单移除');
            renderListsView();
          } catch (error) { toast(error.message); }
        })
      );
    }
  } catch (error) {
    $('#listsIndex').innerHTML = `<div class="empty"><p>${esc(error.message)}</p></div>`;
  }
}

// ============================================================================
// 资料库管理视图（E2 艺人 / E3 专辑 / E4 唱片公司 / E5 歌曲作品完整 CRUD）
// ============================================================================

async function renderCatalogView() {
  const seq = ++state.renderSeq;
  $('#loginGate').hidden = true;
  $('#catalogSection').hidden = false;
  $$('[data-catalog-tab]').forEach(btn => btn.classList.toggle('active', btn.dataset.catalogTab === state.catalogTab));
  const tab = state.catalogTab;
  const q = state.catalogQuery;
  const sort = state.catalogSort[tab] || { by: 'id', dir: 'desc' };
  const createLabels = { albums: '＋ 新增专辑', artists: '＋ 新增艺人', labels: '＋ 新增唱片公司', songs: '＋ 新增歌曲' };
  $('#catalogCreateBtn').textContent = createLabels[tab];
  const updateCountHint = (shown, total) => {
    const el = $('#catalogCountHint');
    if (!el) return;
    if (total > shown) el.textContent = `显示前 ${shown} / ${total} 条（可搜索或点击表头排序查看全部）`;
    else el.textContent = `共 ${shown} 条`;
  };

  try {
    if (tab === 'albums') {
      const res = await albumApi.list({ q, limit: 500, sortBy: sort.by, sortDir: sort.dir });
      if (seq !== state.renderSeq) return;
      state.catalogItems = res.items || [];
      updateCountHint(state.catalogItems.length, res.total ?? state.catalogItems.length);
      $('#catalogTableWrap').innerHTML = renderTable(
        [
          { label: 'ID', sortKey: 'id', defaultDir: 'desc' },
          { label: '专辑标题', sortKey: 'title', defaultDir: 'asc' },
          { label: '类型', sortKey: 'type', defaultDir: 'asc' },
          { label: '年份', sortKey: 'year', defaultDir: 'desc' },
          { label: '参与艺人', sortKey: 'artist', defaultDir: 'asc' },
          { label: '唱片公司', sortKey: 'label', defaultDir: 'asc' },
          { label: '曲目数', sortKey: 'tracks', defaultDir: 'desc' },
          { label: '来源', sortKey: 'source', defaultDir: 'asc' },
          '操作'
        ],
        state.catalogItems.map(a => [
          a.album_id,
          `<strong>${esc(a.title)}</strong>`,
          esc(formatAlbumType(a.album_type)),
          a.first_release_year ?? '—',
          esc(a.artist_names || '—'),
          esc(a.label_names || '—'),
          `${a.track_count || 0} 首`,
          esc(formatSourceLabel(a.external_source || 'local')),
          `<div class="row-actions">
            <button class="secondary small-btn" data-cat-open-album="${a.album_id}">详情 / 维护</button>
            <button class="secondary small-btn danger-outline" data-cat-del-album="${a.album_id}">删除</button>
          </div>`
        ]),
        sort
      );
      bindCatalogSortHeaders(tab);
      $('#catalogTableWrap').querySelectorAll('[data-cat-open-album]').forEach(b =>
        b.addEventListener('click', () => openAlbumModal(Number(b.dataset.catOpenAlbum), 'manage'))
      );
      $('#catalogTableWrap').querySelectorAll('[data-cat-del-album]').forEach(b =>
        b.addEventListener('click', () => deleteCatalogEntity('album', Number(b.dataset.catDelAlbum)))
      );
    } else if (tab === 'artists') {
      const res = await artistApi.list({ q, limit: 500, sortBy: sort.by, sortDir: sort.dir });
      if (seq !== state.renderSeq) return;
      state.catalogItems = res.items || [];
      updateCountHint(state.catalogItems.length, res.total ?? state.catalogItems.length);
      $('#catalogTableWrap').innerHTML = renderTable(
        [
          { label: 'ID', sortKey: 'id', defaultDir: 'desc' },
          { label: '主名称', sortKey: 'name', defaultDir: 'asc' },
          '本地化名称',
          '排序名称',
          { label: '国家', sortKey: 'country', defaultDir: 'asc' },
          { label: '关联专辑数', sortKey: 'albums', defaultDir: 'desc' },
          '操作'
        ],
        state.catalogItems.map(ar => [
          ar.artist_id,
          `<strong>${esc(ar.primary_name)}</strong>`,
          esc(ar.local_name || '—'),
          esc(ar.sort_name || '—'),
          esc(ar.country || '—'),
          ar.album_count,
          `<div class="row-actions">
            <button class="secondary small-btn" data-cat-rel="${ar.artist_id}">关联专辑</button>
            <button class="secondary small-btn" data-cat-edit="${ar.artist_id}">编辑</button>
            <button class="secondary small-btn danger-outline" data-cat-del="${ar.artist_id}">删除</button>
          </div>`
        ]),
        sort
      );
      bindCatalogSortHeaders(tab);
      bindCatalogCrudButtons('artist');
    } else if (tab === 'labels') {
      const res = await labelApi.list({ q, limit: 500, sortBy: sort.by, sortDir: sort.dir });
      if (seq !== state.renderSeq) return;
      state.catalogItems = res.items || [];
      updateCountHint(state.catalogItems.length, res.total ?? state.catalogItems.length);
      $('#catalogTableWrap').innerHTML = renderTable(
        [
          { label: 'ID', sortKey: 'id', defaultDir: 'desc' },
          { label: '唱片公司名称', sortKey: 'name', defaultDir: 'asc' },
          { label: '国家', sortKey: 'country', defaultDir: 'asc' },
          '官网',
          { label: '关联专辑数', sortKey: 'albums', defaultDir: 'desc' },
          '操作'
        ],
        state.catalogItems.map(lb => [
          lb.label_id,
          `<strong>${esc(lb.name)}</strong>`,
          esc(lb.country || '—'),
          lb.website ? `<a href="${esc(lb.website)}" target="_blank" rel="noreferrer">${esc(lb.website)}</a>` : '—',
          lb.album_count,
          `<div class="row-actions">
            <button class="secondary small-btn" data-cat-rel="${lb.label_id}">关联专辑</button>
            <button class="secondary small-btn" data-cat-edit="${lb.label_id}">编辑</button>
            <button class="secondary small-btn danger-outline" data-cat-del="${lb.label_id}">删除</button>
          </div>`
        ]),
        sort
      );
      bindCatalogSortHeaders(tab);
      bindCatalogCrudButtons('label');
    } else if (tab === 'songs') {
      const res = await songApi.list({ q, sortBy: sort.by, sortDir: sort.dir });
      if (seq !== state.renderSeq) return;
      state.catalogItems = res.items || [];
      updateCountHint(state.catalogItems.length, res.total ?? state.catalogItems.length);
      $('#catalogTableWrap').innerHTML = renderTable(
        [
          { label: 'ID', sortKey: 'id', defaultDir: 'desc' },
          { label: '歌曲标题', sortKey: 'title', defaultDir: 'asc' },
          '作曲署名',
          '作词署名',
          { label: '语言', sortKey: 'language', defaultDir: 'asc' },
          { label: '收录次数', sortKey: 'appearances', defaultDir: 'desc' },
          '操作'
        ],
        state.catalogItems.map(s => [
          s.song_id,
          `<strong>${esc(s.title)}</strong>`,
          esc(s.composer || '—'),
          esc(s.lyricist || '—'),
          esc(s.language || '—'),
          s.appearance_count,
          `<div class="row-actions">
            <button class="secondary small-btn" data-cat-rel="${s.song_id}">收录专辑</button>
            <button class="secondary small-btn" data-cat-edit="${s.song_id}">编辑</button>
            <button class="secondary small-btn danger-outline" data-cat-del="${s.song_id}">删除</button>
          </div>`
        ]),
        sort
      );
      bindCatalogSortHeaders(tab);
      bindCatalogCrudButtons('song');
    }
  } catch (error) {
    if (seq !== state.renderSeq) return;
    $('#catalogTableWrap').innerHTML = `<div class="empty"><p>${esc(error.message)}</p></div>`;
  }
}

function renderTable(headers, rows, sortState = null) {
  if (!rows.length) return '<div class="empty"><p>当前条件下暂无数据记录。</p></div>';
  const headCells = headers.map(h => {
    if (typeof h === 'string') return `<th>${esc(h)}</th>`;
    const isActive = sortState && sortState.by === h.sortKey;
    const ariaSort = isActive ? (sortState.dir === 'asc' ? 'ascending' : 'descending') : 'none';
    const arrow = isActive ? (sortState.dir === 'asc' ? '▲' : '▼') : '⇅';
    const nextHint = isActive ? (sortState.dir === 'asc' ? '切换为降序' : '切换为升序') : '点击排序';
    return `<th aria-sort="${ariaSort}"><button type="button" class="th-sort-btn${isActive ? ' is-active' : ''}" data-sort-key="${esc(h.sortKey)}" data-default-dir="${esc(h.defaultDir || 'asc')}" title="按${esc(h.label)}${nextHint}">${esc(h.label)}<span class="sort-arrow" aria-hidden="true">${arrow}</span></button></th>`;
  }).join('');
  return `<table class="data-table">
    <thead><tr>${headCells}</tr></thead>
    <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>`;
}

function bindCatalogSortHeaders(tab) {
  $('#catalogTableWrap').querySelectorAll('[data-sort-key]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sortKey;
      const defaultDir = btn.dataset.defaultDir === 'desc' ? 'desc' : 'asc';
      const cur = state.catalogSort[tab];
      if (cur && cur.by === key) {
        state.catalogSort[tab] = { by: key, dir: cur.dir === 'asc' ? 'desc' : 'asc' };
      } else {
        state.catalogSort[tab] = { by: key, dir: defaultDir };
      }
      renderCatalogView();
    });
  });
}

function bindCatalogCrudButtons(kind) {
  const idKey = { artist: 'artist_id', label: 'label_id', song: 'song_id' }[kind];
  $('#catalogTableWrap').querySelectorAll('[data-cat-rel]').forEach(btn =>
    btn.addEventListener('click', () => openRelationModal(kind, Number(btn.dataset.catRel)))
  );
  $('#catalogTableWrap').querySelectorAll('[data-cat-edit]').forEach(btn =>
    btn.addEventListener('click', () => {
      const item = state.catalogItems.find(x => x[idKey] === Number(btn.dataset.catEdit));
      if (item) openEntityModal(kind, item);
    })
  );
  $('#catalogTableWrap').querySelectorAll('[data-cat-del]').forEach(btn =>
    btn.addEventListener('click', () => deleteCatalogEntity(kind, Number(btn.dataset.catDel)))
  );
}

async function openRelationModal(kind, id) {
  try {
    if (kind === 'artist') {
      const { artist } = await artistApi.get(id);
      $('#relationDialogEyebrow').hidden = true;
      $('#relationDialogTitle').textContent = `${artist.primary_name} · 参与专辑（${artist.albums.length}）`;
      $('#relationDialogMeta').textContent = [
        `艺人 #${artist.artist_id}`,
        artist.local_name ? `本地名：${artist.local_name}` : '',
        artist.country ? `国家/地区：${artist.country}` : '',
        artist.external_source ? `来源：${formatSourceLabel(artist.external_source)}` : '本地录入'
      ].filter(Boolean).join(' · ');
      $('#relationDialogBody').innerHTML = renderTable(
        ['专辑 ID', '专辑标题', '类型', '首发年份', '参与角色', '操作'],
        artist.albums.map(a => [
          `#${a.album_id}`,
          `<strong>${esc(a.title)}</strong>`,
          esc(formatAlbumType(a.album_type)),
          a.first_release_year ?? '—',
          esc(formatArtistRole(a.role)),
          `<button type="button" class="secondary small-btn" data-rel-open-album="${a.album_id}">查看专辑</button>`
        ])
      );
    } else if (kind === 'label') {
      const { label } = await labelApi.get(id);
      $('#relationDialogEyebrow').hidden = true;
      $('#relationDialogTitle').textContent = `${label.name} · 发行/制作专辑（${label.albums.length}）`;
      $('#relationDialogMeta').textContent = [
        `唱片公司 #${label.label_id}`,
        label.country ? `国家/地区：${label.country}` : '',
        label.website ? `官网：${label.website}` : ''
      ].filter(Boolean).join(' · ');
      $('#relationDialogBody').innerHTML = renderTable(
        ['专辑 ID', '专辑标题', '类型', '首发年份', '厂牌角色', '操作'],
        label.albums.map(a => [
          `#${a.album_id}`,
          `<strong>${esc(a.title)}</strong>`,
          esc(formatAlbumType(a.album_type)),
          a.first_release_year ?? '—',
          esc(formatLabelRole(a.label_role)),
          `<button type="button" class="secondary small-btn" data-rel-open-album="${a.album_id}">查看专辑</button>`
        ])
      );
    } else if (kind === 'song') {
      const { song } = await songApi.get(id);
      $('#relationDialogEyebrow').hidden = true;
      $('#relationDialogTitle').textContent = `《${song.title}》 · 收录专辑位置（${song.appearances.length}）`;
      $('#relationDialogMeta').textContent = [
        `歌曲 #${song.song_id}`,
        song.composer ? `作曲：${song.composer}` : '',
        song.lyricist ? `作词：${song.lyricist}` : '',
        song.language ? `语言：${song.language}` : ''
      ].filter(Boolean).join(' · ');
      $('#relationDialogBody').innerHTML = renderTable(
        ['专辑 ID', '收录专辑', '首发年份', '碟-曲', '时长', '操作'],
        song.appearances.map(ap => [
          `#${ap.album_id}`,
          `<strong>${esc(ap.album_title)}</strong>`,
          ap.first_release_year ?? '—',
          `${ap.disc_no}-${String(ap.track_no).padStart(2, '0')}`,
          formatDuration(ap.duration_sec),
          `<button type="button" class="secondary small-btn" data-rel-open-album="${ap.album_id}">查看专辑</button>`
        ])
      );
    }
    $('#relationDialogBody').querySelectorAll('[data-rel-open-album]').forEach(btn =>
      btn.addEventListener('click', () => {
        $('#relationDialog').close();
        openAlbumModal(Number(btn.dataset.relOpenAlbum));
      })
    );
    if (!$('#relationDialog').open) $('#relationDialog').showModal();
  } catch (error) {
    toast('加载关联详情失败：' + error.message);
  }
}

async function deleteCatalogEntity(kind, id) {
  if (!state.user) { openAuthModal(); toast('请先登录后再删除资料'); return; }
  const labelMap = { album: '专辑', artist: '艺人', label: '唱片公司', song: '歌曲作品' };
  if (!confirm(`确认删除该${labelMap[kind]}（ID=${id}）？`)) return;
  try {
    if (kind === 'album') await albumApi.remove(id);
    else if (kind === 'artist') await artistApi.remove(id);
    else if (kind === 'label') await labelApi.remove(id);
    else if (kind === 'song') await songApi.remove(id);
    toast(`已删除${labelMap[kind]} #${id}`);
    await Promise.all([checkDbStatus(), refreshStats(), renderCatalogView()]);
  } catch (error) {
    toast(error.message);
  }
}

// ============================================================================
// 排行与触发器审计日志视图
// ============================================================================

function renderRatingChart(buckets) {
  const root = $('#ratingChart');
  if (!root) return;
  const max = Math.max(1, ...buckets.map(b => b.count));
  const width = 680, height = 190;
  const pad = { top: 18, right: 18, bottom: 38, left: 28 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const x = idx => pad.left + (buckets.length === 1 ? plotWidth / 2 : (idx * plotWidth) / (buckets.length - 1));
  const y = count => pad.top + plotHeight - (count / max) * plotHeight;
  const points = buckets.map((b, i) => [x(i), y(b.count)]);
  const line = points.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join(' ');
  const area = `${line} L ${x(buckets.length - 1).toFixed(1)} ${pad.top + plotHeight} L ${x(0).toFixed(1)} ${pad.top + plotHeight} Z`;
  const grid = [0, 0.5, 1].map(r => {
    const ly = pad.top + plotHeight * r;
    const v = Math.round(max * (1 - r));
    return `<line x1="${pad.left}" x2="${width - pad.right}" y1="${ly.toFixed(1)}" y2="${ly.toFixed(1)}" class="chart-grid"/><text x="${pad.left - 8}" y="${(ly + 3).toFixed(1)}" class="chart-y-label" text-anchor="end">${v}</text>`;
  }).join('');
  const dots = points.map(([px, py], i) => `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4" class="chart-dot"><title>${buckets[i].label}：${buckets[i].count} 张</title></circle>`).join('');
  const labels = buckets.map((b, i) => `<text x="${x(i).toFixed(1)}" y="${height - 12}" class="chart-x-label" text-anchor="middle">${b.label}</text>`).join('');
  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  root.innerHTML = `<div class="chart-head"><div><strong>评分分布</strong><span>${total} 张已评分</span></div><span class="chart-legend"><i></i>我的评分</span></div>` +
    `<svg class="rating-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="评分分布曲线图">${grid}<path d="${area}" class="chart-area"></path><path d="${line}" class="chart-line"></path>${dots}${labels}</svg>`;
}

function renderRankingRows(items, metric) {
  const sorted = [...items].sort((a, b) => {
    const av = metric === 'average' ? (a.average ?? -1) : Number(a[metric] || 0);
    const bv = metric === 'average' ? (b.average ?? -1) : Number(b[metric] || 0);
    return bv - av || String(a.name).localeCompare(String(b.name), 'zh-CN');
  });
  if (!sorted.length) return '<div class="empty"><p>暂无足够收藏数据进行排行统计。</p></div>';
  return sorted.slice(0, 20).map((item, idx) => {
    const primary = metric === 'average'
      ? (item.average === null || item.average === undefined ? '—' : Number(item.average).toFixed(1))
      : item[metric];
    const suffix = metric === 'average' ? '/ 10 均分' : metric === 'albums' ? '张收藏' : '张已听';
    return `<div class="ranking-row">
      <span class="ranking-position">${String(idx + 1).padStart(2, '0')}</span>
      <div class="ranking-name"><strong>${esc(item.name)}</strong><span>${item.albums} 张收藏 · ${item.listened} 张已听 · ${item.rated} 张已评</span></div>
      <div class="ranking-score"><b>${primary}</b><span>${suffix}</span></div>
    </div>`;
  }).join('');
}

async function renderRankingsView() {
  const seq = ++state.renderSeq;
  if (!state.user) {
    $('#loginGate').hidden = false;
    $('#rankingsSection').hidden = true;
    return;
  }
  $('#loginGate').hidden = true;
  $('#rankingsSection').hidden = false;

  const [stats, histRes] = await Promise.all([refreshStats(), collectionApi.history(40)]);
  if (seq !== state.renderSeq || !stats) return;

  $('#rankingMetric').value = state.rankingMetric;
  $('#rankingCount').textContent = `${stats.artistRankings.length} 位艺人`;
  $('#labelRankingCount').textContent = `${stats.labelRankings.length} 家厂牌`;
  $('#listRankingCount').textContent = `${stats.listRankings.length} 个清单`;
  renderRatingChart(stats.ratingDistribution);
  $('#artistRanking').innerHTML = renderRankingRows(stats.artistRankings, state.rankingMetric);
  $('#labelRanking').innerHTML = renderRankingRows(stats.labelRankings, 'albums');
  $('#listRanking').innerHTML = stats.listRankings.length
    ? stats.listRankings.map((l, idx) => `
      <div class="ranking-row">
        <span class="ranking-position">${String(idx + 1).padStart(2, '0')}</span>
        <div class="ranking-name"><strong>${esc(l.name)}</strong><span>共 ${l.item_count} 张专辑 · 其中 ${l.collected_count} 张已收藏 · ${l.rated_count} 张已评分</span></div>
        <div class="ranking-score"><b>${l.average_rating !== null ? Number(l.average_rating).toFixed(1) : '—'}</b><span>/ 10 均分</span></div>
      </div>`).join('')
    : '<div class="empty"><p>创建专题清单后，这里会展示清单维度统计。</p></div>';

  const history = histRes.items || [];
  state.history = history;
  $('#historyCount').textContent = `${history.length} 条记录`;
  $('#historyTableWrap').innerHTML = renderTable(
    ['编号', '时间', '操作', '专辑', '变更前', '变更后'],
    history.map(h => [
      `#${h.history_id}`,
      esc(h.changed_at),
      `<span class="op-badge op-${esc(h.operation)}">${esc(h.operation)}</span>`,
      esc(h.album_title ? `${h.album_title} (#${h.album_id})` : `专辑 #${h.album_id}`),
      `<div class="json-diff">${esc(h.old_data ? JSON.stringify(h.old_data) : '—')}</div>`,
      `<div class="json-diff">${esc(h.new_data ? JSON.stringify(h.new_data) : '—')}</div>`
    ])
  );
}

// ============================================================================
// 范围筛选视图 & 动态唱片墙展示
// ============================================================================

function updatePanelRangeSummary() {
  const min = Number(state.panelFilters.minRating);
  const max = Number(state.panelFilters.maxRating);
  $('#filterRatingSummary').textContent =
    min === 0 && max === 10 ? '全部评分' : min === max ? `${min.toFixed(1)} 分` : `${min.toFixed(1)}–${max.toFixed(1)} 分`;
  $('.dual-range')?.style.setProperty('--range-left', `${Math.max(0, Math.min(100, min * 10))}%`);
  $('.dual-range')?.style.setProperty('--range-right', `${Math.max(min * 10, Math.min(100, max * 10))}%`);
  const minInput = $('#filterMinRating');
  const maxInput = $('#filterMaxRating');
  if (minInput && maxInput) {
    let minZ = 1, maxZ = 2;
    if (min === max && max >= 10) { minZ = 3; maxZ = 2; }
    else if (min === max && min <= 0) { minZ = 1; maxZ = 3; }
    if (activeRangeControl === minInput) minZ = 4;
    if (activeRangeControl === maxInput) maxZ = 4;
    minInput.style.zIndex = String(minZ);
    maxInput.style.zIndex = String(maxZ);
  }
}

async function renderFilterPanelView() {
  const seq = ++state.renderSeq;
  if (!state.user) {
    $('#loginGate').hidden = false;
    $('#filterSection').hidden = true;
    return;
  }
  $('#loginGate').hidden = true;
  $('#filterSection').hidden = false;
  await refreshStats();
  if (seq !== state.renderSeq) return;

  $('#panelStatusFilter').value = state.panelFilters.status;
  $('#panelYearFrom').value = state.panelFilters.yearFrom;
  $('#panelYearTo').value = state.panelFilters.yearTo;
  $('#panelQueryFilter').value = state.panelFilters.q;
  $('#filterMinRating').value = state.panelFilters.minRating;
  $('#filterMaxRating').value = state.panelFilters.maxRating;
  $('#filterIncludeUnrated').checked = state.panelFilters.includeUnrated;
  updatePanelRangeSummary();

  try {
    const res = await collectionApi.list({
      ...state.panelFilters,
      sort: 'rating'
    });
    if (seq !== state.renderSeq) return;
    const items = res.items || [];
    state.filteredCollections = items;
    $('#filterResultCount').textContent = `${items.length} 张`;
    $('#filterGrid').innerHTML = items.length
      ? items.map(item => dbAlbumCard(item)).join('')
      : '<div class="empty"><h2>没有符合范围的唱片</h2><p>调整评分滑块或勾选“包含未评分唱片”。</p></div>';
    bindGrid($('#filterGrid'));
  } catch (error) {
    if (seq !== state.renderSeq) return;
    $('#filterGrid').innerHTML = `<div class="empty"><p>${esc(error.message)}</p></div>`;
  }
}

async function renderWallDisplayView() {
  const seq = ++state.renderSeq;
  if (!state.user) {
    $('#loginGate').hidden = false;
    $('#wallDisplay').hidden = true;
    return;
  }
  $('#loginGate').hidden = true;
  $('#wallDisplay').hidden = false;
  await refreshStats();
  if (seq !== state.renderSeq) return;

  const f = state.displayFilters;
  $('#wallStatusFilter').value = f.status;
  $('#wallRatingFilter').value = f.minRating;
  $('#wallYearFrom').value = f.yearFrom;
  $('#wallYearTo').value = f.yearTo;
  $('#wallQueryFilter').value = f.q;

  try {
    const res = await collectionApi.list(f);
    if (seq !== state.renderSeq) return;
    const items = res.items || [];
    const totalAll = state.stats?.summary?.total ?? items.length;
    displayWall.setAlbums(items);
    $('#wallCount').textContent = `展示 ${items.length} / ${totalAll} 张收藏`;
    const hasMin = f.minRating !== '' && f.minRating !== null && f.minRating !== undefined;
    const hasMax = f.maxRating !== '' && f.maxRating !== null && f.maxRating !== undefined;
    if (hasMin && hasMax) {
      const rangeText = Number(f.minRating) === Number(f.maxRating)
        ? `${Number(f.minRating).toFixed(1)} 分`
        : `${Number(f.minRating).toFixed(1)}–${Number(f.maxRating).toFixed(1)} 分`;
      $('#wallFilterSummary').textContent =
        `当前筛选：评分 ${rangeText}（${f.includeUnrated ? '包含未评分唱片' : '仅已评分唱片'}）`;
      $('#wallFilterSummary').hidden = false;
    } else if (hasMin) {
      $('#wallFilterSummary').textContent = `当前筛选：评分 ≥ ${Number(f.minRating).toFixed(1)} 分`;
      $('#wallFilterSummary').hidden = false;
    } else {
      $('#wallFilterSummary').textContent = '';
      $('#wallFilterSummary').hidden = true;
    }
    $('#wallEmpty').hidden = items.length > 0;
    $('#displayCanvas').hidden = !items.length;
    $('#exportWallBtn').disabled = !items.length;
    $('#pauseWallBtn').disabled = !items.length;
    $('#fullscreenWallBtn').disabled = !items.length;
    $('#pauseWallBtn').textContent = displayWall.paused ? '继续滚动' : '暂停滚动';
    displayWall.show(items.length > 0);
  } catch (error) {
    toast('墙面数据加载失败：' + error.message);
  }
}

// ============================================================================
// Album Detail & Metadata Management Modal
// ============================================================================

function syncDetailRatingUI() {
  const status = $('#statusInput').value;
  const input = $('#ratingInput');
  const output = $('#ratingPreview');
  const isWish = status === 'wish';
  $('#wishRatingHint').hidden = !isWish;
  input.disabled = isWish;
  if (isWish) {
    input.dataset.unrated = 'true';
    input.value = '0';
  }
  const unrated = isWish || input.dataset.unrated === 'true';
  output.textContent = unrated ? '未评分' : Number(input.value).toFixed(1);
  input.style.setProperty('--rating-progress', `${unrated ? 0 : Number(input.value) * 10}%`);
  $('#clearRatingBtn').hidden = unrated || isWish;
}

function setDetailModalTab(tab) {
  $$('[data-detail-tab]').forEach(b => b.classList.toggle('active', b.dataset.detailTab === tab));
  $('#detailTabCollection').hidden = tab !== 'collection';
  $('#detailTabManage').hidden = tab !== 'manage';
}

async function openAlbumModal(albumId, initialTab = 'collection') {
  try {
    const [detailRes, listsRes, songsRes] = await Promise.all([
      albumApi.get(albumId),
      state.user ? listApi.list() : Promise.resolve({ items: [] }),
      songApi.list()
    ]);
    const album = detailRes.album;
    state.editingDetail = album;
    state.lists = listsRes.items || [];
    state.allSongs = songsRes.items || [];

    // Header
    $('#albumHeading').textContent = album.title;
    $('#detailArtist').textContent = album.artists.length
      ? album.artists.map(a => a.role === 'primary' ? a.primary_name : `${a.primary_name}（${formatArtistRole(a.role)}）`).join(' / ')
      : '未知艺人';
    $('#detailMeta').textContent = [
      `专辑 #${album.album_id}`,
      album.first_release_year || '年份未知',
      formatAlbumType(album.album_type),
      formatSourceLabel(album.external_source || 'local')
    ].join(' · ');
    $('#detailLabels').innerHTML = album.labels.length
      ? album.labels.map(l => `<span class="badge-pill">${esc(l.name)}${l.label_role && l.label_role !== 'release' ? ` · ${esc(formatLabelRole(l.label_role))}` : ''}</span>`).join('')
      : '<span class="badge-pill subtle">唱片公司待补充</span>';
    $('#detailDescription').textContent = album.description || '';
    setCoverImage($('#detailCover'), coverUrl(album));

    if (album.external_source === 'musicbrainz' && album.external_id) {
      $('#sourceLink').hidden = false;
      $('#sourceLink').textContent = '在 MusicBrainz 查看 ↗';
      $('#sourceLink').href = `https://musicbrainz.org/release-group/${album.external_id}`;
    } else if (album.external_source === 'apple' && album.external_id) {
      const m = /^apple-(TW|HK|US|GB)-(\d{1,20})$/.exec(album.external_id);
      $('#sourceLink').hidden = !m;
      if (m) {
        $('#sourceLink').textContent = '在 Apple Music 查看 ↗';
        $('#sourceLink').href = `https://music.apple.com/${m[1].toLowerCase()}/album/${m[2]}`;
      }
    } else {
      $('#sourceLink').hidden = true;
    }

    // Tab 1: Collection Form
    const col = album.collection;
    $('#statusInput').value = col?.status || 'wish';
    $('#ratingInput').value = col?.rating ?? 8;
    $('#ratingInput').dataset.unrated = col?.rating === null || col?.rating === undefined ? 'true' : 'false';
    syncDetailRatingUI();
    $('#noteInput').value = col?.review || '';
    $('#listenedAtHint').textContent = col?.listened_at
      ? `标记听过时间：${col.listened_at} · 最近更新：${col.updated_at}`
      : (col ? `加入收藏时间：${col.added_at}` : '尚未加入你的个人收藏');
    $('#removeBtn').hidden = !col;
    $('#recordError').hidden = true;
    $('#saveCollectionBtn').textContent = state.user ? '保存收藏记录' : '请先登录后收藏';

    // Tab 1: Album Lists assignment
    $('#detailListAssignBlock').hidden = !state.user;
    if (state.user) {
      $('#detailCurrentLists').innerHTML = album.lists.length
        ? album.lists.map(l => `<span class="badge-pill">${esc(l.name)} (#${l.display_order})</span>`).join('')
        : '<span class="badge-pill subtle">暂未加入任何专题清单</span>';
      const inListIds = new Set(album.lists.map(l => l.list_id));
      const availableLists = state.lists.filter(l => !inListIds.has(l.list_id));
      $('#detailListSelect').innerHTML = availableLists.length
        ? availableLists.map(l => `<option value="${l.list_id}">${esc(l.name)}</option>`).join('')
        : '<option value="">无更多可加入的清单</option>';
      $('#detailListSelect').disabled = !availableLists.length;
      $('#detailAddToListForm button[type="submit"]').disabled = !availableLists.length;
    }

    // Tab 1: Tracklist preview
    $('#detailDurationText').textContent = album.total_duration_sec > 0
      ? `共 ${album.tracks.length} 首 · 总时长 ${formatDuration(album.total_duration_sec)}`
      : `共 ${album.tracks.length} 首`;
    $('#detailTracksTable').innerHTML = album.tracks.length
      ? renderTable(
          ['碟-曲', '歌曲标题', '作曲 / 作词', '语言', '时长'],
          album.tracks.map(t => [
            `${t.disc_no}-${String(t.track_no).padStart(2, '0')}`,
            `<strong>${esc(t.title)}</strong>`,
            esc([t.composer, t.lyricist].filter(Boolean).join(' / ') || '—'),
            esc(t.language || '—'),
            formatDuration(t.duration_sec)
          ])
        )
      : '<p class="muted-text">暂未录入曲目，可切换到“专辑 / 艺人 / 厂牌 / 曲目维护”标签页添加曲目。</p>';

    // Tab 2: Management forms
    $('#editAlbumTitle').value = album.title;
    $('#editAlbumType').value = album.album_type;
    $('#editAlbumYear').value = album.first_release_year ?? '';
    $('#editAlbumCover').value = album.cover_url || '';
    $('#editAlbumDesc').value = album.description || '';

    $('#manageArtistsList').innerHTML = album.artists.length
      ? album.artists.map(a => `<span class="badge-pill">${esc(a.primary_name)} (${esc(a.role)}) <button type="button" data-unlink-artist="${a.artist_id}" data-unlink-role="${esc(a.role)}" title="解除关联">×</button></span>`).join('')
      : '<span class="muted-text">暂无关联艺人</span>';
    $('#manageArtistsList').querySelectorAll('[data-unlink-artist]').forEach(btn =>
      btn.addEventListener('click', async () => {
        try {
          await albumApi.removeArtist(album.album_id, Number(btn.dataset.unlinkArtist), btn.dataset.unlinkRole);
          toast('已移除艺人参与关系');
          await openAlbumModal(album.album_id, 'manage');
          await Promise.all([refreshStats(), renderCurrentView()]);
        } catch (error) { toast(error.message); }
      })
    );

    $('#manageLabelsList').innerHTML = album.labels.length
      ? album.labels.map(l => `<span class="badge-pill">${esc(l.name)} (${esc(l.label_role)}) <button type="button" data-unlink-label="${l.label_id}" data-unlink-role="${esc(l.label_role)}" title="解除关联">×</button></span>`).join('')
      : '<span class="muted-text">暂无关联唱片公司</span>';
    $('#manageLabelsList').querySelectorAll('[data-unlink-label]').forEach(btn =>
      btn.addEventListener('click', async () => {
        try {
          await albumApi.removeLabel(album.album_id, Number(btn.dataset.unlinkLabel), btn.dataset.unlinkRole);
          toast('已移除唱片公司关联');
          await openAlbumModal(album.album_id, 'manage');
          await Promise.all([refreshStats(), renderCurrentView()]);
        } catch (error) { toast(error.message); }
      })
    );

    $('#manageTracksList').innerHTML = album.tracks.length
      ? renderTable(
          ['碟-曲', '歌曲', '时长', '操作'],
          album.tracks.map((t, idx) => [
            `${t.disc_no}-${t.track_no}`,
            `${esc(t.title)} <span class="muted-text">(#${t.song_id})</span>`,
            formatDuration(t.duration_sec),
            `<div class="row-actions">
              <button type="button" class="secondary small-btn" data-edit-track-idx="${idx}">编辑</button>
              <button type="button" class="secondary small-btn danger-outline" data-del-track-disc="${t.disc_no}" data-del-track-no="${t.track_no}">移除</button>
            </div>`
          ])
        )
      : '<p class="muted-text">暂无曲目</p>';
    $('#manageTracksList').querySelectorAll('[data-edit-track-idx]').forEach(btn =>
      btn.addEventListener('click', () => {
        const track = album.tracks[Number(btn.dataset.editTrackIdx)];
        if (track) openEntityModal('track', { albumId: album.album_id, track });
      })
    );
    $('#manageTracksList').querySelectorAll('[data-del-track-disc]').forEach(btn =>
      btn.addEventListener('click', async () => {
        try {
          await albumApi.removeTrack(album.album_id, Number(btn.dataset.delTrackDisc), Number(btn.dataset.delTrackNo));
          toast('已移除该曲目位置');
          await openAlbumModal(album.album_id, 'manage');
          await renderCurrentView();
        } catch (error) { toast(error.message); }
      })
    );

    const nextTrackNo = album.tracks.length ? Math.max(...album.tracks.map(t => t.track_no)) + 1 : 1;
    $('#trackDiscInput').value = '1';
    $('#trackNoInput').value = String(nextTrackNo);
    $('#trackTitleInput').value = '';
    $('#trackDurationInput').value = '';
    $('#trackComposerInput').value = '';
    $('#trackLyricistInput').value = '';
    $('#trackExistingSongSelect').innerHTML =
      '<option value="">— 新建歌曲作品（或选已有作品复用） —</option>' +
      state.allSongs.map(s => `<option value="${s.song_id}">#${s.song_id} ${esc(s.title)}${s.composer ? ` (${esc(s.composer)})` : ''}</option>`).join('');

    setDetailModalTab(initialTab);
    if (!$('#albumDialog').open) $('#albumDialog').showModal();
  } catch (error) {
    toast('加载专辑详情失败：' + error.message);
  }
}

// ============================================================================
// Generic Entity Create/Edit Modal (Album / Artist / Label / Song / List)
// ============================================================================

function openEntityModal(kind, existing = null) {
  if (!state.user) { openAuthModal(); toast('请先登录后再新增或编辑资料'); return; }
  state.entityModal = { kind, existing };
  $('#entityFormError').hidden = true;

  const titles = {
    album: '新增专辑',
    artist: existing ? '编辑艺人' : '新增艺人',
    label: existing ? '编辑唱片公司' : '新增唱片公司',
    song: existing ? '编辑歌曲' : '新增歌曲',
    track: '编辑曲目',
    list: existing ? '编辑专题清单' : '新建专题清单'
  };
  $('#entityDialogTitle').textContent = titles[kind];

  let html = '';
  if (kind === 'album') {
    html = `
      <label>专辑标题 *<input name="title" required maxlength="300" placeholder="如：万能青年旅店"></label>
      <label>专辑类型 *
        <select name="album_type">
          <option value="album">录音室专辑</option>
          <option value="ep">迷你专辑 (EP)</option>
          <option value="single">单曲</option>
          <option value="compilation">精选 / 合辑</option>
          <option value="other">其他</option>
        </select>
      </label>
      <label>首发年份（1000–2100）<input name="first_release_year" type="number" min="1000" max="2100" placeholder="2026"></label>
      <label>主要艺人名称（可选）<input name="artist_name" maxlength="200" placeholder="如：Radiohead"></label>
      <label>发行唱片公司（可选）<input name="label_name" maxlength="200" placeholder="如：摩登天空"></label>
      <label>封面 URL（可选）<input name="cover_url" type="url" placeholder="https://..."></label>
      <label>专辑简介<textarea name="description" class="note" rows="2"></textarea></label>
      <label>同时加入个人收藏
        <select name="collect_status">
          <option value="">暂不加入收藏</option>
          <option value="wish">加入想听</option>
          <option value="listened">加入听过</option>
        </select>
      </label>`;
  } else if (kind === 'artist') {
    html = `
      <label>主名称 *<input name="primary_name" required maxlength="200" value="${esc(existing?.primary_name || '')}"></label>
      <label>本地化名称<input name="local_name" maxlength="200" value="${esc(existing?.local_name || '')}"></label>
      <label>排序名称<input name="sort_name" maxlength="200" value="${esc(existing?.sort_name || '')}"></label>
      <label>国家/地区（2位字母，如 CN/US/JP/GB）<input name="country" maxlength="2" value="${esc(existing?.country || '')}"></label>`;
  } else if (kind === 'label') {
    html = `
      <label>唱片公司名称 *<input name="name" required maxlength="200" value="${esc(existing?.name || '')}"></label>
      <label>国家/地区（2位字母）<input name="country" maxlength="2" value="${esc(existing?.country || '')}"></label>
      <label>官方网站<input name="website" type="url" value="${esc(existing?.website || '')}" placeholder="https://..."></label>`;
  } else if (kind === 'song') {
    html = `
      <label>歌曲标题 *<input name="title" required maxlength="300" value="${esc(existing?.title || '')}"></label>
      <label>作曲署名<input name="composer" maxlength="500" value="${esc(existing?.composer || '')}"></label>
      <label>作词署名<input name="lyricist" maxlength="500" value="${esc(existing?.lyricist || '')}"></label>
      <label>语言（如 zh / en / ja / instrumental）<input name="language" maxlength="32" value="${esc(existing?.language || '')}"></label>`;
  } else if (kind === 'track') {
    const tr = existing.track;
    html = `
      <div class="form-two">
        <label>碟号 *<input name="disc_no" type="number" min="1" required value="${esc(tr.disc_no)}"></label>
        <label>曲序 *<input name="track_no" type="number" min="1" required value="${esc(tr.track_no)}"></label>
      </div>
      <label>时长（秒，可选）<input name="duration_sec" type="number" min="0" value="${esc(tr.duration_sec ?? '')}"></label>
      <label>歌曲标题 *<input name="title" required maxlength="300" value="${esc(tr.title || '')}"></label>
      <label>作曲署名<input name="composer" maxlength="500" value="${esc(tr.composer || '')}"></label>
      <label>作词署名<input name="lyricist" maxlength="500" value="${esc(tr.lyricist || '')}"></label>
      <label>语言<input name="language" maxlength="32" value="${esc(tr.language || '')}"></label>`;
  } else if (kind === 'list') {
    html = `
      <label>专题清单名称 *<input name="name" required maxlength="100" value="${esc(existing?.name || '')}" placeholder="如：深夜通勤、年度精选"></label>
      <label>清单说明<textarea name="description" class="note" rows="3">${esc(existing?.description || '')}</textarea></label>`;
  }

  $('#entityFormFields').innerHTML = html;
  if (!$('#entityDialog').open) $('#entityDialog').showModal();
}

// ============================================================================
// View Switching & Router
// ============================================================================

async function renderCurrentView() {
  welcomeWall.show(false);
  displayWall.show(false);
  if (state.view === 'home') await renderWelcome();
  else if (state.view === 'discover') await renderDiscover();
  else if (state.view === 'display') await renderWallDisplayView();
  else if (state.view === 'lists') await renderListsView();
  else if (state.view === 'catalog') await renderCatalogView();
  else if (state.view === 'rankings') await renderRankingsView();
  else if (state.view === 'filters') await renderFilterPanelView();
  else await renderLibrary();
}

async function setView(view, { preserveDisplayFilters = false, discoverMode = null } = {}) {
  resetAllFilters({ preserveDisplayFilters });
  if (discoverMode) {
    state.discoverMode = discoverMode;
  }
  state.view = view;

  const isCollectionView = ['wall', 'listened', 'wish'].includes(view);
  if (isCollectionView) {
    state.filters.status = view === 'wall' ? 'all' : view;
  }

  const titles = {
    home: '聆听空间',
    wall: '我的唱片墙',
    discover: '发现与导入',
    listened: '听过',
    wish: '想听',
    lists: '专题清单',
    catalog: '资料库管理',
    rankings: '排行与审计',
    filters: '范围筛选',
    display: '墙面展示'
  };
  const pageTitle = titles[view] || '我的唱片墙';

  $('#pageTitle').textContent = pageTitle;
  $('#breadcrumb').textContent = pageTitle;
  $('#pageDescription').textContent = '';
  $('#pageDescription').hidden = true;
  document.title = `${pageTitle} · Album Wall`;

  const hideHero = view === 'home' || view === 'display';
  $('#welcomeSection').hidden = view !== 'home';
  $('#heroSection').hidden = hideHero;
  $('#statsSection').hidden = hideHero || view === 'catalog';
  $('#loginGate').hidden = true;
  $('#wallDisplay').hidden = view !== 'display';
  $('#listsSection').hidden = view !== 'lists';
  $('#catalogSection').hidden = view !== 'catalog';
  $('#rankingsSection').hidden = view !== 'rankings';
  $('#filterSection').hidden = view !== 'filters';
  $('#librarySection').hidden = !(isCollectionView || view === 'discover');
  $('#discoverModeBar').hidden = view !== 'discover';

  const discover = view === 'discover';
  const showStatusFilters = view === 'wall';
  $('#filterRow').hidden = !isCollectionView;
  $('#filterRow').classList.toggle('no-status-tabs', !showStatusFilters);
  $$('#filterRow [data-status]').forEach(btn => { btn.hidden = !showStatusFilters; });
  $('#ratingFilter').hidden = view === 'wish';
  const ratingSortOpt = $('#sortSelect option[value="rating"]');
  if (ratingSortOpt) ratingSortOpt.hidden = view === 'wish';
  $('#sortSelect').hidden = !isCollectionView;
  $('#showFilteredWallBtn').hidden = !isCollectionView;
  $('#sectionTitle').firstChild.textContent = discover
    ? (state.discoverMode === 'local' ? '共享本地曲库 ' : '外部检索结果 ')
    : (view === 'listened' ? '听过 ' : view === 'wish' ? '想听 ' : '我的收藏 ');

  if (discover) {
    $('#searchInput').value = state.discoverMode === 'external' ? state.discoveryQuery : '';
  } else if (isCollectionView) {
    $('#searchInput').value = state.filters.q;
    $('#searchInput').placeholder = '筛选我的唱片、艺人、厂牌或评论…';
    $('#searchField').hidden = true;
    $('#searchKind').hidden = true;
    $('#searchBtn').hidden = true;
  }

  $$('.nav button').forEach(btn => {
    const active = btn.dataset.view === view;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  await renderCurrentView();
}

// ============================================================================
// Auth Modal & DB Status / Backup Modal
// ============================================================================

function openAuthModal(mode = 'login') {
  state.authMode = mode;
  updateAuthUI();
  $$('[data-auth-mode]').forEach(b => b.classList.toggle('active', b.dataset.authMode === mode));
  $('#authSubmitBtn').textContent = mode === 'register' ? '注册并登录' : '立即登录';
  $('#authError').hidden = true;
  if (!$('#authDialog').open) $('#authDialog').showModal();
}

async function openSettingsModal() {
  if (!$('#settingsDialog').open) $('#settingsDialog').showModal();
  $('#dbSummaryText').textContent = '正在读取数据库状态…';
  const status = await checkDbStatus();
  if (!status) {
    $('#dbSummaryText').textContent = `无法连接数据库：${state.dbError}`;
    $('#dbTableCounts').innerHTML = '';
    return;
  }
  $('#dbSummaryText').textContent =
    `已连接 PostgreSQL ${status.version} · 数据库 ${status.database}（schema: ${status.schema || 'album_wall'}）`;
  $('#dbTableCounts').innerHTML = Object.entries(status.counts)
    .map(([tbl, cnt]) => `<div class="table-count-cell"><code>${esc(tbl)}</code><strong>${cnt}</strong></div>`)
    .join('');
}

async function downloadBlob(blob, filename) {
  if (window.albumWallDesktop?.saveFile) {
    const res = await window.albumWallDesktop.saveFile({ bytes: await blob.arrayBuffer(), filename });
    return res.saved;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}

// ============================================================================
// Event Bindings
// ============================================================================

function bindEvents() {
  // Rating dropdown options (0–10 step 0.5)
  const ratingOpts = '<option value="">全部评分</option>' +
    Array.from({ length: 21 }, (_, i) => (20 - i) * 0.5)
      .map(v => `<option value="${v}">≥ ${v.toFixed(1)} 分</option>`).join('');
  $('#ratingFilter').innerHTML = $('#wallRatingFilter').innerHTML = ratingOpts;

  // Navigation
  $$('.nav button[data-view]').forEach(btn => btn.addEventListener('click', () => setView(btn.dataset.view)));
  $('#brandHome').addEventListener('click', e => { e.preventDefault(); setView('home'); });
  $('#discoverBtn').addEventListener('click', () => setView('discover'));
  $('#newAlbumBtn').addEventListener('click', () => openEntityModal('album'));
  $('#welcomeEnterBtn').addEventListener('click', () => setView(state.user ? 'wall' : 'discover'));
  $('#welcomeDisplayBtn').addEventListener('click', () => setView('display'));
  $('#welcomeAuthBtn').addEventListener('click', () => openAuthModal('login'));
  $('#authBtn').addEventListener('click', () => openAuthModal('login'));
  $('#gateLoginBtn').addEventListener('click', () => openAuthModal('login'));
  $('#gateBrowseLocalBtn').addEventListener('click', () => setView('discover', { discoverMode: 'local' }));
  $('#settingsBtn').addEventListener('click', openSettingsModal);

  // Close dialogs
  $$('[data-close]').forEach(btn => {
    btn.type = 'button';
    btn.addEventListener('click', () => $('#' + btn.dataset.close)?.close());
  });
  $$('dialog').forEach(dlg => dlg.addEventListener('click', e => {
    if (e.target !== dlg) return;
    const rect = dlg.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) dlg.close();
  }));

  // Discover sub-tabs
  $$('[data-discover-mode]').forEach(btn =>
    btn.addEventListener('click', () => {
      clearTimeout(searchDebounce);
      cancelSearch();
      state.discoverMode = btn.dataset.discoverMode;
      state.discoveryQuery = '';
      state.search = createDefaultSearchState();
      $('#searchInput').value = '';
      $('#searchField').value = 'all';
      $('#searchKind').value = 'studio';
      renderDiscover();
    })
  );

  // Search & collection filters
  $('#searchForm').addEventListener('submit', e => {
    e.preventDefault();
    if (state.view === 'discover' && state.discoverMode === 'external') runExternalSearch(false);
    else if (state.view === 'discover') renderDiscover();
    else { state.filters.q = $('#searchInput').value; renderLibrary(); }
  });
  $('#searchInput').addEventListener('input', e => {
    clearTimeout(searchDebounce);
    if (state.view === 'discover' && state.discoverMode === 'external') {
      cancelSearch();
      state.search = { ...state.search, phase: 'idle', items: [], total: 0, nextOffset: 0 };
      renderDiscover();
      if (!e.isComposing && e.target.value.trim().length >= 2) {
        runExternalSearch.timer = setTimeout(() => runExternalSearch(false), 600);
      }
    } else if (state.view === 'discover') {
      searchDebounce = setTimeout(() => renderDiscover(), 220);
    } else {
      state.filters.q = e.target.value;
      searchDebounce = setTimeout(() => renderLibrary(), 220);
    }
  });
  $('#searchField').addEventListener('change', () => { if ($('#searchInput').value.trim().length >= 2) runExternalSearch(false); });
  $('#searchKind').addEventListener('change', () => { if ($('#searchInput').value.trim().length >= 2) runExternalSearch(false); });
  $('#loadMoreBtn').addEventListener('click', () => runExternalSearch(true));

  $$('#filterRow [data-status]').forEach(btn =>
    btn.addEventListener('click', () => { state.filters.status = btn.dataset.status; renderLibrary(); })
  );
  $('#artistFilter').addEventListener('change', e => { state.filters.artistId = e.target.value; renderLibrary(); });
  $('#labelFilter').addEventListener('change', e => { state.filters.labelId = e.target.value; renderLibrary(); });
  $('#listFilter').addEventListener('change', e => { state.filters.listId = e.target.value; renderLibrary(); });
  $('#ratingFilter').addEventListener('change', e => { state.filters.minRating = e.target.value; renderLibrary(); });
  $('#yearFromFilter').addEventListener('change', e => { state.filters.yearFrom = e.target.value; renderLibrary(); });
  $('#yearToFilter').addEventListener('change', e => { state.filters.yearTo = e.target.value; renderLibrary(); });
  $('#sortSelect').addEventListener('change', e => { state.filters.sort = e.target.value; renderLibrary(); });

  $('#showFilteredWallBtn').addEventListener('click', () => {
    state.displayFilters = {
      ...createDefaultDisplayFilters(),
      status: state.filters.status,
      artistId: state.filters.artistId,
      labelId: state.filters.labelId,
      listId: state.filters.listId,
      minRating: state.filters.minRating,
      yearFrom: state.filters.yearFrom,
      yearTo: state.filters.yearTo,
      q: state.filters.q
    };
    setView('display', { preserveDisplayFilters: true });
  });

  // Wall Display controls
  for (const [sel, key] of [
    ['#wallStatusFilter', 'status'],
    ['#wallArtistFilter', 'artistId'],
    ['#wallLabelFilter', 'labelId'],
    ['#wallListFilter', 'listId'],
    ['#wallRatingFilter', 'minRating'],
    ['#wallYearFrom', 'yearFrom'],
    ['#wallYearTo', 'yearTo']
  ]) {
    $(sel).addEventListener('change', e => {
      state.displayFilters[key] = e.target.value;
      if (key === 'minRating') {
        state.displayFilters.maxRating = '';
        state.displayFilters.includeUnrated = false;
      }
      renderWallDisplayView();
    });
  }
  $('#wallQueryFilter').addEventListener('input', e => {
    clearTimeout(searchDebounce);
    state.displayFilters.q = e.target.value;
    searchDebounce = setTimeout(() => renderWallDisplayView(), 220);
  });
  $('#resetWallFiltersBtn').addEventListener('click', () => {
    state.displayFilters = createDefaultDisplayFilters();
    renderWallDisplayView();
  });
  $('#pauseWallBtn').addEventListener('click', () => {
    const paused = displayWall.togglePause();
    $('#pauseWallBtn').textContent = paused ? '继续滚动' : '暂停滚动';
  });
  $('#fullscreenWallBtn').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await $('#wallDisplay').requestFullscreen();
    } catch { toast('当前窗口不支持全屏'); }
  });
  document.addEventListener('fullscreenchange', () => {
    const pure = document.fullscreenElement === $('#wallDisplay');
    document.body.classList.toggle('wall-pure-mode', pure);
    $('#fullscreenWallBtn').textContent = pure ? '退出全屏' : '全屏展示';
    if (state.view === 'display') displayWall.show(true);
  });
  $('#exportWallBtn').addEventListener('click', async () => {
    const btn = $('#exportWallBtn');
    btn.disabled = true; btn.textContent = '正在导出…';
    try {
      const blob = await displayWall.export();
      const saved = await downloadBlob(blob, `album-wall-${new Date().toISOString().slice(0, 10)}.png`);
      if (saved) toast('当前墙面已导出为 PNG');
    } catch (error) { toast('导出失败：' + error.message); }
    finally { btn.disabled = $('#displayCanvas').hidden; btn.textContent = '导出 PNG 截图'; }
  });
  $('#backToLibraryBtn').addEventListener('click', async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    setView('wall');
  });
  $('#displayCanvas').addEventListener('click', e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const album = displayWall.albumAt(e.clientX - rect.left, e.clientY - rect.top);
    if (album?.album_id) openAlbumModal(album.album_id);
  });

  // Range Filter panel
  ['#filterMinRating', '#filterMaxRating'].forEach(sel => {
    const el = $(sel);
    el.addEventListener('pointerdown', e => { activeRangeControl = e.currentTarget; updatePanelRangeSummary(); });
    el.addEventListener('focus', e => { activeRangeControl = e.currentTarget; updatePanelRangeSummary(); });
    const rel = () => { activeRangeControl = null; updatePanelRangeSummary(); };
    el.addEventListener('pointerup', rel);
    el.addEventListener('blur', rel);
  });
  $('#filterMinRating').addEventListener('input', e => {
    const clamped = String(Math.min(Number(e.target.value), Number(state.panelFilters.maxRating)));
    state.panelFilters.minRating = clamped;
    e.target.value = clamped;
    updatePanelRangeSummary();
  });
  $('#filterMinRating').addEventListener('change', () => renderFilterPanelView());
  $('#filterMaxRating').addEventListener('input', e => {
    const clamped = String(Math.max(Number(e.target.value), Number(state.panelFilters.minRating)));
    state.panelFilters.maxRating = clamped;
    e.target.value = clamped;
    updatePanelRangeSummary();
  });
  $('#filterMaxRating').addEventListener('change', () => renderFilterPanelView());
  $('#filterIncludeUnrated').addEventListener('change', e => { state.panelFilters.includeUnrated = e.target.checked; renderFilterPanelView(); });
  for (const [sel, key] of [
    ['#panelStatusFilter', 'status'],
    ['#panelArtistFilter', 'artistId'],
    ['#panelLabelFilter', 'labelId'],
    ['#panelListFilter', 'listId'],
    ['#panelYearFrom', 'yearFrom'],
    ['#panelYearTo', 'yearTo']
  ]) {
    $(sel).addEventListener('change', e => { state.panelFilters[key] = e.target.value; renderFilterPanelView(); });
  }
  $('#panelQueryFilter').addEventListener('input', e => {
    clearTimeout(searchDebounce);
    state.panelFilters.q = e.target.value;
    searchDebounce = setTimeout(() => renderFilterPanelView(), 220);
  });
  $('#resetPanelFiltersBtn').addEventListener('click', () => {
    state.panelFilters = createDefaultPanelFilters();
    renderFilterPanelView();
  });
  $('#showRangeOnWallBtn').addEventListener('click', () => {
    const isFullRangeWithUnrated =
      Number(state.panelFilters.minRating) === 0 &&
      Number(state.panelFilters.maxRating) === 10 &&
      state.panelFilters.includeUnrated;
    state.displayFilters = {
      ...createDefaultDisplayFilters(),
      status: state.panelFilters.status,
      artistId: state.panelFilters.artistId,
      labelId: state.panelFilters.labelId,
      listId: state.panelFilters.listId,
      minRating: isFullRangeWithUnrated ? '' : state.panelFilters.minRating,
      maxRating: isFullRangeWithUnrated ? '' : state.panelFilters.maxRating,
      includeUnrated: isFullRangeWithUnrated ? false : state.panelFilters.includeUnrated,
      yearFrom: state.panelFilters.yearFrom,
      yearTo: state.panelFilters.yearTo,
      q: state.panelFilters.q
    };
    setView('display', { preserveDisplayFilters: true });
  });

  // Rankings metric
  $('#rankingMetric').addEventListener('change', e => { state.rankingMetric = e.target.value; renderRankingsView(); });

  // Album Lists actions
  $('#createListBtn').addEventListener('click', () => openEntityModal('list'));
  $('#editListBtn').addEventListener('click', () => { if (state.activeListDetail) openEntityModal('list', state.activeListDetail); });
  $('#deleteListBtn').addEventListener('click', async () => {
    if (!state.activeListDetail) return;
    if (!confirm(`确定删除专题清单《${state.activeListDetail.name}》？`)) return;
    try {
      await listApi.remove(state.activeListDetail.list_id);
      toast('专题清单已删除');
      state.activeListId = null;
      await renderListsView();
    } catch (error) { toast(error.message); }
  });
  $('#showListOnWallBtn').addEventListener('click', () => {
    if (!state.activeListDetail) return;
    state.displayFilters = { ...createDefaultDisplayFilters(), listId: String(state.activeListDetail.list_id) };
    setView('display', { preserveDisplayFilters: true });
  });
  $('#addAlbumToListForm').addEventListener('submit', async e => {
    e.preventDefault();
    const albumId = Number($('#addAlbumToListSelect').value);
    if (!albumId || !state.activeListId) return;
    try {
      await listApi.addItem(state.activeListId, albumId);
      toast('已加入专题清单');
      await renderListsView();
    } catch (error) { toast(error.message); }
  });

  // Catalog tabs & CRUD
  $$('[data-catalog-tab]').forEach(btn =>
    btn.addEventListener('click', () => {
      clearTimeout(searchDebounce);
      state.catalogTab = btn.dataset.catalogTab;
      state.catalogQuery = '';
      $('#catalogSearchInput').value = '';
      renderCatalogView();
    })
  );
  $('#catalogSearchInput').addEventListener('input', e => {
    clearTimeout(searchDebounce);
    state.catalogQuery = e.target.value;
    searchDebounce = setTimeout(() => renderCatalogView(), 220);
  });
  $('#catalogCreateBtn').addEventListener('click', () => {
    const map = { albums: 'album', artists: 'artist', labels: 'label', songs: 'song' };
    openEntityModal(map[state.catalogTab]);
  });

  // Album Detail Modal tabs & forms
  $$('[data-detail-tab]').forEach(btn => btn.addEventListener('click', () => setDetailModalTab(btn.dataset.detailTab)));
  $('#statusInput').addEventListener('change', syncDetailRatingUI);
  $('#ratingInput').addEventListener('input', () => { $('#ratingInput').dataset.unrated = 'false'; syncDetailRatingUI(); });
  $('#clearRatingBtn').addEventListener('click', () => { $('#ratingInput').dataset.unrated = 'true'; syncDetailRatingUI(); });

  $('#recordForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!state.user) { $('#albumDialog').close(); openAuthModal('login'); return; }
    const album = state.editingDetail;
    if (!album) return;
    const status = $('#statusInput').value;
    const rating = status === 'wish' || $('#ratingInput').dataset.unrated === 'true' ? null : Number($('#ratingInput').value);
    const review = $('#noteInput').value.trim() || null;
    try {
      await collectionApi.upsert(album.album_id, { status, rating, review });
      $('#albumDialog').close();
      toast('收藏已保存');
      await Promise.all([checkDbStatus(), refreshStats(), renderCurrentView()]);
    } catch (error) {
      $('#recordError').textContent = error.message;
      $('#recordError').hidden = false;
    }
  });

  $('#removeBtn').addEventListener('click', async () => {
    const album = state.editingDetail;
    if (!album) return;
    try {
      await collectionApi.remove(album.album_id);
      $('#albumDialog').close();
      toast('已移出收藏');
      await Promise.all([checkDbStatus(), refreshStats(), renderCurrentView()]);
    } catch (error) {
      $('#recordError').textContent = error.message;
      $('#recordError').hidden = false;
    }
  });

  $('#detailAddToListForm').addEventListener('submit', async e => {
    e.preventDefault();
    const listId = Number($('#detailListSelect').value);
    const album = state.editingDetail;
    if (!listId || !album) return;
    try {
      await listApi.addItem(listId, album.album_id);
      toast('已加入专题清单');
      await openAlbumModal(album.album_id, 'collection');
      await Promise.all([refreshStats(), renderCurrentView()]);
    } catch (error) { toast(error.message); }
  });

  $('#editAlbumForm').addEventListener('submit', async e => {
    e.preventDefault();
    const album = state.editingDetail;
    if (!album) return;
    try {
      await albumApi.update(album.album_id, {
        title: $('#editAlbumTitle').value,
        album_type: $('#editAlbumType').value,
        first_release_year: $('#editAlbumYear').value || null,
        cover_url: $('#editAlbumCover').value || null,
        description: $('#editAlbumDesc').value || null
      });
      toast('专辑基本资料已更新');
      await openAlbumModal(album.album_id, 'manage');
      await Promise.all([refreshStats(), renderCurrentView()]);
    } catch (error) { toast(error.message); }
  });

  $('#deleteAlbumBtn').addEventListener('click', async () => {
    const album = state.editingDetail;
    if (!album) return;
    if (!confirm(`确认删除专辑《${album.title}》？`)) return;
    try {
      await albumApi.remove(album.album_id);
      $('#albumDialog').close();
      toast('专辑已删除');
      await Promise.all([checkDbStatus(), refreshStats(), renderCurrentView()]);
    } catch (error) { toast(error.message); }
  });

  $('#addAlbumArtistForm').addEventListener('submit', async e => {
    e.preventDefault();
    const album = state.editingDetail;
    if (!album) return;
    try {
      await albumApi.addArtist(album.album_id, {
        primary_name: $('#addAlbumArtistName').value,
        role: $('#addAlbumArtistRole').value || 'primary'
      });
      $('#addAlbumArtistName').value = '';
      toast('已关联艺人');
      await openAlbumModal(album.album_id, 'manage');
      await Promise.all([refreshStats(), renderCurrentView()]);
    } catch (error) { toast(error.message); }
  });

  $('#addAlbumLabelForm').addEventListener('submit', async e => {
    e.preventDefault();
    const album = state.editingDetail;
    if (!album) return;
    try {
      await albumApi.addLabel(album.album_id, {
        name: $('#addAlbumLabelName').value,
        label_role: $('#addAlbumLabelRole').value || 'release'
      });
      $('#addAlbumLabelName').value = '';
      toast('已关联唱片公司');
      await openAlbumModal(album.album_id, 'manage');
      await Promise.all([refreshStats(), renderCurrentView()]);
    } catch (error) { toast(error.message); }
  });

  $('#addAlbumTrackForm').addEventListener('submit', async e => {
    e.preventDefault();
    const album = state.editingDetail;
    if (!album) return;
    const existingSongId = $('#trackExistingSongSelect').value;
    const payload = {
      disc_no: Number($('#trackDiscInput').value),
      track_no: Number($('#trackNoInput').value),
      duration_sec: $('#trackDurationInput').value === '' ? null : Number($('#trackDurationInput').value),
      ...(existingSongId
        ? { song_id: Number(existingSongId) }
        : {
            title: $('#trackTitleInput').value,
            composer: $('#trackComposerInput').value || null,
            lyricist: $('#trackLyricistInput').value || null
          })
    };
    try {
      await albumApi.addTrack(album.album_id, payload);
      toast('已添加曲目');
      await openAlbumModal(album.album_id, 'manage');
      await renderCurrentView();
    } catch (error) { toast(error.message); }
  });

  // Generic Entity Form submit
  $('#entityForm').addEventListener('submit', async e => {
    e.preventDefault();
    const modal = state.entityModal;
    if (!modal) return;
    const fd = new FormData(e.currentTarget);
    const data = Object.fromEntries(fd.entries());
    try {
      if (modal.kind === 'album') {
        const payload = {
          title: data.title,
          album_type: data.album_type,
          first_release_year: data.first_release_year || null,
          cover_url: data.cover_url || null,
          description: data.description || null,
          artists: data.artist_name?.trim() ? [{ primary_name: data.artist_name.trim(), role: 'primary' }] : [],
          labels: data.label_name?.trim() ? [{ name: data.label_name.trim(), label_role: 'release' }] : [],
          collection: data.collect_status ? { status: data.collect_status, rating: null, review: null } : null
        };
        const res = await albumApi.create(payload);
        $('#entityDialog').close();
        toast(`已新增专辑《${res.album.title}》`);
      } else if (modal.kind === 'artist') {
        if (modal.existing) await artistApi.update(modal.existing.artist_id, data);
        else await artistApi.create(data);
        $('#entityDialog').close();
        toast(modal.existing ? '艺人资料已更新' : '已新增艺人');
      } else if (modal.kind === 'label') {
        if (modal.existing) await labelApi.update(modal.existing.label_id, data);
        else await labelApi.create(data);
        $('#entityDialog').close();
        toast(modal.existing ? '唱片公司资料已更新' : '已新增唱片公司');
      } else if (modal.kind === 'song') {
        if (modal.existing) await songApi.update(modal.existing.song_id, data);
        else await songApi.create(data);
        $('#entityDialog').close();
        toast(modal.existing ? '歌曲作品资料已更新' : '已新增歌曲作品');
      } else if (modal.kind === 'track') {
        const { albumId, track } = modal.existing;
        await albumApi.updateTrack(albumId, track.disc_no, track.track_no, {
          disc_no: Number(data.disc_no),
          track_no: Number(data.track_no),
          duration_sec: data.duration_sec === '' ? null : Number(data.duration_sec),
          title: data.title,
          composer: data.composer || null,
          lyricist: data.lyricist || null,
          language: data.language || null
        });
        $('#entityDialog').close();
        toast('曲目信息已更新');
        await openAlbumModal(albumId, 'manage');
      } else if (modal.kind === 'list') {
        if (modal.existing) await listApi.update(modal.existing.list_id, data);
        else {
          const created = await listApi.create(data);
          state.activeListId = created.list.list_id;
        }
        $('#entityDialog').close();
        toast(modal.existing ? '专题清单已更新' : '专题清单已创建');
      }
      await Promise.all([checkDbStatus(), refreshStats(), renderCurrentView()]);
    } catch (error) {
      $('#entityFormError').textContent = error.message;
      $('#entityFormError').hidden = false;
    }
  });

  // Auth Modal
  $$('[data-auth-mode]').forEach(btn =>
    btn.addEventListener('click', () => openAuthModal(btn.dataset.authMode))
  );
  $$('[data-demo-user]').forEach(btn =>
    btn.addEventListener('click', () => {
      openAuthModal('login');
      $('#authUsername').value = btn.dataset.demoUser;
      $('#authPassword').value = 'albumwall';
    })
  );
  $('#authForm').addEventListener('submit', async e => {
    e.preventDefault();
    const username = $('#authUsername').value.trim();
    const password = $('#authPassword').value;
    $('#authError').hidden = true;
    try {
      const res = state.authMode === 'register'
        ? await authApi.register(username, password)
        : await authApi.login(username, password);
      resetStateForAccountSwitch();
      state.user = res.user;
      updateAuthUI();
      $('#authDialog').close();
      toast(`欢迎，${res.user.username}`);
      await setView('home');
    } catch (error) {
      $('#authError').textContent = error.message;
      $('#authError').hidden = false;
    }
  });
  $('#profileUpdateForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!state.user) return;
    const username = $('#profileNewUsername').value.trim();
    const currentPassword = $('#profileCurrentPassword').value;
    const newPassword = $('#profileNewPassword').value;
    $('#profileError').hidden = true;
    if ((!username || username === state.user.username) && !newPassword) {
      $('#profileError').textContent = '请填写新的用户名或新密码后再保存';
      $('#profileError').hidden = false;
      return;
    }
    try {
      const res = await authApi.updateMe({
        username: username || undefined,
        currentPassword: currentPassword || undefined,
        newPassword: newPassword || undefined
      });
      state.user = res.user;
      updateAuthUI();
      toast('账号信息已更新');
      await renderCurrentView();
    } catch (error) {
      $('#profileError').textContent = error.message;
      $('#profileError').hidden = false;
    }
  });
  $('#deleteAccountBtn').addEventListener('click', async () => {
    if (!state.user) return;
    const password = prompt(
      `确认永久注销账号「${state.user.username}」？注销后将清除你的个人收藏与专题清单。\n请输入当前密码以确认：`
    );
    if (password === null) return;
    $('#profileError').hidden = true;
    try {
      await authApi.deleteMe(password);
      resetStateForAccountSwitch();
      state.user = null;
      updateAuthUI();
      $('#authDialog').close();
      toast('账号已注销');
      await setView('home');
    } catch (error) {
      $('#profileError').textContent = error.message;
      $('#profileError').hidden = false;
    }
  });
  $('#logoutBtn').addEventListener('click', async () => {
    await authApi.logout();
    resetStateForAccountSwitch();
    state.user = null;
    updateAuthUI();
    $('#authDialog').close();
    toast('已退出登录');
    await setView('home');
  });

  // Backup import / export
  $('#importBuiltinBtn').addEventListener('click', async () => {
    if (!state.user) { $('#settingsDialog').close(); openAuthModal('login'); toast('请先登录账号后再导入演示备份'); return; }
    const btn = $('#importBuiltinBtn');
    btn.disabled = true; btn.textContent = '导入中…';
    try {
      const res = await dbApi.importBuiltinBackup();
      toast(`已导入 ${res.importedCollections} 条收藏（新增 ${res.importedAlbums} 张专辑）`);
      await Promise.all([openSettingsModal(), refreshStats(), renderCurrentView()]);
    } catch (error) {
      toast('导入失败：' + error.message);
    } finally {
      btn.disabled = false; btn.textContent = '一键导入内置 170 张唱片备份';
    }
  });
  $('#importBtn').addEventListener('click', () => $('#importInput').click());
  $('#importInput').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      if (!state.user) { openAuthModal('login'); toast('请先登录账号'); return; }
      const parsed = JSON.parse(await file.text());
      const res = await dbApi.importBackup(parsed);
      const listHint = res.importedLists ? `、${res.importedLists} 个专题清单` : '';
      toast(`已导入 ${res.importedCollections} 条收藏（新增 ${res.importedAlbums} 张专辑${listHint}）`);
      await Promise.all([openSettingsModal(), refreshStats(), renderCurrentView()]);
    } catch (error) {
      toast('导入失败：' + error.message);
    } finally {
      e.target.value = '';
    }
  });
  $('#exportBtn').addEventListener('click', async () => {
    if (!state.user) { openAuthModal('login'); toast('请先登录账号'); return; }
    try {
      const data = await dbApi.exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const saved = await downloadBlob(blob, `album-wall-${state.user.username}-${new Date().toISOString().slice(0, 10)}.json`);
      if (saved) toast('已导出 JSON 备份');
    } catch (error) {
      toast('导出失败：' + error.message);
    }
  });
}

// ============================================================================
// App Initialization
// ============================================================================

async function bootstrap() {
  bindEvents();
  await Promise.all([checkDbStatus(), refreshSession()]);
  await setView('home');
}

bootstrap();
