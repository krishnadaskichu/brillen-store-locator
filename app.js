/**
 * =============================================================================
 * brillen.de — GERMANY STORE LOCATOR APPLICATION LOGIC
 * -----------------------------------------------------------------------------
 * Requires `stores.js` (defining `STORES`) and Leaflet (`L`) to be loaded first.
 * Features:
 *  - Interactive Leaflet map locked around Germany with a visual border outline
 *  - Live search by city, store name, postcode, address, or telephone number
 *  - Editable nearby-store radius (default 50 km) with distance badges & map ring
 *  - Automatic German city/postcode fallback lookup when no store matches directly
 *  - Direct Google Maps navigation + clickable `tel:` phone links
 * =============================================================================
 */

// Map defaults centered on Germany
const GERMANY_CENTER = [51.1657, 10.4515];
const GERMANY_ZOOM = 6;
const DEFAULT_RADIUS_KM = 50;
const MAX_RADIUS_KM = 500;
const GERMANY_MAX_BOUNDS = [
  [46.2, 4.2],   // Southwest corner (near Switzerland/France)
  [56.2, 16.8],  // Northeast corner (near Baltic Sea/Poland)
];

// Fallback Germany border polygon [lat, lng] used if offline
const GERMANY_FALLBACK_COORDS = [
  [54.83, 9.45], [54.45, 10.15], [54.00, 10.85], [54.18, 12.10],
  [54.52, 13.65], [53.88, 14.22], [52.95, 14.15], [52.35, 14.55],
  [51.55, 14.75], [51.15, 15.04], [50.87, 14.82], [50.70, 13.75],
  [50.40, 12.95], [50.32, 12.10], [49.95, 12.45], [49.30, 12.85],
  [48.85, 13.70], [48.55, 13.50], [47.70, 13.00], [47.55, 11.75],
  [47.42, 10.98], [47.27, 10.18], [47.55, 9.65],  [47.66, 9.18],
  [47.58, 7.60],  [48.05, 7.55],  [48.98, 8.22],  [49.15, 7.35],
  [49.20, 6.65],  [49.47, 6.37],  [50.13, 6.14],  [50.75, 6.02],
  [51.25, 6.18],  [51.85, 5.95],  [52.25, 7.05],  [52.65, 6.72],
  [53.25, 7.20],  [53.65, 7.15],  [53.85, 8.65],  [54.90, 8.35],
];

// Application state
let map = null;
let germanyBoundaryLayer = null;
let radiusCircleLayer = null;
const markersById = new Map();
let currentFilter = 'all';
let searchQuery = '';
let nearbyRadiusKm = DEFAULT_RADIUS_KM;
let activeStoreId = null;
let visibleStores = [];
let directMatches = [];
let nearbyStores = [];
let nearbyOrigin = null;
let geocodeTimer = null;
let geocodeRequestId = 0;
let isGeocoding = false;

// Safely read the STORES array from stores.js
const ALL_STORES = Array.isArray(typeof STORES !== 'undefined' ? STORES : null)
  ? STORES
  : [];

if (ALL_STORES.length > 0) {
  activeStoreId = ALL_STORES[0].id;
}

// =============================================================================
// UTILITY HELPERS
// =============================================================================

/**
 * Escapes HTML special characters to prevent XSS when rendering store strings.
 */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Returns a direct Google Maps URL for the given store.
 * Uses `store.googleMapsUrl` if provided; otherwise generates a search query URL.
 */
