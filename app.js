const DB_NAME = 'geo-field-notes-db';
const DB_VERSION = 2;
const OBS_STORE = 'observations';
const PROJECT_STORE = 'projects';
const DEFAULT_PROJECT_ID = 'legacy-default-project';
const ACTIVE_PROJECT_KEY = 'geo-field-active-project';
const DRAFT_KEY = 'geo-field-draft';
const DEFAULT_CENTER = [35.244, 139.714];

let db;
let map;
let currentPosition = null;
let currentMarker = null;
let accuracyCircle = null;
let recordTarget = null;
let selectedPointMarker = null;
let selectedPhotos = [];
let observations = [];
let projects = [];
let activeProjectId = null;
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
  projectDialog: $('projectDialog'),
  projectForm: $('projectForm'),
  detailDialog: $('detailDialog'),
  observationList: $('observationList'),
  emptyState: $('emptyState'),
  recordCount: $('recordCount'),
  searchInput: $('searchInput'),
  photoInput: $('photoInput'),
  cameraPhotoInput: $('cameraPhotoInput'),
  photoPreview: $('photoPreview'),
  photoCountText: $('photoCountText'),
  projectList: $('projectList'),
  projectEmptyState: $('projectEmptyState'),
  listProjectSelect: $('listProjectSelect'),
  recordProjectInput: $('recordProjectInput'),
  activeProjectName: $('activeProjectName'),
  toast: $('toast'),
};

window.addEventListener('DOMContentLoaded', init);

async function init() {
  bindEvents();
  db = await openDb();
  await ensureInitialProjectAndMigration();
  initMap();
  await refreshAll();
  registerServiceWorker();
}

