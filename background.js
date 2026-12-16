// Store detected video URLs by tab ID.
// Structure: { [tabId]: [ { url, canonicalUrl, type, quality, source, filename,
//   title, size, width, height, duration, thumbnail, mimeType, detectedAt }, ... ] }
const detectedVideos = {};
const MAX_HISTORY = 100;
const MAX_ITEMS_PER_TAB = 60;
let downloadJobs = {};
const tabSaveTimers = new Map();

async function loadDownloadState() {
  const data = await chrome.storage.local.get(['downloadJobs', 'downloadHistory']);
  downloadJobs = data.downloadJobs || {};
  return data.downloadHistory || [];
}

// Other handlers await this so a cold-start message cannot race the restore.
const stateReady = loadDownloadState().catch((error) => {
  console.warn('Could not restore download state:', error);
  return [];
});

async function saveDownloadState() {
  await chrome.storage.local.set({ downloadJobs });
}

// Writes for a tab are batched: sniffed requests can arrive many times a second.
function scheduleTabSave(tabId) {
  const key = `tab_${tabId}`;
  if (tabSaveTimers.has(key)) return;
  tabSaveTimers.set(key, setTimeout(() => {
    tabSaveTimers.delete(key);
    if (detectedVideos[tabId]) {
      chrome.storage.local.set({ [key]: detectedVideos[tabId] });
    }
  }, 150));
}

function removeTabStorage(tabId) {
  const key = `tab_${tabId}`;
  const timer = tabSaveTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    tabSaveTimers.delete(key);
  }
  chrome.storage.local.remove(key);
}

function broadcast(message) {
  try {
    Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => {});
  } catch (error) {
    // No open popup is the normal case.
  }
}

let downloadsBroadcastTimer = null;
function broadcastDownloads() {
  if (downloadsBroadcastTimer) return;
  downloadsBroadcastTimer = setTimeout(() => {
    downloadsBroadcastTimer = null;
    broadcast({ action: 'downloadsUpdated' });
  }, 350);
}

function isMediaUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ||
      (parsed.protocol === 'file:' && /\.mp4|\.webm|\.ogg|\.ogv|\.mp3|\.m4a|\.aac|\.wav|\.flac$/i.test(parsed.pathname));
  } catch (error) {
    return false;
  }
}

async function addHistory(job) {
  const data = await chrome.storage.local.get('downloadHistory');
  const history = data.downloadHistory || [];
  history.unshift(job);
  await chrome.storage.local.set({
    downloadHistory: history.slice(0, MAX_HISTORY)
  });
  broadcast({ action: 'historyUpdated' });
}

// Clean up stored videos when a tab is closed.
chrome.tabs.onRemoved.addListener((tabId) => {
  delete detectedVideos[tabId];
  removeTabStorage(tabId);
});

// Clean up when navigating to a new page (main frame only).
chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId === 0) {
    detectedVideos[details.tabId] = [];
    removeTabStorage(details.tabId);
    updateBadge(details.tabId);
  }
});

// Helper to determine video type from URL.
function getVideoType(url) {
  try {
    const urlObj = new URL(url);
    const path = urlObj.pathname.toLowerCase();
    if (path.includes('.m3u8')) return 'HLS (m3u8)';
    if (path.includes('.mpd')) return 'DASH (mpd)';
    if (path.includes('.mp4')) return 'MP4';
    if (path.includes('.webm')) return 'WEBM';
    if (path.includes('.ogg') || path.includes('.ogv')) return 'OGG';
    if (path.includes('.mp3')) return 'MP3';
    if (path.includes('.m4a')) return 'M4A';
    if (path.includes('.aac')) return 'AAC';
    if (path.includes('.wav')) return 'WAV';
    if (path.includes('.flac')) return 'FLAC';

    // Check search params as well.
    const search = urlObj.search.toLowerCase();
    if (search.includes('.m3u8') || search.includes('m3u8')) return 'HLS (m3u8)';
    if (search.includes('.mpd') || search.includes('mpd')) return 'DASH (mpd)';
    if (search.includes('.mp4')) return 'MP4';
    if (search.includes('.mp3') || search.includes('mp3')) return 'MP3';
    if (search.includes('.m4a') || search.includes('m4a')) return 'M4A';
    if (search.includes('.aac') || search.includes('aac')) return 'AAC';
    if (search.includes('.wav') || search.includes('wav')) return 'WAV';
    if (search.includes('.flac') || search.includes('flac')) return 'FLAC';

    return null;
  } catch (e) {
    return null;
  }
}