function getGoogleMapsUrl(store) {
  if (store.googleMapsUrl && store.googleMapsUrl.trim() !== '') {
    return store.googleMapsUrl.trim();
  }
  const query = `${store.name}, ${store.address}, ${store.postcode} ${store.city}, Germany`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/**
 * Formats a telephone string into a clean `tel:` href value.
 */
function getTelHref(phone) {
  return `tel:${String(phone ?? '').replace(/[^\d+]/g, '')}`;
}

/**
 * Calculates the straight-line distance in kilometers between two coordinates (Haversine formula).
 */
function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371; // Earth radius in km
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Formats a distance in km into a clean label (e.g., "< 1 km", "4.2 km", or "18 km").
 */
function formatDistanceKm(km) {
  if (km < 1) return '< 1 km';
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}

/**
 * Generates a die-cut Store Sticker / Emoji Leaflet DivIcon.
 *  - Company Store:   🏬 with forest green ring (#132E24)
 *  - Franchise Store: 🏪 with terracotta/amber ring (#C2590A)
 */
function createStickerIcon(store, isActive, isNearby = false) {
  const isCompany = store.type === 'company';
  const emoji = isCompany ? '🏬' : '🏪';
  const typeClass = isCompany ? 'is-company' : 'is-franchise';
  const activeClass = isActive ? 'is-active' : '';
  const nearbyClass = isNearby ? 'is-nearby' : '';

  return L.divIcon({
    className: 'custom-pin-wrapper',
    html: `
      <div class="store-sticker-wrap ${activeClass} ${nearbyClass}" title="${escapeHtml(store.name)}">
        <div class="store-sticker-badge ${typeClass}" aria-hidden="true">${emoji}</div>
        <div class="store-sticker-notch ${typeClass}"></div>
      </div>
    `,
    iconSize: [42, 48],
    iconAnchor: [21, 45],
    popupAnchor: [0, -44],
  });
}

/**
 * Builds the dark forest green callout popup HTML for a map marker.
 */
function createPopupContent(store) {
  const isCompany = store.type === 'company';
  const typeLabel = isCompany ? 'Company Store' : 'Franchise Store';
  const emoji = isCompany ? '🏬' : '🏪';
  const badgeClasses = isCompany
    ? 'bg-[#D9F58C]/15 text-[#D9F58C] border-[#D9F58C]/30'
    : 'bg-[#FEF3C7]/15 text-[#FDE68A] border-[#FDE68A]/30';
  const mapsUrl = getGoogleMapsUrl(store);
  const phoneText = (store.phone || '').trim();
  const distanceBadgeHtml =
    store._isNearby && typeof store._distanceKm === 'number'
      ? `
        <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white/10 text-white/90 border border-white/15">
          ~${escapeHtml(formatDistanceKm(store._distanceKm))} away
        </span>
      `
      : '';
  const phoneHtml = phoneText
    ? `
      <a
        href="${getTelHref(phoneText)}"
        class="mt-1.5 inline-flex items-center gap-1.5 text-xs font-medium !text-white/85 hover:!text-[#D9F58C] transition-colors no-underline"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 shrink-0 text-[#D9F58C]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
        </svg>
        <span>${escapeHtml(phoneText)}</span>
      </a>
    `
    : '';

  return `
    <div class="p-4 pr-8">
      <div class="flex items-center gap-2 mb-2">
        <span class="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#D9F58C]">
          ${store._isNearby ? 'NEARBY LOCATION' : 'SELECTED LOCATION'}
        </span>
      </div>
      <h3 class="text-base font-bold text-white leading-snug">
        ${escapeHtml(store.name)}
      </h3>
      <p class="mt-0.5 text-xs text-white/70">
        ${escapeHtml(store.address)}, ${escapeHtml(store.postcode)} ${escapeHtml(store.city)}
      </p>
      ${phoneHtml}
      <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
        <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${badgeClasses}">
          <span>${emoji}</span>
          <span>${typeLabel}</span>
        </span>
        ${distanceBadgeHtml}
      </div>
      <a
        href="${mapsUrl}"
        target="_blank"
        rel="noopener noreferrer"
        class="mt-3.5 w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#D9F58C] hover:bg-[#e5f9a9] !text-[#12312A] text-xs font-semibold px-3.5 py-2 transition-colors no-underline"
      >
        <span>Open in Google Maps</span>
        <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="M7 17 17 7"/>
          <path d="M7 7h10v10"/>
        </svg>
      </a>
    </div>
  `;
}

// =============================================================================
// MAP INITIALIZATION, BOUNDARY & MARKER MANAGEMENT
// =============================================================================

/**
 * Draws the forest-green Germany boundary outline on the map.
 * Attempts to fetch a detailed GeoJSON border online; falls back to the built-in polygon if offline.
 */
function addGermanyBoundary() {
  if (!map) return;

  const boundaryStyle = {
    color: '#1D443B',
    weight: 2,
    opacity: 0.75,
    fillColor: '#C9DFB3',
    fillOpacity: 0.14,
    interactive: false,
  };

  // Draw fallback border immediately so it appears without delay
  germanyBoundaryLayer = L.polygon(GERMANY_FALLBACK_COORDS, boundaryStyle).addTo(map);
  germanyBoundaryLayer.bringToBack();

  // Upgrade to a detailed GeoJSON outline of Germany when online
  fetch('https://raw.githubusercontent.com/johan/world.geo.json/master/countries/DEU.geo.json')
    .then((res) => (res.ok ? res.json() : null))
    .then((geojson) => {
      if (!geojson || !map) return;
      if (germanyBoundaryLayer) {
        map.removeLayer(germanyBoundaryLayer);
      }
      germanyBoundaryLayer = L.geoJSON(geojson, { style: boundaryStyle }).addTo(map);
      germanyBoundaryLayer.bringToBack();
    })
    .catch(() => {
      // Keep the fallback polygon silently when offline
    });
}

function initMap() {
  if (typeof L === 'undefined') {
    console.error('Leaflet library failed to load. Check your internet connection.');
    return;
  }

  map = L.map('map', {
    center: GERMANY_CENTER,
    zoom: GERMANY_ZOOM,
    minZoom: 5,
    maxBounds: GERMANY_MAX_BOUNDS,
    maxBoundsViscosity: 0.85,
    zoomControl: false,
    scrollWheelZoom: true,
  });

  // OpenStreetMap standard tiles (free, no API key required)
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    minZoom: 5,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);

  // Draw the Germany boundary outline
  addGermanyBoundary();

  // Recalculate map container dimensions once layout settles
  setTimeout(() => {
    if (map) map.invalidateSize();
  }, 150);
}

