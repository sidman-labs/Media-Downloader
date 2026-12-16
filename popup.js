// Media Downloader popup / full-page controller.
// Runs inside an extension page, so DOM APIs and extension APIs are both available.

const MAX_FILENAME_LENGTH = 120;

const SOURCE_LABELS = {
  network: 'Network',
  page: 'Page',
  dom: 'Page',
  link: 'Link',
  performance: 'Site data'
};

const EXT_BY_TYPE = {
  MP4: 'mp4',
  WEBM: 'webm',
  OGG: 'ogg',
  MP3: 'mp3',
  M4A: 'm4a',
  AAC: 'aac',
  WAV: 'wav',
  FLAC: 'flac',
  'DASH (MPD)': 'mpd'
};

const EMPTY_ICON = `
  <svg class="empty-icon" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
  </svg>`;

const state = {
  tabId: null,
  videos: [],
  query: '',
  filter: 'all',
  sort: 'default',
  historyUrls: new Set(),
  activeDownloads: new Map(),
  cardEntries: new Map(),
  preview: null,
  scanRunning: false,
  scanCompleted: false,
  announcedDownloads: new Map()
};

const els = {};
const downloadEntries = new Map();
const downloadSamples = new Map();
let downloadRefreshTimer = null;
let confirmResolver = null;
let previewFFmpegPromise = null;

document.addEventListener('DOMContentLoaded', init);

async function init() {
  cacheElements();
  setupTabs();
  setupToolbar();
  setupDialogs();
  setupMessageListeners();
  setupStorageListeners();

  const params = new URLSearchParams(location.search);
  const requestedTabId = Number(params.get('tabId'));
  if (Number.isFinite(requestedTabId) && requestedTabId > 0) {
    state.tabId = requestedTabId;
  } else {
    const activeTab = await getActiveTab();
    if (!activeTab) {
      els.videoList.textContent = '';
      els.videoList.appendChild(emptyState('Active tab not found', 'Open a normal page with a video, then reopen Media Downloader.'));
      updateListStatus('');
      return;
    }
    state.tabId = activeTab.id;
  }

  els.clearList.addEventListener('click', onClearDetectedClick);
  els.clearHistory.addEventListener('click', onClearHistoryClick);
  els.downloadList.addEventListener('click', onDownloadListClick);
  els.openTab.addEventListener('click', () => {
    if (!state.tabId) return;
    chrome.tabs.create({ url: chrome.runtime.getURL(`popup.html?tabId=${state.tabId}`) });
  });

  await Promise.all([refreshHistory(), refreshDownloadManager()]);
  await loadDetectedFromStorage();

  if (state.videos.length) renderFromState();
  await scanPage();
}

function cacheElements() {
  els.videoList = document.getElementById('video-list');
  els.count = document.getElementById('detected-count');
  els.clearList = document.getElementById('clear-list');
  els.openTab = document.getElementById('open-tab');
  els.rescan = document.getElementById('rescan');
  els.searchInput = document.getElementById('search-input');
  els.filters = Array.from(document.querySelectorAll('.chip[data-filter]'));
  els.sortSelect = document.getElementById('sort-select');
  els.listStatus = document.getElementById('list-status');
  els.downloadAll = document.getElementById('download-all');

  els.downloadCount = document.getElementById('download-count');
  els.downloadList = document.getElementById('download-list');
  els.downloadsLive = document.getElementById('downloads-live');
  els.historyList = document.getElementById('history-list');
  els.clearHistory = document.getElementById('clear-history');

  els.toastContainer = document.getElementById('toast-container');

  els.previewDialog = document.getElementById('preview-dialog');
  els.previewTitle = document.getElementById('preview-title');
  els.previewMeta = document.getElementById('preview-meta');
  els.previewStatus = document.getElementById('preview-status');
  els.previewStage = document.getElementById('preview-stage');
  els.variantSection = document.getElementById('variant-section');
  els.variantList = document.getElementById('variant-list');
  els.previewDownload = document.getElementById('preview-download');
  els.previewCopy = document.getElementById('preview-copy');
  els.previewOpen = document.getElementById('preview-open');
  els.previewClose = document.getElementById('preview-close');

  els.confirmDialog = document.getElementById('confirm-dialog');
  els.confirmTitle = document.getElementById('confirm-title');
  els.confirmMessage = document.getElementById('confirm-message');
  els.confirmOk = document.getElementById('confirm-ok');
  els.confirmCancel = document.getElementById('confirm-cancel');
}

/* -------------------------------------------------------------------------- */
/* Tabs                                                                        */
/* -------------------------------------------------------------------------- */

function setupTabs() {
  const buttons = Array.from(document.querySelectorAll('.tab-button'));

  buttons.forEach((button, index) => {
    button.addEventListener('click', () => activateTab(button.dataset.view));
    button.addEventListener('keydown', (event) => {
      let nextIndex = null;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % buttons.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + buttons.length) % buttons.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = buttons.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      activateTab(buttons[nextIndex].dataset.view, true);
    });
  });
}

function activateTab(viewName, focusButton = false) {
  const target = document.querySelector(`.tab-button[data-view="${viewName}"]`);
  if (!target) return;

  document.querySelectorAll('.tab-button').forEach((tab) => {
    const isActive = tab === target;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', String(isActive));
    tab.tabIndex = isActive ? 0 : -1;
  });

  document.querySelectorAll('.app-view').forEach((view) => view.classList.remove('active'));
  document.getElementById(`${viewName}-view`)?.classList.add('active');

  if (focusButton) target.focus();
  if (viewName === 'downloads') refreshDownloadManager();
  if (viewName === 'history') refreshHistory();
}

/* -------------------------------------------------------------------------- */
/* Toolbar: search, filter, rescan                                             */
/* -------------------------------------------------------------------------- */

function setupToolbar() {
  els.searchInput.addEventListener('input', () => {
    state.query = els.searchInput.value.trim().toLowerCase();
    renderFromState();
  });

  els.filters.forEach((chip) => {
    chip.addEventListener('click', () => {
      state.filter = chip.dataset.filter;
      els.filters.forEach((item) => {
        const isActive = item === chip;
        item.classList.toggle('active', isActive);
        item.setAttribute('aria-pressed', String(isActive));
      });
      renderFromState();
    });
  });

  els.rescan.addEventListener('click', scanPage);
  els.downloadAll.addEventListener('click', onDownloadAllClick);
  els.sortSelect.addEventListener('change', () => {
    state.sort = els.sortSelect.value;
    renderFromState();
  });
}

/* -------------------------------------------------------------------------- */
/* Scanning                                                                    */
/* -------------------------------------------------------------------------- */

async function getActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  } catch (error) {
    console.error('Could not read the active tab:', error);
    return null;
  }
}

async function scanPage() {
  if (!state.tabId || state.scanRunning) return;

  state.scanRunning = true;
  els.rescan.disabled = true;
  updateListStatus('Scanning page…');

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: state.tabId, allFrames: true },
      func: scrapeVideosFromDOM
    });

    const scraped = [];
    let pageTitle = '';
    let pageThumbnail = '';

    for (const result of results || []) {
      const payload = result?.result;
      if (!payload) continue;
      if (Array.isArray(payload.videos)) scraped.push(...payload.videos);
      if (!pageTitle && payload.title) pageTitle = payload.title;
      if (!pageThumbnail && payload.thumbnail) pageThumbnail = payload.thumbnail;
    }

    if (scraped.length || pageTitle || pageThumbnail) {
      await sendMessage({
        action: 'addScrapedVideos',
        tabId: state.tabId,
        videos: scraped,
        pageTitle,
        pageThumbnail
      });
    }

    const response = await sendMessage({ action: 'getDetectedVideos', tabId: state.tabId });
    if (Array.isArray(response?.videos) && response.videos.length) {
      state.videos = response.videos;
    } else {
      await loadDetectedFromStorage();
    }

    state.scanCompleted = true;
    renderFromState();
  } catch (error) {
    console.warn('Page scan unavailable:', error.message);
    state.scanCompleted = true;
    if (state.videos.length) {
      renderFromState();
      updateListStatus('Scanning is unavailable on this page.');
    } else {
      updateListStatus('');
      showEmptyState(
        'Scanning is not available here',
        'Chrome blocks extensions on browser pages and the Web Store. Open a normal page with media and press Scan again.',
        true
      );
    }
  } finally {
    state.scanRunning = false;
    els.rescan.disabled = false;
  }
}