// Helper to extract a friendly filename.
function getFriendlyFilename(url) {
  try {
    const urlObj = new URL(url);
    let name = urlObj.pathname.substring(urlObj.pathname.lastIndexOf('/') + 1);
    name = decodeURIComponent(name).split('?')[0];
    if (!name || name === 'index.m3u8' || name === 'manifest.mpd' || name === 'video.mp4') {
      return '';
    }
    return name;
  } catch (e) {
    return '';
  }
}

// Rough quality label. HLS variants replace this once the popup parses the playlist.
function getQuality(url, contentLength = 0) {
  const value = `${url} ${contentLength}`.toLowerCase();
  if (/1080|1920|720p|full[_-]?hd|quality[_=:-]?hd/i.test(value)) return 'HD';
  if (/720|1280|480p|sd|standard/i.test(value)) return 'Standard';
  if (contentLength >= 8 * 1024 * 1024) return 'HD';
  if (contentLength >= 1024 * 1024) return 'Standard';
  return 'Video';
}

function getCanonicalMediaUrl(url) {
  try {
    const parsed = new URL(url);
    for (const name of [
      'bytestart', 'byteend', '_nc_cat', '_nc_oc', '_nc_ht',
      '__tn__', '__cft__', 'efg', 'oh', 'oe'
    ]) {
      parsed.searchParams.delete(name);
    }
    return parsed.toString();
  } catch (error) {
    return url;
  }
}

function isRangeOrSegmentRequest(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (error) {
    return true;
  }
  if (parsed.searchParams.has('bytestart') || parsed.searchParams.has('byteend')) {
    return true;
  }
  const lowerUrl = parsed.href.toLowerCase();
  return lowerUrl.endsWith('.m4s') ||
    lowerUrl.includes('/m4s/') ||
    lowerUrl.includes('/segment/') ||
    lowerUrl.includes('segment-') ||
    lowerUrl.includes('/audio/') ||
    lowerUrl.includes('/init-');
}

function pruneDetectedVideos(tabId) {
  const videos = detectedVideos[tabId];
  if (!videos) return;

  const seen = new Set();
  const deduped = [];
  for (const video of videos) {
    const key = video.canonicalUrl || getCanonicalMediaUrl(video.url);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(video);
  }

  detectedVideos[tabId] = deduped
    .sort((a, b) => {
      // Page-scraped entries carry a real title/thumbnail; keep them first.
      const aPage = a.source && a.source !== 'network' ? 1 : 0;
      const bPage = b.source && b.source !== 'network' ? 1 : 0;
      if (aPage !== bPage) return bPage - aPage;
      return (b.size || 0) - (a.size || 0);
    })
    .slice(0, MAX_ITEMS_PER_TAB);

  scheduleTabSave(tabId);
  updateBadge(tabId);
}

