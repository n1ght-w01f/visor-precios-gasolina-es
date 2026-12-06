/**
 * MITECO Fuel Tracker - Main Application Controller
 * Manages UI interactions, live search debounce, filters, grouping,
 * Data Table rendering with pagination, JSON API mode, favorites,
 * export functionality, theme persistence, and URL state synchronization.
 */

class FavoritesManager {
  constructor() {
    this.STORAGE_KEY = 'miteco_favorite_station_ids';
    this.favoriteIds = this.loadFavorites();
  }

  loadFavorites() {
    try {
      const data = localStorage.getItem(this.STORAGE_KEY);
      return data ? JSON.parse(data) : [];
    } catch (e) {
      return [];
    }
  }

  saveFavorites() {
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.favoriteIds));
    } catch (e) {
      console.warn('Could not save favorites to localStorage', e);
    }
  }

  isFavorite(stationId) {
    return this.favoriteIds.includes(stationId);
  }

  toggleFavorite(stationId) {
    if (this.isFavorite(stationId)) {
      this.favoriteIds = this.favoriteIds.filter(id => id !== stationId);
      this.saveFavorites();
      return false;
    } else {
      this.favoriteIds.push(stationId);
      this.saveFavorites();
      return true;
    }
  }

  getFavoritesCount() {
    return this.favoriteIds.length;
  }
}

class AppController {
  constructor() {
    this.api = window.mitecoAPI;
    this.map = window.mitecoMap;
    this.analytics = window.mitecoAnalytics;
    this.favorites = new FavoritesManager();
    window.favoritesManager = this.favorites;

    // App State
    this.state = {
      fuelType: 'gasolina95',
      searchText: '',
      brandQuery: '',
      provinces: [],   // multi-select: list of province names
      municipios: [],  // multi-select: list of municipality names (any provincias)
      groupBy: 'none', // 'none', 'municipio', 'rotulo', 'provincia'
      only24h: false,
      onlyFavorites: false,
      maxPrice: null,
      maxDistance: null,
      sortBy: 'price_asc', // 'price_asc', 'price_desc', 'distance_asc', 'rotulo_asc', 'municipio_asc'
      currentView: 'split', // 'split', 'list', 'tabla', 'map'
      userLocation: null, // { lat, lng }
      theme: localStorage.getItem('miteco_theme') || document.documentElement.getAttribute('data-theme') || 'dark',
      tablePage: 1,
      tablePageSize: 50,
      listPage: 1,          // current page of the station cards list
      listPageSize: 30,     // how many cards are shown per page / chunk
      listLazyAll: false,   // "load all" lazy mode: appends chunks while scrolling
      listShownCount: 30,   // cards currently rendered in lazy mode
      trackingActive: false,  // GPS live-tracking mode
      watchId: null,          // geolocation.watchPosition handle
      gpsRadius: 10           // user configurable radius in km (default 10)
    };

    this.currentDataset = null;
    this.searchDebounceTimer = null;
    this.collapsedGroups = new Set();
    this.pickers = null; // province / municipio multi-select pickers
  }

  /**
   * Initialize application
   */
  async init() {
    this.readUrlParams();
    this.applyTheme(this.state.theme);
    this.initStyleSelector();
    this.bindEvents();
    this.setupPickers();

    // Init Map
    this.map.init();

    // Start loading data
    await this.loadData(false);
  }

  /**
   * Load data from API with interactive loading screen
   */
  async loadData(forceRefresh = false) {
    const loadingOverlay = document.getElementById('loading-overlay');
    const loadingStatus = document.getElementById('loading-status-text');
    const loadingBar = document.getElementById('loading-progress-fill');
    const lastUpdateBadge = document.getElementById('last-update-time');

    if (loadingOverlay) {
      loadingOverlay.classList.remove('hidden');
    }

    try {
      const result = await this.api.fetchFuelData((progress) => {
        if (loadingStatus) loadingStatus.textContent = progress.message;
        if (loadingBar) {
          if (progress.stage === 'cache_check') loadingBar.style.width = '20%';
          if (progress.stage === 'fetching') loadingBar.style.width = '55%';
          if (progress.stage === 'processing') loadingBar.style.width = '85%';
          if (progress.stage === 'ready') loadingBar.style.width = '100%';
        }
      }, forceRefresh);

      // Populate the province & municipality multi-select pickers
      this.populateLocationPickers();

      // Update badge
      if (lastUpdateBadge && this.api.lastUpdated) {
        const timeStr = this.api.lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const dateStr = this.api.lastUpdated.toLocaleDateString([], { day: '2-digit', month: '2-digit' });
        lastUpdateBadge.textContent = `${dateStr} ${timeStr}`;
      }

      // Initial filter apply
      this.applyFilters(true);

      // Hide overlay
      setTimeout(() => {
        if (loadingOverlay) loadingOverlay.classList.add('hidden');
      }, 350);

    } catch (err) {
      console.error('Fatal fetch error:', err);
      if (loadingStatus) {
        loadingStatus.innerHTML = `<span class="error-text">❌ Error al cargar datos: ${err.message}.</span><br><button id="btn-retry-load" class="btn btn-sm btn-primary mt-2">Reintentar</button>`;
        const btnRetry = document.getElementById('btn-retry-load');
        if (btnRetry) btnRetry.onclick = () => this.loadData(true);
      }
    }
  }

  /**
   * Apply filters and update UI across all views
   */
  applyFilters(autoFitMap = false) {
    // While GPS live-tracking is active, manual location filters are
    // visually grayed out AND ignored: position + radius rule everything.
    const tracking = this.state.trackingActive;

    const criteria = {
      fuelType: this.state.fuelType,
      searchText: tracking ? '' : this.state.searchText,
      brandQuery: tracking ? '' : this.state.brandQuery,
      province: tracking ? [] : this.state.provinces,
      municipio: tracking ? [] : this.state.municipios,
      groupBy: this.state.groupBy,
      only24h: this.state.only24h,
      onlyFavorites: this.state.onlyFavorites,
      maxPrice: this.state.maxPrice,
      maxDistance: this.state.maxDistance,
      userLocation: this.state.userLocation,
      sortBy: this.state.sortBy,
      limit: 0, // No limit for full in-memory rendering and table pagination
      favoriteIds: this.favorites.favoriteIds
    };

    const dataset = this.api.filterStations(criteria);
    this.currentDataset = dataset;

    // Reset list pagination so every new search/profile starts showing the
    // first cards again (GPS position fixes / filter changes included)
    this.state.listPage = 1;
    this.state.listShownCount = this.state.listPageSize;

    // Update stations list UI (pagination & lazy loading handled inside)
    this.renderStationsList(dataset.allStationsForMap, dataset.fuelTypeInfo, dataset.stats);

    // Update Table UI
    this.renderDataTable();

    // Update map markers
    this.map.renderStations(dataset.allStationsForMap, dataset.fuelTypeInfo, dataset.stats, autoFitMap);

    // Update analytics & stats cards
    const cheapest = dataset.allStationsForMap.length > 0 ? dataset.allStationsForMap[0] : null;
    this.analytics.updateStatsCards(dataset.stats, dataset.fuelTypeInfo, cheapest);
    this.analytics.renderHistogram(dataset.allStationsForMap, dataset.stats, dataset.fuelTypeInfo);

    // Update counter badges
    const totalCountBadge = document.getElementById('results-count-badge');
    if (totalCountBadge) {
      totalCountBadge.textContent = `${dataset.totalMatches.toLocaleString()} estaciones encontradas`;
    }

    const tableCounter = document.getElementById('table-results-counter');
    if (tableCounter) {
      tableCounter.textContent = `${dataset.totalMatches.toLocaleString()} estaciones encontradas`;
    }

    const groupStatusBadge = document.getElementById('table-group-status-badge');
    if (groupStatusBadge) {
      if (this.state.groupBy === 'none') {
        groupStatusBadge.textContent = 'Sin agrupar';
      } else if (this.state.groupBy === 'municipio') {
        groupStatusBadge.textContent = `📂 ${dataset.groupedData ? dataset.groupedData.length : 0} Municipios`;
      } else if (this.state.groupBy === 'rotulo') {
        groupStatusBadge.textContent = `🏢 ${dataset.groupedData ? dataset.groupedData.length : 0} Marcas`;
      } else if (this.state.groupBy === 'provincia') {
        groupStatusBadge.textContent = `🗺️ ${dataset.groupedData ? dataset.groupedData.length : 0} Provincias`;
      }
    }

    // Update URL query parameters
    this.updateUrlParams();

    // Update share modal URL if open
    this.updateApiModalContent();
  }

