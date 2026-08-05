const DB_NAME = 'geo-field-notes-db';
const DB_VERSION = 1;
const STORE = 'observations';
const DEFAULT_CENTER = [35.244, 139.714];

let db;
let map;
let currentPosition = null;
let currentMarker = null;
let accuracyCircle = null;
let selectedPhotos = [];
let observations = [];
let markersLayer;
let deferredPrompt = null;
let currentDetailId = null;

const $ = (id) => document.getElementById(id);
const els = {
  views: [...document.querySelectorAll('.view')],
  navItems: [...document.querySelectorAll('.nav-item')],
  mapStatus: $('mapStatus'),
  recordDialog: $('recordDialog'),
  recordForm: $('recordForm'),
  detailDialog: $('detailDialog'),
  observationList: $('observationList'),
  emptyState: $('emptyState'),
  recordCount: $('recordCount'),
  searchInput: $('searchInput'),
  photoInput: $('photoInput'),
  photoPreview: $('photoPreview'),
  photoCountText: $('photoCountText'),
  toast: $('toast'),
};

window.addEventListener('DOMContentLoaded', init);

async function init() {
  bindEvents();
  db = await openDb();
  initMap();
  await refreshObservations();
  registerServiceWorker();
  restoreDraft();
}

function bindEvents() {
  els.navItems.forEach((button) => button.addEventListener('click', () => switchView(button.dataset.view)));
  $('locateBtn').addEventListener('click', locateUser);
  $('quickAddBtn').addEventListener('click', () => openRecordDialog());
  $('closeDialogBtn').addEventListener('click', closeRecordDialog);
  $('closeDetailBtn').addEventListener('click', () => els.detailDialog.close());
  $('editDetailBtn').addEventListener('click', () => {
    const item = observations.find((o) => o.id === currentDetailId);
    if (item) {
      els.detailDialog.close();
      openRecordDialog(item);
    }
  });
  els.recordForm.addEventListener('submit', saveRecord);
  els.recordForm.addEventListener('input', saveDraft);
  els.photoInput.addEventListener('change', handlePhotos);
  els.searchInput.addEventListener('input', renderObservationList);
  $('deleteRecordBtn').addEventListener('click', deleteCurrentRecord);
  $('exportJsonBtn').addEventListener('click', exportJson);
  $('exportCsvBtn').addEventListener('click', exportCsv);
  $('importJsonInput').addEventListener('change', importJson);
  $('clearAllBtn').addEventListener('click', clearAllRecords);
  $('installBtn').addEventListener('click', installApp);
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    $('installBtn').classList.remove('hidden');
  });
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE)) {
        const store = database.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('observedAt', 'observedAt');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function getAllRecords() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function putRecord(record) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function removeRecord(id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function clearStore() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function initMap() {
  if (typeof L === 'undefined') {
    $('map').innerHTML = '<div class="empty-state"><div class="empty-icon">⌖</div><h3>地図を読み込めません</h3><p>通信が回復すると地図を表示できます。現在地取得・記録・写真・一覧はそのまま利用できます。</p></div>';
    els.mapStatus.textContent = '地図は未読込です。現在地ボタンから座標を取得できます。';
    return;
  }
  map = L.map('map', { zoomControl: false }).setView(DEFAULT_CENTER, 14);
  L.control.zoom({ position: 'topright' }).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  markersLayer = L.layerGroup().addTo(map);
  map.on('moveend', () => {
    if (!currentPosition) {
      const c = map.getCenter();
      els.mapStatus.textContent = `地図中央：${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}`;
    }
  });
}

function switchView(viewId) {
  els.views.forEach((view) => view.classList.toggle('active', view.id === viewId));
  els.navItems.forEach((button) => button.classList.toggle('active', button.dataset.view === viewId));
  if (viewId === 'mapView' && map) setTimeout(() => map.invalidateSize(), 50);
  if (viewId === 'listView') renderObservationList();
}

function locateUser() {
  if (!navigator.geolocation) {
    showToast('この端末では現在地を取得できません。');
    return;
  }
  els.mapStatus.textContent = '現在地を取得しています…';
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      currentPosition = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy };
      if (map) {
        map.setView([coords.latitude, coords.longitude], 18);
        if (currentMarker) map.removeLayer(currentMarker);
        if (accuracyCircle) map.removeLayer(accuracyCircle);
        currentMarker = L.circleMarker([coords.latitude, coords.longitude], {
          radius: 9, weight: 4, color: '#ffffff', fillColor: '#245c49', fillOpacity: 1,
        }).addTo(map);
        accuracyCircle = L.circle([coords.latitude, coords.longitude], { radius: coords.accuracy, color: '#245c49', weight: 1, fillOpacity: 0.08 }).addTo(map);
      }
      els.mapStatus.textContent = `現在地：${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}（誤差 約${Math.round(coords.accuracy)}m）`;
    },
    (error) => {
      const messages = {
        1: '位置情報の利用が許可されていません。',
        2: '現在地を取得できませんでした。',
        3: '現在地の取得がタイムアウトしました。',
      };
      els.mapStatus.textContent = messages[error.code] || '現在地を取得できませんでした。';
      showToast(els.mapStatus.textContent);
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 },
  );
}