function addDetectedVideo(tabId, url, type, title = '', metadata = {}) {
  if (!detectedVideos[tabId]) {
    detectedVideos[tabId] = [];
  }

  const canonicalUrl = getCanonicalMediaUrl(url);
  const existing = detectedVideos[tabId].find(v =>
    getCanonicalMediaUrl(v.url) === canonicalUrl
  );

  if (existing) {
    if (metadata.source && metadata.source !== 'network') {
      existing.source = metadata.source;
    }

    const incomingTitle = title && title !== 'Detected Video' ? title : '';
    const genericTitle = !existing.title ||
      existing.title === 'Detected Video' ||
      existing.title === existing.filename;
    if (incomingTitle && (existing.source === 'network' || genericTitle)) {
      existing.title = incomingTitle;
    }

    if (metadata.mimeType) existing.mimeType = metadata.mimeType;
    if (metadata.quality) existing.quality = metadata.quality;
    if (metadata.contentLength) existing.size = metadata.contentLength;
    if (metadata.width) existing.width = metadata.width;
    if (metadata.height) existing.height = metadata.height;
    if (metadata.duration && !existing.duration) existing.duration = metadata.duration;
    if (metadata.thumbnail && !existing.thumbnail) existing.thumbnail = metadata.thumbnail;

    const lowerUrl = existing.url.toLowerCase();
    const isStream = /HLS|DASH/i.test(existing.type);
    if (!isStream) {
      if (lowerUrl.includes('.mp4') || lowerUrl.includes('.m4v') ||
          metadata.mimeType === 'video/mp4' || metadata.mimeType === 'application/mp4') {
        existing.type = 'MP4';
      } else if (lowerUrl.includes('.m4a') || lowerUrl.includes('/audio/') ||
                 metadata.mimeType === 'audio/mp4' || metadata.mimeType === 'audio/x-m4a') {
        existing.type = lowerUrl.includes('.m4a') ? 'M4A' : 'MP4';
      } else if (metadata.mimeType === 'audio/mpeg' || metadata.mimeType === 'audio/mp3') {
        existing.type = 'MP3';
      } else if (metadata.mimeType === 'audio/aac') {
        existing.type = 'AAC';
      } else if (metadata.mimeType === 'audio/wav' || metadata.mimeType === 'audio/x-wav') {
        existing.type = 'WAV';
      } else if (metadata.mimeType === 'audio/flac') {
        existing.type = 'FLAC';
      } else if (metadata.mimeType === 'video/webm') {
        existing.type = 'WEBM';
      }
    }

    if (!existing.quality || existing.quality === 'Video') {
      existing.quality = metadata.quality || getQuality(url, metadata.contentLength || existing.size || 0);
    }
    if (!existing.size && metadata.contentLength) existing.size = metadata.contentLength;
    if (!existing.mimeType && metadata.mimeType) existing.mimeType = metadata.mimeType;
    scheduleTabSave(tabId);
    return;
  }

  const filename = getFriendlyFilename(url);
  const pageTitle = title || filename || 'Detected Video';
  const quality = metadata.quality || getQuality(url, metadata.contentLength || 0);

  detectedVideos[tabId].push({
    url,
    canonicalUrl,
    type,
    quality,
    source: metadata.source || 'network',
    filename,
    title: pageTitle,
    size: metadata.contentLength || 0,
    width: metadata.width || 0,
    height: metadata.height || 0,
    duration: metadata.duration || 0,
    thumbnail: metadata.thumbnail || '',
    mimeType: metadata.mimeType || '',
    detectedAt: Date.now()
  });

  pruneDetectedVideos(tabId);
}

// Use page-level metadata (title, og:image) to make network-only entries useful.
function applyPageContext(tabId, pageTitle, pageThumbnail) {
  const videos = detectedVideos[tabId];
  if (!videos || (!pageTitle && !pageThumbnail)) return;

  for (const video of videos) {
    const genericTitle = !video.title ||
      video.title === 'Detected Video' ||
      video.title === video.filename;
    if (pageTitle && genericTitle) video.title = pageTitle;
    if (pageThumbnail && !video.thumbnail) video.thumbnail = pageThumbnail;
  }
  scheduleTabSave(tabId);
}

// Update the badge count for a tab.
function updateBadge(tabId) {
  const count = detectedVideos[tabId] ? detectedVideos[tabId].length : 0;
  chrome.action.setBadgeText({
    tabId: tabId,
    text: count > 0 ? count.toString() : ''
  });
  chrome.action.setBadgeBackgroundColor({
    tabId: tabId,
    color: '#6366f1'
  });
}