/**
 * Renders sticker markers and the optional search radius circle on the map.
 */
function renderMarkers() {
  if (!map) return;

  markersById.forEach((marker) => map.removeLayer(marker));
  markersById.clear();

  // Remove previous radius circle if present
  if (radiusCircleLayer) {
    map.removeLayer(radiusCircleLayer);
    radiusCircleLayer = null;
  }

  // Draw a subtle dashed radius ring when searching with a positive radius
  if (nearbyOrigin && searchQuery.trim() !== '' && nearbyRadiusKm > 0) {
    radiusCircleLayer = L.circle([nearbyOrigin.lat, nearbyOrigin.lng], {
      radius: nearbyRadiusKm * 1000,
      color: '#1D443B',
      weight: 1.5,
      dashArray: '6 6',
      opacity: 0.55,
      fillColor: '#D9F58C',
      fillOpacity: 0.14,
      interactive: false,
    }).addTo(map);
  }

  visibleStores.forEach((store) => {
    const isActive = store.id === activeStoreId;
    const isNearby = Boolean(store._isNearby);
    const marker = L.marker([store.lat, store.lng], {
      icon: createStickerIcon(store, isActive, isNearby),
      zIndexOffset: isActive ? 500 : (isNearby ? 80 : 150),
    }).addTo(map);

    marker.bindPopup(createPopupContent(store), {
      className: 'store-popup',
      closeButton: true,
      autoPanPadding: [40, 40],
    });

    marker.on('click', () => {
      setActiveStore(store.id, { openPopup: true, panToStore: false });
    });

    markersById.set(store.id, marker);
  });
}

/**
 * Smoothly adjusts map zoom and center to fit all visible store markers (and radius ring if active).
 */