  /**
   * Render station cards in the list container.
   * Supports two modes:
   *  - Pager: show listPageSize cards per page, navigate with ◀ ▶ buttons.
   *  - Lazy ("Todas"): render a first chunk, then automatically append the
   *    next chunk each time the user reaches the bottom of the list.
   */
  renderStationsList(stations, fuelTypeInfo, stats) {
    const listContainer = document.getElementById('stations-cards-list');
    const pagBar = document.getElementById('list-pagination-bar');
    if (!listContainer) return;

    if (!stations || stations.length === 0) {
      listContainer.innerHTML = `
        <div class="empty-state-card">
          <div class="empty-icon">⛽</div>
          <h3>No se han encontrado gasolineras</h3>
          <p>Prueba a cambiar los filtros, buscar en otro municipio o seleccionar otro tipo de combustible.</p>
          <button id="btn-reset-filters" class="btn btn-sm btn-outline">Restablecer filtros</button>
        </div>
      `;
      const btnReset = document.getElementById('btn-reset-filters');
      if (btnReset) {
        btnReset.onclick = () => this.resetFilters();
      }
      if (pagBar) pagBar.hidden = true;
      return;
    }

    if (pagBar) pagBar.hidden = false;

    const total = stations.length;
    const pageSize = this.state.listPageSize || 30;
    const lazy = this.state.listLazyAll;

    // Determine which window of stations is currently rendered
    let startIndex = 0;
    let shownCount = total;
    let totalPages = 1;
    if (lazy) {
      this.state.listShownCount = this.state.listShownCount || pageSize;
      shownCount = Math.min(this.state.listShownCount, total);
    } else {
      totalPages = Math.ceil(total / pageSize) || 1;
      if (this.state.listPage > totalPages) this.state.listPage = totalPages;
      if (this.state.listPage < 1) this.state.listPage = 1;
      startIndex = (this.state.listPage - 1) * pageSize;
      shownCount = Math.min(startIndex + pageSize, total) - startIndex;
    }
    const visible = stations.slice(startIndex, startIndex + shownCount);

    let html = '';
    visible.forEach((s, idx) => {
      const rank = startIndex + idx;
      const isFav = this.favorites.isFavorite(s.id);
      const tier = this.map.getPriceTier(s.currentPrice, stats);
      const tierBadge = tier === 'cheap' 
        ? '<span class="badge-tier tier-cheap">💎 Más barata</span>' 
        : (tier === 'expensive' ? '<span class="badge-tier tier-expensive">Alto</span>' : '');

      const isTopRank = rank === 0 ? '<span class="badge-rank rank-1">#1 Más Económica</span>' : (rank < 3 ? `<span class="badge-rank">#${rank + 1}</span>` : '');

      html += `
        <article class="station-card ${isFav ? 'is-favorite' : ''}" data-id="${s.id}" data-lat="${s.lat}" data-lng="${s.lng}">
          <div class="card-top-row">
            <div class="card-brand-group">
              <span class="card-brand-name">${escapeHtml(s.rotulo)}</span>
              ${isTopRank}
              ${tierBadge}
            </div>
            <button class="card-fav-btn ${isFav ? 'active' : ''}" data-id="${s.id}" title="Favorita">
              ${isFav ? '★' : '☆'}
            </button>
          </div>

          <div class="card-main-content">
            <div class="card-address-block">
              <div class="card-address">${escapeHtml(s.direccion)}</div>
              <div class="card-location">${escapeHtml(s.municipio)} <span class="loc-prov">(${escapeHtml(s.provincia)})</span></div>
              <div class="card-meta-tags">
                <span class="card-tag ${s.is24h ? 'tag-24h' : ''}">🕒 ${escapeHtml(s.horario || 'Sin horario')}</span>
                ${s.distance !== null ? `<span class="card-tag tag-distance">📍 ${s.distance} km</span>` : ''}
              </div>
            </div>

            <div class="card-price-hero">
              <div class="price-val">${s.currentPrice.toFixed(3)} <span class="price-unit">€/L</span></div>
              <div class="price-fuel-name">${escapeHtml(fuelTypeInfo.shortName)}</div>
            </div>
          </div>

          <div class="card-footer-actions">
            <button class="btn-card-action btn-view-map" data-id="${s.id}">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon></svg>
              Ver en mapa
            </button>
            <button class="btn-card-action btn-show-details" data-id="${s.id}">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
              Todos los precios
            </button>
            <a href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}" target="_blank" rel="noopener noreferrer" class="btn-card-action btn-navigate">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polygon points="3 11 22 2 13 21 11 13 3 11"></polygon></svg>
              Cómo llegar
            </a>
          </div>
        </article>
      `;
    });

    // Lazy mode: sentinel row at the bottom that announces the next chunk
    if (lazy && shownCount < total) {
      html += `<div id="list-load-sentinel" class="list-lazy-sentinel">⬇ Sigue bajando para cargar más… (${shownCount.toLocaleString()} / ${total.toLocaleString()})</div>`;
    }

    listContainer.innerHTML = html;

    // Update the list pagination controls
    this.updateListPaginationUI(total, startIndex, shownCount, totalPages, lazy);

    // Attach card event listeners
    listContainer.querySelectorAll('.card-fav-btn').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const id = btn.dataset.id;
        const nowFav = this.favorites.toggleFavorite(id);
        btn.innerHTML = nowFav ? '★' : '☆';
        btn.classList.toggle('active', nowFav);
        this.onFavoritesChanged();
      };
    });

    listContainer.querySelectorAll('.btn-view-map').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const id = btn.dataset.id;
        const st = this.api.processedStations.find(x => x.id === id);
        if (st) {
          if (this.state.currentView !== 'split') {
            this.switchView('split');
          }
          this.map.flyToStation(st);
        }
      };
    });

    listContainer.querySelectorAll('.btn-show-details').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const id = btn.dataset.id;
        const st = this.api.processedStations.find(x => x.id === id);
        if (st) this.openStationModal(st);
      };
    });

    // Lazy mode: observe the sentinel row — when it becomes visible
    // (user reached the bottom) append the next chunk of cards.
    if (lazy && shownCount < total) {
      const sentinel = document.getElementById('list-load-sentinel');
      if (sentinel && 'IntersectionObserver' in window) {
        const io = new IntersectionObserver((entries) => {
          if (entries.some(en => en.isIntersecting)) {
            io.disconnect();
            this.state.listShownCount = shownCount + pageSize;
            this.renderListPage();
          }
        }, { rootMargin: '160px' });
        io.observe(sentinel);
      } else if (sentinel) {
        // Fallback for very old browsers: manual button
        sentinel.textContent = '⬇ Cargar más';
        sentinel.classList.add('clickable');
        sentinel.onclick = () => {
          this.state.listShownCount = shownCount + pageSize;
          this.renderListPage();
        };
      }
    }
  }

  /**
   * Refresh only the cards list (pager navigation / lazy append) from the
   * already-filtered dataset, without re-filtering.
   */
  renderListPage() {
    if (!this.currentDataset) return;
    this.renderStationsList(
      this.currentDataset.allStationsForMap,
      this.currentDataset.fuelTypeInfo,
      this.currentDataset.stats
    );
  }

  /**
   * Update the pagination bar under the cards list.
   */
  updateListPaginationUI(total, startIndex, shownCount, totalPages, lazy) {
    const info = document.getElementById('list-count-info');
    const indicator = document.getElementById('list-page-indicator');
    const prevBtn = document.getElementById('btn-list-prev');
    const nextBtn = document.getElementById('btn-list-next');

    if (prevBtn) prevBtn.style.display = lazy ? 'none' : '';
    if (nextBtn) nextBtn.style.display = lazy ? 'none' : '';

    if (info) {
      info.textContent = lazy
        ? `Mostrando ${shownCount.toLocaleString()} de ${total.toLocaleString()} estaciones`
        : `Estaciones ${startIndex + 1} – ${startIndex + shownCount} de ${total.toLocaleString()}`;
    }

    if (indicator) {
      indicator.textContent = lazy
        ? '♾️ Carga continua'
        : `Página ${this.state.listPage} / ${totalPages}`;
    }

    if (!lazy) {
      if (prevBtn) prevBtn.disabled = this.state.listPage <= 1;
      if (nextBtn) nextBtn.disabled = this.state.listPage >= totalPages;
    }
  }

  /**
   * Render Data Table with Grouping & Pagination support
   */
  renderDataTable() {
    const tbody = document.getElementById('table-stations-body');
    if (!tbody || !this.currentDataset) return;

    const dataset = this.currentDataset;
    const isGrouped = this.state.groupBy !== 'none' && dataset.groupedData;

    if (dataset.totalMatches === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="9" style="text-align: center; padding: 2.5rem 1rem; color: var(--text-muted);">
            No se encontraron gasolineras con los filtros actuales.
          </td>
        </tr>
      `;
      this.updatePaginationUI(0, 0, 0);
      return;
    }

    let html = '';

    if (isGrouped) {
      // Render Grouped Table
      dataset.groupedData.forEach((group, gIdx) => {
        const isCollapsed = this.collapsedGroups.has(group.groupKey);
        html += `
          <tr class="table-group-header-row ${isCollapsed ? 'group-collapsed' : ''}" data-group="${escapeHtml(group.groupKey)}">
            <td colspan="9">
              <div class="group-header-content">
                <div class="group-title-left">
                  <span class="group-toggle-icon">▼</span>
                  <strong>${escapeHtml(group.groupKey)}</strong>
                  <span class="group-stat-pill">${group.count} estaciones</span>
                </div>
                <div class="group-stats-right">
                  <span>Mín: <strong style="color: var(--price-cheap);">${group.minPrice.toFixed(3)}€</strong></span>
                  <span>Media: <strong>${group.avgPrice.toFixed(3)}€</strong></span>
                  <span>Máx: <strong style="color: var(--price-expensive);">${group.maxPrice.toFixed(3)}€</strong></span>
                </div>
              </div>
            </td>
          </tr>
        `;

        if (!isCollapsed) {
          group.stations.forEach((s, idx) => {
            html += this.buildTableRowHtml(s, idx + 1, dataset.stats);
          });
        }
      });

      tbody.innerHTML = html;
      this.updatePaginationUI(dataset.totalMatches, dataset.totalMatches, 1);

    } else {
      // Render Flat Paginated Table
      const allStations = dataset.allStationsForMap;
      const total = allStations.length;
      const pageSize = this.state.tablePageSize;
      const totalPages = Math.ceil(total / pageSize) || 1;

      if (this.state.tablePage > totalPages) this.state.tablePage = totalPages;
      if (this.state.tablePage < 1) this.state.tablePage = 1;

      const startIndex = (this.state.tablePage - 1) * pageSize;
      const pageStations = allStations.slice(startIndex, startIndex + pageSize);

      pageStations.forEach((s, idx) => {
        html += this.buildTableRowHtml(s, startIndex + idx + 1, dataset.stats);
      });

      tbody.innerHTML = html;
      this.updatePaginationUI(startIndex + 1, Math.min(startIndex + pageSize, total), total);
    }

    // Attach row action handlers
    tbody.querySelectorAll('.table-group-header-row').forEach(row => {
      row.onclick = () => {
        const groupKey = row.dataset.group;
        if (this.collapsedGroups.has(groupKey)) {
          this.collapsedGroups.delete(groupKey);
        } else {
          this.collapsedGroups.add(groupKey);
        }
        this.renderDataTable();
      };
    });

    tbody.querySelectorAll('.table-btn-details').forEach(btn => {
      btn.onclick = () => {
        const id = btn.dataset.id;
        const st = this.api.processedStations.find(x => x.id === id);
        if (st) this.openStationModal(st);
      };
    });

    tbody.querySelectorAll('.table-btn-map').forEach(btn => {
      btn.onclick = () => {
        const id = btn.dataset.id;
        const st = this.api.processedStations.find(x => x.id === id);
        if (st) {
          this.switchView('split');
          this.map.flyToStation(st);
        }
      };
    });
  }

  /**
   * Helper to build a single <tr> for table
   */
  buildTableRowHtml(s, rankNum, stats) {
    const isFav = this.favorites.isFavorite(s.id);
    const tier = this.map.getPriceTier(s.currentPrice, stats);
    const tierClass = tier === 'cheap' ? 'price-cheap' : '';

    return `
      <tr class="${isFav ? 'is-fav-row' : ''}">
        <td class="cell-rank">#${rankNum}</td>
        <td class="cell-brand">
          <span>${escapeHtml(s.rotulo)}</span>
          ${isFav ? '<span style="color:#f59e0b;">★</span>' : ''}
        </td>
        <td><strong>${escapeHtml(s.municipio)}</strong></td>
        <td>${escapeHtml(s.provincia)}</td>
        <td style="max-width: 220px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(s.direccion)}">${escapeHtml(s.direccion)}</td>
        <td><small>${escapeHtml(s.horario || 'N/D')}</small></td>
        <td class="cell-price ${tierClass}">${s.currentPrice.toFixed(3)} €</td>
        <td>${s.distance !== null ? s.distance + ' km' : '--'}</td>
        <td class="cell-actions">
          <button class="btn btn-sm btn-outline table-btn-map" data-id="${s.id}" title="Ver en mapa">📍</button>
          <button class="btn btn-sm btn-outline table-btn-details" data-id="${s.id}" title="Ver todos los precios">ℹ️</button>
          <a href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-outline" title="Cómo llegar">🧭</a>
        </td>
      </tr>
    `;
  }

  /**
   * Update pagination indicators and buttons
   */
  updatePaginationUI(start, end, total) {
    const infoText = document.getElementById('pagination-info-text');
    const pageCurrent = document.getElementById('pagination-page-current');
    const prevBtn = document.getElementById('btn-page-prev');
    const nextBtn = document.getElementById('btn-page-next');

    if (infoText) {
      infoText.textContent = total > 0 ? `Mostrando ${start} - ${end} de ${total.toLocaleString()}` : '0 estaciones';
    }

    const isGrouped = this.state.groupBy !== 'none';
    if (isGrouped) {
      if (prevBtn) prevBtn.disabled = true;
      if (nextBtn) nextBtn.disabled = true;
      if (pageCurrent) pageCurrent.textContent = 'Vista Agrupada';
      return;
    }

    const totalPages = Math.ceil(total / this.state.tablePageSize) || 1;
    if (pageCurrent) pageCurrent.textContent = `Página ${this.state.tablePage} de ${totalPages}`;
    if (prevBtn) prevBtn.disabled = this.state.tablePage <= 1;
    if (nextBtn) nextBtn.disabled = this.state.tablePage >= totalPages;
  }

  /* ==================================================================
     Multi-select pickers for Provincia & Municipio
     - Popup panel with a search box (type-first: great on mobile, when
       scrolling through thousands of municipalities is not an option).
     - Several simultaneous selections, mixing municipios of different
       provinces. Search matches without accents ("a coruna" → A Coruña).
     ================================================================== */

  /**
   * Build the picker DOM state objects and bind their events.
   */
  setupPickers() {
    this.pickers = {
      province: this.createPickerState('province'),
      municipio: this.createPickerState('municipio')
    };
  }

  createPickerState(type) {
    const root = document.getElementById(type === 'province' ? 'picker-province' : 'picker-municipio');
    const ps = {
      type,
      root,
      trigger: root ? root.querySelector('.picker-trigger') : null,
      panel: root ? root.querySelector('.picker-panel') : null,
      search: root ? root.querySelector('.picker-search') : null,
      optionsBox: root ? root.querySelector('.picker-options') : null,
      clearBtn: root ? root.querySelector('.picker-clear') : null,
      footerCount: root ? root.querySelector('.picker-footer-count') : null
    };

    if (!ps.root || !ps.trigger) return ps;

    ps.trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (ps.trigger.disabled) return;
      this.togglePicker(type);
    });

    if (ps.search) {
      ps.search.addEventListener('input', () => this.renderPickerOptions(type));
      ps.search.addEventListener('click', (e) => e.stopPropagation());
    }

    if (ps.clearBtn) {
      ps.clearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setPickerValues(type, []);
        this.applyFilters(true);
      });
    }

    return ps;
  }

  /**
   * Close every open picker (used on outside clicks / Esc).
   */
  closeAllPickers() {
    if (!this.pickers) return;
    Object.values(this.pickers).forEach(ps => this.closePicker(ps.type));
  }

  closePicker(type) {
    const ps = this.pickers && this.pickers[type];
    if (!ps || !ps.panel) return;
    ps.panel.hidden = true;
    if (ps.trigger) {
      ps.trigger.setAttribute('aria-expanded', 'false');
      ps.trigger.classList.remove('picker-open');
    }
  }

  togglePicker(type) {
    const ps = this.pickers && this.pickers[type];
    if (!ps || !ps.panel) return;

    const willOpen = ps.panel.hidden;
    this.closeAllPickers();
    if (!willOpen) return;

    ps.panel.hidden = false;
    ps.trigger.setAttribute('aria-expanded', 'true');
    ps.trigger.classList.add('picker-open');

    this.renderPickerOptions(type);

    // Auto-focus the search box: on the mobile this opens the keyboard
    // right away — exactly what the user wants to "type to find".
    if (ps.search) {
      ps.search.focus();
    }
  }

  /**
   * List of options available in the municipality picker: union of the
   * municipalities of the currently selected provinces, or ALL of Spain
   * when no province is selected.
   */
  buildMunicipalityOptions() {
    const set = new Set();
    if (!this.state.provinces.length) {
      this.api.getAllMunicipalitiesList().forEach(m => set.add(m));
    } else {
      this.state.provinces.forEach(p => {
        this.api.getMunicipalitiesList(p).forEach(m => set.add(m));
      });
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  /**
   * Render the checkbox list according to the typed search text.
   */
  renderPickerOptions(type) {
    const ps = this.pickers && this.pickers[type];
    if (!ps || !ps.optionsBox) return;

    const searchVal = ps.search ? ps.search.value.trim() : '';
    const query = this.api.normalizeText(searchVal);
    const values = type === 'province' ? this.state.provinces : this.state.municipios;
    const fullList = type === 'province' ? this.api.getProvincesList() : this.buildMunicipalityOptions();

    const filtered = query
      ? fullList.filter(item => this.api.normalizeText(item).includes(query))
      : fullList;

    // Cap the rendered items so huge unions (e.g. whole Spain ~8000 munis)
    // never freeze the DOM; the search box does the real navigation.
    const MAX_VISIBLE = 400;
    const shown = filtered.slice(0, MAX_VISIBLE);

    let html = shown.map(op => {
      const selected = values.includes(op);
      return `
        <div class="picker-option ${selected ? 'selected' : ''}" data-value="${escapeHtml(op)}"
          role="option" aria-selected="${selected}">
          <span class="picker-check">${selected ? '✓' : ''}</span>
          <span class="picker-option-label">${escapeHtml(op)}</span>
        </div>
      `;
    }).join('');

    if (!html) {
      html = `<div class="picker-no-results">Sin resultados para “${escapeHtml(searchVal)}”</div>`;
    } else if (filtered.length > MAX_VISIBLE) {
      html += `<div class="picker-more-note">…${(filtered.length - MAX_VISIBLE).toLocaleString()} más. Escribe para buscar.</div>`;
    }

    ps.optionsBox.innerHTML = html;

    if (ps.footerCount) {
      const selWord = values.length === 1 ? 'selección' : 'selecciones';
      ps.footerCount.textContent = `${values.length.toLocaleString()} ${selWord}`;
    }

    ps.optionsBox.querySelectorAll('.picker-option').forEach(opt => {
      opt.addEventListener('click', (e) => {
        e.stopPropagation();
        this.togglePickerValue(type, opt.dataset.value);
      });
    });
  }

  /**
   * Add / remove one option from the picker's selection and re-filter.
   */
  togglePickerValue(type, value) {
    if (!value) return;
    const values = this.setPicker(type).values;
    const idx = values.indexOf(value);
    if (idx >= 0) {
      values.splice(idx, 1);
    } else {
      values.push(value);
    }
    values.sort((a, b) => a.localeCompare(b));

    this.state.tablePage = 1;
    this.updatePickerTrigger(type);
    this.renderPickerOptions(type);

    // The municipality options depend on the chosen provinces
    if (type === 'province') {
      this.renderPickerOptions('municipio');
    }

    this.applyFilters(false);
  }

  setPicker(type) {
    const ps = this.pickers[type];
    return {
      ps,
      values: type === 'province' ? this.state.provinces : this.state.municipios
    };
  }

  setPickerValues(type, newValues) {
    this.setPicker(type).values.length = 0;
    Array.prototype.push.apply(this.setPicker(type).values, newValues);
    this.state.tablePage = 1;
    this.updatePickerTrigger(type);
    this.renderPickerOptions(type);
    if (type === 'province') {
      this.renderPickerOptions('municipio');
    }
  }

  /**
   * Refresh the trigger text: "Todas las Provincias" / "BARCELONA" /
   * "2 provincias" etc.
   */
  updatePickerTrigger(type) {
    const ps = this.pickers && this.pickers[type];
    if (!ps || !ps.trigger) return;

    const values = type === 'province' ? this.state.provinces : this.state.municipios;
    const emptyLabel = type === 'province' ? 'Todas las Provincias' : 'Todos los Municipios';
    const noun = type === 'province' ? 'provincia' : 'municipio';

    let label = emptyLabel;
    if (values.length === 1) {
      label = values[0];
    } else if (values.length > 1) {
      label = `${values.length} ${noun}s`;
    }

    const summary = ps.trigger.querySelector('.picker-summary');
    if (summary) summary.textContent = label;

    ps.trigger.classList.toggle('has-selection', values.length > 0);
  }

  /**
   * Rebuild both picker lists after the dataset loads (also restores the
   * selections coming from URL parameters).
   */
  populateLocationPickers() {
    if (!this.pickers) return;
    ['province', 'municipio'].forEach(type => {
      this.updatePickerTrigger(type);
      this.renderPickerOptions(type);
    });
  }

  /**
   * Open station detail modal with all fuel prices
   */
  openStationModal(station) {
    const modal = document.getElementById('station-detail-modal');
    const modalBody = document.getElementById('modal-station-details');
    if (!modal || !modalBody) return;

    let fuelsTableHtml = '<div class="modal-fuels-grid">';
    for (const [key, fuel] of Object.entries(window.FUEL_TYPES)) {
      const price = station.prices[key];
      const isSelected = key === this.state.fuelType;
      fuelsTableHtml += `
        <div class="modal-fuel-row ${isSelected ? 'is-selected' : ''} ${price ? 'available' : 'unavailable'}">
          <div class="modal-fuel-info">
            <span class="fuel-dot" style="background-color: ${fuel.color}"></span>
            <span class="modal-fuel-title">${escapeHtml(fuel.name)}</span>
          </div>
          <div class="modal-fuel-price">
            ${price !== null ? `<strong>${price.toFixed(3)}</strong> €/L` : '<span class="price-na">No disponible</span>'}
          </div>
        </div>
      `;
    }
    fuelsTableHtml += '</div>';

    const isFav = this.favorites.isFavorite(station.id);

    modalBody.innerHTML = `
      <div class="modal-station-header">
        <div class="modal-brand-name">${escapeHtml(station.rotulo)}</div>
        <div class="modal-badge-id">ID: ${station.id}</div>
      </div>

      <div class="modal-info-list">
        <div class="modal-info-item">
          <strong>Dirección:</strong> <span>${escapeHtml(station.direccion)}</span>
        </div>
        <div class="modal-info-item">
          <strong>Municipio:</strong> <span>${escapeHtml(station.municipio)} (${escapeHtml(station.provincia)})</span>
        </div>
        <div class="modal-info-item">
          <strong>Código Postal:</strong> <span>${escapeHtml(station.cp || 'N/A')}</span>
        </div>
        <div class="modal-info-item">
          <strong>Horario:</strong> <span>${escapeHtml(station.horario || 'No disponible')}</span>
        </div>
        <div class="modal-info-item">
          <strong>Tipo de Venta:</strong> <span>${station.tipoVenta === 'P' ? 'Pública' : 'Restringida/Cooperativa'}</span>
        </div>
      </div>

      <h4 class="modal-section-heading">Tabla de Precios Actualizados</h4>
      ${fuelsTableHtml}

      <div class="modal-actions-row">
        <button id="modal-toggle-fav" class="btn btn-outline ${isFav ? 'active' : ''}">
          ${isFav ? '★ Quitar de favoritas' : '☆ Guardar en favoritas'}
        </button>
        <a href="https://www.google.com/maps/dir/?api=1&destination=${station.lat},${station.lng}" target="_blank" rel="noopener noreferrer" class="btn btn-primary">
          Abrir en Google Maps
        </a>
      </div>
    `;

    const favBtn = document.getElementById('modal-toggle-fav');
    if (favBtn) {
      favBtn.onclick = () => {
        const nowFav = this.favorites.toggleFavorite(station.id);
        favBtn.innerHTML = nowFav ? '★ Quitar de favoritas' : '☆ Guardar en favoritas';
        favBtn.classList.toggle('active', nowFav);
        this.onFavoritesChanged();
      };
    }

    modal.classList.remove('hidden');
  }

  /**
   * Open Share & JSON API modal
   */
  openApiModal() {
    const modal = document.getElementById('api-share-modal');
    if (!modal) return;
    this.updateApiModalContent();
    modal.classList.remove('hidden');
  }

  /**
   * Update share modal content with the current filtered URL
   */
  updateApiModalContent() {
    const webInput = document.getElementById('input-shareable-web-url');
    if (!webInput) return;

    const params = this.buildUrlSearchParams();
    const base = window.location.origin + window.location.pathname;
    const fullWebUrl = base + (params.toString() ? '?' + params.toString() : '');

    webInput.value = fullWebUrl;
  }

  /**
   * Reset all filters to default
   */
  resetFilters() {
    this.state.searchText = '';
    this.state.brandQuery = '';
    this.state.provinces = [];
    this.state.municipios = [];
    this.state.groupBy = 'none';
    this.state.only24h = false;
    this.state.onlyFavorites = false;
    this.state.maxPrice = null;
    this.state.maxDistance = null;
    this.state.sortBy = 'price_asc';
    this.state.tablePage = 1;

    const searchInput = document.getElementById('input-main-search');
    if (searchInput) searchInput.value = '';

    // Reset multi-select pickers
    ['province', 'municipio'].forEach(type => {
      const ps = this.pickers && this.pickers[type];
      if (!ps) return;
      this.setPickerValues(type, []);
      this.closePicker(type);
    });

    const groupSelect = document.getElementById('filter-group-by');
    if (groupSelect) groupSelect.value = 'none';

    const check24h = document.getElementById('filter-check-24h');
    if (check24h) check24h.checked = false;

    const sortSelect = document.getElementById('select-sort-order');
    if (sortSelect) sortSelect.value = 'price_asc';

    // Stop GPS tracking if it was running (also renables locked inputs)
    if (this.state.trackingActive) {
      this.stopTracking();
    }

    this.state.gpsRadius = parseInt(document.getElementById('gps-radius-slider')?.value || this.state.gpsRadius, 10);
    this.applyFilters(true);
  }

  /**
   * GPS live-tracking mode (toggle)
   * While active: filters by province/municipio/search are locked & ignored,
   * results are filtered by the configured radius around the current position
   * in real time (watchPosition) — designed to be used while driving.
   */
  requestUserLocation() {
    if (this.state.trackingActive) {
      this.stopTracking();
    } else {
      this.startTracking();
    }
  }

  startTracking() {
    const locBtn = document.getElementById('btn-get-location');

    if (!navigator.geolocation) {
      alert('Tu navegador no soporta geolocalización.');
      return;
    }

    this.state.trackingActive = true;
    this.state.maxDistance = this.state.gpsRadius;
    this._lastFilteredLocation = null;
    this._lastFilteredRadius = this.state.gpsRadius;

    // Lock & gray out manual filters while tracking
    this.setFiltersLocked(true);
    this.updateRadiusPanelVisibility(true);

    if (locBtn) {
      locBtn.classList.add('active');
      locBtn.innerHTML = '🛑 Dejar de seguir GPS';
    }

    this.state.watchId = navigator.geolocation.watchPosition(
      (pos) => this.onTrackingPosition(pos),
      (err) => {
        // Provide specific error messages for each GeolocationPositionError code
        const messages = {
          1: 'Permiso de ubicación denegado. Haz clic en el icono del candado en la barra de direcciones y permite el acceso a la ubicación.',
          2: 'No se pudo determinar tu posición. Comprueba que el GPS o la conexión a internet funcionan correctamente.',
          3: 'La solicitud de ubicación está tardando demasiado. Sigue intentando o ajusta el radio.'
        };
        const msg = messages[err.code] || `Error de geolocalización (código ${err.code}).`;
        alert('📍 ' + msg);
        console.warn('Geolocation error:', err.code, err.message);
        this.stopTracking();
      },
      { enableHighAccuracy: true, timeout: 21000, maximumAge: 3000 }
    );

    // Enable distance sort option while tracking
    const sortSelect = document.getElementById('select-sort-order');
    if (sortSelect) {
      const distOpt = sortSelect.querySelector('option[value="distance_asc"]');
      if (distOpt) distOpt.disabled = false;
    }
  }

  stopTracking() {
    if (this.state.watchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(this.state.watchId);
      this.state.watchId = null;
    }

    this.state.trackingActive = false;
    this.state.userLocation = null;
    this.state.maxDistance = null;
    this._lastFilteredLocation = null;
    this._lastFilteredRadius = null;

    this.setFiltersLocked(false);
    this.updateRadiusPanelVisibility(false);

    const locBtn = document.getElementById('btn-get-location');
    if (locBtn) {
      locBtn.classList.remove('active');
      locBtn.innerHTML = '📍 Mi ubicación';
    }

    this.map.removeUserLocation();

    // Disable distance sort option again
    const sortSelect = document.getElementById('select-sort-order');
    if (sortSelect) {
      const distOpt = sortSelect.querySelector('option[value="distance_asc"]');
      if (distOpt && this.state.sortBy === 'distance_asc') {
        this.state.sortBy = 'price_asc';
        sortSelect.value = 'price_asc';
      }
      if (distOpt) distOpt.disabled = true;
    }

    this.applyFilters(false);
  }

  /**
   * Real-time position callback: fires continuously while the user moves.
   * watchPosition (alta precisión) dispara varias veces por segundo; para no
   * re-filtrar y re-renderizar listas/mapa en cada tick —lo que en móvil
   * costaba rendimiento y destruía el panel de la estación abierta— solo se
   * vuelven a aplicar los filtros cuando la posición cambia de forma relevante
   * (~25 m) o cuando cambia el radio configurado.
   */
  onTrackingPosition(pos) {
    if (!this.state.trackingActive) return;

    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    this.state.userLocation = { lat: lat, lng: lng };

    // Draw user pulse + radius circle on map
    this.map.setUserLocation(lat, lng, this.state.maxDistance);

    // Follow the user if the map is currently visible
    if (this.map.map && (this.state.currentView === 'split' || this.state.currentView === 'map')) {
      try {
        const currentZoom = this.map.map.getZoom();
        const targetZoom = currentZoom < 11 ? 12 : currentZoom;
        this.map.map.setView([lat, lng], targetZoom);
      } catch (e) {
        console.warn('Map setView failed (map may not be rendered yet):', e);
      }
    }

    const prev = this._lastFilteredLocation;
    const radiusChanged = this._lastFilteredRadius !== this.state.maxDistance;
    const movedEnough = !prev ||
      this.api.calculateDistance(prev.lat, prev.lng, lat, lng) >= 0.025; // ~25 m

    if (movedEnough || radiusChanged) {
      this._lastFilteredLocation = { lat: lat, lng: lng };
      this._lastFilteredRadius = this.state.maxDistance;
      this.applyFilters(false);
    }
  }

  /**
   * Enable / disable (and gray out) the manual location filters while GPS tracking.
   */
  setFiltersLocked(locked) {
    const searchInput = document.getElementById('input-main-search');
    const provTrigger = document.getElementById('filter-province');
    const munTrigger = document.getElementById('filter-municipio');

    [searchInput, provTrigger, munTrigger].forEach(el => {
      if (!el) return;
      el.disabled = locked;
      el.classList.toggle('filter-locked', locked);
    });

    // Lock the search & clear controls inside the picker panels too
    ['province', 'municipio'].forEach(type => {
      const ps = this.pickers && this.pickers[type];
      if (!ps) return;
      if (locked) this.closePicker(type);
      if (ps.search) ps.search.disabled = locked;
      if (ps.clearBtn) ps.clearBtn.disabled = locked;
    });
  }

  /**
   * Show / hide the GPS radius slider panel.
   */
  updateRadiusPanelVisibility(visible) {
    const panel = document.getElementById('gps-radius-panel');
    if (!panel) return;

    panel.hidden = !visible;

    const slider = document.getElementById('gps-radius-slider');
    const valueInput = document.getElementById('gps-radius-value');
    if (slider && !visible) {
      slider.value = this.state.gpsRadius;
    }
    if (valueInput) {
      valueInput.value = this.state.gpsRadius;
    }
  }


  /**
   * Switch between views (Split, List, Tabla, Map)
   */
  switchView(viewName) {
    this.state.currentView = viewName;
    const appLayout = document.getElementById('app-main-layout');
    const viewButtons = document.querySelectorAll('.view-tab-btn');

    viewButtons.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    if (appLayout) {
      appLayout.setAttribute('data-view', viewName);
    }

    if (viewName === 'tabla') {
      this.renderDataTable();
    }

    // Invalidate map size on layout shift
    setTimeout(() => {
      this.map.invalidateSize();
    }, 150);

    this.updateUrlParams();
  }

  /**
   * Switch Dark / Light Theme
   */
  applyTheme(theme) {
    this.state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('miteco_theme', theme);

    const themeToggleBtn = document.getElementById('btn-theme-toggle');
    if (themeToggleBtn) {
      themeToggleBtn.innerHTML = theme === 'dark' ? '☀️ Modo Claro' : '🌙 Modo Oscuro';
    }
  }

  /**
   * Visual Style Selector (🎨 in the header).
   * Reads the css/themes.js manifest (window.AVAILABLE_THEMES); each entry
   * is a full .css file inside css/. Choice is persisted in localStorage,
   * exactly like the dark/light mode toggle.
   */
  initStyleSelector() {
    const select = document.getElementById('style-selector');
    if (!select) return;

    const themes = window.AVAILABLE_THEMES || [
      { id: 'default', name: 'Clásico', file: 'default.css' }
    ];

    select.innerHTML = themes
      .map(t => `<option value="${t.id}">🎨 ${t.name}</option>`)
      .join('');

    // Restore the saved style (fall back to the first manifest entry)
    const saved = localStorage.getItem('miteco_style');
    const chosen = themes.some(t => t.id === saved) ? saved : themes[0].id;
    select.value = chosen;
    this.applyStyleTheme(chosen, themes);

    select.onchange = () => this.applyStyleTheme(select.value, themes);
  }

  /**
   * Swap the app stylesheet and remember the choice.
   */
  applyStyleTheme(styleId, themes) {
    const list = themes || window.AVAILABLE_THEMES || [];
    const theme = list.find(t => t.id === styleId) || { file: 'default.css' };

    const link = document.getElementById('app-style-link');
    if (link) link.href = 'css/' + theme.file;

    try {
      localStorage.setItem('miteco_style', styleId);
    } catch (e) {
      console.warn('Could not save visual style preference', e);
    }
  }

  /**
   * Build URL Search Params object
   */
  buildUrlSearchParams() {
    const params = new URLSearchParams();
    if (this.state.fuelType !== 'gasolina95') params.set('combustible', this.state.fuelType);
    if (this.state.provinces.length) params.set('provincia', this.state.provinces.join('|'));
    if (this.state.municipios.length) params.set('municipio', this.state.municipios.join('|'));
    if (this.state.searchText) params.set('buscar', this.state.searchText);
    if (this.state.brandQuery) params.set('rotulo', this.state.brandQuery);
    if (this.state.groupBy !== 'none') params.set('agrupar', this.state.groupBy);
    if (this.state.sortBy !== 'price_asc') params.set('orden', this.state.sortBy);
    if (this.state.currentView !== 'split') params.set('vista', this.state.currentView);
    return params;
  }

  /**
   * Synchronize URL parameters
   */
  updateUrlParams() {
    const params = this.buildUrlSearchParams();
    const newUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '');
    window.history.replaceState({}, '', newUrl);
  }

  /**
   * Read URL parameters on start
   */
  readUrlParams() {
    const params = new URLSearchParams(window.location.search);

    const fuelParam = params.get('combustible') || params.get('fuel');
    if (fuelParam && window.FUEL_TYPES[fuelParam]) {
      this.state.fuelType = fuelParam;
      document.querySelectorAll('.fuel-pill-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.fuel === fuelParam);
      });
    }

    // Provincia / municipio: values separated with "|", e.g.
    //   ?provincia=BARCELONA&municipio=MANLLEU|GIRONA ;
    // A single value also works (backwards compatible with old URLs).
    const provParam = params.get('provincia');
    if (provParam) {
      this.state.provinces = provParam.split('|').map(v => v.trim()).filter(Boolean);
    }
    const munParam = params.get('municipio') || params.get('city');
    if (munParam) {
      this.state.municipios = munParam.split('|').map(v => v.trim()).filter(Boolean);
    }
    if (params.get('buscar') || params.get('q')) this.state.searchText = params.get('buscar') || params.get('q');
    if (params.get('rotulo') || params.get('brand') || params.get('marca')) this.state.brandQuery = params.get('rotulo') || params.get('brand') || params.get('marca');
    if (params.get('agrupar') || params.get('group')) this.state.groupBy = params.get('agrupar') || params.get('group');
    if (params.get('orden') || params.get('sort')) this.state.sortBy = params.get('orden') || params.get('sort');
    if (params.get('vista') || params.get('view')) this.state.currentView = params.get('vista') || params.get('view');
  }

  /**
   * Favorites count & refresh
   */
  onFavoritesChanged() {
    const favCountEl = document.getElementById('fav-counter-badge');
    if (favCountEl) {
      favCountEl.textContent = this.favorites.getFavoritesCount();
    }
    if (this.state.onlyFavorites) {
      this.applyFilters(false);
    }
  }

  /**
   * Bind DOM Events
   */
  bindEvents() {
    // Fuel selector tabs
    const fuelTabs = document.querySelectorAll('.fuel-pill-btn');
    fuelTabs.forEach(tab => {
      tab.onclick = () => {
        fuelTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        this.state.fuelType = tab.dataset.fuel;
        this.applyFilters(false);
      };
    });

    // Search bar debounce
    const searchInput = document.getElementById('input-main-search');
    if (searchInput) {
      if (this.state.searchText) searchInput.value = this.state.searchText;
      searchInput.addEventListener('input', (e) => {
        clearTimeout(this.searchDebounceTimer);
        this.searchDebounceTimer = setTimeout(() => {
          this.state.searchText = e.target.value;
          this.state.tablePage = 1;
          this.applyFilters(true);
        }, 250);
      });
    }

    // Multi-select pickers: close on outside click or Escape
    document.addEventListener('click', (e) => {
      if (!this.pickers) return;
      Object.entries(this.pickers).forEach(([type, ps]) => {
        if (ps.root && !ps.root.contains(e.target)) {
          this.closePicker(type);
        }
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.pickers) {
        this.closeAllPickers();
      }
    });

    // Group By dropdown
    const groupSelect = document.getElementById('filter-group-by');
    if (groupSelect) {
      if (this.state.groupBy) groupSelect.value = this.state.groupBy;
      groupSelect.addEventListener('change', (e) => {
        this.state.groupBy = e.target.value;
        this.state.tablePage = 1;
        this.applyFilters(false);
      });
    }

    // Sort order
    const sortSelect = document.getElementById('select-sort-order');
    if (sortSelect) {
      if (this.state.sortBy) sortSelect.value = this.state.sortBy;
      sortSelect.addEventListener('change', (e) => {
        this.state.sortBy = e.target.value;
        this.applyFilters(false);
      });
    }

    // List (cards) pagination: change page / page size / lazy mode
    const listPrev = document.getElementById('btn-list-prev');
    if (listPrev) {
      listPrev.onclick = () => {
        if (this.state.listPage > 1) {
          this.state.listPage--;
          this.renderListPage();
          listContainerTop();
        }
      };
    }

    const listNext = document.getElementById('btn-list-next');
    if (listNext) {
      listNext.onclick = () => {
        this.state.listPage++;
        this.renderListPage();
        listContainerTop();
      };
    }

    const listSizeSelect = document.getElementById('list-page-size');
    if (listSizeSelect) {
      listSizeSelect.value = this.state.listLazyAll ? 'lazy' : String(this.state.listPageSize);
      listSizeSelect.addEventListener('change', () => {
        const val = listSizeSelect.value;
        if (val === 'lazy') {
          this.state.listLazyAll = true;
          this.state.listShownCount = this.state.listPageSize;
        } else {
          this.state.listLazyAll = false;
          this.state.listPageSize = parseInt(val, 10) || 30;
          this.state.listPage = 1;
        }
        this.renderListPage();
        listContainerTop();
      });
    }

    // Scroll the cards list into view after a manual page change
    function listContainerTop() {
      const list = document.getElementById('stations-cards-list');
      if (list) list.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // Table header sort clicks
    document.querySelectorAll('.th-sortable').forEach(th => {
      th.onclick = () => {
        const sortKey = th.dataset.sort;
        if (sortKey === 'price') {
          this.state.sortBy = this.state.sortBy === 'price_asc' ? 'price_desc' : 'price_asc';
        } else if (sortKey === 'rotulo') {
          this.state.sortBy = 'rotulo_asc';
        } else if (sortKey === 'municipio') {
          this.state.sortBy = 'municipio_asc';
        } else if (sortKey === 'dist') {
          this.state.sortBy = 'distance_asc';
        } else if (sortKey === 'rank') {
          this.state.sortBy = 'price_asc';
        }
        if (sortSelect) sortSelect.value = this.state.sortBy;
        this.applyFilters(false);
      };
    });

    // Pagination buttons
    const prevBtn = document.getElementById('btn-page-prev');
    if (prevBtn) {
      prevBtn.onclick = () => {
        if (this.state.tablePage > 1) {
          this.state.tablePage--;
          this.renderDataTable();
        }
      };
    }

    const nextBtn = document.getElementById('btn-page-next');
    if (nextBtn) {
      nextBtn.onclick = () => {
        this.state.tablePage++;
        this.renderDataTable();
      };
    }

    // View switch tabs
    document.querySelectorAll('.view-tab-btn').forEach(btn => {
      btn.onclick = () => this.switchView(btn.dataset.view);
    });

    // Theme Toggle
    const themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
      themeBtn.onclick = () => {
        this.applyTheme(this.state.theme === 'dark' ? 'light' : 'dark');
      };
    }

    // Force Refresh Button
    const refreshBtn = document.getElementById('btn-refresh-data');
    if (refreshBtn) {
      refreshBtn.onclick = () => this.loadData(true);
    }

    // Geolocation Button (toggles real-time GPS tracking mode)
    const locBtn = document.getElementById('btn-get-location');
    if (locBtn) {
      locBtn.onclick = () => this.requestUserLocation();
    }

    // GPS Radius Slider + editable km box (while tracking mode is active)
    const radiusSlider = document.getElementById('gps-radius-slider');
    const radiusValueInput = document.getElementById('gps-radius-value');

    const applyRadius = (val) => {
      // Clamp to validated bounds 1..50
      if (isNaN(val) || val < 1) val = 1;
      if (val > 50) val = 50;

      this.state.gpsRadius = val;

      if (radiusSlider) radiusSlider.value = val;
      if (radiusValueInput) radiusValueInput.value = val;

      // Live re-filter with the new radius if tracking is running
      if (this.state.trackingActive) {
        this.state.maxDistance = val;
        if (this.state.userLocation) {
          this.map.setUserLocation(this.state.userLocation.lat, this.state.userLocation.lng, val);
        }
        this.applyFilters(false);
      }
    };

    if (radiusSlider) {
      radiusSlider.value = this.state.gpsRadius;
      radiusSlider.addEventListener('input', (e) => {
        applyRadius(parseInt(e.target.value, 10));
      });
    }

    if (radiusValueInput) {
      radiusValueInput.value = this.state.gpsRadius;

      // Manual numeric entry: press Enter or leave the field to apply
      radiusValueInput.addEventListener('change', () => {
        applyRadius(parseInt(radiusValueInput.value, 10));
      });
      // Strip invalid characters on the fly
      radiusValueInput.addEventListener('input', () => {
        radiusValueInput.value = radiusValueInput.value.replace(/[^0-9]/g, '');
      });
    }

    // Mobile: collapse / expand the map pane
    const mapToggleBtn = document.getElementById('btn-toggle-map');
    if (mapToggleBtn) {
      mapToggleBtn.onclick = () => {
        const pane = mapToggleBtn.closest('.map-pane-container');
        if (!pane) return;

        const nowCollapsed = pane.classList.toggle('map-collapsed');
        const labelSpan = mapToggleBtn.querySelector('span');
        if (labelSpan) {
          labelSpan.textContent = nowCollapsed ? 'Mostrar mapa' : 'Ocultar mapa';
        }

        // Give the CSS transition a moment, then recalculate the map canvas
        setTimeout(() => this.map.invalidateSize(), 250);
      };
    }

    // Favorites Filter Button
    const favTabBtn = document.getElementById('btn-filter-favorites');
    if (favTabBtn) {
      favTabBtn.onclick = () => {
        this.state.onlyFavorites = !this.state.onlyFavorites;
        favTabBtn.classList.toggle('active', this.state.onlyFavorites);
        this.applyFilters(false);
      };
    }

    // API / Share Modal Open & Close
    const openApiModalBtn = document.getElementById('btn-open-api-modal');
    if (openApiModalBtn) openApiModalBtn.onclick = () => this.openApiModal();

    const apiModal = document.getElementById('api-share-modal');
    const apiModalClose = document.getElementById('api-modal-close-btn');
    if (apiModalClose && apiModal) {
      apiModalClose.onclick = () => apiModal.classList.add('hidden');
      apiModal.onclick = (e) => {
        if (e.target === apiModal) apiModal.classList.add('hidden');
      };
    }

    // Copy Button inside Share Modal
    const copyWebBtn = document.getElementById('btn-copy-web-url');
    if (copyWebBtn) {
      copyWebBtn.onclick = () => {
        const input = document.getElementById('input-shareable-web-url');
        if (input) {
          navigator.clipboard.writeText(input.value);
          copyWebBtn.textContent = '✓ ¡Copiado!';
          setTimeout(() => copyWebBtn.textContent = '📋 Copiar Enlace', 2000);
        }
      };
    }

    // Modal Close
    const modal = document.getElementById('station-detail-modal');
    const modalClose = document.getElementById('modal-close-btn');
    if (modalClose && modal) {
      modalClose.onclick = () => modal.classList.add('hidden');
      modal.onclick = (e) => {
        if (e.target === modal) modal.classList.add('hidden');
      };
    }
  }
}

// Instantiate and start on load
window.addEventListener('DOMContentLoaded', () => {
  window.app = new AppController();
  window.app.init();
});