// Intercept network requests.
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const { url, tabId } = details;

    if (tabId === -1 || tabId === undefined) return;
    if (isRangeOrSegmentRequest(url)) return;

    const urlLower = url.toLowerCase();
    if (urlLower.includes('.js') || urlLower.includes('.css') || urlLower.includes('.png') ||
        urlLower.includes('.jpg') || urlLower.includes('.jpeg') || urlLower.includes('.gif') ||
        urlLower.includes('.svg')) {
      return;
    }

    let type = getVideoType(url);
    if (urlLower.includes('.m3u8') || urlLower.includes('/m3u8') || urlLower.includes('.m3u8?')) {
      type = 'HLS (m3u8)';
    } else if (urlLower.includes('.mpd') || urlLower.includes('/mpd/') || urlLower.includes('.mpd?')) {
      type = 'DASH (mpd)';
    } else if (urlLower.includes('.ts') && !urlLower.includes('m3u8')) {
      return;
    }

    if (type) {
      addDetectedVideo(tabId, url, type);
    }
  },
  { urls: ["<all_urls>"] }
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    const { url, tabId, responseHeaders } = details;
    if (tabId === -1 || tabId === undefined || !responseHeaders) return;
    if (isRangeOrSegmentRequest(url)) return;

    const contentRangeHeader = responseHeaders.find(header =>
      header.name && header.name.toLowerCase() === 'content-range'
    );
    if (contentRangeHeader) return;

    const contentTypeHeader = responseHeaders.find(header =>
      header.name && header.name.toLowerCase() === 'content-type'
    );
    const lengthHeader = responseHeaders.find(header =>
      header.name && header.name.toLowerCase() === 'content-length'
    );
    const mimeType = (contentTypeHeader?.value || '').split(';')[0].trim().toLowerCase();
    const contentLength = parseInt(lengthHeader?.value || '0', 10) || 0;

    let type = null;
    let quality = '';
    if (mimeType === 'video/mp4' || mimeType === 'application/mp4') {
      type = 'MP4';
      quality = getQuality(url, contentLength);
    } else if (mimeType === 'video/webm') {
      type = 'WEBM';
      quality = getQuality(url, contentLength);
    } else if ((mimeType === 'audio/mpeg' || mimeType === 'audio/mp3') &&
               !url.toLowerCase().includes('.mp4')) {
      type = 'MP3';
      quality = 'Audio';
    } else if (mimeType === 'audio/mp4' || mimeType === 'audio/x-m4a') {
      if (url.toLowerCase().includes('.m4a') || url.toLowerCase().includes('/audio/')) {
        type = 'M4A';
        quality = 'Audio';
      } else {
        type = 'MP4';
        quality = getQuality(url, contentLength);
      }
    } else if (mimeType === 'audio/aac') {
      type = 'AAC';
      quality = 'Audio';
    } else if (mimeType === 'audio/wav' || mimeType === 'audio/x-wav') {
      type = 'WAV';
      quality = 'Audio';
    } else if (mimeType === 'audio/flac') {
      type = 'FLAC';
      quality = 'Audio';
    } else if (mimeType.includes('mpegurl') || mimeType === 'application/vnd.apple.mpegurl') {
      type = 'HLS (m3u8)';
      quality = 'HLS';
    }

    if (type) {
      const lowerUrl = url.toLowerCase();
      if (lowerUrl.includes('/m4s/') || lowerUrl.endsWith('.m4s') ||
          (lowerUrl.endsWith('.ts') && !lowerUrl.includes('.m3u8'))) {
        return;
      }
      addDetectedVideo(tabId, url, type, '', {
        contentLength,
        mimeType,
        quality
      });
    }
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

function isDashRequest(url, type) {
  return /DASH/i.test(type || '') || /\.mpd(\?|$)/i.test(url || '');
}