function fitMapToVisibleStores() {
  if (!map) return;

  if (visibleStores.length === 0) {
    map.setView(GERMANY_CENTER, GERMANY_ZOOM, { animate: true });
    return;
  }

  if (radiusCircleLayer) {
    const bounds = radiusCircleLayer.getBounds();
    visibleStores.forEach((s) => bounds.extend([s.lat, s.lng]));
    map.fitBounds(bounds, { padding: [45, 45], maxZoom: 11, animate: true });
    return;
  }

  if (visibleStores.length === 1) {
    const only = visibleStores[0];
    map.setView([only.lat, only.lng], 12, { animate: true });
    return;
  }

  const bounds = L.latLngBounds(visibleStores.map((s) => [s.lat, s.lng]));
  map.fitBounds(bounds, { padding: [55, 55], maxZoom: 11, animate: true });
}

/**
 * Highlights the active store in both the sidebar and on the map.
 */
function setActiveStore(storeId, options = {}) {
  const { openPopup = false, panToStore = false } = options;
  activeStoreId = storeId;

  // Refresh marker active states
  visibleStores.forEach((store) => {
    const marker = markersById.get(store.id);
    if (!marker) return;
    const isActive = store.id === activeStoreId;
    const isNearby = Boolean(store._isNearby);
    marker.setIcon(createStickerIcon(store, isActive, isNearby));
    marker.setZIndexOffset(isActive ? 500 : (isNearby ? 80 : 150));
  });

  // Refresh sidebar card active states
  document.querySelectorAll('.store-card').forEach((card) => {
    const id = Number(card.dataset.storeId);
    const isActive = id === activeStoreId;
    card.classList.toggle('bg-sage', isActive);
    card.classList.toggle('border-sage-dark', isActive);
    card.classList.toggle('bg-white', !isActive);
    card.classList.toggle('border-transparent', !isActive);
  });

  const targetStore = visibleStores.find((s) => s.id === storeId);
  const targetMarker = markersById.get(storeId);

  if (map && targetStore && targetMarker) {
    if (panToStore) {
      map.panTo([targetStore.lat, targetStore.lng], { animate: true, duration: 0.4 });
    }
    if (openPopup) {
      targetMarker.openPopup();
    }
  }
}

// =============================================================================
// EDITABLE RADIUS INPUT INJECTION
// =============================================================================

/**
 * Ensures the editable "Nearby radius (km)" input exists right below the search input.
 * Automatically injects it if not already present in index.html.
 */
function ensureRadiusControl() {
  let radiusInput = document.getElementById('radius-input');
  if (radiusInput) return radiusInput;

  const searchInput = document.getElementById('search-input');
  if (!searchInput || !searchInput.parentElement) return null;

  const wrapper = document.createElement('div');
  wrapper.className = 'mt-2.5 flex items-center justify-between gap-2 bg-cream/70 border border-forest/12 rounded-xl px-3 py-1.5';
  wrapper.innerHTML = `
    <label for="radius-input" class="flex items-center gap-1.5 text-xs font-medium text-forest/75 select-none">
      <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 text-forest/55 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="9" stroke-dasharray="3 3"/>
        <circle cx="12" cy="12" r="2.5"/>
      </svg>
      <span>Nearby radius</span>
    </label>
    <div class="flex items-center gap-1.5">
      <input
        id="radius-input"
        type="number"
        inputmode="numeric"
        min="0"
        max="${MAX_RADIUS_KM}"
        step="5"
        value="${DEFAULT_RADIUS_KM}"
        placeholder="50"
        aria-label="Nearby search radius in kilometers"
        class="radius-input w-16 text-right px-2 py-1 text-xs font-semibold text-forest bg-white border border-forest/15 rounded-lg focus:outline-none focus:border-forest/40 focus:ring-2 focus:ring-sage transition-all"
      />
      <span class="text-xs font-semibold text-forest/60">km</span>
    </div>
  `;

  searchInput.parentElement.insertAdjacentElement('afterend', wrapper);
  return document.getElementById('radius-input');
}

// =============================================================================
// SIDEBAR & UI RENDERING
// =============================================================================

function updateFilterPills() {
  document.querySelectorAll('.filter-pill').forEach((btn) => {
    const isSelected = btn.dataset.filter === currentFilter;
    if (isSelected) {
      btn.classList.add('bg-forest', 'text-white', 'border-forest', 'shadow-xs');
      btn.classList.remove('bg-white', 'text-forest/75', 'border-forest/15', 'hover:bg-cream');
    } else {
      btn.classList.remove('bg-forest', 'text-white', 'border-forest', 'shadow-xs');
      btn.classList.add('bg-white', 'text-forest/75', 'border-forest/15', 'hover:bg-cream');
    }
  });
}