/* -------------------------------------------------------------------------- */
/* State and storage                                                           */
/* -------------------------------------------------------------------------- */

async function loadDetectedFromStorage() {
  if (!state.tabId) return;
  try {
    const key = `tab_${state.tabId}`;
    const stored = await chrome.storage.local.get(key);
    const videos = stored[key];
    if (Array.isArray(videos) && videos.length) state.videos = videos;
  } catch (error) {
    console.warn('Could not read stored detections:', error);
  }
}

function setupStorageListeners() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !state.tabId) return;

    const key = `tab_${state.tabId}`;
    if (Object.prototype.hasOwnProperty.call(changes, key)) {
      state.videos = changes[key].newValue || [];
      state.scanCompleted = true;
      renderFromState();
    }
    if (changes.downloadHistory) refreshHistory();
  });
}

function setupMessageListeners() {
  chrome.runtime.onMessage.addListener((message) => {
    if (!message) return;
    if (message.action === 'downloadsUpdated') {
      scheduleDownloadRefresh();
    } else if (message.action === 'downloadComplete') {
      showToast(`${message.title || 'File'} downloaded`, 'success');
      refreshHistory();
      scheduleDownloadRefresh();
    } else if (message.action === 'historyUpdated') {
      refreshHistory();
    }
  });
}

async function sendMessage(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    console.warn('Extension message failed:', message.action, error);
    return { success: false, error: error.message };
  }
}

/* -------------------------------------------------------------------------- */
/* Rendering: detected media                                                   */
/* -------------------------------------------------------------------------- */

function getVisibleVideos() {
  return state.videos
    .filter((video) => matchesFilter(video) && matchesQuery(video))
    .sort((a, b) => {
      if (state.sort === 'largest') return (b.size || 0) - (a.size || 0);
      if (state.sort === 'newest') return (b.detectedAt || 0) - (a.detectedAt || 0);
      const aPage = a.source && a.source !== 'network' ? 1 : 0;
      const bPage = b.source && b.source !== 'network' ? 1 : 0;
      if (aPage !== bPage) return bPage - aPage;
      return (b.size || 0) - (a.size || 0);
    });
}

function matchesFilter(video) {
  if (state.filter === 'all') return true;
  if (state.filter === 'audio') return isAudioType(video.type);
  if (state.filter === 'video') return !isAudioType(video.type);
  if (state.filter === 'hls') return isHlsType(video.type);
  return true;
}

function matchesQuery(video) {
  if (!state.query) return true;
  const haystack = [
    video.title,
    video.filename,
    video.url,
    video.type,
    getDomainName(video.url)
  ].join(' ').toLowerCase();
  return haystack.includes(state.query);
}

function renderFromState() {
  els.count.textContent = String(state.videos.length);
  const visible = getVisibleVideos();
  const directTargets = visible.filter((video) =>
    !isHlsType(video.type) && !isDashType(video.type)
  );
  els.downloadAll.hidden = directTargets.length === 0;

  if (!state.videos.length) {
    if (!state.scanCompleted) {
      updateListStatus('Scanning page…');
      return;
    }
    clearCards();
    showEmptyState(
      'No downloadable videos found',
      'Play the video, then press Scan again. Some sites only expose streams after playback starts.',
      true
    );
    updateListStatus('');
    return;
  }

  if (!visible.length) {
    hideAllCards();
    showNoResults();
    updateListStatus(`0 of ${state.videos.length} items`);
    return;
  }

  renderCards(visible);
  updateListStatus(
    visible.length === state.videos.length
      ? `${state.videos.length} ${state.videos.length === 1 ? 'item' : 'items'}`
      : `${visible.length} of ${state.videos.length} items`
  );
}

function renderCards(videos) {
  removePlaceholders();

  const stillPresent = new Set(state.videos.map((video) => video.url));
  for (const [url, entry] of Array.from(state.cardEntries)) {
    if (!stillPresent.has(url)) {
      entry.card.remove();
      state.cardEntries.delete(url);
    }
  }

  for (const entry of state.cardEntries.values()) entry.card.hidden = true;

  videos.forEach((video, index) => {
    let entry = state.cardEntries.get(video.url);
    if (!entry) {
      entry = createCard(video);
      state.cardEntries.set(video.url, entry);
    }
    entry.card.hidden = false;
    updateCard(entry, video, index);
    // appendChild moves existing nodes, so progress DOM and listeners survive.
    els.videoList.appendChild(entry.card);
  });
}

function clearCards() {
  for (const entry of state.cardEntries.values()) entry.card.remove();
  state.cardEntries.clear();
}

function hideAllCards() {
  for (const entry of state.cardEntries.values()) entry.card.hidden = true;
}

function removePlaceholders() {
  els.videoList.querySelectorAll('.empty-state, .no-results, .skeleton-card').forEach((node) => node.remove());
}

function showEmptyState(title, description, withScanButton = false) {
  clearCards();
  els.videoList.textContent = '';
  els.videoList.appendChild(emptyState(title, description, { scan: withScanButton }));
}

function emptyState(title, description, options = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'empty-state';
  wrap.innerHTML = `${EMPTY_ICON}<p class="empty-title"></p><p class="empty-desc"></p>`;
  wrap.querySelector('.empty-title').textContent = title;
  wrap.querySelector('.empty-desc').textContent = description;

  if (options.scan) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-ghost empty-scan';
    button.textContent = 'Scan again';
    button.addEventListener('click', scanPage);
    wrap.appendChild(button);
  }
  return wrap;
}

function showNoResults() {
  els.videoList.querySelectorAll('.empty-state, .no-results, .skeleton-card').forEach((node) => node.remove());
  const wrap = document.createElement('div');
  wrap.className = 'empty-state no-results';
  wrap.innerHTML = '<p class="empty-title">No matches</p><p class="empty-desc">Try a different search or filter.</p>';
  els.videoList.appendChild(wrap);
}

function updateListStatus(text) {
  els.listStatus.textContent = text;
}

/* -------------------------------------------------------------------------- */
/* Cards                                                                       */
/* -------------------------------------------------------------------------- */

function createCard(video) {
  const card = document.createElement('div');
  card.className = 'video-card';
  card.innerHTML = `
    <div class="card-top">
      <div class="thumb-wrap">
        <img class="card-thumb" alt="" loading="lazy" hidden>
        <span class="thumb-fallback" aria-hidden="true">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6">
            <path stroke-linecap="round" stroke-linejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"></path>
            <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
          </svg>
        </span>
        <span class="source-badge" hidden></span>
      </div>
      <div class="card-heading">
        <div class="video-title"></div>
        <div class="card-sub">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9"></path>
          </svg>
          <span class="video-domain"></span>
        </div>
      </div>
      <span class="tag card-tag"></span>
    </div>

    <div class="card-info"></div>
    <div class="downloaded-badge" hidden>Downloaded</div>

    <div class="card-actions">
      <button class="btn btn-primary btn-download" type="button">
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
        <span class="btn-label">Download video</span>
      </button>
      <button class="btn btn-ghost btn-icon btn-preview" type="button" title="Preview" aria-label="Preview media">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"></path>
          <circle cx="12" cy="12" r="3"></circle>
        </svg>
      </button>
      <button class="btn btn-ghost btn-icon btn-copy" type="button" title="Copy URL" aria-label="Copy media URL">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <rect x="9" y="9" width="11" height="11" rx="2"></rect>
          <path d="M5 15V5a2 2 0 012-2h10"></path>
        </svg>
      </button>
      <button class="btn btn-ghost btn-icon btn-open" type="button" title="Open in new tab" aria-label="Open media in a new tab">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
          <polyline points="15 3 21 3 21 9"></polyline>
          <line x1="10" y1="14" x2="21" y2="3"></line>
        </svg>
      </button>
    </div>

    <div class="download-message" role="status" aria-live="polite"></div>

    <div class="download-progress-container" hidden>
      <div class="progress-header">
        <span class="progress-status"></span>
        <span class="progress-percent"></span>
        <button class="btn-cancel" type="button">Cancel</button>
      </div>
      <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <div class="progress-fill"></div>
      </div>
    </div>`;

  const entry = {
    card,
    video,
    index: 0,
    thumbSrc: '',
    thumbImg: card.querySelector('.card-thumb'),
    thumbFallback: card.querySelector('.thumb-fallback'),
    sourceBadge: card.querySelector('.source-badge'),
    titleEl: card.querySelector('.video-title'),
    domainEl: card.querySelector('.video-domain'),
    tagEl: card.querySelector('.card-tag'),
    infoEl: card.querySelector('.card-info'),
    downloadedBadge: card.querySelector('.downloaded-badge'),
    dlBtn: card.querySelector('.btn-download'),
    dlLabel: card.querySelector('.btn-label'),
    previewBtn: card.querySelector('.btn-preview'),
    copyBtn: card.querySelector('.btn-copy'),
    openBtn: card.querySelector('.btn-open'),
    messageEl: card.querySelector('.download-message'),
    progressContainer: card.querySelector('.download-progress-container'),
    progressStatus: card.querySelector('.progress-status'),
    progressPercent: card.querySelector('.progress-percent'),
    progressTrack: card.querySelector('.progress-track'),
    progressFill: card.querySelector('.progress-fill'),
    cancelBtn: card.querySelector('.btn-cancel')
  };

  entry.thumbImg.addEventListener('error', () => {
    entry.thumbImg.hidden = true;
    entry.thumbFallback.hidden = false;
  });

  entry.dlBtn.addEventListener('click', () => handleDownloadClick(entry));
  entry.previewBtn.addEventListener('click', () => openPreview(entry.video));
  entry.copyBtn.addEventListener('click', () => copyText(entry.video.url));
  entry.openBtn.addEventListener('click', () => openMedia(entry.video.url));
  entry.cancelBtn.addEventListener('click', () => {
    const downloader = state.activeDownloads.get(entry.video.url);
    if (downloader) downloader.cancel();
  });

  return entry;
}