// Listen for messages from popup.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.action !== 'string') return false;

  if (message.action === 'getDetectedVideos') {
    const tabId = message.tabId;
    const respond = () => {
      pruneDetectedVideos(tabId);
      sendResponse({ videos: detectedVideos[tabId] || [] });
    };
    if (detectedVideos[tabId] && detectedVideos[tabId].length) {
      respond();
      return false;
    }
    // Service workers sleep; hydrate the tab list from storage before answering.
    chrome.storage.local.get(`tab_${tabId}`, (stored) => {
      const saved = stored[`tab_${tabId}`];
      if (Array.isArray(saved) && saved.length) {
        detectedVideos[tabId] = saved;
      }
      respond();
    });
    return true;
  }

  if (message.action === 'addScrapedVideos') {
    const { tabId, videos, pageTitle, pageThumbnail } = message;

    const applyScraped = () => {
      if (Array.isArray(videos)) {
        for (const video of videos) {
          if (!video || !video.url) continue;
          addDetectedVideo(tabId, video.url, video.type, video.title, {
            width: video.width,
            height: video.height,
            duration: video.duration,
            thumbnail: video.thumbnail,
            quality: video.quality,
            mimeType: video.mimeType,
            source: video.source || 'page'
          });
        }
      }
      applyPageContext(tabId, pageTitle, pageThumbnail);
      sendResponse({ success: true });
    };

    // The service worker can restart between sniffs; merge with stored entries
    // instead of replacing a network-detected list with only DOM results.
    if (!detectedVideos[tabId]) {
      chrome.storage.local.get(`tab_${tabId}`, (stored) => {
        const saved = stored[`tab_${tabId}`];
        detectedVideos[tabId] = Array.isArray(saved) ? saved : [];
        applyScraped();
      });
      return true;
    }

    applyScraped();
    return false;
  }

  if (message.action === 'clearDetectedVideos') {
    const tabId = message.tabId;
    detectedVideos[tabId] = [];
    removeTabStorage(tabId);
    updateBadge(tabId);
    sendResponse({ success: true });
    return false;
  }

  if (message.action === 'startDirectDownload') {
    const { url, filename, title, type } = message;
    if (!isMediaUrl(url)) {
      sendResponse({ success: false, error: 'Invalid or unsupported media URL.' });
      return false;
    }
    if (isDashRequest(url, type)) {
      sendResponse({ success: false, error: 'DASH (.mpd) streams are not supported yet.' });
      return false;
    }

    chrome.downloads.download({
      url,
      filename,
      saveAs: message.saveAs !== false
    }, async (downloadId) => {
      const error = chrome.runtime.lastError;
      if (error || downloadId === undefined) {
        const messageText = error ? error.message : 'Download could not be started.';
        try {
          await addHistory({
            id: `failed_${Date.now()}`,
            title: title || filename,
            filename,
            url,
            type,
            status: 'failed',
            progress: 0,
            createdAt: Date.now(),
            error: messageText
          });
        } catch (historyError) {
          console.warn('Could not record failed download:', historyError);
        }
        sendResponse({ success: false, error: messageText });
        return;
      }

      downloadJobs[downloadId] = {
        id: Number(downloadId),
        title: title || filename,
        filename,
        url,
        type,
        status: 'in_progress',
        progress: 0,
        createdAt: Date.now()
      };
      await saveDownloadState();
      broadcastDownloads();
      sendResponse({ success: true, downloadId });
    });
    return true;
  }

  if (message.action === 'registerDownloadJob') {
    const job = message.job || {};
    const downloadId = Number(job.downloadId);
    if (!Number.isFinite(downloadId)) {
      sendResponse({ success: false, error: 'Missing download id.' });
      return false;
    }
    stateReady.then(async () => {
      downloadJobs[downloadId] = {
        id: downloadId,
        title: job.title || job.filename || 'Media',
        filename: job.filename || '',
        url: job.url || '',
        type: job.type || 'Media',
        status: 'in_progress',
        progress: 0,
        createdAt: Date.now()
      };
      await saveDownloadState();
      broadcastDownloads();
      sendResponse({ success: true });
    }).catch((error) => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }

  if (message.action === 'pauseDownload') {
    chrome.downloads.pause(message.downloadId, () => {
      const error = chrome.runtime.lastError;
      broadcastDownloads();
      sendResponse({ success: !error, error: error?.message });
    });
    return true;
  }

  if (message.action === 'resumeDownload') {
    chrome.downloads.resume(message.downloadId, () => {
      const error = chrome.runtime.lastError;
      broadcastDownloads();
      sendResponse({ success: !error, error: error?.message });
    });
    return true;
  }

  if (message.action === 'cancelDownload') {
    chrome.downloads.cancel(message.downloadId, async () => {
      const error = chrome.runtime.lastError;
      if (!error) {
        delete downloadJobs[message.downloadId];
        await saveDownloadState();
      }
      broadcastDownloads();
      sendResponse({ success: !error, error: error?.message });
    });
    return true;
  }

  if (message.action === 'retryDownload') {
    stateReady.then(() => {
      const job = downloadJobs[message.downloadId];
      if (!job) {
        sendResponse({ success: false, error: 'Download job not found.' });
        return;
      }
      chrome.downloads.download({ url: job.url, filename: job.filename, saveAs: true }, async (downloadId) => {
        const error = chrome.runtime.lastError;
        if (!error && downloadId !== undefined) {
          downloadJobs[downloadId] = {
            ...job,
            id: Number(downloadId),
            status: 'in_progress',
            progress: 0,
            createdAt: Date.now()
          };
          if (String(downloadId) !== String(message.downloadId)) {
            delete downloadJobs[message.downloadId];
          }
          await saveDownloadState();
          broadcastDownloads();
          sendResponse({ success: true, downloadId });
        } else {
          await saveDownloadState();
          broadcastDownloads();
          sendResponse({ success: false, error: error ? error.message : 'Retry failed.' });
        }
      });
    }).catch((error) => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }

  if (message.action === 'getDownloadManager') {
    stateReady.then(() => {
      chrome.downloads.search({}, (downloads) => {
        const error = chrome.runtime.lastError;
        if (error) {
          sendResponse({ jobs: [], error: error.message });
          return;
        }
        const jobs = Object.values(downloadJobs).map(job => {
          const native = downloads.find(item => String(item.id) === String(job.id));
          if (!native) return job;
          const bytesReceived = native.bytesReceived || 0;
          const totalBytes = native.totalBytes || native.fileSize || 0;
          return {
            ...job,
            status: native.state,
            paused: Boolean(native.paused),
            progress: totalBytes > 0 ? Math.min(100, Math.round((bytesReceived / totalBytes) * 100)) : 0,
            bytesReceived,
            totalBytes,
            exists: native.exists
          };
        });
        sendResponse({ jobs });
      });
    }).catch((error) => {
      sendResponse({ jobs: [], error: error.message });
    });
    return true;
  }

  if (message.action === 'getDownloadHistory') {
    chrome.storage.local.get('downloadHistory', data => {
      sendResponse({ history: data.downloadHistory || [] });
    });
    return true;
  }

  if (message.action === 'clearDownloadHistory') {
    chrome.storage.local.set({ downloadHistory: [] }, () => {
      const error = chrome.runtime.lastError;
      broadcast({ action: 'historyUpdated' });
      sendResponse({ success: !error, error: error?.message });
    });
    return true;
  }

  sendResponse({ success: false, error: `Unknown action: ${message.action}` });
  return false;
});

chrome.downloads.onChanged.addListener(async (downloadDelta) => {
  await stateReady;
  const job = downloadJobs[downloadDelta.id];
  if (!job) return;

  if (downloadDelta.state) {
    if (downloadDelta.state.current === 'complete') {
      job.status = 'complete';
      job.progress = 100;
      job.completedAt = Date.now();
      await addHistory({ ...job });
      broadcast({
        action: 'downloadComplete',
        title: job.title || job.filename || 'File'
      });
      delete downloadJobs[downloadDelta.id];
    } else if (downloadDelta.state.current === 'interrupted') {
      job.status = 'interrupted';
      job.error = downloadDelta.error?.current;
    } else if (downloadDelta.state.current === 'in_progress') {
      job.status = 'in_progress';
    }
  }
  if (downloadDelta.paused) {
    job.paused = downloadDelta.paused.current;
  }

  await saveDownloadState();
  broadcastDownloads();
});

chrome.downloads.onErased.addListener(async (downloadId) => {
  await stateReady;
  if (downloadJobs[downloadId]) {
    delete downloadJobs[downloadId];
    await saveDownloadState();
    broadcastDownloads();
  }
});