function updateCounts() {
  const totalCompany = ALL_STORES.filter((s) => s.type === 'company').length;
  const totalFranchise = ALL_STORES.filter((s) => s.type === 'franchise').length;

  document.getElementById('count-all').textContent = `(${ALL_STORES.length})`;
  document.getElementById('count-company').textContent = `(${totalCompany})`;
  document.getElementById('count-franchise').textContent = `(${totalFranchise})`;

  const visibleCompany = visibleStores.filter((s) => s.type === 'company').length;
  const visibleFranchise = visibleStores.filter((s) => s.type === 'franchise').length;

  document.getElementById('hero-total-count').textContent = String(visibleStores.length).padStart(2, '0');
  document.getElementById('hero-sub-count').textContent = `${visibleCompany} Company · ${visibleFranchise} Franchise`;

  const sectionLabel = document.getElementById('directory-section-label');
  if (searchQuery.trim() !== '' && nearbyStores.length > 0 && nearbyRadiusKm > 0) {
    sectionLabel.textContent =
      directMatches.length > 0
        ? `MATCHES + NEARBY (${nearbyRadiusKm} KM)`
        : `NEARBY WITHIN ${nearbyRadiusKm} KM`;
  } else if (currentFilter === 'company') {
    sectionLabel.textContent = 'COMPANY STORES';
  } else if (currentFilter === 'franchise') {
    sectionLabel.textContent = 'FRANCHISE STORES';
  } else {
    sectionLabel.textContent = 'ALL LOCATIONS';
  }

  document.getElementById('directory-count-badge').textContent =
    `${visibleStores.length} ${visibleStores.length === 1 ? 'store' : 'stores'}`;
}

/**
 * Creates a single clickable sidebar card element for a store.
 */
function createStoreCardElement(store) {
  const isActive = store.id === activeStoreId;
  const isCompany = store.type === 'company';
  const emoji = isCompany ? '🏬' : '🏪';
  const badgeRing = isCompany ? 'border-[#132E24]' : 'border-[#C2590A]';
  const typePillClass = isCompany
    ? 'bg-forest/10 text-forest'
    : 'bg-amberpin-soft text-amberpin';
  const typeLabel = isCompany ? 'Company' : 'Franchise';
  const mapsUrl = getGoogleMapsUrl(store);
  const phoneText = (store.phone || '').trim();
  const distanceBadgeHtml =
    store._isNearby && typeof store._distanceKm === 'number'
      ? `<span class="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sage text-forest border border-sage-dark/60">${escapeHtml(formatDistanceKm(store._distanceKm))}</span>`
      : '';
  const phoneHtml = phoneText
    ? `
      <a
        href="${getTelHref(phoneText)}"
        class="store-phone-link mt-1 inline-flex items-center gap-1 text-xs font-medium text-forest/75 hover:text-forest hover:underline no-underline"
        title="Call ${escapeHtml(store.name)}"
      >
        <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3 shrink-0 text-forest/55" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
        </svg>
        <span>${escapeHtml(phoneText)}</span>
      </a>
    `
    : '';

  const card = document.createElement('div');
  card.setAttribute('role', 'link');
  card.setAttribute('tabindex', '0');
  card.dataset.storeId = store.id;
  card.title = `Open ${store.name} in Google Maps`;
  card.className = [
    'store-card group flex items-center gap-3.5 p-3 rounded-2xl border transition-all duration-150 cursor-pointer',
    isActive
      ? 'bg-sage border-sage-dark'
      : 'bg-white border-transparent hover:bg-cream/90 hover:border-forest/10',
  ].join(' ');

  card.innerHTML = `
    <div class="w-10 h-10 shrink-0 rounded-xl bg-white border-2 ${badgeRing} shadow-xs flex items-center justify-center text-lg leading-none" aria-hidden="true">
      ${emoji}
    </div>
    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-1.5">
        <span class="text-sm font-semibold text-forest truncate">${escapeHtml(store.name)}</span>
        <span class="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold ${typePillClass}">
          ${typeLabel}
        </span>
        ${distanceBadgeHtml}
      </div>
      <p class="mt-0.5 text-xs text-forest/65 truncate">
        ${escapeHtml(store.address)} · ${escapeHtml(store.postcode)} ${escapeHtml(store.city)}
      </p>
      ${phoneHtml}
    </div>
    <div class="shrink-0 text-forest/40 group-hover:text-forest group-hover:translate-x-0.5 transition-all" aria-hidden="true">
      <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M7 17 17 7"/>
        <path d="M7 7h10v10"/>
      </svg>
    </div>
  `;

  // Prevent clicking the phone number from opening Google Maps
  const phoneLink = card.querySelector('.store-phone-link');
  if (phoneLink) {
    phoneLink.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }

  // Hover highlights the store on the map
  card.addEventListener('mouseenter', () => {
    setActiveStore(store.id, { openPopup: false, panToStore: false });
  });

  // Click focuses the marker and opens Google Maps in a new tab
  card.addEventListener('click', () => {
    setActiveStore(store.id, { openPopup: true, panToStore: true });
    window.open(mapsUrl, '_blank', 'noopener,noreferrer');
  });

  // Keyboard accessibility (Enter / Space opens Google Maps)
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setActiveStore(store.id, { openPopup: true, panToStore: true });
      window.open(mapsUrl, '_blank', 'noopener,noreferrer');
    }
  });

  return card;
}