function updateCard(entry, video, index) {
  entry.video = video;
  entry.index = index;

  const title = video.title || video.filename || 'Detected media';
  entry.titleEl.textContent = title;
  entry.titleEl.title = title;
  entry.domainEl.textContent = getDomainName(video.url);
  entry.domainEl.title = video.url;

  const dash = isDashType(video.type);
  const hls = isHlsType(video.type);
  const audio = isAudioType(video.type);
  const extension = extFor(video);

  entry.tagEl.textContent = `${video.quality ? `${video.quality} · ` : ''}${hls ? 'HLS' : dash ? 'DASH' : extension.toUpperCase()}`;
  entry.tagEl.className = `tag card-tag ${hls ? 'tag-hls' : dash ? 'tag-dash' : audio ? 'tag-audio' : 'tag-mp4'}`;

  const sourceLabel = SOURCE_LABELS[video.source] || '';
  entry.sourceBadge.hidden = !sourceLabel;
  entry.sourceBadge.textContent = sourceLabel;
  entry.sourceBadge.dataset.source = video.source || 'network';

  updateThumbnail(entry, video);
  updateInfoChips(entry, video);

  const downloaded = state.historyUrls.has(video.url);
  entry.downloadedBadge.hidden = !downloaded;
  entry.card.classList.toggle('is-downloaded', downloaded);

  const downloading = state.activeDownloads.has(video.url);
  entry.progressContainer.hidden = !downloading;

  entry.dlLabel.textContent = audio ? 'Download Audio' : 'Download Video';
  entry.dlBtn.disabled = dash || downloading;
  entry.dlBtn.title = dash ? 'DASH (.mpd) streams are not supported yet.' : '';
  entry.previewBtn.disabled = dash || downloading;
  entry.previewBtn.title = dash ? 'DASH streams cannot be previewed yet.' : 'Preview media';
  entry.copyBtn.disabled = false;
  entry.openBtn.disabled = !/^https?:|^file:/i.test(video.url);
}

function updateThumbnail(entry, video) {
  const source = video.thumbnail || faviconUrl(video.url);
  if (!source) {
    entry.thumbSrc = '';
    entry.thumbImg.hidden = true;
    entry.thumbFallback.hidden = false;
    return;
  }
  if (entry.thumbSrc === source) return;
  entry.thumbSrc = source;
  entry.thumbImg.hidden = false;
  entry.thumbFallback.hidden = true;
  entry.thumbImg.src = source;
}

function updateInfoChips(entry, video) {
  entry.infoEl.textContent = '';
  const chips = [];
  if (video.width && video.height) chips.push(`${video.width}×${video.height}`);
  const duration = formatDuration(video.duration);
  if (duration) chips.push(duration);
  if (video.size) chips.push(formatBytes(video.size));

  for (const text of chips) {
    const chip = document.createElement('span');
    chip.className = 'info-chip';
    chip.textContent = text;
    entry.infoEl.appendChild(chip);
  }
  entry.infoEl.hidden = chips.length === 0;
}

function setCardMessage(entry, text, isError) {
  if (!entry) return;
  entry.messageEl.textContent = text;
  entry.messageEl.classList.toggle('download-message-error', Boolean(isError));
}

function setCardProgress(entry, visible, status, percent) {
  if (!entry) return;
  entry.progressContainer.hidden = !visible;
  const dash = isDashType(entry.video?.type);
  entry.dlBtn.disabled = visible || dash;
  entry.previewBtn.disabled = visible || dash;
  if (!visible) {
    entry.progressFill.style.width = '0%';
    entry.progressTrack.setAttribute('aria-valuenow', '0');
    return;
  }
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  entry.progressStatus.textContent = status || '';
  entry.progressPercent.textContent = `${Math.round(value)}%`;
  entry.progressFill.style.width = `${value}%`;
  entry.progressTrack.setAttribute('aria-valuenow', String(Math.round(value)));
}

/* -------------------------------------------------------------------------- */
/* Card actions                                                                */
/* -------------------------------------------------------------------------- */

function handleDownloadClick(entry) {
  const video = entry.video;
  if (isDashType(video.type)) {
    showToast('DASH (.mpd) streams are not supported yet.', 'error');
    return;
  }
  if (isHlsType(video.type)) {
    openPreview(video, { mode: 'download' });
    return;
  }
  startDirectDownload(video, entry);
}

async function startDirectDownload(video, entry) {
  if (!entry) entry = state.cardEntries.get(video.url);
  setCardMessage(entry, 'Starting download…', false);

  const result = await sendMessage({
    action: 'startDirectDownload',
    url: video.url,
    filename: buildDownloadFilename(video.title, extFor(video), entry?.index || 0),
    title: video.title,
    type: video.type
  });

  if (!result || !result.success) {
    const errorText = result?.error || 'Download could not be started.';
    setCardMessage(entry, `Download failed: ${errorText}`, true);
    showToast(`Download failed: ${errorText}`, 'error');
    return;
  }

  setCardMessage(entry, 'Download started. Check the Downloads tab.', false);
  showToast('Download started', 'success');
  refreshDownloadManager();
}

function startHlsDownload(video, playlistUrl) {
  if (state.activeDownloads.has(video.url)) {
    showToast('A download is already running for this stream.', 'info');
    return;
  }

  const entry = state.cardEntries.get(video.url);
  const index = entry?.index || 0;
  const filename = buildDownloadFilename(video.title, 'mp4', index);

  setCardMessage(entry, '', false);
  setCardProgress(entry, true, 'Preparing stream…', 0);

  const downloader = new HLSDownloader(
    playlistUrl,
    filename,
    (status, percent) => setCardProgress(entry, true, status, percent),
    async (downloadId) => {
      state.activeDownloads.delete(video.url);
      setCardProgress(entry, false);
      if (downloadId === null) {
        setCardMessage(entry, 'Download cancelled.', false);
        return;
      }
      setCardMessage(entry, 'Download started. Check the Downloads tab.', false);
      showToast('HLS download started', 'success');
      await sendMessage({
        action: 'registerDownloadJob',
        job: {
          downloadId,
          title: video.title || filename,
          filename,
          url: video.url,
          type: video.type
        }
      });
      refreshDownloadManager();
      refreshHistory();
    },
    (error) => {
      state.activeDownloads.delete(video.url);
      setCardProgress(entry, false);
      setCardMessage(entry, `Download failed: ${error.message}`, true);
      showToast(`Download failed: ${error.message}`, 'error');
    }
  );

  state.activeDownloads.set(video.url, downloader);
  downloader.start();
}