function openRecordDialog(record = null) {
  els.recordForm.reset();
  selectedPhotos = [];
  $('recordId').value = '';
  $('dialogTitle').textContent = record ? '観測記録を編集' : '観測地点を記録';
  $('deleteRecordBtn').classList.toggle('hidden', !record);

  if (record) {
    $('recordId').value = record.id;
    $('titleInput').value = record.title || '';
    $('dateInput').value = toLocalInput(record.observedAt);
    $('formationInput').value = record.formation || '';
    $('latInput').value = record.latitude;
    $('lngInput').value = record.longitude;
    $('strikeInput').value = record.strike || '';
    $('dipInput').value = record.dip ?? '';
    $('dipDirectionInput').value = record.dipDirection || '';
    $('lithologyInput').value = record.lithology || '';
    $('featuresInput').value = record.features || '';
    $('memoInput').value = record.memo || '';
    selectedPhotos = [...(record.photos || [])];
  } else {
    const center = currentPosition || (map ? map.getCenter() : { lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] });
    $('latInput').value = Number(center.lat).toFixed(7);
    $('lngInput').value = Number(center.lng).toFixed(7);
    $('dateInput').value = toLocalInput(new Date().toISOString());
    applyDraft();
  }
  renderPhotoPreview();
  els.recordDialog.showModal();
}

function closeRecordDialog() {
  els.recordDialog.close();
}

async function handlePhotos(event) {
  const files = [...event.target.files];
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    const dataUrl = await compressImage(file, 1600, 0.82);
    selectedPhotos.push({ id: crypto.randomUUID(), name: file.name, type: 'image/jpeg', dataUrl });
  }
  event.target.value = '';
  renderPhotoPreview();
  saveDraft();
}

function compressImage(file, maxSize, quality) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function renderPhotoPreview() {
  els.photoPreview.innerHTML = '';
  selectedPhotos.forEach((photo) => {
    const item = document.createElement('div');
    item.className = 'photo-item';
    item.innerHTML = `<img src="${photo.dataUrl}" alt="観測写真" /><button class="photo-remove" type="button" aria-label="写真を削除">×</button>`;
    item.querySelector('button').addEventListener('click', () => {
      selectedPhotos = selectedPhotos.filter((p) => p.id !== photo.id);
      renderPhotoPreview();
      saveDraft();
    });
    els.photoPreview.appendChild(item);
  });
  els.photoCountText.textContent = `${selectedPhotos.length}枚`;
}