function renderStoreList() {
  const listEl = document.getElementById('store-list');
  listEl.innerHTML = '';

  if (visibleStores.length === 0) {
    if (isGeocoding) {
      listEl.innerHTML = `
        <div class="rounded-2xl border border-forest/10 bg-cream/60 px-4 py-8 text-center">
          <p class="text-sm font-semibold text-forest">Searching nearby stores…</p>
          <p class="mt-1 text-xs text-forest/60">Looking for brillen.de stores within ${nearbyRadiusKm} km.</p>
        </div>
      `;
      return;
    }

    const radiusHint =
      nearbyRadiusKm > 0
        ? `No stores found within ${nearbyRadiusKm} km. Try increasing the radius, searching another city, or resetting filters.`
        : 'No matching stores found. Try another city, postcode, or increase the nearby radius.';

    listEl.innerHTML = `
      <div class="rounded-2xl border border-dashed border-forest/15 bg-cream/60 px-4 py-8 text-center">
        <div class="text-2xl mb-2" aria-hidden="true">🔍</div>
        <p class="text-sm font-semibold text-forest">No matching stores found</p>
        <p class="mt-1 text-xs text-forest/60">${radiusHint}</p>
        <button
          type="button"
          id="empty-reset-btn"
          class="mt-3 inline-flex items-center px-3 py-1.5 rounded-full bg-forest text-white text-xs font-medium hover:bg-forest-light transition-colors cursor-pointer"
        >
          Reset filters
        </button>
      </div>
    `;
    const resetBtn = document.getElementById('empty-reset-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        searchQuery = '';
        currentFilter = 'all';
        nearbyRadiusKm = DEFAULT_RADIUS_KM;
        document.getElementById('search-input').value = '';
        const radiusEl = document.getElementById('radius-input');
        if (radiusEl) radiusEl.value = String(DEFAULT_RADIUS_KM);
        const clearBtn = document.getElementById('clear-search-btn');
        clearBtn.classList.add('hidden');
        clearBtn.classList.remove('flex');
        applyFilters({ fitMap: true });
      });
    }
    return;
  }

  // Render direct matching stores first
  directMatches.forEach((store) => {
    listEl.appendChild(createStoreCardElement(store));
  });

  // Render nearby stores within the typed radius under a clear divider
  if (nearbyStores.length > 0 && nearbyRadiusKm > 0) {
    const divider = document.createElement('div');
    divider.className = 'pt-3 pb-1 px-1 flex items-center justify-between';
    divider.innerHTML = `
      <span class="text-[10px] font-semibold uppercase tracking-[0.12em] text-forest/55">
        Nearby stores (within ${nearbyRadiusKm} km)
      </span>
      <span class="text-[10px] font-semibold text-forest/65 bg-cream px-2 py-0.5 rounded-full border border-forest/10">
        ${nearbyStores.length} nearby
      </span>
    `;
    listEl.appendChild(divider);

    nearbyStores.forEach((store) => {
      listEl.appendChild(createStoreCardElement(store));
    });
  }
}