async function onDownloadAllClick() {
  const targets = getVisibleVideos().filter((video) =>
    !isHlsType(video.type) && !isDashType(video.type)
  );
  if (!targets.length) return;

  const confirmed = await askConfirm({
    title: 'Download all direct files?',
    message: `Starts ${targets.length} browser download${targets.length === 1 ? '' : 's'} without a save dialog. HLS streams are skipped.`,
    confirmLabel: 'Download all'
  });
  if (!confirmed) return;

  let started = 0;
  for (const video of targets) {
    const entry = state.cardEntries.get(video.url);
    const result = await sendMessage({
      action: 'startDirectDownload',
      url: video.url,
      filename: buildDownloadFilename(video.title, extFor(video), entry?.index || 0),
      title: video.title,
      type: video.type,
      saveAs: false
    });
    if (result && result.success) started++;
  }

  showToast(
    `Started ${started} of ${targets.length} download${targets.length === 1 ? '' : 's'}`,
    started ? 'success' : 'error'
  );
  refreshDownloadManager();
}

async function copyText(text) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    showToast('URL copied to clipboard', 'success');
    return true;
  } catch (error) {
    // Fall through to the legacy path.
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
    showToast('URL copied to clipboard', 'success');
    return true;
  } catch (error) {
    showToast('Could not copy the URL', 'error');
    return false;
  } finally {
    textarea.remove();
  }
}

function openMedia(url) {
  if (!/^https?:|^file:/i.test(url)) {
    showToast('This URL cannot be opened directly.', 'error');
    return;
  }
  try {
    Promise.resolve(chrome.tabs.create({ url })).catch((error) => {
      showToast(error.message, 'error');
    });
  } catch (error) {
    showToast(error.message, 'error');
  }
}

/* -------------------------------------------------------------------------- */
/* Preview dialog                                                              */
/* -------------------------------------------------------------------------- */

function setupDialogs() {
  els.previewClose.addEventListener('click', () => els.previewDialog.close());
  els.previewDialog.addEventListener('click', (event) => {
    if (event.target === els.previewDialog) els.previewDialog.close();
  });
  els.previewDialog.addEventListener('close', cleanupPreview);

  els.previewCopy.addEventListener('click', () => {
    const preview = state.preview;
    if (!preview) return;
    const url = preview.selectedUrl || preview.playlistUrl;
    copyText(url).then((copied) => {
      if (els.previewDialog.open) {
        els.previewStatus.textContent = copied ? 'URL copied to clipboard' : 'Could not copy the URL';
      }
    });
  });
  els.previewOpen.addEventListener('click', () => {
    const preview = state.preview;
    if (preview) openMedia(preview.selectedUrl || preview.playlistUrl);
  });
  els.previewDownload.addEventListener('click', () => {
    const preview = state.preview;
    if (!preview) return;
    els.previewDialog.close();
    if (isDashType(preview.video.type)) {
      showToast('DASH (.mpd) streams are not supported yet.', 'error');
      return;
    }
    if (isHlsType(preview.video.type)) {
      startHlsDownload(preview.video, preview.selectedUrl || preview.playlistUrl);
    } else {
      startDirectDownload(preview.video, state.cardEntries.get(preview.video.url));
    }
  });

  els.confirmOk.addEventListener('click', () => settleConfirm(true));
  els.confirmCancel.addEventListener('click', () => settleConfirm(false));
  els.confirmDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    settleConfirm(false);
  });
  els.confirmDialog.addEventListener('close', () => {
    if (confirmResolver) settleConfirm(false);
  });
}

function openPreview(video, options = {}) {
  state.preview = {
    video,
    playlistUrl: video.url,
    selectedUrl: video.url,
    variants: [],
    mode: options.mode || 'preview',
    requestId: 0,
    frameUrl: null
  };

  els.previewTitle.textContent = video.title || video.filename || 'Detected media';
  els.previewMeta.textContent = previewMetaText(video);
  els.previewStatus.textContent = '';
  els.previewStage.textContent = '';
  els.variantSection.hidden = true;
  els.variantList.textContent = '';
  els.previewDownload.disabled = false;
  els.previewDownload.textContent = isAudioType(video.type) ? 'Download audio' : 'Download video';
  els.previewCopy.disabled = false;
  els.previewOpen.disabled = !/^https?:|^file:/i.test(video.url);

  if (els.previewDialog.open) els.previewDialog.close();
  els.previewDialog.showModal();

  if (isDashType(video.type)) {
    setPreviewStageMessage('DASH (.mpd) streams are detected but cannot be downloaded yet.', true);
    els.previewDownload.disabled = true;
    return;
  }

  if (isHlsType(video.type)) {
    loadHlsPreview(state.preview);
  } else {
    loadDirectPreview(video);
  }
}

function previewMetaText(video) {
  const parts = [video.type || 'Media'];
  if (video.width && video.height) parts.push(`${video.width}×${video.height}`);
  const duration = formatDuration(video.duration);
  if (duration) parts.push(duration);
  if (video.size) parts.push(formatBytes(video.size));
  parts.push(getDomainName(video.url));
  return parts.join(' · ');
}

function setPreviewStageMessage(text, isError = false) {
  els.previewStage.textContent = '';
  const note = document.createElement('p');
  note.className = `preview-note${isError ? ' preview-note-error' : ''}`;
  note.textContent = text;
  els.previewStage.appendChild(note);
}

function setPreviewFrame(url) {
  const preview = state.preview;
  if (!preview) {
    URL.revokeObjectURL(url);
    return;
  }
  if (preview.frameUrl && preview.frameUrl !== url) URL.revokeObjectURL(preview.frameUrl);
  preview.frameUrl = url;
  els.previewStage.textContent = '';
  const image = document.createElement('img');
  image.className = 'preview-frame';
  image.alt = 'Preview frame';
  image.src = url;
  els.previewStage.appendChild(image);
}

function cleanupPreview() {
  if (els.previewDialog.open) return;
  const preview = state.preview;
  if (preview) {
    preview.requestId += 1;
    if (preview.frameUrl) URL.revokeObjectURL(preview.frameUrl);
    preview.frameUrl = null;
  }
  els.previewStage.textContent = '';
}

function loadDirectPreview(video) {
  const audio = isAudioType(video.type);
  els.previewStage.textContent = '';
  const player = document.createElement(audio ? 'audio' : 'video');
  player.className = 'preview-player';
  player.controls = true;
  player.preload = 'metadata';
  if (!audio && video.thumbnail) player.poster = video.thumbnail;
  player.addEventListener('error', () => {
    setPreviewStageMessage(
      'This stream cannot be previewed directly. The site may require cookies or block cross-origin playback. Downloading may still work.',
      true
    );
  });
  player.src = video.url;
  els.previewStage.appendChild(player);
}

async function loadHlsPreview(preview) {
  setPreviewStageMessage('Loading stream details…');
  els.previewDownload.disabled = true;

  try {
    const text = await fetchPlaylist(preview.playlistUrl);
    const variants = parseMasterVariants(text, preview.playlistUrl)
      .sort((a, b) => b.bandwidth - a.bandwidth);

    if (variants.length) {
      preview.variants = variants;
      preview.selectedUrl = variants[0].url;
      renderVariantList(preview);
    }

    els.previewDownload.disabled = false;
    await loadHlsFrame(preview, preview.selectedUrl);
  } catch (error) {
    setPreviewStageMessage(
      `Could not load this playlist: ${error.message}. The site may require cookies or block cross-origin requests.`,
      true
    );
    els.previewDownload.disabled = true;
  }
}