async function saveRecord(event) {
  event.preventDefault();
  const existingId = $('recordId').value;
  const now = new Date().toISOString();
  const record = {
    id: existingId || crypto.randomUUID(),
    title: $('titleInput').value.trim(),
    observedAt: new Date($('dateInput').value || now).toISOString(),
    formation: $('formationInput').value.trim(),
    latitude: Number($('latInput').value),
    longitude: Number($('lngInput').value),
    strike: $('strikeInput').value.trim(),
    dip: $('dipInput').value === '' ? null : Number($('dipInput').value),
    dipDirection: $('dipDirectionInput').value,
    lithology: $('lithologyInput').value.trim(),
    features: $('featuresInput').value.trim(),
    memo: $('memoInput').value.trim(),
    photos: selectedPhotos,
    createdAt: existingId ? (observations.find((o) => o.id === existingId)?.createdAt || now) : now,
    updatedAt: now,
  };

  if (!record.title || !Number.isFinite(record.latitude) || !Number.isFinite(record.longitude)) {
    showToast('地点名・緯度・経度を確認してください。');
    return;
  }

  await putRecord(record);
  localStorage.removeItem('geo-field-draft');
  els.recordDialog.close();
  await refreshObservations();
  if (map) map.setView([record.latitude, record.longitude], Math.max(map.getZoom(), 16));
  showToast(existingId ? '観測記録を更新しました。' : '観測記録を保存しました。');
}

async function refreshObservations() {
  observations = (await getAllRecords()).sort((a, b) => new Date(b.observedAt) - new Date(a.observedAt));
  renderObservationList();
  renderMarkers();
}

function renderObservationList() {
  const query = els.searchInput.value.trim().toLowerCase();
  const filtered = observations.filter((o) => [o.title, o.formation, o.lithology, o.features, o.memo].join(' ').toLowerCase().includes(query));
  els.observationList.innerHTML = '';
  els.recordCount.textContent = `${filtered.length}件`;
  els.emptyState.classList.toggle('hidden', filtered.length > 0);

  filtered.forEach((record) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'obs-card';
    const thumb = record.photos?.[0]
      ? `<img class="obs-thumb" src="${record.photos[0].dataUrl}" alt="${escapeHtml(record.title)}の写真" />`
      : '<div class="obs-thumb placeholder">⌖</div>';
    const tags = [record.formation, record.lithology, record.features].filter(Boolean).slice(0, 3).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('');
    button.innerHTML = `
      <div class="obs-card-top">
        ${thumb}
        <div class="obs-main">
          <h3 class="obs-title">${escapeHtml(record.title)}</h3>
          <p class="obs-meta">${formatDate(record.observedAt)}<br>${record.latitude.toFixed(5)}, ${record.longitude.toFixed(5)} ・ 写真${record.photos?.length || 0}枚</p>
          <div class="obs-tags">${tags}</div>
        </div>
      </div>`;
    button.addEventListener('click', () => openDetail(record.id));
    els.observationList.appendChild(button);
  });
}

function renderMarkers() {
  if (!markersLayer) return;
  markersLayer.clearLayers();
  observations.forEach((record) => {
    const marker = L.marker([record.latitude, record.longitude]).addTo(markersLayer);
    marker.bindPopup(`<strong>${escapeHtml(record.title)}</strong><br>${formatDate(record.observedAt)}`);
    marker.on('click', () => currentDetailId = record.id);
  });
}

function openDetail(id) {
  const record = observations.find((o) => o.id === id);
  if (!record) return;
  currentDetailId = id;
  const cells = [
    ['地層名', record.formation], ['岩相', record.lithology], ['走向', record.strike],
    ['傾斜', record.dip == null ? '' : `${record.dip}° ${record.dipDirection || ''}`],
    ['観察したもの', record.features], ['写真', `${record.photos?.length || 0}枚`],
  ].filter(([, value]) => value);
  const photos = (record.photos || []).map((p) => `<img src="${p.dataUrl}" alt="観測写真" />`).join('');
  $('detailContent').innerHTML = `
    <p class="eyebrow">OBSERVATION</p>
    <h2 class="detail-title">${escapeHtml(record.title)}</h2>
    <p class="detail-sub">${formatDate(record.observedAt)}<br>${record.latitude.toFixed(7)}, ${record.longitude.toFixed(7)}</p>
    <a class="detail-map-btn" href="https://www.google.com/maps?q=${record.latitude},${record.longitude}" target="_blank" rel="noopener">地図アプリで開く</a>
    <div class="detail-grid">${cells.map(([label, value]) => `<div class="detail-cell"><small>${label}</small><strong>${escapeHtml(String(value))}</strong></div>`).join('')}</div>
    ${record.memo ? `<h3>メモ</h3><p class="detail-memo">${escapeHtml(record.memo)}</p>` : ''}
    ${photos ? `<h3>写真</h3><div class="detail-photos">${photos}</div>` : ''}`;
  els.detailDialog.showModal();
}

