(() => {
  "use strict";

  const STORAGE_KEYS = {
    completed: "gta6_leonida_completed_v1",
    notes: "gta6_leonida_notes_v1",
    prefs: "gta6_leonida_prefs_v1",
  };

  // Estado global da aplicação
  const state = {
    data: null,
    categoriesById: new Map(),
    groupsById: new Map(),
    regionsById: new Map(),
    locationsById: new Map(),
    locationsByCategory: new Map(),
    activeCategories: new Set(),
    completedIds: new Set(),
    notesById: {},
    searchQuery: "",
    hideCompleted: false,
    onlyNotes: false,
    showRegions: true,
    activeTilesetSlug: "day",
    selectedLocationId: null,
    hoveredLocationId: null,
    atlasImage: null,
    map: null,
    tileLayers: new Map(),
    regionLayer: null,
    markerLayer: null,
    activePopup: null,
    linkedFileHandle: null,
    autoBackupTimer: null,
  };

  // Referências de DOM
  const dom = {
    sidebar: document.getElementById("sidebar"),
    sidebarBackdrop: document.getElementById("sidebar-backdrop"),
    btnCloseSidebar: document.getElementById("btn-close-sidebar"),
    btnOpenSidebar: document.getElementById("btn-open-sidebar"),
    progressNumbers: document.getElementById("progress-numbers"),
    progressBarFill: document.getElementById("progress-bar-fill"),
    progressPercent: document.getElementById("progress-percent"),
    notesCount: document.getElementById("notes-count"),
    searchForm: document.getElementById("search-form"),
    searchInput: document.getElementById("search-input"),
    btnSearch: document.getElementById("btn-search"),
    btnClearSearch: document.getElementById("btn-clear-search"),
    searchMeta: document.getElementById("search-meta"),
    searchResults: document.getElementById("search-results"),
    btnShowAll: document.getElementById("btn-show-all"),
    btnHideAll: document.getElementById("btn-hide-all"),
    chkHideCompleted: document.getElementById("chk-hide-completed"),
    chkOnlyNotes: document.getElementById("chk-only-notes"),
    categoriesContainer: document.getElementById("categories-container"),
    visibleMarkersCount: document.getElementById("visible-markers-count"),
    btnStyleDay: document.getElementById("btn-style-day"),
    btnStyleNight: document.getElementById("btn-style-night"),
    btnToggleRegions: document.getElementById("btn-toggle-regions"),
    btnRecenter: document.getElementById("btn-recenter"),
    mapContainer: document.getElementById("map-container"),
    markerTooltip: document.getElementById("marker-tooltip"),
    coordsDisplay: document.getElementById("coords-display"),
    loadingOverlay: document.getElementById("loading-overlay"),
    loadingTitle: document.getElementById("loading-title"),
    loadingSubtitle: document.getElementById("loading-subtitle"),
    manualLoadBox: document.getElementById("manual-load-box"),
    manualJsonInput: document.getElementById("manual-json-input"),
    btnExport: document.getElementById("btn-export"),
    btnImport: document.getElementById("btn-import"),
    fileImport: document.getElementById("file-import"),
    btnReset: document.getElementById("btn-reset"),
    backupDot: document.getElementById("backup-dot"),
    backupStatusText: document.getElementById("backup-status-text"),
    btnLinkBackup: document.getElementById("btn-link-backup"),
    photoLightbox: document.getElementById("photo-lightbox"),
    lightboxTitle: document.getElementById("lightbox-title"),
    lightboxCounter: document.getElementById("lightbox-counter"),
    lightboxClose: document.getElementById("lightbox-close"),
    lightboxPrev: document.getElementById("lightbox-prev"),
    lightboxNext: document.getElementById("lightbox-next"),
    lightboxImg: document.getElementById("lightbox-img"),
    lightboxThumbs: document.getElementById("lightbox-thumbs"),
    toast: document.getElementById("toast"),
  };

  /* ========================================================================
   * Projeção exata WebMercator (tile z=8, x=127, y=127) -> Leaflet L.CRS.Simple
   * ======================================================================== */
  function mapGenieToSimpleLatLng(lat, lng) {
    const normX = (lng + 180) / 360;
    const sinLat = Math.sin((lat * Math.PI) / 180);
    const normY = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
    const x = (normX * 256 - 127) * 256;
    const y = -(normY * 256 - 127) * 256;
    return L.latLng(y, x);
  }

  function simpleLatLngToMapGenie(latlng) {
    const normX = (latlng.lng / 256 + 127) / 256;
    const normY = (-latlng.lat / 256 + 127) / 256;
    const lng = normX * 360 - 180;
    const n = Math.PI - 2 * Math.PI * normY;
    const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return { lat, lng };
  }

  /* ========================================================================
   * Persistência (localStorage)
   * ======================================================================== */
  function loadStorage() {
    try {
      const completedRaw = JSON.parse(localStorage.getItem(STORAGE_KEYS.completed) || "[]");
      if (Array.isArray(completedRaw)) {
        state.completedIds = new Set(completedRaw.map(Number));
      }
    } catch {
      state.completedIds = new Set();
    }

    try {
      const notesRaw = JSON.parse(localStorage.getItem(STORAGE_KEYS.notes) || "{}");
      if (notesRaw && typeof notesRaw === "object") {
        state.notesById = notesRaw;
      }
    } catch {
      state.notesById = {};
    }

    try {
      const prefs = JSON.parse(localStorage.getItem(STORAGE_KEYS.prefs) || "{}");
      if (prefs && typeof prefs === "object") {
        if (typeof prefs.hideCompleted === "boolean") state.hideCompleted = prefs.hideCompleted;
        if (typeof prefs.onlyNotes === "boolean") state.onlyNotes = prefs.onlyNotes;
        if (typeof prefs.showRegions === "boolean") state.showRegions = prefs.showRegions;
        if (typeof prefs.activeTilesetSlug === "string") state.activeTilesetSlug = prefs.activeTilesetSlug;
        if (Array.isArray(prefs.activeCategories)) {
          state._savedActiveCategories = new Set(prefs.activeCategories.map(Number));
        }
      }
    } catch {
      // ignora preferências corrompidas
    }
  }

  function saveCompleted(triggerAutoBackup = true) {
    localStorage.setItem(STORAGE_KEYS.completed, JSON.stringify(Array.from(state.completedIds)));
    if (triggerAutoBackup) scheduleAutoBackup();
  }

  function saveNotes(triggerAutoBackup = true) {
    localStorage.setItem(STORAGE_KEYS.notes, JSON.stringify(state.notesById));
    if (triggerAutoBackup) scheduleAutoBackup();
  }

  function savePrefs() {
    localStorage.setItem(
      STORAGE_KEYS.prefs,
      JSON.stringify({
        hideCompleted: state.hideCompleted,
        onlyNotes: state.onlyNotes,
        showRegions: state.showRegions,
        activeTilesetSlug: state.activeTilesetSlug,
        activeCategories: Array.from(state.activeCategories),
      })
    );
  }

  /* ========================================================================
   * Backup Automático Contínuo (Servidor Local + File System Access API)
   * ======================================================================== */
  const FS_HANDLE_DB = "gta6_leonida_fs_db";
  const FS_HANDLE_STORE = "handles";
  const FS_HANDLE_KEY = "linked_backup_file";

  function isLocalBackupServer() {
    const h = window.location.hostname;
    return h === "127.0.0.1" || h === "localhost";
  }

  function formatHourMinute(date = new Date()) {
    return date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }

  function setBackupStatus(text, tone = "idle") {
    if (!dom.backupStatusText || !dom.backupDot) return;
    dom.backupStatusText.textContent = text;
    dom.backupDot.className = `backup-dot ${tone}`;
  }

  function buildBackupPayload() {
    return {
      app: "gta6-leonida-map",
      updated_at: new Date().toISOString(),
      completed_ids: Array.from(state.completedIds),
      notes: state.notesById,
    };
  }

  function openHandleDb() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) return resolve(null);
      const req = indexedDB.open(FS_HANDLE_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(FS_HANDLE_STORE)) {
          req.result.createObjectStore(FS_HANDLE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function persistLinkedHandle(handle) {
    try {
      const db = await openHandleDb();
      if (!db) return;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(FS_HANDLE_STORE, "readwrite");
        tx.objectStore(FS_HANDLE_STORE).put(handle, FS_HANDLE_KEY);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignora se IndexedDB estiver bloqueado
    }
  }

  async function restoreLinkedHandle() {
    if (typeof window.showSaveFilePicker !== "function") return;
    try {
      const db = await openHandleDb();
      if (!db) return;
      const handle = await new Promise((resolve, reject) => {
        const tx = db.transaction(FS_HANDLE_STORE, "readonly");
        const req = tx.objectStore(FS_HANDLE_STORE).get(FS_HANDLE_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      if (handle) {
        state.linkedFileHandle = handle;
        updateLinkBackupButton();
      }
    } catch {
      // ignora
    }
  }

  function updateLinkBackupButton(needsPermission = false) {
    if (!dom.btnLinkBackup) return;
    const supported = typeof window.showSaveFilePicker === "function";
    dom.btnLinkBackup.classList.toggle("hidden", !supported);
    if (!supported) return;

    if (state.linkedFileHandle) {
      dom.btnLinkBackup.classList.add("linked");
      dom.btnLinkBackup.textContent = needsPermission
        ? `🔑 Reautorizar: ${state.linkedFileHandle.name}`
        : `✓ Vinculado: ${state.linkedFileHandle.name}`;
    } else {
      dom.btnLinkBackup.classList.remove("linked");
      dom.btnLinkBackup.textContent = "🔗 Vincular arquivo de backup";
    }
  }

  async function writeToLinkedFile(payload, requestIfPrompt = false) {
    const handle = state.linkedFileHandle;
    if (!handle) return { ok: false, skipped: true };
    try {
      let perm = await handle.queryPermission({ mode: "readwrite" });
      if (perm !== "granted" && requestIfPrompt) {
        perm = await handle.requestPermission({ mode: "readwrite" });
      }
      if (perm !== "granted") {
        updateLinkBackupButton(true);
        return { ok: false, needsPermission: true };
      }
      const writable = await handle.createWritable();
      await writable.write(JSON.stringify(payload, null, 2));
      await writable.close();
      updateLinkBackupButton(false);
      return { ok: true };
    } catch (err) {
      console.warn("Falha ao gravar no arquivo vinculado:", err);
      return { ok: false, error: err };
    }
  }

  async function linkBackupFile() {
    if (typeof window.showSaveFilePicker !== "function") {
      showToast("Use Exportar/Importar neste navegador.");
      return;
    }

    // Se já houver handle salvo apenas precisando de reautorização, tenta reautorizar primeiro
    if (state.linkedFileHandle) {
      try {
        const perm = await state.linkedFileHandle.queryPermission({ mode: "readwrite" });
        if (perm !== "granted") {
          const granted = await state.linkedFileHandle.requestPermission({ mode: "readwrite" });
          if (granted === "granted") {
            const res = await writeToLinkedFile(buildBackupPayload(), false);
            if (res.ok) {
              setBackupStatus(`Backup salvo às ${formatHourMinute()}`, "saved");
              showToast(`Backup retomado em ${state.linkedFileHandle.name}!`);
              return;
            }
          }
        }
      } catch {
        // segue para escolher novo arquivo
      }
    }

    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: "progresso_gta6_leonida.json",
        types: [
          {
            description: "Backup JSON do Mapa GTA 6",
            accept: { "application/json": [".json"] },
          },
        ],
      });
      state.linkedFileHandle = handle;
      await persistLinkedHandle(handle);
      updateLinkBackupButton(false);

      const res = await writeToLinkedFile(buildBackupPayload(), true);
      if (res.ok) {
        setBackupStatus(`Backup salvo às ${formatHourMinute()}`, "saved");
        showToast(`Arquivo vinculado: ${handle.name}`);
      }
    } catch (err) {
      if (err && err.name !== "AbortError") {
        showToast("Não foi possível vincular o arquivo.");
      }
    }
  }

  async function performAutoBackup() {
    const payload = buildBackupPayload();
    let savedToServer = false;
    let savedToFile = false;
    let fileNeedsPerm = false;

    if (isLocalBackupServer()) {
      try {
        const resp = await fetch("./api/backup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (resp.ok) savedToServer = true;
      } catch {
        // servidor local indisponível momentaneamente
      }
    }

    if (state.linkedFileHandle) {
      const fileRes = await writeToLinkedFile(payload, false);
      if (fileRes.ok) savedToFile = true;
      else if (fileRes.needsPermission) fileNeedsPerm = true;
    }

    const hhmm = formatHourMinute();
    if (savedToServer || savedToFile) {
      setBackupStatus(`Backup salvo às ${hhmm}`, "saved");
    } else if (fileNeedsPerm) {
      setBackupStatus(`Salvo local às ${hhmm} (clique em Reautorizar)`, "saving");
    } else {
      setBackupStatus(`Salvo no navegador às ${hhmm}`, "saved");
    }
  }

  function scheduleAutoBackup() {
    setBackupStatus("Salvando backup...", "saving");
    clearTimeout(state.autoBackupTimer);
    state.autoBackupTimer = setTimeout(() => {
      performAutoBackup();
    }, 1000);
  }

  async function tryRestoreFromLocalBackup() {
    if (!isLocalBackupServer()) return false;
    const hasNotes = Object.values(state.notesById).some((v) => v && v.trim());
    if (state.completedIds.size > 0 || hasNotes) return false;

    try {
      const resp = await fetch("./api/backup", { cache: "no-store" });
      if (!resp.ok) return false;
      const data = await resp.json();
      let restored = false;

      if (Array.isArray(data.completed_ids) && data.completed_ids.length > 0) {
        state.completedIds = new Set(data.completed_ids.map(Number));
        saveCompleted(false);
        restored = true;
      }
      if (data.notes && typeof data.notes === "object" && Object.keys(data.notes).length > 0) {
        state.notesById = data.notes;
        saveNotes(false);
        restored = true;
      }
      return restored;
    } catch {
      return false;
    }
  }

  /* ========================================================================
   * Utilitários de UI e Sanitização
   * ======================================================================== */
  let toastTimer = null;
  function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dom.toast.classList.add("hidden"), 2400);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatDescriptionMarkdown(raw) {
    if (!raw || !raw.trim()) return "";
    const escaped = escapeHtml(raw.trim());
    const lines = escaped.split(/\r?\n/);
    const out = [];
    let inList = false;

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
        if (!inList) {
          out.push("<ul>");
          inList = true;
        }
        out.push(`<li>${inlineMarkdown(trimmed.slice(2))}</li>`);
      } else {
        if (inList) {
          out.push("</ul>");
          inList = false;
        }
        if (trimmed !== "") {
          out.push(`<p>${inlineMarkdown(trimmed)}</p>`);
        }
      }
    }
    if (inList) out.push("</ul>");
    return out.join("");
  }

  function normalizeText(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  function inlineMarkdown(text) {
    return text
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])_([^_\n]+)_(?=[\s.,;:!?)]|$)/g, "$1<em>$2</em>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");
  }

  function getAtlasIconStyle(iconSlug, sizePx) {
    const atlas = state.data && state.data.atlas;
    if (!atlas || !atlas.image || !atlas.width || !atlas.height) return "";
    const sprite = atlas.icons[iconSlug] || atlas.icons["@default"];
    if (!sprite) return "";
    const scaleX = sizePx / sprite.width;
    const scaleY = sizePx / sprite.height;
    const bgW = (atlas.width * scaleX).toFixed(2);
    const bgH = (atlas.height * scaleY).toFixed(2);
    const posX = (-sprite.x * scaleX).toFixed(2);
    const posY = (-sprite.y * scaleY).toFixed(2);
    return (
      `width:${sizePx}px;height:${sizePx}px;` +
      `background-image:url('${atlas.image}');` +
      `background-size:${bgW}px ${bgH}px;` +
      `background-position:${posX}px ${posY}px;`
    );
  }

  /* ========================================================================
   * Camada Canvas de Alta Performance para 4.061+ Marcadores no Leaflet
   * ======================================================================== */
  const AtlasMarkerLayer = L.Layer.extend({
    onAdd(map) {
      this._map = map;
      this._screenItems = [];

      this._canvas = L.DomUtil.create("canvas", "leaflet-atlas-markers-layer");
      this._canvas.style.position = "absolute";
      this._canvas.style.top = "0";
      this._canvas.style.left = "0";
      this._canvas.style.pointerEvents = "none";
      this._canvas.style.zIndex = "450";

      map.getPanes().overlayPane.appendChild(this._canvas);
      this._ctx = this._canvas.getContext("2d");

      map.on("move zoom viewreset resize moveend zoomend", this._redraw, this);
      map.on("mousemove", this._onMouseMove, this);
      map.on("mouseout", this._onMouseOut, this);
      map.on("click", this._onMapClick, this);

      this._redraw();
    },

    onRemove(map) {
      map.off("move zoom viewreset resize moveend zoomend", this._redraw, this);
      map.off("mousemove", this._onMouseMove, this);
      map.off("mouseout", this._onMouseOut, this);
      map.off("click", this._onMapClick, this);
      if (this._canvas && this._canvas.parentNode) {
        this._canvas.parentNode.removeChild(this._canvas);
      }
    },

    redraw() {
      if (this._map) this._redraw();
    },

    _getIconSizeForZoom(zoom) {
      if (zoom <= 1) return 18;
      if (zoom <= 2) return 22;
      if (zoom <= 3) return 26;
      if (zoom <= 4) return 28;
      if (zoom <= 5) return 32;
      return 36;
    },

    _redraw() {
      const map = this._map;
      if (!map || !state.data) return;

      const size = map.getSize();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const topLeft = map.containerPointToLayerPoint([0, 0]);
      L.DomUtil.setPosition(this._canvas, topLeft);

      if (this._canvas.width !== Math.round(size.x * dpr) || this._canvas.height !== Math.round(size.y * dpr)) {
        this._canvas.width = Math.round(size.x * dpr);
        this._canvas.height = Math.round(size.y * dpr);
        this._canvas.style.width = `${size.x}px`;
        this._canvas.style.height = `${size.y}px`;
      }

      const ctx = this._ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size.x, size.y);

      const zoom = map.getZoom();
      const baseSize = this._getIconSizeForZoom(zoom);
      const pad = baseSize + 10;
      const atlas = state.data.atlas;
      const atlasImg = state.atlasImage;
      const hasAtlas = Boolean(atlasImg && atlasImg.complete && atlasImg.naturalWidth > 0);

      const visibleLocations = getFilteredLocations();
      dom.visibleMarkersCount.textContent = `${visibleLocations.length.toLocaleString("pt-BR")} marcadores`;

      const screenItems = [];
      let selectedItem = null;
      let hoveredItem = null;

      for (let i = 0; i < visibleLocations.length; i++) {
        const loc = visibleLocations[i];
        const pt = map.latLngToContainerPoint(loc._latlng);
        if (pt.x < -pad || pt.y < -pad || pt.x > size.x + pad || pt.y > size.y + pad) {
          continue;
        }
        const item = { loc, x: pt.x, y: pt.y, size: baseSize };
        screenItems.push(item);

        if (loc.id === state.selectedLocationId) {
          selectedItem = item;
        } else if (loc.id === state.hoveredLocationId) {
          hoveredItem = item;
        } else {
          this._drawSingleMarker(ctx, item, atlas, atlasImg, hasAtlas, false, false);
        }
      }

      // Desenha hovered e selected por cima de todos os outros
      if (hoveredItem) {
        this._drawSingleMarker(ctx, hoveredItem, atlas, atlasImg, hasAtlas, true, false);
      }
      if (selectedItem) {
        this._drawSingleMarker(ctx, selectedItem, atlas, atlasImg, hasAtlas, false, true);
      }

      this._screenItems = screenItems;
    },

    _drawSingleMarker(ctx, item, atlas, atlasImg, hasAtlas, isHovered, isSelected) {
      const { loc, x, y } = item;
      const cat = state.categoriesById.get(loc.category_id);
      const colorHex = `#${(cat && cat.color) || "ff4d8d"}`;
      const isDone = state.completedIds.has(loc.id);
      const hasNote = Boolean(state.notesById[loc.id] && state.notesById[loc.id].trim());
      const scale = isSelected ? 1.28 : isHovered ? 1.18 : 1;
      const drawSize = item.size * scale;
      const half = drawSize / 2;

      ctx.save();
      ctx.globalAlpha = isDone && !isSelected && !isHovered ? 0.36 : 1;

      // Destaque colorido de seleção ou hover
      if (isSelected || isHovered) {
        ctx.beginPath();
        ctx.arc(x, y, half + 4, 0, Math.PI * 2);
        ctx.fillStyle = isSelected ? "rgba(255, 77, 141, 0.28)" : "rgba(34, 211, 238, 0.22)";
        ctx.fill();
        ctx.lineWidth = isSelected ? 2.5 : 1.8;
        ctx.strokeStyle = isSelected ? "#ff4d8d" : colorHex;
        ctx.stroke();
      }

      const sprite = atlas && cat ? atlas.icons[cat.icon] || atlas.icons["@default"] : null;
      if (hasAtlas && sprite) {
        ctx.drawImage(
          atlasImg,
          sprite.x,
          sprite.y,
          sprite.width,
          sprite.height,
          x - half,
          y - half,
          drawSize,
          drawSize
        );
      } else {
        // Fallback geométrico com cor da categoria
        ctx.beginPath();
        ctx.arc(x, y, half * 0.72, 0, Math.PI * 2);
        ctx.fillStyle = colorHex;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#0b0e17";
        ctx.stroke();
      }

      ctx.globalAlpha = 1;

      // Selo verde de Concluído
      if (isDone) {
        const r = Math.max(5.5, drawSize * 0.22);
        const bx = x + half * 0.65;
        const by = y + half * 0.65;
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.fillStyle = "#10b981";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#0b0e17";
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(bx - r * 0.45, by);
        ctx.lineTo(bx - r * 0.1, by + r * 0.38);
        ctx.lineTo(bx + r * 0.48, by - r * 0.35);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
      }

      // Indicador dourado de Anotação Pessoal
      if (hasNote) {
        const r = Math.max(4.5, drawSize * 0.18);
        const bx = x + half * 0.68;
        const by = y - half * 0.62;
        ctx.beginPath();
        ctx.arc(bx, by, r, 0, Math.PI * 2);
        ctx.fillStyle = "#fbbf24";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#0b0e17";
        ctx.stroke();
      }

      ctx.restore();
    },

    _findHit(containerPoint) {
      let best = null;
      let bestDistSq = Infinity;
      for (let i = this._screenItems.length - 1; i >= 0; i--) {
        const item = this._screenItems[i];
        const radius = Math.max(13, item.size * 0.56);
        const dx = containerPoint.x - item.x;
        const dy = containerPoint.y - item.y;
        const distSq = dx * dx + dy * dy;
        if (distSq <= radius * radius && distSq < bestDistSq) {
          best = item;
          bestDistSq = distSq;
        }
      }
      return best;
    },

    _onMouseMove(e) {
      const geo = simpleLatLngToMapGenie(e.latlng);
      dom.coordsDisplay.textContent = `Leonida • Lat: ${geo.lat.toFixed(4)} | Lng: ${geo.lng.toFixed(4)}`;

      const hit = this._findHit(e.containerPoint);
      const mapEl = this._map.getContainer();
      if (hit) {
        mapEl.style.cursor = "pointer";
        if (state.hoveredLocationId !== hit.loc.id) {
          state.hoveredLocationId = hit.loc.id;
          this._redraw();
        }
        showMarkerTooltip(hit);
      } else {
        mapEl.style.cursor = "";
        if (state.hoveredLocationId !== null) {
          state.hoveredLocationId = null;
          this._redraw();
        }
        hideMarkerTooltip();
      }
    },

    _onMouseOut() {
      if (state.hoveredLocationId !== null) {
        state.hoveredLocationId = null;
        this._redraw();
      }
      hideMarkerTooltip();
    },

    _onMapClick(e) {
      const hit = this._findHit(e.containerPoint);
      if (hit) {
        openLocationPopup(hit.loc);
      } else if (state.selectedLocationId !== null) {
        state.selectedLocationId = null;
        this._redraw();
      }
    },
  });

  function showMarkerTooltip(hit) {
    const loc = hit.loc;
    const cat = state.categoriesById.get(loc.category_id);
    const isDone = state.completedIds.has(loc.id);
    const hasNote = Boolean(state.notesById[loc.id] && state.notesById[loc.id].trim());
    const badges = [];
    if (isDone) badges.push('<span style="color:#10b981;font-weight:700">✓ Concluído</span>');
    if (hasNote) badges.push('<span style="color:#fbbf24;font-weight:700">✎ Nota</span>');

    dom.markerTooltip.innerHTML = `
      <div class="marker-tooltip-title">${escapeHtml(loc.title)}</div>
      <div class="marker-tooltip-cat">
        <span>${escapeHtml(cat ? cat.title : "Localização")}</span>
        ${badges.join(" • ")}
      </div>
    `;
    dom.markerTooltip.style.left = `${hit.x}px`;
    dom.markerTooltip.style.top = `${hit.y}px`;
    dom.markerTooltip.classList.remove("hidden");
  }

  function hideMarkerTooltip() {
    dom.markerTooltip.classList.add("hidden");
  }

  /* ========================================================================
   * Filtragem de Localizações (sem sensibilidade a acentos)
   * ======================================================================== */
  function locationMatchesSearch(loc, normalizedQuery) {
    if (!normalizedQuery) return true;
    const note = state.notesById[loc.id] || "";
    const noteNorm = note ? normalizeText(note) : "";
    return loc._searchIndex.includes(normalizedQuery) || (noteNorm && noteNorm.includes(normalizedQuery));
  }

  function getFilteredLocations() {
    if (!state.data) return [];
    const qNorm = normalizeText(state.searchQuery.trim());
    const out = [];

    for (const loc of state.data.locations) {
      if (!state.activeCategories.has(loc.category_id)) continue;
      if (state.hideCompleted && state.completedIds.has(loc.id)) continue;
      if (state.onlyNotes && !(state.notesById[loc.id] && state.notesById[loc.id].trim())) continue;
      if (qNorm && !locationMatchesSearch(loc, qNorm)) continue;
      out.push(loc);
    }
    return out;
  }

  /* ========================================================================
   * Lightbox em Tela Cheia para Fotos dos Pontos
   * ======================================================================== */
  const lightboxState = {
    images: [],
    index: 0,
    title: "",
  };

  function getLocationImages(loc) {
    if (!loc || !Array.isArray(loc.media)) return [];
    return loc.media.filter((m) => m && m.url && (!m.type || m.type === "image"));
  }

  function isReadableCaption(caption) {
    if (!caption) return false;
    const trimmed = caption.trim();
    if (!trimmed || trimmed.toLowerCase() === "image") return false;
    return !/^[0-9a-f]{24,64}$/i.test(trimmed);
  }

  function renderLightbox() {
    const imgs = lightboxState.images;
    if (!imgs.length) return;
    const idx = ((lightboxState.index % imgs.length) + imgs.length) % imgs.length;
    lightboxState.index = idx;
    const current = imgs[idx];

    const extraCaption = isReadableCaption(current.title) ? ` — ${current.title}` : "";
    dom.lightboxTitle.textContent = `${lightboxState.title}${extraCaption}`;
    dom.lightboxCounter.textContent = imgs.length > 1 ? `Foto ${idx + 1} de ${imgs.length}` : "Foto";
    dom.lightboxImg.src = current.url;
    dom.lightboxImg.alt = `${lightboxState.title} (${idx + 1}/${imgs.length})`;

    const showNav = imgs.length > 1;
    dom.lightboxPrev.classList.toggle("hidden", !showNav);
    dom.lightboxNext.classList.toggle("hidden", !showNav);
    dom.lightboxThumbs.classList.toggle("hidden", !showNav);

    if (showNav) {
      dom.lightboxThumbs.innerHTML = imgs
        .map(
          (m, i) => `
            <button type="button" class="lightbox-thumb ${i === idx ? "active" : ""}" data-lb-idx="${i}" title="Foto ${i + 1}">
              <img src="${escapeHtml(m.url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
            </button>
          `
        )
        .join("");

      dom.lightboxThumbs.querySelectorAll(".lightbox-thumb").forEach((btn) => {
        btn.addEventListener("click", () => {
          lightboxState.index = Number(btn.dataset.lbIdx);
          renderLightbox();
        });
      });
    }
  }

  function openLightbox(images, startIndex, title) {
    if (!images || !images.length) return;
    lightboxState.images = images;
    lightboxState.index = startIndex || 0;
    lightboxState.title = title || "Foto do local";
    renderLightbox();
    dom.photoLightbox.classList.remove("hidden");
  }

  function closeLightbox() {
    dom.photoLightbox.classList.add("hidden");
    dom.lightboxImg.src = "";
  }

  /* ========================================================================
   * Pop-up Interativo (Galeria + Concluído + Anotações Pessoais)
   * ======================================================================== */
  function buildPopupContent(loc) {
    const cat = state.categoriesById.get(loc.category_id);
    const reg = state.regionsById.get(loc.region_id);
    const isDone = state.completedIds.has(loc.id);
    const noteText = state.notesById[loc.id] || "";
    const colorHex = `#${(cat && cat.color) || "ff4d8d"}`;
    const iconStyle = cat ? getAtlasIconStyle(cat.icon, 26) : "";
    const descHtml = formatDescriptionMarkdown(loc.description);
    const images = getLocationImages(loc);

    const container = document.createElement("div");
    container.className = "mg-popup-shell";

    // Galeria de fotos no topo do pop-up (estilo MapGenie)
    if (images.length > 0) {
      let currentIdx = 0;
      const gallery = document.createElement("div");
      gallery.className = "mg-popup-gallery";
      gallery.innerHTML = `
        <div class="mg-gallery-viewport" data-role="gallery-viewport" title="Clique para ampliar em tela cheia">
          <img
            class="mg-gallery-main-img"
            data-role="gallery-main-img"
            src="${escapeHtml(images[0].url)}"
            alt="${escapeHtml(loc.title)}"
            loading="lazy"
            decoding="async"
            referrerpolicy="no-referrer"
          />
          <div class="mg-gallery-fallback hidden" data-role="gallery-fallback">
            Foto indisponível offline.<br />Abra uma vez com internet para salvar no cache.
          </div>
          ${images.length > 1 ? `<span class="mg-gallery-counter" data-role="gallery-counter">1 / ${images.length}</span>` : ""}
          ${images.length > 1 ? `<button type="button" class="mg-gallery-nav prev" data-role="gallery-prev" title="Foto anterior" aria-label="Foto anterior">‹</button>` : ""}
          ${images.length > 1 ? `<button type="button" class="mg-gallery-nav next" data-role="gallery-next" title="Próxima foto" aria-label="Próxima foto">›</button>` : ""}
          <button type="button" class="mg-gallery-expand-badge" data-role="gallery-expand" title="Ampliar em tela cheia">
            ⤢ Ampliar
          </button>
        </div>
        ${
          images.length > 1
            ? `<div class="mg-gallery-thumbs" data-role="gallery-thumbs">
                ${images
                  .map(
                    (m, i) => `
                      <button type="button" class="mg-gallery-thumb ${i === 0 ? "active" : ""}" data-thumb-idx="${i}" title="Ver foto ${i + 1}">
                        <img src="${escapeHtml(m.url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.style.opacity='0.15'" />
                      </button>
                    `
                  )
                  .join("")}
              </div>`
            : ""
        }
      `;

      const viewport = gallery.querySelector('[data-role="gallery-viewport"]');
      const mainImg = gallery.querySelector('[data-role="gallery-main-img"]');
      const fallbackEl = gallery.querySelector('[data-role="gallery-fallback"]');
      const counterEl = gallery.querySelector('[data-role="gallery-counter"]');
      const prevBtn = gallery.querySelector('[data-role="gallery-prev"]');
      const nextBtn = gallery.querySelector('[data-role="gallery-next"]');
      const expandBtn = gallery.querySelector('[data-role="gallery-expand"]');
      const thumbBtns = Array.from(gallery.querySelectorAll(".mg-gallery-thumb"));

      const setPhotoIndex = (nextIndex) => {
        currentIdx = ((nextIndex % images.length) + images.length) % images.length;
        mainImg.classList.remove("hidden");
        fallbackEl.classList.add("hidden");
        mainImg.src = images[currentIdx].url;
        if (counterEl) counterEl.textContent = `${currentIdx + 1} / ${images.length}`;
        thumbBtns.forEach((b, i) => b.classList.toggle("active", i === currentIdx));
      };

      mainImg.addEventListener("error", () => {
        mainImg.classList.add("hidden");
        fallbackEl.classList.remove("hidden");
      });

      viewport.addEventListener("click", (ev) => {
        if (ev.target.closest("[data-role='gallery-prev'], [data-role='gallery-next']")) return;
        openLightbox(images, currentIdx, loc.title);
      });

      if (expandBtn) {
        expandBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openLightbox(images, currentIdx, loc.title);
        });
      }

      if (prevBtn) {
        prevBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          setPhotoIndex(currentIdx - 1);
        });
      }

      if (nextBtn) {
        nextBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          setPhotoIndex(currentIdx + 1);
        });
      }

      thumbBtns.forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          setPhotoIndex(Number(btn.dataset.thumbIdx));
        });
      });

      container.appendChild(gallery);
    }

    const wrap = document.createElement("div");
    wrap.className = "mg-popup";
    wrap.innerHTML = `
      <div class="mg-popup-header">
        <div class="mg-popup-icon-wrap" style="border-color:${colorHex}55">
          <span class="atlas-icon" style="${iconStyle}"></span>
        </div>
        <div class="mg-popup-title-col">
          <div class="mg-popup-title">${escapeHtml(loc.title)}</div>
          <div class="mg-popup-meta">
            <span class="mg-cat-pill" style="border:1px solid ${colorHex}66">
              <span style="width:7px;height:7px;border-radius:50%;background:${colorHex};display:inline-block"></span>
              ${escapeHtml(cat ? cat.title : "Sem categoria")}
            </span>
            ${reg ? `<span class="mg-region-pill">• ${escapeHtml(reg.title)}</span>` : ""}
          </div>
        </div>
      </div>

      ${
        descHtml
          ? `<div class="mg-popup-desc">${descHtml}</div>`
          : `<div class="mg-popup-empty-desc">Sem descrição cadastrada para este local.</div>`
      }

      <div class="mg-popup-actions">
        <button type="button" class="btn-complete ${isDone ? "is-completed" : ""}" data-role="toggle-complete">
          ${isDone ? "✓ Concluído" : "○ Marcar como Concluído"}
        </button>
        <button type="button" class="btn-copy-coords" data-role="copy-coords" title="Copiar coordenadas">
          Copiar coords
        </button>
      </div>

      <div class="mg-notes-section">
        <div class="mg-notes-header">
          <label class="mg-notes-label" for="note-input-${loc.id}">✎ Anotações pessoais</label>
          <span class="mg-notes-status" data-role="note-status"></span>
        </div>
        <textarea
          id="note-input-${loc.id}"
          class="mg-notes-textarea"
          placeholder="Escreva lembretes, rotas, códigos ou observações sobre este ponto..."
        >${escapeHtml(noteText)}</textarea>
        <div class="mg-notes-footer">
          <button type="button" class="mg-note-btn" data-role="clear-note">Limpar</button>
          <button type="button" class="mg-note-btn save" data-role="save-note">Salvar nota</button>
        </div>
      </div>
    `;

    container.appendChild(wrap);

    // Impede que cliques/scroll no pop-up movam o mapa
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.disableScrollPropagation(container);

    const btnComplete = wrap.querySelector('[data-role="toggle-complete"]');
    const btnCopy = wrap.querySelector('[data-role="copy-coords"]');
    const textarea = wrap.querySelector("textarea");
    const statusEl = wrap.querySelector('[data-role="note-status"]');
    const btnSaveNote = wrap.querySelector('[data-role="save-note"]');
    const btnClearNote = wrap.querySelector('[data-role="clear-note"]');

    btnComplete.addEventListener("click", () => {
      if (state.completedIds.has(loc.id)) {
        state.completedIds.delete(loc.id);
        btnComplete.classList.remove("is-completed");
        btnComplete.textContent = "○ Marcar como Concluído";
        showToast("Marcador desmarcado.");
      } else {
        state.completedIds.add(loc.id);
        btnComplete.classList.add("is-completed");
        btnComplete.textContent = "✓ Concluído";
        showToast("Marcado como concluído!");
      }
      saveCompleted();
      updateAllCounters();
      state.markerLayer.redraw();
    });

    btnCopy.addEventListener("click", async () => {
      const text = `${loc.title} (${loc.latitude.toFixed(6)}, ${loc.longitude.toFixed(6)})`;
      try {
        await navigator.clipboard.writeText(text);
        showToast("Coordenadas copiadas!");
      } catch {
        showToast(text);
      }
    });

    let noteDebounce = null;
    const persistNote = (showMsg = false) => {
      const value = textarea.value.trim();
      if (value) {
        state.notesById[loc.id] = textarea.value;
      } else {
        delete state.notesById[loc.id];
      }
      saveNotes();
      updateAllCounters();
      state.markerLayer.redraw();
      statusEl.textContent = value ? "Salvo ✓" : "Removida";
      if (showMsg) showToast(value ? "Anotação salva!" : "Anotação removida.");
    };

    textarea.addEventListener("input", () => {
      statusEl.textContent = "Salvando...";
      clearTimeout(noteDebounce);
      noteDebounce = setTimeout(() => persistNote(false), 350);
    });

    btnSaveNote.addEventListener("click", () => {
      clearTimeout(noteDebounce);
      persistNote(true);
    });

    btnClearNote.addEventListener("click", () => {
      textarea.value = "";
      clearTimeout(noteDebounce);
      persistNote(true);
    });

    return container;
  }

  function openLocationPopup(loc, shouldFocus = false) {
    state.selectedLocationId = loc.id;
    hideMarkerTooltip();

    if (shouldFocus) {
      const targetZoom = Math.max(state.map.getZoom(), 4);
      state.map.setView(loc._latlng, targetZoom, { animate: false });
    }

    const popup = L.popup({
      maxWidth: 360,
      minWidth: 300,
      offset: [0, -10],
      autoPanPaddingTopLeft: L.point(24, 72),
      autoPanPaddingBottomRight: L.point(24, 24),
    })
      .setLatLng(loc._latlng)
      .setContent(buildPopupContent(loc))
      .openOn(state.map);

    state.activePopup = popup;
    popup.on("remove", () => {
      if (state.selectedLocationId === loc.id) {
        state.selectedLocationId = null;
        state.markerLayer.redraw();
      }
    });

    state.markerLayer.redraw();
  }

  /* ========================================================================
   * Renderização da Barra Lateral e Contadores
   * ======================================================================== */
  function renderCategoriesSidebar() {
    const frag = document.createDocumentFragment();
    const groupedCatIds = new Set();

    for (const group of state.data.groups) {
      const cats = group.category_ids
        .map((id) => state.categoriesById.get(id))
        .filter((c) => c && (state.locationsByCategory.get(c.id)?.length || 0) > 0);

      if (cats.length === 0) continue;
      cats.forEach((c) => groupedCatIds.add(c.id));
      frag.appendChild(createGroupElement(group, cats));
    }

    // Categorias avulsas sem grupo
    const ungrouped = state.data.categories.filter(
      (c) => !groupedCatIds.has(c.id) && (state.locationsByCategory.get(c.id)?.length || 0) > 0
    );
    if (ungrouped.length > 0) {
      frag.appendChild(createGroupElement({ id: "other", title: "Outras Categorias" }, ungrouped));
    }

    dom.categoriesContainer.innerHTML = "";
    dom.categoriesContainer.appendChild(frag);
    updateAllCounters();
  }

  function createGroupElement(group, cats) {
    const section = document.createElement("section");
    section.className = "category-group";
    section.dataset.groupId = String(group.id);

    const header = document.createElement("div");
    header.className = "group-header";
    header.innerHTML = `
      <div class="group-title-wrap">
        <svg class="group-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5">
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span class="group-title">${escapeHtml(group.title)}</span>
      </div>
      <div class="group-controls">
        <span class="group-count" data-group-count="${group.id}">0/0</span>
        <button type="button" class="group-toggle-btn" data-group-toggle="${group.id}" title="Mostrar/ocultar todas as categorias deste grupo">
          Alternar
        </button>
      </div>
    `;

    header.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-group-toggle]")) return;
      section.classList.toggle("collapsed");
    });

    const toggleGroupBtn = header.querySelector("[data-group-toggle]");
    toggleGroupBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const allActive = cats.every((c) => state.activeCategories.has(c.id));
      for (const c of cats) {
        if (allActive) state.activeCategories.delete(c.id);
        else state.activeCategories.add(c.id);
      }
      savePrefs();
      syncCategoryItemStates();
      state.markerLayer.redraw();
    });

    const itemsWrap = document.createElement("div");
    itemsWrap.className = "group-items";

    for (const cat of cats) {
      const item = document.createElement("div");
      const isActive = state.activeCategories.has(cat.id);
      item.className = `category-item ${isActive ? "active" : "inactive"}`;
      item.dataset.categoryId = String(cat.id);
      const colorHex = `#${cat.color || "ff4d8d"}`;
      const iconStyle = getAtlasIconStyle(cat.icon, 20);

      item.innerHTML = `
        <span class="cat-color-dot" style="background:${colorHex}"></span>
        <span class="atlas-icon" style="${iconStyle}"></span>
        <span class="cat-name" title="${escapeHtml(cat.title)}">${escapeHtml(cat.title)}</span>
        <span class="cat-counter" data-cat-count="${cat.id}">0/0</span>
      `;

      item.addEventListener("click", () => {
        if (state.activeCategories.has(cat.id)) {
          state.activeCategories.delete(cat.id);
        } else {
          state.activeCategories.add(cat.id);
        }
        savePrefs();
        syncCategoryItemStates();
        state.markerLayer.redraw();
      });

      itemsWrap.appendChild(item);
    }

    section.appendChild(header);
    section.appendChild(itemsWrap);
    return section;
  }

  function syncCategoryItemStates() {
    const items = dom.categoriesContainer.querySelectorAll(".category-item");
    for (const el of items) {
      const catId = Number(el.dataset.categoryId);
      const active = state.activeCategories.has(catId);
      el.classList.toggle("active", active);
      el.classList.toggle("inactive", !active);
    }
  }

  function updateAllCounters() {
    if (!state.data) return;
    const total = state.data.locations.length;
    let completedTotal = 0;

    // Contadores por categoria
    for (const [catId, locs] of state.locationsByCategory.entries()) {
      let done = 0;
      for (const l of locs) {
        if (state.completedIds.has(l.id)) done++;
      }
      completedTotal += done;

      const badge = dom.categoriesContainer.querySelector(`[data-cat-count="${catId}"]`);
      if (badge) {
        badge.textContent = `${done}/${locs.length}`;
        badge.classList.toggle("all-done", locs.length > 0 && done === locs.length);
      }
    }

    // Contadores por grupo
    for (const group of state.data.groups) {
      let gDone = 0;
      let gTotal = 0;
      for (const cid of group.category_ids) {
        const locs = state.locationsByCategory.get(cid) || [];
        gTotal += locs.length;
        for (const l of locs) {
          if (state.completedIds.has(l.id)) gDone++;
        }
      }
      const gEl = dom.categoriesContainer.querySelector(`[data-group-count="${group.id}"]`);
      if (gEl) gEl.textContent = `${gDone}/${gTotal}`;
    }

    // Progresso global
    const pct = total > 0 ? (completedTotal / total) * 100 : 0;
    dom.progressNumbers.textContent = `${completedTotal.toLocaleString("pt-BR")} / ${total.toLocaleString("pt-BR")}`;
    dom.progressBarFill.style.width = `${pct.toFixed(2)}%`;
    dom.progressBarFill.parentElement.setAttribute("aria-valuenow", String(Math.round(pct)));
    dom.progressPercent.textContent = `${pct.toFixed(1)}% concluído`;

    const notesTotal = Object.values(state.notesById).filter((v) => v && v.trim()).length;
    dom.notesCount.textContent = `${notesTotal} ${notesTotal === 1 ? "anotação" : "anotações"}`;
  }

  /* ========================================================================
   * Busca Interativa (com filtro de categorias e suporte sem acentos)
   * ======================================================================== */
  function filterSidebarCategoriesBySearch(qNorm, matchingCatIds) {
    const groups = dom.categoriesContainer.querySelectorAll(".category-group");
    for (const groupEl of groups) {
      const catItems = groupEl.querySelectorAll(".category-item");
      let anyVisible = false;
      for (const itemEl of catItems) {
        const catId = Number(itemEl.dataset.categoryId);
        const cat = state.categoriesById.get(catId);
        const matches =
          !qNorm ||
          matchingCatIds.has(catId) ||
          (cat && cat._searchTitle.includes(qNorm));
        itemEl.classList.toggle("hidden", !matches);
        if (matches) anyVisible = true;
      }
      groupEl.classList.toggle("hidden", !anyVisible);
      if (qNorm && anyVisible) {
        groupEl.classList.remove("collapsed");
      }
    }
  }

  function handleSearchChange(fromSubmit = false) {
    const q = dom.searchInput.value.trim();
    const qNorm = normalizeText(q);
    state.searchQuery = q;
    dom.btnClearSearch.classList.toggle("hidden", !q);

    if (!qNorm) {
      dom.searchMeta.classList.add("hidden");
      dom.searchResults.classList.add("hidden");
      dom.searchResults.innerHTML = "";
      filterSidebarCategoriesBySearch("", new Set());
      state.markerLayer.redraw();
      return;
    }

    const matches = state.data.locations.filter((loc) => locationMatchesSearch(loc, qNorm));
    const matchingCatIds = new Set(matches.map((loc) => loc.category_id));
    filterSidebarCategoriesBySearch(qNorm, matchingCatIds);

    dom.searchMeta.classList.remove("hidden");
    dom.searchMeta.textContent =
      matches.length > 0
        ? `${matches.length.toLocaleString("pt-BR")} resultado(s) para "${q}"`
        : `Nenhum resultado encontrado para "${q}"`;

    const topMatches = matches.slice(0, 40);
    if (topMatches.length > 0) {
      dom.searchResults.classList.remove("hidden");
      dom.searchResults.innerHTML = topMatches
        .map((loc) => {
          const cat = state.categoriesById.get(loc.category_id);
          const reg = state.regionsById.get(loc.region_id);
          const isDone = state.completedIds.has(loc.id);
          const iconStyle = cat ? getAtlasIconStyle(cat.icon, 20) : "";
          return `
            <div class="search-result-item" data-loc-id="${loc.id}" role="option">
              <span class="atlas-icon" style="${iconStyle}"></span>
              <div class="search-result-info">
                <div class="search-result-title">${escapeHtml(loc.title)}</div>
                <div class="search-result-sub">${escapeHtml(cat ? cat.title : "")}${reg ? ` • ${escapeHtml(reg.title)}` : ""}</div>
              </div>
              ${isDone ? '<span class="search-result-done">✓</span>' : ""}
            </div>
          `;
        })
        .join("");

      dom.searchResults.querySelectorAll(".search-result-item").forEach((el) => {
        el.addEventListener("click", () => {
          const loc = state.locationsById.get(Number(el.dataset.locId));
          if (!loc) return;
          if (!state.activeCategories.has(loc.category_id)) {
            state.activeCategories.add(loc.category_id);
            syncCategoryItemStates();
            savePrefs();
          }
          openLocationPopup(loc, true);
          if (window.innerWidth <= 820) setSidebarOpen(false);
        });
      });

      // Ao clicar em Buscar ou pressionar Enter com exatamente 1 resultado, foca nele diretamente
      if (fromSubmit && matches.length === 1) {
        const onlyLoc = matches[0];
        if (!state.activeCategories.has(onlyLoc.category_id)) {
          state.activeCategories.add(onlyLoc.category_id);
          syncCategoryItemStates();
          savePrefs();
        }
        openLocationPopup(onlyLoc, true);
      }
    } else {
      dom.searchResults.classList.add("hidden");
      dom.searchResults.innerHTML = "";
    }

    state.markerLayer.redraw();
  }

  /* ========================================================================
   * Camada de Tiles com Fallback de Oceano (evita 404 fora da área da ilha)
   * ======================================================================== */
  function makeOceanTileDataUri(hexColor) {
    const color = encodeURIComponent(hexColor || "#2f90b0");
    return `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='256' height='256'%3E%3Crect width='256' height='256' fill='${color}'/%3E%3C/svg%3E`;
  }

  const LeonidaTileLayer = L.TileLayer.extend({
    initialize(urlTemplate, options, tsConfig) {
      this._tsConfig = tsConfig || {};
      this._oceanDataUri = makeOceanTileDataUri(this._tsConfig.background_color);
      L.TileLayer.prototype.initialize.call(this, urlTemplate, options);
    },

    getTileUrl(coords) {
      const z = this._getZoomForUrl();
      const zKey = String(z);

      // Máscara fina por linha (ex.: zoom 7 - 32768px)
      const rowRanges = this._tsConfig.zoom_row_ranges && this._tsConfig.zoom_row_ranges[zKey];
      if (rowRanges) {
        const range = rowRanges[String(coords.y)];
        if (!range || coords.x < range[0] || coords.x > range[1]) {
          return this._oceanDataUri;
        }
        return L.TileLayer.prototype.getTileUrl.call(this, coords);
      }

      // Bounding box retangular (ex.: zooms 5/6)
      const boundsMap = this._tsConfig.zoom_tile_bounds;
      if (boundsMap && boundsMap[zKey]) {
        const b = boundsMap[zKey];
        if (coords.x < b.x_min || coords.x > b.x_max || coords.y < b.y_min || coords.y > b.y_max) {
          return this._oceanDataUri;
        }
      }
      return L.TileLayer.prototype.getTileUrl.call(this, coords);
    },
  });

  /* ========================================================================
   * Inicialização do Mapa Leaflet (L.CRS.Simple)
   * ======================================================================== */
  function initLeafletMap() {
    const mapBounds = L.latLngBounds([-256, 0], [0, 256]);
    const paddedBounds = L.latLngBounds([-280, -24], [24, 280]);

    const initialTs =
      state.data.tile_sets.find((t) => t.slug === state.activeTilesetSlug) || state.data.tile_sets[0];
    const initialMaxNative = initialTs ? Number(initialTs.max_native_zoom ?? 7) : 7;

    // zoomSnap: 1 e maxZoom === maxNativeZoom garantem renderização 1:1 sem esticamento/borrão
    const map = L.map("map", {
      crs: L.CRS.Simple,
      minZoom: 1,
      maxZoom: initialMaxNative,
      zoomSnap: 1,
      zoomDelta: 1,
      wheelPxPerZoomLevel: 90,
      maxBounds: paddedBounds,
      maxBoundsViscosity: 0.85,
      zoomControl: false,
      attributionControl: false,
    });

    L.control.zoom({ position: "bottomright" }).addTo(map);
    state.map = map;

    // Registra tilesets offline (tiles/day/{z}/{x}/{y}.jpg e tiles/night/{z}/{x}/{y}.jpg)
    // com maxZoom estritamente igual a maxNativeZoom (zero esticamento digital)
    for (const ts of state.data.tile_sets) {
      const maxNative = Number(ts.max_native_zoom ?? 7);
      const template = ts.local_template || `tiles/${ts.slug}/{z}/{x}/{y}.jpg`;
      const layer = new LeonidaTileLayer(
        template,
        {
          minZoom: ts.min_zoom ?? 0,
          maxNativeZoom: maxNative,
          maxZoom: maxNative,
          tileSize: ts.tile_size || 256,
          bounds: mapBounds,
          noWrap: true,
          keepBuffer: 4,
          errorTileUrl: makeOceanTileDataUri(ts.background_color),
        },
        ts
      );
      state.tileLayers.set(ts.slug, { layer, config: ts, maxNative, maxZoomAllowed: maxNative });
    }

    switchTileset(state.activeTilesetSlug);

    // Rótulos das regiões (principais sempre visíveis; secundárias apenas com zoom >= 3.5)
    state.majorRegionLayer = L.layerGroup();
    state.minorRegionLayer = L.layerGroup();
    const seenTitles = new Set();
    for (const reg of state.data.regions || []) {
      if (!reg.title || seenTitles.has(reg.title)) continue;
      seenTitles.add(reg.title);
      const isMajor = reg.parent_region_id === null || reg.parent_region_id === undefined;
      const pos = mapGenieToSimpleLatLng(reg.latitude, reg.longitude);
      const labelMarker = L.marker(pos, {
        interactive: false,
        keyboard: false,
        zIndexOffset: isMajor ? -450 : -500,
        icon: L.divIcon({
          className: `region-label ${isMajor ? "major" : "minor"}`,
          html: escapeHtml(reg.title),
          iconSize: null,
        }),
      });
      if (isMajor) state.majorRegionLayer.addLayer(labelMarker);
      else state.minorRegionLayer.addLayer(labelMarker);
    }

    const syncRegionLayers = () => {
      if (!state.showRegions) {
        if (map.hasLayer(state.majorRegionLayer)) map.removeLayer(state.majorRegionLayer);
        if (map.hasLayer(state.minorRegionLayer)) map.removeLayer(state.minorRegionLayer);
        return;
      }
      if (!map.hasLayer(state.majorRegionLayer)) state.majorRegionLayer.addTo(map);
      if (map.getZoom() >= 4) {
        if (!map.hasLayer(state.minorRegionLayer)) state.minorRegionLayer.addTo(map);
      } else {
        if (map.hasLayer(state.minorRegionLayer)) map.removeLayer(state.minorRegionLayer);
      }
    };
    state.syncRegionLayers = syncRegionLayers;
    map.on("zoomend", syncRegionLayers);
    dom.btnToggleRegions.classList.toggle("active", state.showRegions);

    // Camada de marcadores com ícones oficiais
    state.markerLayer = new AtlasMarkerLayer();
    state.markerLayer.addTo(map);

    recenterMap(false);
    syncRegionLayers();
  }

  function switchTileset(slug) {
    const targetSlug = state.tileLayers.has(slug) ? slug : state.data.tile_sets[0]?.slug;
    if (!targetSlug) return;

    for (const [key, entry] of state.tileLayers.entries()) {
      if (state.map.hasLayer(entry.layer)) {
        state.map.removeLayer(entry.layer);
      }
      if (key === targetSlug) {
        entry.layer.addTo(state.map);
        dom.mapContainer.style.background = entry.config.background_color || "#1c2838";
        state.map.setMaxZoom(entry.maxZoomAllowed);
        if (state.map.getZoom() > entry.maxZoomAllowed) {
          state.map.setZoom(entry.maxZoomAllowed);
        }
      }
    }

    state.activeTilesetSlug = targetSlug;
    dom.btnStyleDay.classList.toggle("active", targetSlug === "day");
    dom.btnStyleNight.classList.toggle("active", targetSlug === "night");
    savePrefs();
  }

  function recenterMap(animate = true) {
    // Centro geográfico da ilha de Leonida em zoom inteiro 1:1
    const center = mapGenieToSimpleLatLng(0.68, -0.68);
    state.map.setView(center, 2, { animate });
  }

  /* ========================================================================
   * Controles da Interface (Sidebar, Botões, Export/Import)
   * ======================================================================== */
  function isMobileViewport() {
    return window.innerWidth <= 820;
  }

  function setSidebarOpen(isOpen) {
    dom.sidebar.classList.toggle("open", isOpen);
    dom.sidebar.classList.toggle("collapsed", !isOpen);
    dom.btnOpenSidebar.classList.toggle("hidden", isOpen);
    dom.btnOpenSidebar.setAttribute("aria-expanded", String(isOpen));
    dom.sidebarBackdrop.classList.toggle("visible", isOpen && isMobileViewport());
    setTimeout(() => {
      if (state.map) state.map.invalidateSize();
    }, 260);
  }

  function bindEvents() {
    // Impede que o Leaflet intercepte toques/cliques nos controles e na barra lateral (Android/iOS)
    const mapControlsBar = document.querySelector(".map-top-controls");
    [dom.btnOpenSidebar, dom.btnCloseSidebar, dom.sidebar, dom.sidebarBackdrop, mapControlsBar].forEach((el) => {
      if (!el) return;
      L.DomEvent.disableClickPropagation(el);
      L.DomEvent.disableScrollPropagation(el);
    });

    const openSidebarHandler = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      setSidebarOpen(true);
    };
    const closeSidebarHandler = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      setSidebarOpen(false);
    };

    dom.btnCloseSidebar.addEventListener("click", closeSidebarHandler);
    dom.btnOpenSidebar.addEventListener("click", openSidebarHandler);
    dom.sidebarBackdrop.addEventListener("click", closeSidebarHandler);

    window.addEventListener("resize", () => {
      const isOpen = dom.sidebar.classList.contains("open");
      dom.sidebarBackdrop.classList.toggle("visible", isOpen && isMobileViewport());
    });

    dom.searchForm.addEventListener("submit", (ev) => {
      ev.preventDefault();
      handleSearchChange(true);
    });
    dom.searchInput.addEventListener("input", () => handleSearchChange(false));
    dom.btnClearSearch.addEventListener("click", () => {
      dom.searchInput.value = "";
      handleSearchChange(false);
      dom.searchInput.focus();
    });

    dom.btnShowAll.addEventListener("click", () => {
      state.data.categories.forEach((c) => state.activeCategories.add(c.id));
      savePrefs();
      syncCategoryItemStates();
      state.markerLayer.redraw();
      showToast("Todas as categorias exibidas.");
    });

    dom.btnHideAll.addEventListener("click", () => {
      state.activeCategories.clear();
      savePrefs();
      syncCategoryItemStates();
      state.markerLayer.redraw();
      showToast("Todas as categorias ocultadas.");
    });

    dom.chkHideCompleted.checked = state.hideCompleted;
    dom.chkHideCompleted.addEventListener("change", () => {
      state.hideCompleted = dom.chkHideCompleted.checked;
      savePrefs();
      state.markerLayer.redraw();
    });

    dom.chkOnlyNotes.checked = state.onlyNotes;
    dom.chkOnlyNotes.addEventListener("change", () => {
      state.onlyNotes = dom.chkOnlyNotes.checked;
      savePrefs();
      state.markerLayer.redraw();
    });

    dom.btnStyleDay.addEventListener("click", () => switchTileset("day"));
    dom.btnStyleNight.addEventListener("click", () => switchTileset("night"));

    dom.btnToggleRegions.addEventListener("click", () => {
      state.showRegions = !state.showRegions;
      if (state.syncRegionLayers) state.syncRegionLayers();
      dom.btnToggleRegions.classList.toggle("active", state.showRegions);
      savePrefs();
    });

    dom.btnRecenter.addEventListener("click", () => recenterMap(true));

    // Vincular arquivo de backup contínuo (File System Access API)
    if (dom.btnLinkBackup) {
      dom.btnLinkBackup.addEventListener("click", linkBackupFile);
    }

    // Exportar backup JSON (alternativa manual para celular/iOS/Android)
    dom.btnExport.addEventListener("click", () => {
      const payload = {
        ...buildBackupPayload(),
        exported_at: new Date().toISOString(),
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "gta6_progresso_leonida.json";
      a.click();
      URL.revokeObjectURL(url);
      setBackupStatus(`Exportado às ${formatHourMinute()}`, "saved");
      showToast("Backup exportado!");
    });

    // Importar backup JSON
    dom.btnImport.addEventListener("click", () => dom.fileImport.click());
    dom.fileImport.addEventListener("change", async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (Array.isArray(parsed.completed_ids)) {
          state.completedIds = new Set(parsed.completed_ids.map(Number));
          saveCompleted();
        }
        if (parsed.notes && typeof parsed.notes === "object") {
          state.notesById = parsed.notes;
          saveNotes();
        }
        updateAllCounters();
        state.markerLayer.redraw();
        showToast("Progresso importado com sucesso!");
      } catch {
        showToast("Arquivo JSON inválido.");
      } finally {
        dom.fileImport.value = "";
      }
    });

    // Resetar progresso
    dom.btnReset.addEventListener("click", () => {
      const ok = window.confirm(
        "Deseja realmente apagar todos os marcadores concluídos e anotações pessoais salvos?"
      );
      if (!ok) return;
      state.completedIds.clear();
      state.notesById = {};
      saveCompleted();
      saveNotes();
      if (state.map) state.map.closePopup();
      updateAllCounters();
      state.markerLayer.redraw();
      showToast("Progresso e anotações limpos.");
    });

    // Controles do Lightbox de fotos
    dom.lightboxClose.addEventListener("click", closeLightbox);
    dom.lightboxPrev.addEventListener("click", () => {
      lightboxState.index -= 1;
      renderLightbox();
    });
    dom.lightboxNext.addEventListener("click", () => {
      lightboxState.index += 1;
      renderLightbox();
    });
    dom.photoLightbox.addEventListener("click", (ev) => {
      if (ev.target === dom.photoLightbox || ev.target.classList.contains("lightbox-stage")) {
        closeLightbox();
      }
    });

    // Atalhos de teclado (ESC fecha lightbox/busca; setas navegam no lightbox)
    window.addEventListener("keydown", (ev) => {
      if (!dom.photoLightbox.classList.contains("hidden")) {
        if (ev.key === "Escape") closeLightbox();
        else if (ev.key === "ArrowLeft" && lightboxState.images.length > 1) {
          lightboxState.index -= 1;
          renderLightbox();
        } else if (ev.key === "ArrowRight" && lightboxState.images.length > 1) {
          lightboxState.index += 1;
          renderLightbox();
        }
        return;
      }
      if (ev.key === "Escape") {
        dom.searchResults.classList.add("hidden");
      }
    });
  }

  /* ========================================================================
   * Bootstrap dos Dados e Atlas
   * ======================================================================== */
  function hydrateDataset(dataset) {
    state.data = dataset;

    for (const g of dataset.groups || []) {
      state.groupsById.set(g.id, g);
    }

    for (const c of dataset.categories || []) {
      c._searchTitle = normalizeText(c.title);
      state.categoriesById.set(c.id, c);
      state.locationsByCategory.set(c.id, []);
    }

    for (const r of dataset.regions || []) {
      state.regionsById.set(r.id, r);
    }

    for (const loc of dataset.locations || []) {
      loc._latlng = mapGenieToSimpleLatLng(loc.latitude, loc.longitude);
      const cat = state.categoriesById.get(loc.category_id);
      const reg = state.regionsById.get(loc.region_id);
      loc._searchIndex = normalizeText(
        `${loc.title} ${loc.description || ""} ${cat ? cat.title : ""} ${reg ? reg.title : ""}`
      );
      state.locationsById.set(loc.id, loc);
      if (!state.locationsByCategory.has(loc.category_id)) {
        state.locationsByCategory.set(loc.category_id, []);
      }
      state.locationsByCategory.get(loc.category_id).push(loc);
    }

    // Categorias ativas iniciais (restaura do localStorage ou ativa todas)
    if (state._savedActiveCategories) {
      state.activeCategories = state._savedActiveCategories;
    } else {
      for (const c of dataset.categories || []) {
        state.activeCategories.add(c.id);
      }
    }

    // Carrega imagem do sprite atlas
    if (dataset.atlas && dataset.atlas.image) {
      const img = new Image();
      img.onload = () => {
        state.atlasImage = img;
        if (state.markerLayer) state.markerLayer.redraw();
      };
      img.src = dataset.atlas.image;
      state.atlasImage = img;
    }

    initLeafletMap();
    renderCategoriesSidebar();
    bindEvents();
    updateLinkBackupButton(false);

    if (state._restoredFromLocalBackup) {
      setBackupStatus(`Backup restaurado às ${formatHourMinute()}`, "saved");
      showToast("Progresso restaurado do backup local!");
    } else if (isLocalBackupServer()) {
      setBackupStatus("Backup automático local ativo", "saved");
    } else {
      setBackupStatus("Salvamento no navegador ativo", "saved");
    }
    restoreLinkedHandle();

    // Em telas pequenas inicia recolhido para dar destaque ao mapa; no desktop inicia aberto
    setSidebarOpen(!isMobileViewport());

    dom.loadingOverlay.classList.add("hidden");
  }

  async function boot() {
    loadStorage();
    state._restoredFromLocalBackup = await tryRestoreFromLocalBackup();

    // Fallback manual se o usuário abrir via file://
    dom.manualJsonInput.addEventListener("change", async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        hydrateDataset(parsed);
      } catch {
        dom.loadingSubtitle.textContent = "Não foi possível ler o arquivo JSON selecionado.";
      }
    });

    try {
      const resp = await fetch("./gta6_dados.json");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const dataset = await resp.json();
      hydrateDataset(dataset);
    } catch (err) {
      console.error("Erro ao carregar gta6_dados.json:", err);
      dom.loadingTitle.textContent = "Não foi possível carregar gta6_dados.json automaticamente";
      dom.loadingSubtitle.textContent = "Use um servidor HTTP local ou selecione o arquivo manualmente.";
      dom.manualLoadBox.classList.remove("hidden");
    }
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    if (window.location.protocol !== "https:" && window.location.protocol !== "http:") return;

    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js", { scope: "./" })
        .then((reg) => {
          reg.addEventListener("updatefound", () => {
            const newWorker = reg.installing;
            if (!newWorker) return;
            newWorker.addEventListener("statechange", () => {
              if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                showToast("Nova versão offline disponível. Recarregue para atualizar.");
              }
            });
          });
        })
        .catch((err) => {
          console.warn("Falha ao registrar Service Worker:", err);
        });
    });
  }

  registerServiceWorker();
  boot();
})();