function renderVariantList(preview) {
  els.variantSection.hidden = false;
  els.variantList.textContent = '';
  const duration = Number(preview.video.duration) || 0;

  preview.variants.forEach((variant, index) => {
    const option = document.createElement('label');
    option.className = 'variant-option';

    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'stream-variant';
    input.value = variant.url;
    input.checked = index === 0;
    input.addEventListener('change', () => {
      preview.selectedUrl = variant.url;
      loadHlsFrame(preview, variant.url);
    });

    const name = document.createElement('span');
    name.className = 'variant-name';
    name.textContent = variant.resolution || 'Auto quality';

    const detail = document.createElement('span');
    detail.className = 'variant-detail';
    const parts = [];
    if (variant.bandwidth) parts.push(formatBitrate(variant.bandwidth));
    if (duration > 0 && variant.bandwidth) {
      parts.push(`~${formatBytes((variant.bandwidth / 8) * duration)}`);
    }
    detail.textContent = parts.join(' · ');
    detail.hidden = parts.length === 0;

    option.append(input, name, detail);
    els.variantList.appendChild(option);
  });
}

async function loadHlsFrame(preview, mediaUrl) {
  const requestId = ++preview.requestId;
  setPreviewStageMessage('Capturing a preview frame…');

  try {
    const text = await fetchPlaylist(mediaUrl);
    const { segments, initSegment } = parseMediaPlaylist(text, mediaUrl);
    if (!segments.length) throw new Error('no media segments found');

    const first = segments[0];
    let segmentData = await fetchBytes(first.url);
    if (first.keyInfo?.url) {
      const key = await fetchBytes(first.keyInfo.url);
      segmentData = await decryptAes128(segmentData, key, first.keyInfo.iv, first.sequence);
    }

    let initData = null;
    if (initSegment) {
      try {
        initData = await fetchBytes(initSegment);
      } catch (error) {
        console.warn('Could not load the HLS init segment for preview:', error);
      }
    }

    if (preview.requestId !== requestId) return;
    const blob = await extractFrameFromSegment(segmentData, initData);
    if (preview.requestId !== requestId) return;
    setPreviewFrame(URL.createObjectURL(blob));
  } catch (error) {
    if (preview.requestId !== requestId) return;
    setPreviewStageMessage(
      `Preview frame unavailable: ${error.message}. You can still download the stream.`,
      true
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Playlist helpers and frame capture                                          */
/* -------------------------------------------------------------------------- */

function parseAttributeList(value) {
  const attributes = {};
  const pattern = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
  let match;
  while ((match = pattern.exec(value))) {
    let attributeValue = match[2];
    if (attributeValue.startsWith('"') && attributeValue.endsWith('"')) {
      attributeValue = attributeValue.slice(1, -1);
    }
    attributes[match[1].toUpperCase()] = attributeValue.trim();
  }
  return attributes;
}

function parseMasterVariants(text, baseUrl) {
  const lines = text.split(/\r?\n/);
  const variants = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

    const attributes = parseAttributeList(line.slice(line.indexOf(':') + 1));
    let next = i + 1;
    while (next < lines.length && (!lines[next].trim() || lines[next].trim().startsWith('#'))) {
      next++;
    }
    const uri = lines[next]?.trim();
    if (!uri) continue;

    variants.push({
      url: new URL(uri, baseUrl).href,
      bandwidth: parseInt(attributes.BANDWIDTH || '0', 10) || 0,
      resolution: attributes.RESOLUTION || '',
      codecs: attributes.CODECS || ''
    });
  }

  return variants;
}

function parseKeyLine(line, baseUrl) {
  const attributes = parseAttributeList(line.slice(line.indexOf(':') + 1));
  const method = (attributes.METHOD || '').toUpperCase();
  if (method === 'NONE') return null;
  if (method !== 'AES-128') throw new Error(`unsupported encryption method ${method}`);

  const url = attributes.URI ? new URL(attributes.URI, baseUrl).href : null;
  let iv = null;
  if (attributes.IV) {
    const hex = attributes.IV.replace(/^0x/i, '');
    const pairs = hex.match(/.{1,2}/g) || [];
    iv = new Uint8Array(pairs.map((pair) => parseInt(pair, 16)));
  }
  return { url, iv };
}

function parseMediaPlaylist(text, baseUrl) {
  const lines = text.split(/\r?\n/);

  let sequence = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      sequence = parseInt(trimmed.split(':')[1], 10) || 0;
      break;
    }
  }

  let currentSequence = sequence;
  let keyInfo = null;
  let initSegment = null;
  const segments = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-KEY:')) {
      keyInfo = parseKeyLine(line, baseUrl);
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const attributes = parseAttributeList(line.slice(line.indexOf(':') + 1));
      // Keep the first map: it initialises the stream we start from.
      if (!initSegment && attributes.URI) {
        initSegment = new URL(attributes.URI, baseUrl).href;
      }
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      let next = i + 1;
      while (next < lines.length) {
        const candidate = lines[next].trim();
        if (candidate && !candidate.startsWith('#')) break;
        next++;
      }
      const uri = lines[next]?.trim();
      if (uri) {
        segments.push({
          url: new URL(uri, baseUrl).href,
          sequence: currentSequence,
          keyInfo: keyInfo ? { url: keyInfo.url, iv: keyInfo.iv } : null
        });
        currentSequence++;
        i = next;
      }
    }
  }

  return { segments, initSegment };
}

async function fetchPlaylist(url) {
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (!text.includes('#EXTM3U')) throw new Error('not a valid HLS playlist');
  return text;
}

async function fetchBytes(url) {
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function decryptAes128(data, keyBuffer, iv, sequence) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBuffer,
    { name: 'AES-CBC' },
    false,
    ['decrypt']
  );

  let useIv = iv;
  if (!useIv || useIv.length !== 16) {
    // RFC 8216: without an explicit IV, use the media sequence number.
    useIv = new Uint8Array(16);
    useIv[12] = (sequence >> 24) & 0xff;
    useIv[13] = (sequence >> 16) & 0xff;
    useIv[14] = (sequence >> 8) & 0xff;
    useIv[15] = sequence & 0xff;
  }

  return new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv: useIv },
    key,
    data
  ));
}

function getPreviewFFmpeg() {
  if (!previewFFmpegPromise) {
    previewFFmpegPromise = (async () => {
      if (!globalThis.FFmpegWASM?.FFmpeg) {
        throw new Error('FFmpeg WASM could not be loaded');
      }
      const ffmpeg = new globalThis.FFmpegWASM.FFmpeg();
      await ffmpeg.load({
        coreURL: chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.js'),
        wasmURL: chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.wasm')
      });
      return ffmpeg;
    })().catch((error) => {
      previewFFmpegPromise = null;
      throw error;
    });
  }
  return previewFFmpegPromise;
}

async function extractFrameFromSegment(segmentData, initData) {
  const ffmpeg = await getPreviewFFmpeg();
  const inputName = 'preview-input.bin';
  const outputName = 'preview-frame.jpg';

  let input = segmentData;
  if (initData && initData.length) {
    input = new Uint8Array(initData.length + segmentData.length);
    input.set(initData, 0);
    input.set(segmentData, initData.length);
  }

  await ffmpeg.writeFile(inputName, input);
  try {
    await ffmpeg.deleteFile(outputName);
  } catch (error) {
    // No previous frame.
  }

  let exitCode = await ffmpeg.exec([
    '-y',
    '-ss', '1',
    '-i', inputName,
    '-frames:v', '1',
    '-vf', 'scale=640:-2',
    '-q:v', '3',
    outputName
  ]);

  let output = null;
  try {
    output = await ffmpeg.readFile(outputName);
  } catch (error) {
    output = null;
  }

  if (!output || !output.length) {
    exitCode = await ffmpeg.exec([
      '-y',
      '-i', inputName,
      '-frames:v', '1',
      '-vf', 'scale=640:-2',
      '-q:v', '3',
      outputName
    ]);
    try {
      output = await ffmpeg.readFile(outputName);
    } catch (error) {
      output = null;
    }
  }

  try {
    await ffmpeg.deleteFile(inputName);
  } catch (error) {
    // Ignore cleanup errors.
  }

  if (!output || !output.length) {
    throw new Error(`FFmpeg could not capture a frame (exit ${exitCode})`);
  }

  const bytes = output instanceof Uint8Array ? output : new Uint8Array(output);
  return new Blob([bytes], { type: 'image/jpeg' });
}

/* -------------------------------------------------------------------------- */
/* HLS downloader                                                              */
/* -------------------------------------------------------------------------- */