function bindEvents() {
  els.navItems.forEach((button) => button.addEventListener('click', () => switchView(button.dataset.view)));
  $('activeProjectChip').addEventListener('click', () => switchView('projectsView'));
  $('locateBtn').addEventListener('click', locateUser);
  $('quickAddBtn').addEventListener('click', () => openRecordDialog());
  $('newProjectBtn').addEventListener('click', () => openProjectDialog());
  $('closeProjectDialogBtn').addEventListener('click', () => els.projectDialog.close());
  $('closeDialogBtn').addEventListener('click', () => els.recordDialog.close());
  $('closeDetailBtn').addEventListener('click', () => els.detailDialog.close());
  $('editDetailBtn').addEventListener('click', () => {
    const item = observations.find((o) => o.id === currentDetailId);
    if (item) {
      els.detailDialog.close();
      openRecordDialog(item);
    }
  });
  els.projectForm.addEventListener('submit', saveProject);
  $('deleteProjectBtn').addEventListener('click', deleteCurrentProject);
  els.recordForm.addEventListener('submit', saveRecord);
  els.recordForm.addEventListener('input', saveDraft);
  els.photoInput.addEventListener('change', handlePhotos);
  els.cameraPhotoInput.addEventListener('change', handlePhotos);
  els.searchInput.addEventListener('input', renderObservationList);
  els.listProjectSelect.addEventListener('change', () => setActiveProject(els.listProjectSelect.value, false));
  $('deleteRecordBtn').addEventListener('click', deleteCurrentRecord);
  $('exportJsonBtn').addEventListener('click', exportAllJson);
  $('exportProjectJsonBtn').addEventListener('click', exportCurrentProjectJson);
  $('exportCsvBtn').addEventListener('click', exportCurrentProjectCsv);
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
      if (!database.objectStoreNames.contains(OBS_STORE)) {
        const store = database.createObjectStore(OBS_STORE, { keyPath: 'id' });
        store.createIndex('observedAt', 'observedAt');
      }
      if (!database.objectStoreNames.contains(PROJECT_STORE)) {
        const store = database.createObjectStore(PROJECT_STORE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function getAllFromStore(storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function putInStore(storeName, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function deleteFromStore(storeName, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function clearStore(storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function ensureInitialProjectAndMigration() {
  let storedProjects = await getAllFromStore(PROJECT_STORE);
  if (storedProjects.length === 0) {
    const now = new Date().toISOString();
    await putInStore(PROJECT_STORE, {
      id: DEFAULT_PROJECT_ID,
      name: 'これまでの記録',
      description: '旧版から引き継いだ記録や、まだ分類していない記録',
      createdAt: now,
      updatedAt: now,
    });
    storedProjects = await getAllFromStore(PROJECT_STORE);
  }

  const projectIds = new Set(storedProjects.map((project) => project.id));
  const fallbackProjectId = projectIds.has(DEFAULT_PROJECT_ID) ? DEFAULT_PROJECT_ID : storedProjects[0].id;
  const storedObservations = await getAllFromStore(OBS_STORE);
  for (const record of storedObservations) {
    if (!record.projectId || !projectIds.has(record.projectId)) {
      await putInStore(OBS_STORE, { ...record, projectId: fallbackProjectId });
    }
  }

  const savedActiveId = localStorage.getItem(ACTIVE_PROJECT_KEY);
  activeProjectId = projectIds.has(savedActiveId) ? savedActiveId : fallbackProjectId;
  localStorage.setItem(ACTIVE_PROJECT_KEY, activeProjectId);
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

  map.on('click', (event) => {
    setRecordTarget({
      lat: event.latlng.lat,
      lng: event.latlng.lng,
      source: 'tap',
      label: 'タップ地点',
    });
  });

  map.on('moveend', () => {
    if (!recordTarget) {
      const center = map.getCenter();
      els.mapStatus.textContent = `地図中央：${center.lat.toFixed(6)}, ${center.lng.toFixed(6)}。地図をタップすると地点を選択できます。`;
      $('quickAddBtn').textContent = '＋ 地図中央を記録';
    }
  });
}

function setRecordTarget(target) {
  recordTarget = target;
  if (selectedPointMarker && map) {
    map.removeLayer(selectedPointMarker);
    selectedPointMarker = null;
  }

  if (map && target.source === 'tap') {
    selectedPointMarker = L.circleMarker([target.lat, target.lng], {
      radius: 10,
      weight: 4,
      color: '#ffffff',
      fillColor: '#d7a94b',
      fillOpacity: 1,
    }).addTo(map);
  }

  const accuracyText = Number.isFinite(target.accuracy) ? `（誤差 約${Math.round(target.accuracy)}m）` : '';
  els.mapStatus.textContent = `${target.label}：${target.lat.toFixed(6)}, ${target.lng.toFixed(6)}${accuracyText}`;
  $('quickAddBtn').textContent = target.source === 'tap' ? '＋ タップ地点を記録' : '＋ 現在地を記録';
}

function switchView(viewId) {
  els.views.forEach((view) => view.classList.toggle('active', view.id === viewId));
  els.navItems.forEach((button) => button.classList.toggle('active', button.dataset.view === viewId));
  if (viewId === 'mapView' && map) setTimeout(() => map.invalidateSize(), 50);
  if (viewId === 'projectsView') renderProjectList();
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
          radius: 9,
          weight: 4,
          color: '#ffffff',
          fillColor: '#245c49',
          fillOpacity: 1,
        }).addTo(map);
        accuracyCircle = L.circle([coords.latitude, coords.longitude], {
          radius: coords.accuracy,
          color: '#245c49',
          weight: 1,
          fillOpacity: 0.08,
        }).addTo(map);
      }
      setRecordTarget({
        lat: coords.latitude,
        lng: coords.longitude,
        accuracy: coords.accuracy,
        source: 'current',
        label: '現在地',
      });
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

async function refreshAll() {
  projects = (await getAllFromStore(PROJECT_STORE)).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  observations = (await getAllFromStore(OBS_STORE)).sort((a, b) => new Date(b.observedAt) - new Date(a.observedAt));

  if (!projects.some((project) => project.id === activeProjectId)) {
    activeProjectId = projects[0]?.id || null;
    if (activeProjectId) localStorage.setItem(ACTIVE_PROJECT_KEY, activeProjectId);
  }

  renderProjectSelectors();
  renderProjectList();
  renderObservationList();
  renderMarkers();
  updateActiveProjectDisplay();
}

function getActiveProject() {
  return projects.find((project) => project.id === activeProjectId) || null;
}

function getActiveObservations() {
  return observations.filter((record) => record.projectId === activeProjectId);
}

function updateActiveProjectDisplay() {
  const activeProject = getActiveProject();
  els.activeProjectName.textContent = activeProject?.name || '調査ファイルなし';
  if (els.listProjectSelect.value !== activeProjectId) els.listProjectSelect.value = activeProjectId || '';
}

function renderProjectSelectors() {
  const options = projects.map((project) => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.name)}</option>`).join('');
  els.listProjectSelect.innerHTML = options;
  els.recordProjectInput.innerHTML = options;
  els.listProjectSelect.value = activeProjectId || '';
}

async function setActiveProject(projectId, switchToMap = true) {
  if (!projects.some((project) => project.id === projectId)) return;
  activeProjectId = projectId;
  localStorage.setItem(ACTIVE_PROJECT_KEY, projectId);
  recordTarget = null;
  if (selectedPointMarker && map) {
    map.removeLayer(selectedPointMarker);
    selectedPointMarker = null;
  }
  updateActiveProjectDisplay();
  renderObservationList();
  renderMarkers();
  if (switchToMap) switchView('mapView');
  if (map) {
    const activeRecords = getActiveObservations();
    if (activeRecords.length > 0) {
      const bounds = L.latLngBounds(activeRecords.map((record) => [record.latitude, record.longitude]));
      map.fitBounds(bounds.pad(0.15), { maxZoom: 17 });
    }
  }
  showToast(`「${getActiveProject()?.name || ''}」を開きました。`);
}

function openProjectDialog(project = null) {
  els.projectForm.reset();
  $('projectIdInput').value = project?.id || '';
  $('projectDialogTitle').textContent = project ? '調査ファイルを編集' : '調査ファイルを作成';
  $('projectNameInput').value = project?.name || '';
  $('projectDescriptionInput').value = project?.description || '';
  $('deleteProjectBtn').classList.toggle('hidden', !project);
  els.projectDialog.showModal();
}

async function saveProject(event) {
  event.preventDefault();
  const id = $('projectIdInput').value || crypto.randomUUID();
  const name = $('projectNameInput').value.trim();
  if (!name) {
    showToast('ファイル名を入力してください。');
    return;
  }
  const existing = projects.find((project) => project.id === id);
  const now = new Date().toISOString();
  await putInStore(PROJECT_STORE, {
    id,
    name,
    description: $('projectDescriptionInput').value.trim(),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  });
  activeProjectId = id;
  localStorage.setItem(ACTIVE_PROJECT_KEY, id);
  els.projectDialog.close();
  await refreshAll();
  showToast(existing ? '調査ファイルを更新しました。' : '調査ファイルを作成しました。');
}

async function deleteCurrentProject() {
  const id = $('projectIdInput').value;
  const project = projects.find((item) => item.id === id);
  if (!project) return;
  if (projects.length <= 1) {
    showToast('最後の調査ファイルは削除できません。');
    return;
  }
  const projectRecords = observations.filter((record) => record.projectId === id);
  const message = projectRecords.length > 0
    ? `「${project.name}」と、その中の観測記録${projectRecords.length}件・写真をすべて削除しますか？`
    : `「${project.name}」を削除しますか？`;
  if (!confirm(message)) return;

  for (const record of projectRecords) await deleteFromStore(OBS_STORE, record.id);
  await deleteFromStore(PROJECT_STORE, id);
  const nextProject = projects.find((item) => item.id !== id);
  activeProjectId = nextProject?.id || null;
  if (activeProjectId) localStorage.setItem(ACTIVE_PROJECT_KEY, activeProjectId);
  els.projectDialog.close();
  await refreshAll();
  showToast('調査ファイルを削除しました。');
}

function renderProjectList() {
  els.projectList.innerHTML = '';
  els.projectEmptyState.classList.toggle('hidden', projects.length > 0);

  projects.forEach((project) => {
    const count = observations.filter((record) => record.projectId === project.id).length;
    const card = document.createElement('article');
    card.className = `project-card${project.id === activeProjectId ? ' active' : ''}`;
    card.innerHTML = `
      <div class="project-card-main">
        <div class="project-folder-icon" aria-hidden="true">📁</div>
        <div>
          <div class="project-title-row">
            <h3>${escapeHtml(project.name)}</h3>
            ${project.id === activeProjectId ? '<span class="active-badge">使用中</span>' : ''}
          </div>
          <p>${project.description ? escapeHtml(project.description) : '説明なし'}</p>
          <small>観測記録 ${count}件</small>
        </div>
      </div>
      <div class="project-actions">
        <button class="secondary-btn compact open-project" type="button">開く</button>
        <button class="icon-text-btn edit-project" type="button">編集</button>
      </div>`;
    card.querySelector('.open-project').addEventListener('click', () => setActiveProject(project.id));
    card.querySelector('.edit-project').addEventListener('click', () => openProjectDialog(project));
    els.projectList.appendChild(card);
  });
}

function openRecordDialog(record = null) {
  els.recordForm.reset();
  selectedPhotos = [];
  $('recordId').value = '';
  $('dialogTitle').textContent = record ? '観測記録を編集' : '観測地点を記録';
  $('deleteRecordBtn').classList.toggle('hidden', !record);
  renderProjectSelectors();

  if (record) {
    $('recordId').value = record.id;
    $('recordProjectInput').value = record.projectId || activeProjectId;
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
    const target = recordTarget || (map ? { ...map.getCenter(), source: 'center' } : { lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1], source: 'center' });
    $('recordProjectInput').value = activeProjectId || '';
    $('latInput').value = Number(target.lat).toFixed(7);
    $('lngInput').value = Number(target.lng).toFixed(7);
    $('dateInput').value = toLocalInput(new Date().toISOString());
    applyDraft();
  }
  renderPhotoPreview();
  els.recordDialog.showModal();
}

async function handlePhotos(event) {
  const files = [...event.target.files];
  let added = 0;
  let failed = 0;

  for (const file of files) {
    if (!file.type.startsWith('image/')) {
      failed += 1;
      continue;
    }
    try {
      const dataUrl = await compressImage(file, 1600, 0.82);
      selectedPhotos.push({ id: crypto.randomUUID(), name: file.name, type: 'image/jpeg', dataUrl });
      added += 1;
    } catch (error) {
      console.warn('写真を読み込めませんでした:', file.name, error);
      failed += 1;
    }
  }

  event.target.value = '';
  renderPhotoPreview();
  saveDraft();

  if (failed > 0) {
    showToast(`${added}枚追加しました。${failed}枚は読み込めませんでした。`);
  } else if (added > 0) {
    showToast(`${added}枚の写真を追加しました。`);
  }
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
      selectedPhotos = selectedPhotos.filter((itemPhoto) => itemPhoto.id !== photo.id);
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
  const projectId = $('recordProjectInput').value || activeProjectId;
  const record = {
    id: existingId || crypto.randomUUID(),
    projectId,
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
    createdAt: existingId ? (observations.find((item) => item.id === existingId)?.createdAt || now) : now,
    updatedAt: now,
  };

  if (!record.projectId || !record.title || !Number.isFinite(record.latitude) || !Number.isFinite(record.longitude)) {
    showToast('調査ファイル・地点名・緯度・経度を確認してください。');
    return;
  }

  await putInStore(OBS_STORE, record);
  const project = projects.find((item) => item.id === projectId);
  if (project) await putInStore(PROJECT_STORE, { ...project, updatedAt: now });
  activeProjectId = projectId;
  localStorage.setItem(ACTIVE_PROJECT_KEY, projectId);
  localStorage.removeItem(DRAFT_KEY);
  els.recordDialog.close();
  await refreshAll();
  if (map) map.setView([record.latitude, record.longitude], Math.max(map.getZoom(), 16));

  if (recordTarget?.source === 'tap') {
    recordTarget = currentPosition ? { ...currentPosition, source: 'current', label: '現在地' } : null;
    if (selectedPointMarker && map) map.removeLayer(selectedPointMarker);
    selectedPointMarker = null;
    if (recordTarget) setRecordTarget(recordTarget);
    else {
      $('quickAddBtn').textContent = '＋ 地図中央を記録';
      els.mapStatus.textContent = '地図をタップするか、現在地ボタンを押して記録地点を選べます。';
    }
  }
  showToast(existingId ? '観測記録を更新しました。' : '観測記録を保存しました。');
}

function renderObservationList() {
  const query = els.searchInput.value.trim().toLowerCase();
  const filtered = getActiveObservations().filter((record) => [record.title, record.formation, record.lithology, record.features, record.memo].join(' ').toLowerCase().includes(query));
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

function normalizeAngle(angle) {
  return ((angle % 360) + 360) % 360;
}

function parseStrikeAzimuth(value) {
  if (value == null) return null;
  const raw = String(value)
    .trim()
    .toUpperCase()
    .replace(/[°º˚]/g, '')
    .replace(/\s+/g, '')
    .replace(/[－–—]/g, '-');
  if (!raw) return null;

  // Azimuth notation: 0–360° (e.g. 030, 120°, 315).
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const number = Number(raw);
    if (!Number.isFinite(number) || number < 0 || number > 360) return null;
    return normalizeAngle(number) % 180;
  }

  // Cardinal strike shorthand. N-S is 0°, E-W is 90°.
  if (/^(N-?S|S-?N|N|S)$/.test(raw)) return 0;
  if (/^(E-?W|W-?E|E|W)$/.test(raw)) return 90;

  // Quadrant notation such as N48W, N30E, S20W, E15N.
  const match = raw.match(/^([NSEW])(\d+(?:\.\d+)?)([NSEW])$/);
  if (!match) return null;
  const start = match[1];
  const angle = Number(match[2]);
  const toward = match[3];
  if (!Number.isFinite(angle) || angle < 0 || angle > 90 || start === toward) return null;

  let azimuth = null;
  if (start === 'N' && toward === 'E') azimuth = angle;
  if (start === 'N' && toward === 'W') azimuth = 360 - angle;
  if (start === 'S' && toward === 'E') azimuth = 180 - angle;
  if (start === 'S' && toward === 'W') azimuth = 180 + angle;
  if (start === 'E' && toward === 'N') azimuth = 90 - angle;
  if (start === 'E' && toward === 'S') azimuth = 90 + angle;
  if (start === 'W' && toward === 'N') azimuth = 270 + angle;
  if (start === 'W' && toward === 'S') azimuth = 270 - angle;
  return azimuth == null ? null : normalizeAngle(azimuth) % 180;
}

function dipDirectionAzimuth(value) {
  const directions = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
  return directions[String(value || '').trim().toUpperCase()] ?? null;
}

function createStrikeDipIcon(record, strikeAzimuth) {
  const dipAzimuth = dipDirectionAzimuth(record.dipDirection);
  const rotation = strikeAzimuth - 90;
  let dipTick = '';

  if (dipAzimuth != null) {
    const diff = normalizeAngle(dipAzimuth - strikeAzimuth);
    // A positive sine means the dip direction lies clockwise from strike
    // (the +90° side); otherwise use the opposite side.
    const side = Math.sin(diff * Math.PI / 180) >= 0 ? 1 : -1;
    const y2 = 22 + (side * 11);
    dipTick = `<line x1="24" y1="22" x2="24" y2="${y2}" class="strike-dip-tick" />`;
  }

  const dipLabel = Number.isFinite(Number(record.dip)) && record.dip !== null && record.dip !== ''
    ? `<span class="strike-dip-angle">${escapeHtml(String(record.dip))}°</span>`
    : '';

  return L.divIcon({
    className: 'strike-dip-leaflet-icon',
    html: `
      <div class="strike-dip-symbol" aria-label="走向 ${escapeHtml(String(record.strike))}${record.dip == null ? '' : `、傾斜 ${escapeHtml(String(record.dip))}度`}">
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <g transform="rotate(${rotation} 24 22)">
            <line x1="8" y1="22" x2="40" y2="22" class="strike-dip-strike" />
            ${dipTick}
          </g>
          <circle cx="24" cy="22" r="2.5" class="strike-dip-center" />
        </svg>
        ${dipLabel}
      </div>`,
    iconSize: [62, 52],
    iconAnchor: [31, 22],
    popupAnchor: [0, -22],
  });
}

function renderMarkers() {
  if (!markersLayer) return;
  markersLayer.clearLayers();
  getActiveObservations().forEach((record) => {
    const strikeAzimuth = parseStrikeAzimuth(record.strike);
    const options = strikeAzimuth == null ? {} : { icon: createStrikeDipIcon(record, strikeAzimuth) };
    const marker = L.marker([record.latitude, record.longitude], options).addTo(markersLayer);
    const structuralText = strikeAzimuth == null
      ? ''
      : `<br>走向 ${escapeHtml(record.strike || '')}${record.dip == null ? '' : ` ／ 傾斜 ${escapeHtml(String(record.dip))}° ${escapeHtml(record.dipDirection || '')}`}`;
    marker.bindPopup(`<strong>${escapeHtml(record.title)}</strong><br>${formatDate(record.observedAt)}${structuralText}<br><button class="popup-detail-btn" type="button">詳細を見る</button>`);
    marker.on('popupopen', (event) => {
      const button = event.popup.getElement()?.querySelector('.popup-detail-btn');
      if (button) button.addEventListener('click', () => openDetail(record.id), { once: true });
    });
  });
}

function openDetail(id) {
  const record = observations.find((item) => item.id === id);
  if (!record) return;
  currentDetailId = id;
  const projectName = projects.find((project) => project.id === record.projectId)?.name || '不明';
  const cells = [
    ['調査ファイル', projectName], ['地層名', record.formation], ['岩相', record.lithology], ['走向', record.strike],
    ['傾斜', record.dip == null ? '' : `${record.dip}° ${record.dipDirection || ''}`],
    ['観察したもの', record.features], ['写真', `${record.photos?.length || 0}枚`],
  ].filter(([, value]) => value);
  const photos = (record.photos || []).map((photo) => `<img src="${photo.dataUrl}" alt="観測写真" />`).join('');
  $('detailContent').innerHTML = `
    <p class="eyebrow">OBSERVATION</p>
    <h2 class="detail-title">${escapeHtml(record.title)}</h2>
    <p class="detail-sub">${formatDate(record.observedAt)}<br>${record.latitude.toFixed(7)}, ${record.longitude.toFixed(7)}</p>
    <a class="detail-map-btn" href="https://www.google.com/maps?q=${record.latitude},${record.longitude}" target="_blank" rel="noopener">地図アプリで開く</a>
    <div class="detail-grid">${cells.map(([label, value]) => `<div class="detail-cell"><small>${escapeHtml(label)}</small><strong>${escapeHtml(String(value))}</strong></div>`).join('')}</div>
    ${record.memo ? `<h3>メモ</h3><p class="detail-memo">${escapeHtml(record.memo)}</p>` : ''}
    ${photos ? `<h3>写真</h3><div class="detail-photos">${photos}</div>` : ''}`;
  els.detailDialog.showModal();
}

async function deleteCurrentRecord() {
  const id = $('recordId').value;
  if (!id || !confirm('この観測記録を削除しますか？')) return;
  await deleteFromStore(OBS_STORE, id);
  els.recordDialog.close();
  await refreshAll();
  showToast('観測記録を削除しました。');
}

function exportAllJson() {
  const payload = {
    app: 'Geo Field Notes',
    version: 2,
    exportedAt: new Date().toISOString(),
    projects,
    observations,
  };
  downloadBlob(JSON.stringify(payload, null, 2), `geo-field-notes-all-${dateStamp()}.json`, 'application/json');
}

function exportCurrentProjectJson() {
  const project = getActiveProject();
  if (!project) return;
  const projectObservations = getActiveObservations();
  const payload = {
    app: 'Geo Field Notes',
    version: 2,
    exportedAt: new Date().toISOString(),
    projects: [project],
    observations: projectObservations,
  };
  downloadBlob(JSON.stringify(payload, null, 2), `${safeFileName(project.name)}-${dateStamp()}.json`, 'application/json');
}

function exportCurrentProjectCsv() {
  const project = getActiveProject();
  if (!project) return;
  const headers = ['調査ファイル','id','地点名','観測日時','緯度','経度','地層名','走向','傾斜','傾斜方向','岩相','観察したもの','メモ','写真枚数'];
  const rows = getActiveObservations().map((record) => [project.name,record.id,record.title,record.observedAt,record.latitude,record.longitude,record.formation,record.strike,record.dip ?? '',record.dipDirection,record.lithology,record.features,record.memo,record.photos?.length || 0]);
  const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
  downloadBlob(`\ufeff${csv}`, `${safeFileName(project.name)}-${dateStamp()}.csv`, 'text/csv;charset=utf-8');
}

async function importJson(event) {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    const incomingProjects = Array.isArray(payload?.projects) ? payload.projects : [];
    const incomingObservations = Array.isArray(payload) ? payload : payload?.observations;
    if (!Array.isArray(incomingObservations)) throw new Error('invalid');

    for (const project of incomingProjects) {
      if (!project?.id || !project?.name) continue;
      await putInStore(PROJECT_STORE, {
        ...project,
        createdAt: project.createdAt || new Date().toISOString(),
        updatedAt: project.updatedAt || new Date().toISOString(),
      });
    }

    const knownProjectIds = new Set((await getAllFromStore(PROJECT_STORE)).map((project) => project.id));
    let importedCount = 0;
    for (const item of incomingObservations) {
      if (!item?.id || !item?.title || !Number.isFinite(Number(item.latitude)) || !Number.isFinite(Number(item.longitude))) continue;
      const projectId = item.projectId && knownProjectIds.has(item.projectId) ? item.projectId : activeProjectId;
      await putInStore(OBS_STORE, {
        ...item,
        projectId,
        latitude: Number(item.latitude),
        longitude: Number(item.longitude),
      });
      importedCount += 1;
    }
    await refreshAll();
    showToast(`${importedCount}件のデータを読み込みました。`);
  } catch {
    showToast('JSONファイルを読み込めませんでした。');
  } finally {
    event.target.value = '';
  }
}

async function clearAllRecords() {
  if (!confirm('端末内のすべての観測記録と写真を削除しますか？')) return;
  await clearStore(OBS_STORE);
  await refreshAll();
  showToast('すべての観測記録を削除しました。');
}

function saveDraft() {
  if (!els.recordDialog.open || $('recordId').value) return;
  const draft = {
    projectId: $('recordProjectInput').value,
    title: $('titleInput').value,
    formation: $('formationInput').value,
    strike: $('strikeInput').value,
    dip: $('dipInput').value,
    dipDirection: $('dipDirectionInput').value,
    lithology: $('lithologyInput').value,
    features: $('featuresInput').value,
    memo: $('memoInput').value,
  };
  localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
}

function applyDraft() {
  const raw = localStorage.getItem(DRAFT_KEY);
  if (!raw) return;
  try {
    const draft = JSON.parse(raw);
    const fields = {
      titleInput: 'title',
      formationInput: 'formation',
      strikeInput: 'strike',
      dipInput: 'dip',
      dipDirectionInput: 'dipDirection',
      lithologyInput: 'lithology',
      featuresInput: 'features',
      memoInput: 'memo',
    };
    Object.entries(fields).forEach(([id, key]) => {
      if (draft[key] !== undefined && draft[key] !== '') $(id).value = draft[key];
    });
    if (draft.projectId && projects.some((project) => project.id === draft.projectId)) $('recordProjectInput').value = draft.projectId;
    showToast('前回入力途中のメモを復元しました。');
  } catch {
    localStorage.removeItem(DRAFT_KEY);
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
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvEscape(value) {
  const text = String(value ?? '');
  return `"${text.replaceAll('"', '""')}"`;
}

function toLocalInput(iso) {
  const date = new Date(iso);
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDate(iso) {
  return new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

function dateStamp() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function safeFileName(value) {
  return String(value || 'geo-field-notes').replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, '_').slice(0, 80);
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