/**
 * Fallback lookup via OpenStreetMap Nominatim when the user searches a German
 * town/postcode that has no direct brillen.de store, so nearby stores within the
 * typed radius still appear.
 */
function lookupNearbyByLocationName(query, typeFilteredStores, requestId) {
  if (nearbyRadiusKm <= 0) {
    renderStoreList();
    return;
  }

  isGeocoding = true;
  renderStoreList();

  const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=de&limit=1&q=${encodeURIComponent(query)}`;

  fetch(url)
    .then((res) => (res.ok ? res.json() : []))
    .then((results) => {
      if (requestId !== geocodeRequestId) return; // Ignore stale responses
      isGeocoding = false;

      if (!Array.isArray(results) || results.length === 0) {
        renderStoreList();
        return;
      }

      const lat = parseFloat(results[0].lat);
      const lng = parseFloat(results[0].lon);
      if (Number.isNaN(lat) || Number.isNaN(lng)) {
        renderStoreList();
        return;
      }

      nearbyOrigin = { lat, lng, label: query };
      nearbyStores = typeFilteredStores
        .map((store) => ({
          ...store,
          _isNearby: true,
          _distanceKm: haversineDistanceKm(lat, lng, store.lat, store.lng),
        }))
        .filter((store) => store._distanceKm <= nearbyRadiusKm)
        .sort((a, b) => a._distanceKm - b._distanceKm);

      visibleStores = [...nearbyStores];
      if (visibleStores.length > 0) {
        activeStoreId = visibleStores[0].id;
      }

      updateCounts();
      renderStoreList();
      renderMarkers();
      fitMapToVisibleStores();
    })
    .catch(() => {
      if (requestId !== geocodeRequestId) return;
      isGeocoding = false;
      renderStoreList();
    });
}

/**
 * Filters stores by search query and store type, appends nearby stores within
 * `nearbyRadiusKm`, and refreshes the UI & map.
 */
function applyFilters(options = {}) {
  const { fitMap = false } = options;
  const q = searchQuery.trim().toLowerCase();

  // Cancel any pending location geocode request
  clearTimeout(geocodeTimer);
  geocodeRequestId += 1;
  const currentReqId = geocodeRequestId;
  isGeocoding = false;

  const typeFiltered = ALL_STORES.filter(
    (store) => currentFilter === 'all' || store.type === currentFilter
  );

  if (!q) {
    directMatches = typeFiltered.map((store) => ({
      ...store,
      _isNearby: false,
      _distanceKm: null,
    }));
    nearbyStores = [];
    nearbyOrigin = null;
    visibleStores = [...directMatches];
  } else {
    directMatches = typeFiltered
      .filter((store) => {
        const searchable = [
          store.name,
          store.city,
          store.state,
          store.postcode,
          store.address,
          store.phone,
          store.type === 'company' ? 'company store' : 'franchise store',
        ]
          .join(' ')
          .toLowerCase();
        return searchable.includes(q);
      })
      .map((store) => ({
        ...store,
        _isNearby: false,
        _distanceKm: null,
      }));

    if (directMatches.length > 0) {
      const directIds = new Set(directMatches.map((s) => s.id));
      nearbyOrigin = {
        lat: directMatches[0].lat,
        lng: directMatches[0].lng,
        label: directMatches[0].city || directMatches[0].name,
      };

      // Find all other stores within `nearbyRadiusKm` of any matched store, sorted closest first
      nearbyStores =
        nearbyRadiusKm > 0
          ? typeFiltered
              .filter((store) => !directIds.has(store.id))
              .map((store) => {
                let minKm = Infinity;
                for (const match of directMatches) {
                  const dist = haversineDistanceKm(match.lat, match.lng, store.lat, store.lng);
                  if (dist < minKm) minKm = dist;
                }
                return {
                  ...store,
                  _isNearby: true,
                  _distanceKm: minKm,
                };
              })
              .filter((store) => store._distanceKm <= nearbyRadiusKm)
              .sort((a, b) => a._distanceKm - b._distanceKm)
          : [];

      visibleStores = [...directMatches, ...nearbyStores];
    } else {
      nearbyStores = [];
      nearbyOrigin = null;
      visibleStores = [];

      // If no store name/city matched directly, look up the German city/postcode
      // and show any brillen.de stores within `nearbyRadiusKm` of it
      if (q.length >= 3 && nearbyRadiusKm > 0) {
        geocodeTimer = setTimeout(() => {
          lookupNearbyByLocationName(searchQuery.trim(), typeFiltered, currentReqId);
        }, 450);
      }
    }
  }

  if (visibleStores.length > 0 && !visibleStores.some((s) => s.id === activeStoreId)) {
    activeStoreId = visibleStores[0].id;
  }

  updateFilterPills();
  updateCounts();
  renderStoreList();
  renderMarkers();

  if (fitMap) {
    fitMapToVisibleStores();
  }
}

// =============================================================================
// EVENT LISTENERS & INITIALIZATION
// =============================================================================

function bindEvents() {
  const searchInput = document.getElementById('search-input');
  const clearBtn = document.getElementById('clear-search-btn');
  const radiusInput = ensureRadiusControl();

  searchInput.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    if (searchQuery.length > 0) {
      clearBtn.classList.remove('hidden');
      clearBtn.classList.add('flex');
    } else {
      clearBtn.classList.add('hidden');
      clearBtn.classList.remove('flex');
    }
    applyFilters({ fitMap: true });
  });

  clearBtn.addEventListener('click', () => {
    searchQuery = '';
    searchInput.value = '';
    clearBtn.classList.add('hidden');
    clearBtn.classList.remove('flex');
    searchInput.focus();
    applyFilters({ fitMap: true });
  });

  // Live update when user types a custom radius in km
  if (radiusInput) {
    radiusInput.addEventListener('input', (e) => {
      const raw = e.target.value.trim();
      if (raw === '') {
        nearbyRadiusKm = 0;
      } else {
        const parsed = parseFloat(raw);
        if (!Number.isNaN(parsed)) {
          nearbyRadiusKm = Math.max(0, Math.min(MAX_RADIUS_KM, parsed));
          if (parsed > MAX_RADIUS_KM) {
            e.target.value = String(MAX_RADIUS_KM);
          }
        }
      }

      if (searchQuery.trim() !== '') {
        applyFilters({ fitMap: true });
      }
    });

    // Normalize empty or negative input on blur
    radiusInput.addEventListener('blur', (e) => {
      if (e.target.value.trim() === '') {
        nearbyRadiusKm = 0;
        e.target.value = '0';
      }
    });
  }

  document.querySelectorAll('.filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentFilter = btn.dataset.filter;
      applyFilters({ fitMap: true });
    });
  });

  document.getElementById('reset-map-btn').addEventListener('click', () => {
    fitMapToVisibleStores();
  });

  document.getElementById('zoom-in-btn').addEventListener('click', () => {
    if (map) map.zoomIn();
  });

  document.getElementById('zoom-out-btn').addEventListener('click', () => {
    if (map) map.zoomOut();
  });
}

window.addEventListener('DOMContentLoaded', () => {
  try {
    initMap();
  } catch (err) {
    console.error('Map initialization error:', err);
  }

  bindEvents();
  applyFilters({ fitMap: true });

  // Open the initial active store callout shortly after load
  setTimeout(() => {
    if (visibleStores.length > 0 && activeStoreId !== null) {
      setActiveStore(activeStoreId, { openPopup: true, panToStore: false });
    }
  }, 300);
});