class HLSDownloader {
  constructor(url, filename, progressCallback, completeCallback, errorCallback) {
    this.url = url;
    this.filename = filename;
    this.progressCallback = progressCallback;
    this.completeCallback = completeCallback;
    this.errorCallback = errorCallback;
    this.isCancelled = false;
    this.failure = null;
    this.activeFetches = new Set();
  }

  cancel() {
    this.isCancelled = true;
    for (const controller of this.activeFetches) controller.abort();
  }

  async remuxToMp4(mergedBuffer) {
    if (!globalThis.FFmpegWASM?.FFmpeg) {
      throw new Error('FFmpeg WASM could not be loaded.');
    }

    const ffmpeg = new globalThis.FFmpegWASM.FFmpeg();
    try {
      await ffmpeg.load({
        coreURL: chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.js'),
        wasmURL: chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.wasm')
      });

      await ffmpeg.writeFile('input.bin', new Uint8Array(mergedBuffer));
      const exitCode = await ffmpeg.exec([
        '-y',
        '-i', 'input.bin',
        '-map', '0:v:0?',
        '-map', '0:a:0?',
        '-c', 'copy',
        '-movflags', '+faststart',
        'output.mp4'
      ]);

      if (exitCode !== 0) {
        throw new Error(`FFmpeg remux failed with code ${exitCode}.`);
      }

      const mp4Data = await ffmpeg.readFile('output.mp4');
      return mp4Data instanceof Uint8Array ? mp4Data : new Uint8Array(mp4Data);
    } finally {
      try {
        await ffmpeg.terminate();
      } catch (error) {
        // Ignore terminate errors.
      }
    }
  }