async function deleteCurrentRecord() {
  const id = $('recordId').value;
  if (!id || !confirm('この観測記録を削除しますか？')) return;
  await removeRecord(id);
  els.recordDialog.close();
  await refreshObservations();
  showToast('観測記録を削除しました。');
}

function exportJson() {
  const payload = { app: 'Geo Field Notes', version: 1, exportedAt: new Date().toISOString(), observations };
  downloadBlob(JSON.stringify(payload, null, 2), `geo-field-notes-${dateStamp()}.json`, 'application/json');
}

function exportCsv() {
  const headers = ['id','地点名','観測日時','緯度','経度','地層名','走向','傾斜','傾斜方向','岩相','観察したもの','メモ','写真枚数'];
  const rows = observations.map((o) => [o.id,o.title,o.observedAt,o.latitude,o.longitude,o.formation,o.strike,o.dip ?? '',o.dipDirection,o.lithology,o.features,o.memo,o.photos?.length || 0]);
  const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
  downloadBlob('\ufeff' + csv, `geo-field-notes-${dateStamp()}.csv`, 'text/csv;charset=utf-8');
}

async function importJson(event) {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    const incoming = Array.isArray(payload) ? payload : payload.observations;
    if (!Array.isArray(incoming)) throw new Error('invalid');
    for (const item of incoming) {
      if (!item.id || !item.title || !Number.isFinite(Number(item.latitude)) || !Number.isFinite(Number(item.longitude))) continue;
      await putRecord({ ...item, latitude: Number(item.latitude), longitude: Number(item.longitude) });
    }
    await refreshObservations();
    showToast(`${incoming.length}件のデータを読み込みました。`);
  } catch {
    showToast('JSONファイルを読み込めませんでした。');
  } finally {
    event.target.value = '';
  }
}

async function clearAllRecords() {
  if (!confirm('端末内のすべての観測記録を削除しますか？')) return;
  await clearStore();
  await refreshObservations();
  showToast('すべての記録を削除しました。');
}

function saveDraft() {
  if (!els.recordDialog.open || $('recordId').value) return;
  const draft = {
    title: $('titleInput').value,
    observedAt: $('dateInput').value,
    formation: $('formationInput').value,
    latitude: $('latInput').value,
    longitude: $('lngInput').value,
    strike: $('strikeInput').value,
    dip: $('dipInput').value,
    dipDirection: $('dipDirectionInput').value,
    lithology: $('lithologyInput').value,
    features: $('featuresInput').value,
    memo: $('memoInput').value,
  };
  localStorage.setItem('geo-field-draft', JSON.stringify(draft));
}

function restoreDraft() {
  // Draft restoration is applied when a new-record sheet is opened.
}

function applyDraft() {
  const raw = localStorage.getItem('geo-field-draft');
  if (!raw) return;
  try {
    const draft = JSON.parse(raw);
    const fields = {
      titleInput: 'title', dateInput: 'observedAt', formationInput: 'formation',
      latInput: 'latitude', lngInput: 'longitude', strikeInput: 'strike',
      dipInput: 'dip', dipDirectionInput: 'dipDirection', lithologyInput: 'lithology',
      featuresInput: 'features', memoInput: 'memo',
    };
    Object.entries(fields).forEach(([id, key]) => {
      if (draft[key] !== undefined && draft[key] !== '') $(id).value = draft[key];
    });
    showToast('前回入力途中のメモを復元しました。');
  } catch {
    localStorage.removeItem('geo-field-draft');
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
}

async function installApp() {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  $('installBtn').classList.add('hidden');
}

function downloadBlob(content, filename, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

function csvEscape(value) {
  const text = String(value ?? '');
  return `"${text.replaceAll('"', '""')}"`;
}

function toLocalInput(iso) {
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDate(iso) {
  return new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

function dateStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
}

let toastTimer;
function showToast(message) {
  clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.classList.add('show');
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2600);
}