  async start() {
    try {
      this.progressCallback('Fetching playlist…', 0);
      const playlistText = await fetchPlaylist(this.url);

      let mediaPlaylistUrl = this.url;
      let mediaPlaylistText = playlistText;

      const variants = parseMasterVariants(playlistText, this.url)
        .sort((a, b) => b.bandwidth - a.bandwidth);
      if (variants.length) {
        this.progressCallback('Parsing master stream qualities…', 5);
        mediaPlaylistUrl = variants[0].url;
        this.progressCallback('Fetching media playlist…', 10);
        mediaPlaylistText = await fetchPlaylist(mediaPlaylistUrl);
      }

      this.progressCallback('Parsing playlist segments…', 15);
      const { segments, initSegment } = parseMediaPlaylist(mediaPlaylistText, mediaPlaylistUrl);

      if (!segments.length) {
        throw new Error('No media segments found in this HLS stream.');
      }

      // Fetch every distinct AES key once; playlists can rotate keys.
      const keyCache = new Map();
      for (const segment of segments) {
        if (!segment.keyInfo?.url) continue;
        if (!keyCache.has(segment.keyInfo.url)) {
          this.progressCallback('Fetching AES decryption key…', 20);
          keyCache.set(segment.keyInfo.url, await fetchBytes(segment.keyInfo.url));
        }
        segment.keyBuffer = keyCache.get(segment.keyInfo.url);
      }

      let initData = null;
      if (initSegment) {
        try {
          initData = await fetchBytes(initSegment);
        } catch (error) {
          console.warn('Could not load the HLS init segment:', error);
        }
      }

      this.progressCallback(`Starting segment downloads 0/${segments.length}…`, 25);
      const concurrency = 5;
      const results = new Array(segments.length);
      let downloadedCount = 0;

      const downloadSegment = async (index) => {
        if (this.isCancelled) return;
        const segment = segments[index];
        const controller = new AbortController();
        this.activeFetches.add(controller);

        const load = async () => {
          const response = await fetch(segment.url, {
            signal: controller.signal,
            credentials: 'include'
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          let buffer = new Uint8Array(await response.arrayBuffer());
          if (segment.keyBuffer) {
            buffer = await decryptAes128(
              buffer,
              segment.keyBuffer,
              segment.keyInfo?.iv,
              segment.sequence
            );
          }
          return buffer;
        };

        try {
          results[index] = await load();
          downloadedCount++;
          const progress = Math.floor(25 + (downloadedCount / segments.length) * 65);
          this.progressCallback(`Downloading segment ${downloadedCount}/${segments.length}`, progress);
        } catch (error) {
          if (this.isCancelled) return;
          console.warn(`Segment ${index} failed, retrying once…`, error);
          await new Promise((resolve) => setTimeout(resolve, 300));
          if (this.isCancelled) return;
          results[index] = await load();
          downloadedCount++;
          const progress = Math.floor(25 + (downloadedCount / segments.length) * 65);
          this.progressCallback(`Downloading segment ${downloadedCount}/${segments.length}`, progress);
        } finally {
          this.activeFetches.delete(controller);
        }
      };

      const queue = Array.from({ length: segments.length }, (_, index) => index);
      const worker = async () => {
        while (queue.length > 0 && !this.isCancelled) {
          const index = queue.shift();
          try {
            await downloadSegment(index);
          } catch (error) {
            this.failure = error;
            this.cancel();
            throw error;
          }
        }
      };

      const workers = [];
      for (let i = 0; i < Math.min(concurrency, segments.length); i++) workers.push(worker());
      await Promise.all(workers);

      if (this.failure) throw this.failure;
      if (this.isCancelled) throw new Error('Cancelled');

      for (let i = 0; i < results.length; i++) {
        if (!results[i]) throw new Error(`Download incomplete: segment ${i} missing`);
      }

      this.progressCallback('Merging video streams…', 92);
      const mergedBuffer = this.concatBuffers(initData ? [initData, ...results] : results);

      this.progressCallback('Converting MPEG-TS to MP4…', 97);
      const mp4Data = await this.remuxToMp4(mergedBuffer);
      const blob = new Blob([mp4Data], { type: 'video/mp4' });
      const blobUrl = URL.createObjectURL(blob);

      chrome.downloads.download({
        url: blobUrl,
        filename: this.filename,
        saveAs: true
      }, (downloadId) => {
        const error = chrome.runtime.lastError;
        // Give the browser time to read the blob before releasing it.
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);

        if (error || downloadId === undefined) {
          this.errorCallback(new Error(error ? error.message : 'Download could not be started.'));
          return;
        }

        this.progressCallback('Complete!', 100);
        setTimeout(() => this.completeCallback(Number(downloadId)), 300);
      });
    } catch (error) {
      if (this.failure) {
        this.errorCallback(this.failure);
      } else if (this.isCancelled || error.message === 'Cancelled') {
        this.progressCallback('Cancelled', 0);
        setTimeout(() => this.completeCallback(null), 300);
      } else {
        this.errorCallback(error);
      }
    }
  }

  concatBuffers(buffers) {
    let totalLength = 0;
    for (const buffer of buffers) totalLength += buffer.byteLength;

    const result = new Uint8Array(totalLength);
    let offset = 0;
    for (const buffer of buffers) {
      const chunk = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result.buffer;
  }
}

/* -------------------------------------------------------------------------- */
/* Downloads tab                                                               */
/* -------------------------------------------------------------------------- */

function scheduleDownloadRefresh() {
  if (downloadRefreshTimer) return;
  downloadRefreshTimer = setTimeout(() => {
    downloadRefreshTimer = null;
    refreshDownloadManager();
  }, 300);
}

async function refreshDownloadManager() {
  if (!els.downloadList) return;
  const result = await sendMessage({ action: 'getDownloadManager' });
  const jobs = Array.isArray(result?.jobs) ? result.jobs : [];
  renderDownloads(jobs);
}

function renderDownloads(jobs) {
  const activeCount = jobs.filter((job) =>
    job.status !== 'complete' && job.status !== 'failed'
  ).length;
  els.downloadCount.textContent = String(activeCount);

  if (!jobs.length) {
    for (const entry of downloadEntries.values()) entry.card.remove();
    downloadEntries.clear();
    downloadSamples.clear();
    els.downloadList.textContent = '';
    els.downloadList.appendChild(emptyState(
      'No active downloads',
      'Queued and running downloads will appear here.'
    ));
    return;
  }

  els.downloadList.querySelectorAll('.empty-state').forEach((node) => node.remove());

  const desired = new Set(jobs.map((job) => String(job.id)));
  for (const [id, entry] of Array.from(downloadEntries)) {
    if (!desired.has(id)) {
      entry.card.remove();
      downloadEntries.delete(id);
      downloadSamples.delete(Number(id));
    }
  }

  const now = Date.now();
  jobs.forEach((job) => {
    const id = String(job.id);
    let entry = downloadEntries.get(id);
    if (!entry) {
      entry = createJobCard(job);
      downloadEntries.set(id, entry);
    }
    updateJobCard(entry, job, now);
    els.downloadList.appendChild(entry.card);
  });
}

function createJobCard(job) {
  const card = document.createElement('div');
  card.className = 'job-card';
  card.dataset.jobId = String(job.id);
  card.innerHTML = `
    <div class="job-header">
      <div class="status-dot"></div>
      <div class="job-main">
        <div class="job-title"></div>
        <div class="job-meta"></div>
      </div>
      <span class="tag tag-other job-percent">0%</span>
    </div>
    <div class="progress-track job-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
      <div class="progress-fill"></div>
    </div>
    <div class="job-actions">
      <button class="mini-button" data-action="pause" type="button">Pause</button>
      <button class="mini-button" data-action="resume" type="button">Resume</button>
      <button class="mini-button" data-action="retry" type="button">Retry</button>
      <button class="mini-button danger" data-action="cancel" type="button">Cancel</button>
    </div>`;

  return {
    card,
    title: card.querySelector('.job-title'),
    meta: card.querySelector('.job-meta'),
    percent: card.querySelector('.job-percent'),
    statusDot: card.querySelector('.status-dot'),
    track: card.querySelector('.job-progress'),
    fill: card.querySelector('.progress-fill'),
    buttons: {
      pause: card.querySelector('[data-action="pause"]'),
      resume: card.querySelector('[data-action="resume"]'),
      retry: card.querySelector('[data-action="retry"]'),
      cancel: card.querySelector('[data-action="cancel"]')
    }
  };
}

function updateJobCard(entry, job, now) {
  const status = job.status || 'in_progress';
  const paused = Boolean(job.paused);
  const bytes = job.bytesReceived || 0;
  const total = job.totalBytes || 0;
  const progress = Number(job.progress) || 0;
  const id = Number(job.id);

  const previous = downloadSamples.get(id);
  let speed = 0;
  if (previous && now > previous.time && bytes >= previous.bytes) {
    speed = (bytes - previous.bytes) / ((now - previous.time) / 1000);
  }
  downloadSamples.set(id, { bytes, time: now });
  const eta = speed > 1 && total > bytes ? (total - bytes) / speed : 0;

  const title = job.title || job.filename || 'Media';
  entry.title.textContent = title;
  entry.title.title = title;

  const statusLabel = paused ? 'Paused' : formatStatus(status);
  let meta = `${statusLabel} · ${formatBytes(bytes)} / ${total ? formatBytes(total) : 'Calculating'}`;
  if (speed > 1 && status === 'in_progress' && !paused) meta += ` · ${formatBytes(speed)}/s`;
  if (eta > 1) meta += ` · ${formatEta(eta)} left`;
  if (job.error && (status === 'interrupted' || status === 'failed')) {
    meta += ` · ${String(job.error).replace(/_/g, ' ').toLowerCase()}`;
  }
  entry.meta.textContent = meta;

  const value = Math.max(0, Math.min(100, progress));
  entry.percent.textContent = `${Math.round(value)}%`;
  entry.fill.style.width = `${value}%`;
  entry.track.setAttribute('aria-valuenow', String(Math.round(value)));
  entry.track.setAttribute('aria-valuetext', meta);

  entry.statusDot.className = 'status-dot' +
    (paused || status === 'interrupted' ? ' paused' : status === 'failed' ? ' failed' : '');

  const active = status === 'in_progress';
  entry.buttons.pause.hidden = !(active && !paused);
  entry.buttons.resume.hidden = !(paused || status === 'interrupted');
  entry.buttons.retry.hidden = !(status === 'interrupted' || status === 'failed');
  entry.buttons.cancel.hidden = status === 'complete';

  announceJobChange(job);
}

function announceJobChange(job) {
  const id = String(job.id);
  const previous = state.announcedDownloads.get(id);
  const status = job.status || 'in_progress';
  if (previous === status) return;
  state.announcedDownloads.set(id, status);
  if (!previous) return;

  const title = job.title || job.filename || 'File';
  if (status === 'complete') {
    const text = `${title} downloaded`;
    els.downloadsLive.textContent = text;
    showToast(text, 'success');
    refreshHistory();
  } else if (status === 'interrupted' || status === 'failed') {
    els.downloadsLive.textContent = `${title} download ${status === 'failed' ? 'failed' : 'interrupted'}`;
  }
}

async function manageDownload(downloadId, action) {
  const actionMap = {
    pause: 'pauseDownload',
    resume: 'resumeDownload',
    cancel: 'cancelDownload',
    retry: 'retryDownload'
  };
  const actionName = actionMap[action];
  if (!actionName) return;

  const result = await sendMessage({ action: actionName, downloadId });
  if (result && result.success === false) {
    showToast(result.error || 'Could not update the download.', 'error');
  }
  scheduleDownloadRefresh();
}

function onDownloadListClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const card = button.closest('.job-card');
  if (!card) return;
  manageDownload(Number(card.dataset.jobId), button.dataset.action);
}

/* -------------------------------------------------------------------------- */
/* History tab                                                                 */
/* -------------------------------------------------------------------------- */

async function refreshHistory() {
  const result = await sendMessage({ action: 'getDownloadHistory' });
  const history = Array.isArray(result?.history) ? result.history : [];
  state.historyUrls = new Set(
    history
      .filter((item) => item.status === 'complete' && item.url)
      .map((item) => item.url)
  );
  updateDownloadedBadges();
  renderHistory(history);
}

function renderHistory(history) {
  if (!els.historyList) return;
  els.historyList.textContent = '';

  if (!history.length) {
    els.historyList.appendChild(emptyState(
      'No download history',
      'Completed files will be listed here.'
    ));
    return;
  }

  for (const item of history) {
    const card = document.createElement('div');
    card.className = 'history-card';
    card.innerHTML = `
      <div class="history-header">
        <div class="status-dot"></div>
        <div class="job-main">
          <div class="history-title"></div>
          <div class="history-meta"></div>
        </div>
      </div>`;

    const title = item.title || item.filename || 'Media';
    card.querySelector('.history-title').textContent = title;
    card.querySelector('.history-title').title = title;
    card.querySelector('.history-meta').textContent =
      `${item.type || 'Media'} · ${formatStatus(item.status)} · ${new Date(item.completedAt || item.createdAt || Date.now()).toLocaleString()}`;
    if (item.status === 'failed') card.querySelector('.status-dot').classList.add('failed');
    els.historyList.appendChild(card);
  }
}

function updateDownloadedBadges() {
  for (const [url, entry] of state.cardEntries) {
    const downloaded = state.historyUrls.has(url);
    entry.downloadedBadge.hidden = !downloaded;
    entry.card.classList.toggle('is-downloaded', downloaded);
  }
}

/* -------------------------------------------------------------------------- */
/* Clear actions and dialogs                                                   */
/* -------------------------------------------------------------------------- */

async function onClearDetectedClick() {
  const confirmed = await askConfirm({
    title: 'Clear detected list?',
    message: 'This removes every detected item for the current tab and cancels running HLS downloads.',
    confirmLabel: 'Clear list'
  });
  if (!confirmed) return;

  for (const downloader of state.activeDownloads.values()) downloader.cancel();
  state.activeDownloads.clear();

  if (state.tabId) {
    await sendMessage({ action: 'clearDetectedVideos', tabId: state.tabId });
  }
  state.videos = [];
  state.scanCompleted = true;
  renderFromState();
  showToast('Detected list cleared', 'success');
}

async function onClearHistoryClick() {
  const confirmed = await askConfirm({
    title: 'Clear download history?',
    message: 'This removes the download history list. Files already saved on disk are not affected.',
    confirmLabel: 'Clear history'
  });
  if (!confirmed) return;

  const result = await sendMessage({ action: 'clearDownloadHistory' });
  if (result && result.success === false) {
    showToast(result.error || 'Could not clear history.', 'error');
    return;
  }
  await refreshHistory();
  showToast('Download history cleared', 'success');
}

function askConfirm({ title, message, confirmLabel = 'Clear' }) {
  els.confirmTitle.textContent = title;
  els.confirmMessage.textContent = message;
  els.confirmOk.textContent = confirmLabel;
  els.confirmDialog.showModal();
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function settleConfirm(value) {
  const resolve = confirmResolver;
  confirmResolver = null;
  if (els.confirmDialog.open) els.confirmDialog.close();
  if (resolve) resolve(value);
}

function showToast(message, type = 'info') {
  if (!els.toastContainer) return;
  const toast = document.createElement('div');
  toast.className = `toast${type === 'success' ? ' success' : type === 'error' ? ' error' : ''}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('visible'));
  setTimeout(() => {
    toast.classList.remove('visible');
    setTimeout(() => toast.remove(), 200);
  }, 3200);
}

/* -------------------------------------------------------------------------- */
/* Formatting helpers                                                          */
/* -------------------------------------------------------------------------- */

function buildDownloadFilename(title, extension, index) {
  let cleanName = String(title || '')
    .replace(/[\\/*?:"<>|]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '')
    .replace(/(?:\.(mp4|webm|ogg|ogv|mp3|m4a|aac|wav|flac|ts|m3u8|mpd))+$/i, '');

  if (!cleanName || cleanName === 'Detected Video') {
    cleanName = `video_${index + 1}`;
  }

  cleanName = cleanName.slice(0, MAX_FILENAME_LENGTH).trim() || `video_${index + 1}`;
  return `${cleanName}.${extension}`;
}

function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '';
  const total = Math.round(value);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${minutes}:${String(secs).padStart(2, '0')}`;
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!value) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / (1024 ** index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatBitrate(bitsPerSecond) {
  const value = Number(bitsPerSecond);
  if (!value) return '';
  return value >= 1e6
    ? `${(value / 1e6).toFixed(1)} Mbps`
    : `${Math.round(value / 1000)} kbps`;
}

function formatEta(seconds) {
  const value = Math.max(0, Math.round(seconds));
  if (value < 60) return `${value}s`;
  const minutes = Math.floor(value / 60);
  const secs = value % 60;
  if (minutes < 60) return `${minutes}m ${secs}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function formatStatus(status) {
  const labels = {
    in_progress: 'Downloading',
    interrupted: 'Interrupted',
    paused: 'Paused',
    complete: 'Complete',
    failed: 'Failed'
  };
  return labels[status] || status || 'Unknown';
}

function getDomainName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || 'Web page';
  } catch (error) {
    return 'Web page';
  }
}

function faviconUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const pageUrl = `${parsed.origin}/`;
    return chrome.runtime.getURL(
      `/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=64`
    );
  } catch (error) {
    return '';
  }
}

function extFor(video) {
  if (isHlsType(video.type)) return 'mp4';
  return EXT_BY_TYPE[String(video.type || '').toUpperCase()] || 'mp4';
}

function isHlsType(type = '') {
  return /HLS|M3U8/i.test(String(type));
}

function isDashType(type = '') {
  return /DASH|MPD/i.test(String(type));
}

function isAudioType(type = '') {
  const upper = String(type).toUpperCase();
  if (upper.includes('AUDIO')) return true;
  return ['MP3', 'M4A', 'AAC', 'WAV', 'FLAC', 'OGG'].includes(upper);
}

/* -------------------------------------------------------------------------- */
/* Page scanning (serialized into the active tab)                              */
/* -------------------------------------------------------------------------- */

function scrapeVideosFromDOM() {
  const videos = [];
  const seenUrls = new Set();

  function resolve(value) {
    if (!value) return '';
    try {
      return new URL(value, location.href).href;
    } catch (error) {
      return '';
    }
  }

  function metaContent(names) {
    for (const name of names) {
      const node = document.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
      if (node && node.content) return node.content;
    }
    return '';
  }

  const pageTitle = (metaContent(['og:title', 'twitter:title']) || document.title || '').trim();
  let pageThumbnail = resolve(metaContent(['og:image', 'twitter:image']));
  if (pageThumbnail.length > 2048) pageThumbnail = '';

  function cleanThumbnail(value) {
    if (!value) return '';
    if (value.startsWith('data:') || value.length > 2048) return '';
    return value;
  }

  function safeMediaUrl(value) {
    if (!value) return '';
    const lower = String(value).toLowerCase();
    if (lower.startsWith('blob:') || lower.startsWith('data:')) return '';
    return value;
  }

  function mediaType(url) {
    const lower = String(url).toLowerCase();
    if (lower.includes('.m3u8')) return 'HLS (m3u8)';
    if (lower.includes('.mpd')) return 'DASH (mpd)';
    if (lower.includes('.mp4') || lower.includes('.m4v')) return 'MP4';
    if (lower.includes('.webm')) return 'WEBM';
    if (lower.includes('.ogv') || lower.includes('.ogg')) return 'OGG';
    if (lower.includes('.mp3')) return 'MP3';
    if (lower.includes('.m4a')) return 'M4A';
    if (lower.includes('.aac')) return 'AAC';
    if (lower.includes('.wav')) return 'WAV';
    if (lower.includes('.flac')) return 'FLAC';
    return '';
  }

  function push(item) {
    const url = safeMediaUrl(item.url);
    if (!url || seenUrls.has(url)) return;
    const type = item.type || mediaType(url);
    if (!type) return;
    seenUrls.add(url);
    videos.push({
      url,
      type,
      title: item.title || pageTitle || 'Detected media',
      duration: Number(item.duration) || 0,
      width: Number(item.width) || 0,
      height: Number(item.height) || 0,
      thumbnail: cleanThumbnail(item.thumbnail || pageThumbnail),
      source: item.source || 'page'
    });
  }

  document.querySelectorAll('video').forEach((video) => {
    const poster = resolve(video.getAttribute('poster') || '') || pageThumbnail;
    const sources = [];
    const current = safeMediaUrl(video.currentSrc);
    if (current) sources.push(current);
    const attributeSource = safeMediaUrl(resolve(video.getAttribute('src') || ''));
    if (attributeSource) sources.push(attributeSource);
    video.querySelectorAll('source').forEach((source) => {
      const value = safeMediaUrl(source.src);
      if (value) sources.push(value);
    });

    sources.forEach((url) => push({
      url,
      title: pageTitle || 'Video',
      duration: Number(video.duration) || 0,
      width: Number(video.videoWidth) || 0,
      height: Number(video.videoHeight) || 0,
      thumbnail: poster,
      source: 'page'
    }));
  });

  document.querySelectorAll('audio').forEach((audio) => {
    const sources = [];
    const current = safeMediaUrl(audio.currentSrc);
    if (current) sources.push(current);
    const attributeSource = safeMediaUrl(resolve(audio.getAttribute('src') || ''));
    if (attributeSource) sources.push(attributeSource);
    audio.querySelectorAll('source').forEach((source) => {
      const value = safeMediaUrl(source.src);
      if (value) sources.push(value);
    });

    sources.forEach((url) => push({
      url,
      title: pageTitle || 'Audio',
      duration: Number(audio.duration) || 0,
      thumbnail: pageThumbnail,
      source: 'page'
    }));
  });

  document.querySelectorAll('a[href]').forEach((anchor) => {
    push({
      url: anchor.href,
      title: (anchor.textContent || '').trim().slice(0, 80) || pageTitle || 'Media link',
      thumbnail: pageThumbnail,
      source: 'link'
    });
  });

  ['og:video:secure_url', 'og:video:url', 'og:video', 'twitter:player:stream'].forEach((name) => {
    const node = document.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
    if (node && node.content) {
      push({
        url: resolve(node.content),
        title: pageTitle || 'Page video',
        thumbnail: pageThumbnail,
        source: 'page'
      });
    }
  });

  // React-based players often expose playback resources only through timing entries.
  if (globalThis.performance?.getEntriesByType) {
    globalThis.performance.getEntriesByType('resource').forEach((entry) => {
      push({
        url: entry.name,
        title: pageTitle || 'Detected media',
        thumbnail: pageThumbnail,
        source: 'performance'
      });
    });
  }

  return { title: pageTitle, thumbnail: pageThumbnail, videos };
}
