/**
 * Fuel Prices - Main Application Controller
 * =========================================
 * Manages UI interactions, live search debounce, filters, grouping, country
 * switching, i18n language switching, the data table with pagination,
 * favorites, theme persistence and URL state synchronization. All user-facing
 * strings are resolved through I18N (js/i18n.js).
 */

function FavoritesManager() {
  this.STORAGE_KEY = 'fuel_favorite_station_ids';
  this.favoriteIds = this.loadFavorites();
}

FavoritesManager.prototype = {
  loadFavorites: function () {
    try {
      var data = localStorage.getItem(this.STORAGE_KEY);
      if (!data && window.DEFAULT_COUNTRY) {
        // Legacy key from the Spain-only era
        data = localStorage.getItem('miteco_favorite_station_ids');
      }
      return data ? JSON.parse(data) : [];
    } catch (e) {
      return [];
    }
  },
  saveFavorites: function () {
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.favoriteIds));
    } catch (e) {
      console.warn(window.I18N ? window.I18N.t('console.favError') : 'Could not save favorites', e);
    }
  },
  isFavorite: function (stationId) { return this.favoriteIds.indexOf(stationId) !== -1; },
  toggleFavorite: function (stationId) {
    if (this.isFavorite(stationId)) {
      this.favoriteIds = this.favoriteIds.filter(function (id) { return id !== stationId; });
      this.saveFavorites();
      return false;
    }
    this.favoriteIds.push(stationId);
    this.saveFavorites();
    return true;
  },
  getFavoritesCount: function () { return this.favoriteIds.length; }
};

function AppController() {
  var self = this;
  self.I = window.I18N;
  self.api = window.fuelDataAPI;
  self.map = window.fuelMap;
  self.analytics = window.fuelAnalytics;
  self.favorites = new FavoritesManager();
  window.favoritesManager = self.favorites;

  var savedCountry = localStorage.getItem('fuel_country');
  var country = (function () {
    // URL parameter wins over the saved preference; both must be supported
    var params = new URLSearchParams(window.location.search);
    var fromUrl = params.get('pais') || params.get('country');
    if (fromUrl && window.COUNTRY_REGISTRY.has(fromUrl.toUpperCase())) return fromUrl.toUpperCase();
    if (savedCountry && window.COUNTRY_REGISTRY.has(savedCountry)) return savedCountry;
    return window.DEFAULT_COUNTRY;
  })();

  // App State
  self.state = {
    country: country,
    fuelType: window.COUNTRY_REGISTRY.get(country).defaultFuel,
    searchText: '',
    brandQuery: '',
    provinces: [],   // multi-select: list of province/region names
    municipios: [],  // multi-select: list of municipality/city names
    groupBy: 'none', // 'none', 'municipio', 'rotulo', 'provincia'
    only24h: false,
    onlyFavorites: false,
    maxPrice: null,
    maxDistance: null,
    sortBy: 'price_asc',
    currentView: 'split', // 'split', 'list', 'tabla', 'map'
    userLocation: null,   // { lat, lng }
    theme: localStorage.getItem('fuel_theme') || localStorage.getItem('miteco_theme') || document.documentElement.getAttribute('data-theme') || 'dark',
    tablePage: 1,
    tablePageSize: 50,
    listPage: 1,
    listPageSize: 30,
    listLazyAll: false,
    listShownCount: 30,
    trackingActive: false,
    watchId: null,
    gpsRadius: 10
  };

  self.currentDataset = null;
  self.searchDebounceTimer = null;
  self.collapsedGroups = new Set();
  self.pickers = null; // province / municipality multi-select pickers
}

AppController.prototype = {

  /**
   * Initialize the application
   */
  init: function () {
    var self = this;
    self.readUrlParams();
    self.applyTheme(self.state.theme);
    self.initStyleSelector();
    self.initLanguageSelector();
    self.initCountrySelector();
    self.renderFuelPills();
    self.bindEvents();
    self.setupPickers();

    // Init the map centered on the active country
    var country = window.COUNTRY_REGISTRY.get(self.state.country);
    self.map.init(country.mapCenter, country.mapZoom);

    // Start loading data
    self.loadData(false);
  },

  /** Language selector state + change handler */
  initLanguageSelector: function () {
    var self = this;
    var select = document.getElementById('lang-selector');
    if (!select) return;
    select.value = self.I.lang;
    select.onchange = function () {
      self.I.setLanguage(select.value);
    };
  },

  /** Country selector: populate, set value, handle changes */
  initCountrySelector: function () {
    var self = this;
    var select = document.getElementById('country-selector');
    if (!select) return;

    select.innerHTML = window.COUNTRY_REGISTRY.list().map(function (id) {
      var c = window.COUNTRY_REGISTRY.get(id);
      return '<option value="' + id + '">' + self.I.t(c.nameKey) + '</option>';
    }).join('');
    select.value = self.state.country;

    select.onchange = function () {
      self.switchCountry(select.value);
    };
  },

  /**
   * Switch the active country: resets country-specific state (fuel selection,
   * location filters, GPS) and reloads the dataset from the sources of the
   * new country (each country has its own cache entry).
   */
  switchCountry: function (countryId) {
    var self = this;
    if (!window.COUNTRY_REGISTRY.has(countryId) || countryId === self.state.country) return;

    self.state.country = countryId;
    try { localStorage.setItem('fuel_country', countryId); } catch (e) { /* ignore */ }

    var country = window.COUNTRY_REGISTRY.get(countryId);

    // Reset country-specific filters and GPS
    if (self.state.trackingActive) self.stopTracking();
    self.state.fuelType = country.defaultFuel;
    self.state.provinces = [];
    self.state.municipios = [];
    self.state.searchText = '';
    self.state.brandQuery = '';
    self.state.tablePage = 1;
    self.state.listPage = 1;
    var searchInput = document.getElementById('input-main-search');
    if (searchInput) searchInput.value = '';
    ['province', 'municipio'].forEach(function (type) {
      var ps = self.pickers && self.pickers[type];
      if (!ps) return;
      self.setPickerValues(type, []);
      self.closePicker(type);
      self.updatePickerTrigger(type);
    });

    // Re-render the fuel pills for the country and recentre the map
    self.renderFuelPills();
    self.map.setCountryView(country.mapCenter, country.mapZoom);

    // Reload the dataset (forced: different sources and cache entry)
    self.loadData(true);
  },

  /**
   * Render the fuel selector pills for the active country and rebind clicks.
   */
  renderFuelPills: function () {
    var self = this;
    var wrapper = document.getElementById('fuels-scroll-wrapper');
    if (!wrapper) return;

    var country = window.COUNTRY_REGISTRY.get(self.state.country);
    // If the stored fuel is not offered in this country, fall back
    if (!window.COUNTRY_REGISTRY.supportsFuel(self.state.country, self.state.fuelType)) {
      self.state.fuelType = country.defaultFuel;
    }

    wrapper.innerHTML = country.fuels.map(function (fuelKey) {
      var active = fuelKey === self.state.fuelType ? ' active' : '';
      return '<button class="fuel-pill-btn' + active + '" data-fuel="' + fuelKey + '">' +
        '<span class="fuel-pill-dot" style="background: ' + window.FUEL_TYPES[fuelKey].color + ';"></span>' +
        escapeHtml(self.I.fuelName(fuelKey)) +
        '</button>';
    }).join('');

    // Rebind the click handlers for the fresh pills
    wrapper.querySelectorAll('.fuel-pill-btn').forEach(function (tab) {
      tab.onclick = function () {
        wrapper.querySelectorAll('.fuel-pill-btn').forEach(function (t) { t.classList.remove('active'); });
        tab.classList.add('active');
        self.state.fuelType = tab.dataset.fuel;
        self.applyFilters(false);
      };
    });
  },

  /**
   * I18N hook: called after the language changes. Re-renders every dynamic
   * (JS-generated) string; static markup is already handled by I18N.apply().
   */
  onLanguageChanged: function () {
    var self = this;
    self.renderFuelPills();
    if (self.pickers) {
      ['province', 'municipio'].forEach(function (type) {
        self.updatePickerTrigger(type);
        self.renderPickerOptions(type);
      });
    }
    if (self.currentDataset) {
      self.renderListPage();
      self.renderDataTable();
      self.applyFilters(false);
    } else {
      self.renderListPage();
    }
  },

  /**
   * Load data from the API with the interactive loading screen
   */
  loadData: function (forceRefresh) {
    var self = this;
    forceRefresh = !!forceRefresh;
    var I = self.I;
    var loadingOverlay = document.getElementById('loading-overlay');
    var loadingStatus = document.getElementById('loading-status-text');
    var loadingBar = document.getElementById('loading-progress-fill');
    var lastUpdateBadge = document.getElementById('last-update-time');

    if (loadingOverlay) loadingOverlay.classList.remove('hidden');

    self.api.fetchFuelData(function (progress) {
      if (loadingStatus) loadingStatus.textContent = progress.message;
      if (loadingBar) {
        if (progress.stage === 'cache_check') loadingBar.style.width = '20%';
        if (progress.stage === 'fetching') loadingBar.style.width = '55%';
        if (progress.stage === 'processing') loadingBar.style.width = '85%';
        if (progress.stage === 'ready') loadingBar.style.width = '100%';
      }
    }, forceRefresh, self.state.country).then(function () {
      // Populate the province & municipality multi-select pickers
      self.populateLocationPickers();

      // Update the "updated at" badge
      if (lastUpdateBadge && self.api.lastUpdated) {
        var timeStr = self.api.lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        var dateStr = self.api.lastUpdated.toLocaleDateString([], { day: '2-digit', month: '2-digit' });
        lastUpdateBadge.textContent = dateStr + ' ' + timeStr;
      }

      // Initial filter apply
      self.applyFilters(true);

      // Hide the overlay
      setTimeout(function () {
        if (loadingOverlay) loadingOverlay.classList.add('hidden');
      }, 350);
    }).catch(function (err) {
      console.error('Fatal fetch error:', err);
      if (loadingStatus) {
        loadingStatus.innerHTML =
          '<span class="error-text">' + escapeHtml(I.t('loading.failed', { message: err.message })) + '</span><br>' +
          '<button id="btn-retry-load" class="btn btn-sm btn-primary mt-2">' + escapeHtml(I.t('loading.retry')) + '</button>';
        var btnRetry = document.getElementById('btn-retry-load');
        if (btnRetry) btnRetry.onclick = function () { self.loadData(true); };
      }
    });
  },

  /**
   * Apply filters and update every view
   */
  applyFilters: function (autoFitMap) {
    var self = this;
    var I = self.I;
    // While GPS live-tracking is active, manual location filters are
    // visually grayed out AND ignored: position + radius rule everything.
    var tracking = self.state.trackingActive;

    var criteria = {
      fuelType: self.state.fuelType,
      searchText: tracking ? '' : self.state.searchText,
      brandQuery: tracking ? '' : self.state.brandQuery,
      province: tracking ? [] : self.state.provinces,
      municipio: tracking ? [] : self.state.municipios,
      groupBy: self.state.groupBy,
      only24h: self.state.only24h,
      onlyFavorites: self.state.onlyFavorites,
      maxPrice: self.state.maxPrice,
      maxDistance: self.state.maxDistance,
      userLocation: self.state.userLocation,
      sortBy: self.state.sortBy,
      limit: 0, // no limit: full in-memory rendering and table pagination
      favoriteIds: self.favorites.favoriteIds
    };

    var dataset = self.api.filterStations(criteria);
    self.currentDataset = dataset;

    // Reset list pagination so every new search/profile starts from the top
    self.state.listPage = 1;
    self.state.listShownCount = self.state.listPageSize;

    // Update the stations list UI (pagination & lazy loading handled inside)
    self.renderStationsList(dataset.allStationsForMap, dataset.fuelTypeInfo, dataset.stats);

    // Update the table UI
    self.renderDataTable();

    // Update map markers
    self.map.renderStations(dataset.allStationsForMap, dataset.fuelTypeInfo, dataset.stats, autoFitMap);

    // Update analytics & stat cards
    var cheapest = dataset.allStationsForMap.length > 0 ? dataset.allStationsForMap[0] : null;
    self.analytics.updateStatsCards(dataset.stats, dataset.fuelTypeInfo, cheapest);
    self.analytics.renderHistogram(dataset.allStationsForMap, dataset.stats, dataset.fuelTypeInfo);

    // Update counter badges
    var totalCountBadge = document.getElementById('results-count-badge');
    if (totalCountBadge) {
      totalCountBadge.textContent = I.t('results.header', { n: dataset.totalMatches.toLocaleString() });
    }

    var tableCounter = document.getElementById('table-results-counter');
    if (tableCounter) {
      tableCounter.textContent = I.t('table.counter', { n: dataset.totalMatches.toLocaleString() });
    }

    var groupStatusBadge = document.getElementById('table-group-status-badge');
    if (groupStatusBadge) {
      var n = dataset.groupedData ? dataset.groupedData.length : 0;
      if (self.state.groupBy === 'none') groupStatusBadge.textContent = I.t('table.groupNone');
      else if (self.state.groupBy === 'municipio') groupStatusBadge.textContent = I.t('table.groupMunicipalities', { n: n });
      else if (self.state.groupBy === 'rotulo') groupStatusBadge.textContent = I.t('table.groupBrands', { n: n });
      else if (self.state.groupBy === 'provincia') groupStatusBadge.textContent = I.t('table.groupProvinces', { n: n });
    }

    // Update URL query parameters
    self.updateUrlParams();

    // Update the share modal URL if open
    self.updateApiModalContent();
  },

  /**
   * Render the station cards in the list container.
   * Supports two modes:
   *  - Pager: show listPageSize cards per page, navigate with ◀ ▶ buttons.
   *  - Lazy ("All"): render a first chunk, then automatically append the
   *    next chunk each time the user reaches the bottom of the list.
   */
  renderStationsList: function (stations, fuelTypeInfo, stats) {
    var self = this;
    var I = self.I;
    var listContainer = document.getElementById('stations-cards-list');
    var pagBar = document.getElementById('list-pagination-bar');
    if (!listContainer) return;

    if (!stations || stations.length === 0) {
      listContainer.innerHTML =
        '<div class="empty-state-card">' +
          '<div class="empty-icon">⛽</div>' +
          '<h3>' + escapeHtml(I.t('list.empty.title')) + '</h3>' +
          '<p>' + escapeHtml(I.t('list.empty.body')) + '</p>' +
          '<button id="btn-reset-filters" class="btn btn-sm btn-outline">' + escapeHtml(I.t('list.reset')) + '</button>' +
        '</div>';
      var btnReset = document.getElementById('btn-reset-filters');
      if (btnReset) btnReset.onclick = function () { self.resetFilters(); };
      if (pagBar) pagBar.hidden = true;
      return;
    }

    if (pagBar) pagBar.hidden = false;

    var total = stations.length;
    var pageSize = self.state.listPageSize || 30;
    var lazy = self.state.listLazyAll;

    // Determine which window of stations is currently rendered
    var startIndex = 0;
    var shownCount = total;
    var totalPages = 1;
    if (lazy) {
      self.state.listShownCount = self.state.listShownCount || pageSize;
      shownCount = Math.min(self.state.listShownCount, total);
    } else {
      totalPages = Math.ceil(total / pageSize) || 1;
      if (self.state.listPage > totalPages) self.state.listPage = totalPages;
      if (self.state.listPage < 1) self.state.listPage = 1;
      startIndex = (self.state.listPage - 1) * pageSize;
      shownCount = Math.min(startIndex + pageSize, total) - startIndex;
    }
    var visible = stations.slice(startIndex, startIndex + shownCount);

    var html = '';
    visible.forEach(function (s, idx) {
      var rank = startIndex + idx;
      var isFav = self.favorites.isFavorite(s.id);
      var tier = self.map.getPriceTier(s.currentPrice, stats);
      var tierBadge = tier === 'cheap'
        ? '<span class="badge-tier tier-cheap">' + escapeHtml(I.t('card.badgeCheap')) + '</span>'
        : (tier === 'expensive' ? '<span class="badge-tier tier-expensive">' + escapeHtml(I.t('card.badgeExpensive')) + '</span>' : '');

      var isTopRank = rank === 0
        ? '<span class="badge-rank rank-1">' + escapeHtml(I.t('card.rank1')) + '</span>'
        : (rank < 3 ? '<span class="badge-rank">' + escapeHtml(I.t('card.badgeRank', { n: rank + 1 })) + '</span>' : '');

      var hoursTag = escapeHtml(s.horario || I.t('card.noHours'));

      html +=
        '<article class="station-card ' + (isFav ? 'is-favorite' : '') + '" data-id="' + escapeHtml(s.id) + '" data-lat="' + s.lat + '" data-lng="' + s.lng + '">' +
          '<div class="card-top-row">' +
            '<div class="card-brand-group">' +
              '<span class="card-brand-name">' + escapeHtml(s.rotulo) + '</span>' +
              isTopRank + tierBadge +
            '</div>' +
            '<button class="card-fav-btn ' + (isFav ? 'active' : '') + '" data-id="' + escapeHtml(s.id) + '">' + (isFav ? '★' : '☆') + '</button>' +
          '</div>' +
          '<div class="card-main-content">' +
            '<div class="card-address-block">' +
              '<div class="card-address">' + escapeHtml(s.direccion) + '</div>' +
              '<div class="card-location">' + escapeHtml(s.municipio) + ' <span class="loc-prov">(' + escapeHtml(s.provincia) + ')</span></div>' +
              '<div class="card-meta-tags">' +
                '<span class="card-tag ' + (s.is24h ? 'tag-24h' : '') + '">🕒 ' + hoursTag + '</span>' +
                (s.distance !== null ? '<span class="card-tag tag-distance">📍 ' + s.distance + ' ' + escapeHtml(I.t('distance.kmAway')) + '</span>' : '') +
              '</div>' +
            '</div>' +
            '<div class="card-price-hero">' +
              '<div class="price-val">' + s.currentPrice.toFixed(3) + ' <span class="price-unit">€/L</span></div>' +
              '<div class="price-fuel-name">' + escapeHtml(I.fuelShortName(fuelTypeInfo.id)) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="card-footer-actions">' +
            '<button class="btn-card-action btn-view-map" data-id="' + escapeHtml(s.id) + '">' +
              '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon></svg>' +
              escapeHtml(I.t('card.viewMap')) +
            '</button>' +
            '<button class="btn-card-action btn-show-details" data-id="' + escapeHtml(s.id) + '">' +
              '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>' +
              escapeHtml(I.t('card.allPrices')) +
            '</button>' +
            '<a href="https://www.google.com/maps/dir/?api=1&destination=' + s.lat + ',' + s.lng + '" target="_blank" rel="noopener noreferrer" class="btn-card-action btn-navigate">' +
              '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polygon points="3 11 22 2 13 21 11 13 3 11"></polygon></svg>' +
              escapeHtml(I.t('card.navigate')) +
            '</a>' +
          '</div>' +
        '</article>';
    });

    // Lazy mode: sentinel row at the bottom announcing the next chunk
    if (lazy && shownCount < total) {
      html += '<div id="list-load-sentinel" class="list-lazy-sentinel">' + escapeHtml(I.t('list.sentinel', { shown: shownCount.toLocaleString(), total: total.toLocaleString() })) + '</div>';
    }

    listContainer.innerHTML = html;

    // Update the list pagination controls
    self.updateListPaginationUI(total, startIndex, shownCount, totalPages, lazy);

    // Attach card event listeners
    listContainer.querySelectorAll('.card-fav-btn').forEach(function (btn) {
      btn.onclick = function (e) {
        e.stopPropagation();
        var id = btn.dataset.id;
        var nowFav = self.favorites.toggleFavorite(id);
        btn.innerHTML = nowFav ? '★' : '☆';
        btn.classList.toggle('active', nowFav);
        self.onFavoritesChanged();
      };
    });

    listContainer.querySelectorAll('.btn-view-map').forEach(function (btn) {
      btn.onclick = function (e) {
        e.stopPropagation();
        var id = btn.dataset.id;
        var st = self.api.processedStations.find(function (x) { return x.id === id; });
        if (st) {
          if (self.state.currentView !== 'split') self.switchView('split');
          self.map.flyToStation(st);
        }
      };
    });

    listContainer.querySelectorAll('.btn-show-details').forEach(function (btn) {
      btn.onclick = function (e) {
        e.stopPropagation();
        var id = btn.dataset.id;
        var st = self.api.processedStations.find(function (x) { return x.id === id; });
        if (st) self.openStationModal(st);
      };
    });

    // Lazy mode: observe the sentinel row — when it becomes visible (user
    // reached the bottom) append the next chunk of cards.
    if (lazy && shownCount < total) {
      var sentinel = document.getElementById('list-load-sentinel');
      if (sentinel && 'IntersectionObserver' in window) {
        var io = new IntersectionObserver(function (entries) {
          if (entries.some(function (en) { return en.isIntersecting; })) {
            io.disconnect();
            self.state.listShownCount = shownCount + pageSize;
            self.renderListPage();
          }
        }, { rootMargin: '160px' });
        io.observe(sentinel);
      } else if (sentinel) {
        // Fallback for very old browsers: manual button
        sentinel.textContent = I.t('list.loadMore');
        sentinel.classList.add('clickable');
        sentinel.onclick = function () {
          self.state.listShownCount = shownCount + pageSize;
          self.renderListPage();
        };
      }
    }
  },

  /**
   * Refresh only the cards list (pager navigation / lazy append) from the
   * already-filtered dataset, without re-filtering.
   */
  renderListPage: function () {
    if (!this.currentDataset) return;
    this.renderStationsList(
      this.currentDataset.allStationsForMap,
      this.currentDataset.fuelTypeInfo,
      this.currentDataset.stats
    );
  },

  /**
   * Update the pagination bar under the cards list.
   */
  updateListPaginationUI: function (total, startIndex, shownCount, totalPages, lazy) {
    var self = this;
    var I = self.I;
    var info = document.getElementById('list-count-info');
    var indicator = document.getElementById('list-page-indicator');
    var prevBtn = document.getElementById('btn-list-prev');
    var nextBtn = document.getElementById('btn-list-next');

    if (prevBtn) prevBtn.style.display = lazy ? 'none' : '';
    if (nextBtn) nextBtn.style.display = lazy ? 'none' : '';

    if (info) {
      info.textContent = lazy
        ? I.t('list.countLazy', { shown: shownCount.toLocaleString(), total: total.toLocaleString() })
        : I.t('list.countPager', { from: (startIndex + 1).toLocaleString(), to: (startIndex + shownCount).toLocaleString(), total: total.toLocaleString() });
    }

    if (indicator) {
      indicator.textContent = lazy
        ? I.t('list.indicatorLazy')
        : I.t('list.indicatorPager', { page: self.state.listPage, total: totalPages });
    }

    if (!lazy) {
      if (prevBtn) prevBtn.disabled = self.state.listPage <= 1;
      if (nextBtn) nextBtn.disabled = self.state.listPage >= totalPages;
    }
  },

  /**
   * Render the data table with grouping & pagination support
   */
  renderDataTable: function () {
    var self = this;
    var I = self.I;
    var tbody = document.getElementById('table-stations-body');
    if (!tbody || !self.currentDataset) return;

    var dataset = self.currentDataset;
    var isGrouped = self.state.groupBy !== 'none' && dataset.groupedData;

    if (dataset.totalMatches === 0) {
      tbody.innerHTML =
        '<tr><td colspan="9" style="text-align: center; padding: 2.5rem 1rem; color: var(--text-muted);">' +
        escapeHtml(I.t('table.empty')) +
        '</td></tr>';
      self.updatePaginationUI(0, 0, 0);
      return;
    }

    var html = '';

    if (isGrouped) {
      // Grouped table
      dataset.groupedData.forEach(function (group) {
        var isCollapsed = self.collapsedGroups.has(group.groupKey);
        html +=
          '<tr class="table-group-header-row ' + (isCollapsed ? 'group-collapsed' : '') + '" data-group="' + escapeHtml(group.groupKey) + '">' +
            '<td colspan="9">' +
              '<div class="group-header-content">' +
                '<div class="group-title-left">' +
                  '<span class="group-toggle-icon">▼</span>' +
                  '<strong>' + escapeHtml(group.groupKey) + '</strong>' +
                  '<span class="group-stat-pill">' + escapeHtml(I.t('table.stations', { n: group.count })) + '</span>' +
                '</div>' +
                '<div class="group-stats-right">' +
                  '<span>' + escapeHtml(I.t('table.min')) + ' <strong style="color: var(--price-cheap);">' + group.minPrice.toFixed(3) + '€</strong></span>' +
                  '<span>' + escapeHtml(I.t('table.avg')) + ' <strong>' + group.avgPrice.toFixed(3) + '€</strong></span>' +
                  '<span>' + escapeHtml(I.t('table.max')) + ' <strong style="color: var(--price-expensive);">' + group.maxPrice.toFixed(3) + '€</strong></span>' +
                '</div>' +
              '</div>' +
            '</td>' +
          '</tr>';
        if (!isCollapsed) {
          group.stations.forEach(function (s, idx) {
            html += self.buildTableRowHtml(s, idx + 1, dataset.stats);
          });
        }
      });

      tbody.innerHTML = html;
      self.updatePaginationUI(dataset.totalMatches, dataset.totalMatches, 1);
    } else {
      // Flat paginated table
      var allStations = dataset.allStationsForMap;
      var total = allStations.length;
      var pageSize = self.state.tablePageSize;
      var totalPages = Math.ceil(total / pageSize) || 1;

      if (self.state.tablePage > totalPages) self.state.tablePage = totalPages;
      if (self.state.tablePage < 1) self.state.tablePage = 1;

      var startIndex = (self.state.tablePage - 1) * pageSize;
      var pageStations = allStations.slice(startIndex, startIndex + pageSize);

      pageStations.forEach(function (s, idx) {
        html += self.buildTableRowHtml(s, startIndex + idx + 1, dataset.stats);
      });

      tbody.innerHTML = html;
      self.updatePaginationUI(startIndex + 1, Math.min(startIndex + pageSize, total), total);
    }

    // Attach row action handlers
    tbody.querySelectorAll('.table-group-header-row').forEach(function (row) {
      row.onclick = function () {
        var groupKey = row.dataset.group;
        if (self.collapsedGroups.has(groupKey)) self.collapsedGroups.delete(groupKey);
        else self.collapsedGroups.add(groupKey);
        self.renderDataTable();
      };
    });

    tbody.querySelectorAll('.table-btn-details').forEach(function (btn) {
      btn.onclick = function () {
        var st = self.api.processedStations.find(function (x) { return x.id === btn.dataset.id; });
        if (st) self.openStationModal(st);
      };
    });

    tbody.querySelectorAll('.table-btn-map').forEach(function (btn) {
      btn.onclick = function () {
        var st = self.api.processedStations.find(function (x) { return x.id === btn.dataset.id; });
        if (st) {
          self.switchView('split');
          self.map.flyToStation(st);
        }
      };
    });
  },

  /**
   * Helper to build a single <tr> for the table
   */
  buildTableRowHtml: function (s, rankNum, stats) {
    var self = this;
    var I = self.I;
    var isFav = self.favorites.isFavorite(s.id);
    var tier = self.map.getPriceTier(s.currentPrice, stats);
    var tierClass = tier === 'cheap' ? 'price-cheap' : '';

    return (
      '<tr class="' + (isFav ? 'is-fav-row' : '') + '">' +
        '<td class="cell-rank">#' + rankNum + '</td>' +
        '<td class="cell-brand"><span>' + escapeHtml(s.rotulo) + '</span>' + (isFav ? ' <span style="color:#f59e0b;">★</span>' : '') + '</td>' +
        '<td><strong>' + escapeHtml(s.municipio) + '</strong></td>' +
        '<td>' + escapeHtml(s.provincia) + '</td>' +
        '<td style="max-width: 220px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="' + escapeHtml(s.direccion) + '">' + escapeHtml(s.direccion) + '</td>' +
        '<td><small>' + escapeHtml(s.horario || 'N/A') + '</small></td>' +
        '<td class="cell-price ' + tierClass + '">' + s.currentPrice.toFixed(3) + ' €</td>' +
        '<td>' + (s.distance !== null ? s.distance + ' ' + escapeHtml(I.t('distance.kmAway')) : '--') + '</td>' +
        '<td class="cell-actions">' +
          '<button class="btn btn-sm btn-outline table-btn-map" data-id="' + escapeHtml(s.id) + '" title="' + escapeHtml(I.t('table.viewMap')) + '">📍</button>' +
          '<button class="btn btn-sm btn-outline table-btn-details" data-id="' + escapeHtml(s.id) + '" title="' + escapeHtml(I.t('table.details')) + '">ℹ️</button>' +
          '<a href="https://www.google.com/maps/dir/?api=1&destination=' + s.lat + ',' + s.lng + '" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-outline" title="' + escapeHtml(I.t('table.navigate')) + '">🧭</a>' +
        '</td>' +
      '</tr>'
    );
  },

  /**
   * Update the pagination indicators and buttons
   */
  updatePaginationUI: function (start, end, total) {
    var self = this;
    var I = self.I;
    var infoText = document.getElementById('pagination-info-text');
    var pageCurrent = document.getElementById('pagination-page-current');
    var prevBtn = document.getElementById('btn-page-prev');
    var nextBtn = document.getElementById('btn-page-next');

    if (infoText) {
      infoText.textContent = total > 0
        ? I.t('table.showing', { from: start, to: end, total: total.toLocaleString() })
        : I.t('table.showingZero');
    }

    var isGrouped = self.state.groupBy !== 'none';
    if (isGrouped) {
      if (prevBtn) prevBtn.disabled = true;
      if (nextBtn) nextBtn.disabled = true;
      if (pageCurrent) pageCurrent.textContent = I.t('table.groupedView');
      return;
    }

    var totalPages = Math.ceil(total / self.state.tablePageSize) || 1;
    if (pageCurrent) pageCurrent.textContent = I.t('table.pageOf', { page: self.state.tablePage, total: totalPages });
    if (prevBtn) prevBtn.disabled = self.state.tablePage <= 1;
    if (nextBtn) nextBtn.disabled = self.state.tablePage >= totalPages;
  },

  /* ==================================================================
     Multi-select pickers for Province/Region & Municipality/City
     - Popup panel with a search box (type-first: great on mobile, when
       scrolling thousands of entries is not an option).
     - Several simultaneous selections, mixing cities of different regions.
     - Search matches without accents ("a coruna" → A Coruña).
     ================================================================== */

  setupPickers: function () {
    this.pickers = {
      province: this.createPickerState('province'),
      municipio: this.createPickerState('municipio')
    };
  },

  createPickerState: function (type) {
    var self = this;
    var root = document.getElementById(type === 'province' ? 'picker-province' : 'picker-municipio');
    var ps = {
      type: type,
      root: root,
      trigger: root ? root.querySelector('.picker-trigger') : null,
      panel: root ? root.querySelector('.picker-panel') : null,
      search: root ? root.querySelector('.picker-search') : null,
      optionsBox: root ? root.querySelector('.picker-options') : null,
      clearBtn: root ? root.querySelector('.picker-clear') : null,
      footerCount: root ? root.querySelector('.picker-footer-count') : null
    };

    if (!ps.root || !ps.trigger) return ps;

    ps.trigger.addEventListener('click', function (e) {
      e.stopPropagation();
      if (ps.trigger.disabled) return;
      self.togglePicker(type);
    });

    if (ps.search) {
      ps.search.addEventListener('input', function () { self.renderPickerOptions(type); });
      ps.search.addEventListener('click', function (e) { e.stopPropagation(); });
    }

    if (ps.clearBtn) {
      ps.clearBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        self.setPickerValues(type, []);
        self.applyFilters(true);
      });
    }

    return ps;
  },

  /** Close every open picker (used on outside clicks / Esc). */
  closeAllPickers: function () {
    if (!this.pickers) return;
    var self = this;
    Object.keys(this.pickers).forEach(function (type) { self.closePicker(type); });
  },

  closePicker: function (type) {
    var ps = this.pickers && this.pickers[type];
    if (!ps || !ps.panel) return;
    ps.panel.hidden = true;
    if (ps.trigger) {
      ps.trigger.setAttribute('aria-expanded', 'false');
      ps.trigger.classList.remove('picker-open');
    }
  },

  togglePicker: function (type) {
    var self = this;
    var ps = this.pickers && this.pickers[type];
    if (!ps || !ps.panel) return;

    var willOpen = ps.panel.hidden;
    self.closeAllPickers();
    if (!willOpen) return;

    ps.panel.hidden = false;
    ps.trigger.setAttribute('aria-expanded', 'true');
    ps.trigger.classList.add('picker-open');

    self.renderPickerOptions(type);

    // Auto-focus the search box: on mobile this opens the keyboard right
    // away — exactly what is needed to "type to find".
    if (ps.search) ps.search.focus();
  },

  /**
   * Options of the municipality picker: union of the municipalities of the
   * currently selected regions, or ALL of the country when none is selected.
   */
  buildMunicipalityOptions: function () {
    var set = new Set();
    if (!this.state.provinces.length) {
      this.api.getAllMunicipalitiesList().forEach(function (m) { set.add(m); });
    } else {
      var self = this;
      this.state.provinces.forEach(function (p) {
        self.api.getMunicipalitiesList(p).forEach(function (m) { set.add(m); });
      });
    }
    var arr = Array.from(set);
    return arr.sort(function (a, b) { return a.localeCompare(b); });
  },

  /**
   * Render the checkbox list according to the typed search text.
   */
  renderPickerOptions: function (type) {
    var self = this;
    var I = self.I;
    var ps = self.pickers && self.pickers[type];
    if (!ps || !ps.optionsBox) return;

    var searchVal = ps.search ? ps.search.value.trim() : '';
    var query = self.api.normalizeText(searchVal);
    var values = type === 'province' ? self.state.provinces : self.state.municipios;
    var fullList = type === 'province' ? self.api.getProvincesList() : self.buildMunicipalityOptions();

    var filtered = query
      ? fullList.filter(function (item) { return self.api.normalizeText(item).indexOf(query) !== -1; })
      : fullList;

    // Cap the rendered items so huge unions (e.g. whole country) never freeze
    // the DOM; the search box does the real navigation.
    var MAX_VISIBLE = 400;
    var shown = filtered.slice(0, MAX_VISIBLE);

    var html = shown.map(function (op) {
      var selected = values.indexOf(op) !== -1;
      return '<div class="picker-option ' + (selected ? 'selected' : '') + '" data-value="' + escapeHtml(op) + '"' +
        ' role="option" aria-selected="' + selected + '">' +
        '<span class="picker-check">' + (selected ? '✓' : '') + '</span>' +
        '<span class="picker-option-label">' + escapeHtml(op) + '</span>' +
        '</div>';
    }).join('');

    if (!html) {
      html = '<div class="picker-no-results">' + escapeHtml(I.t('filter.noResults', { q: searchVal })) + '</div>';
    } else if (filtered.length > MAX_VISIBLE) {
      html += '<div class="picker-more-note">' + escapeHtml(I.t('filter.moreNote', { n: (filtered.length - MAX_VISIBLE).toLocaleString() })) + '</div>';
    }

    ps.optionsBox.innerHTML = html;

    if (ps.footerCount) {
      ps.footerCount.textContent = I.t('filter.selectedPlural', { n: values.length.toLocaleString() });
    }

    ps.optionsBox.querySelectorAll('.picker-option').forEach(function (opt) {
      opt.addEventListener('click', function (e) {
        e.stopPropagation();
        self.togglePickerValue(type, opt.dataset.value);
      });
    });
  },

  /**
   * Add / remove one option from the picker's selection and re-filter.
   */
  togglePickerValue: function (type, value) {
    if (!value) return;
    var values = this.setPicker(type).values;
    var idx = values.indexOf(value);
    if (idx >= 0) values.splice(idx, 1);
    else values.push(value);
    values.sort(function (a, b) { return a.localeCompare(b); });

    this.state.tablePage = 1;
    this.updatePickerTrigger(type);
    this.renderPickerOptions(type);

    // The municipality options depend on the chosen regions
    if (type === 'province') this.renderPickerOptions('municipio');

    this.applyFilters(false);
  },

  setPicker: function (type) {
    var ps = this.pickers[type];
    return {
      ps: ps,
      values: type === 'province' ? this.state.provinces : this.state.municipios
    };
  },

  setPickerValues: function (type, newValues) {
    var ref = this.setPicker(type);
    ref.values.length = 0;
    Array.prototype.push.apply(ref.values, newValues);
    this.state.tablePage = 1;
    this.updatePickerTrigger(type);
    this.renderPickerOptions(type);
    if (type === 'province') this.renderPickerOptions('municipio');
  },

  /**
   * Refresh the trigger text: "All Regions" / "BARCELONA" / "2 provinces"...
   */
  updatePickerTrigger: function (type) {
    var self = this;
    var ps = self.pickers && self.pickers[type];
    if (!ps || !ps.trigger) return;

    var values = type === 'province' ? self.state.provinces : self.state.municipios;
    var emptyLabel = type === 'province' ? self.I.t('filter.provinces') : self.I.t('filter.municipalities');

    var label = emptyLabel;
    if (values.length === 1) label = values[0];
    else if (values.length > 1) label = String(values.length);

    var summary = ps.trigger.querySelector('.picker-summary');
    if (summary) summary.textContent = label;

    ps.trigger.classList.toggle('has-selection', values.length > 0);
  },

  /**
   * Rebuild both picker lists after the dataset loads (also restores the
   * selections coming from URL parameters).
   */
  populateLocationPickers: function () {
    if (!this.pickers) return;
    var self = this;
    ['province', 'municipio'].forEach(function (type) {
      self.updatePickerTrigger(type);
      self.renderPickerOptions(type);
    });
  },

  /**
   * Open the station detail modal with all fuel prices
   */
  openStationModal: function (station) {
    var self = this;
    var I = self.I;
    var modal = document.getElementById('station-detail-modal');
    var modalBody = document.getElementById('modal-station-details');
    if (!modal || !modalBody) return;

    var fuelsTableHtml = '<div class="modal-fuels-grid">';
    for (var key in window.FUEL_TYPES) {
      if (!Object.prototype.hasOwnProperty.call(window.FUEL_TYPES, key)) continue;
      var fuel = window.FUEL_TYPES[key];
      var price = station.prices[key];
      var isSelected = key === self.state.fuelType;
      fuelsTableHtml +=
        '<div class="modal-fuel-row ' + (isSelected ? 'is-selected' : '') + ' ' + (price ? 'available' : 'unavailable') + '">' +
          '<div class="modal-fuel-info">' +
            '<span class="fuel-dot" style="background-color: ' + fuel.color + '"></span>' +
            '<span class="modal-fuel-title">' + escapeHtml(I.fuelName(key)) + '</span>' +
          '</div>' +
          '<div class="modal-fuel-price">' +
            (price !== null ? '<strong>' + price.toFixed(3) + '</strong> €/L' : '<span class="price-na">' + escapeHtml(I.t('modal.notAvailable')) + '</span>') +
          '</div>' +
        '</div>';
    }
    fuelsTableHtml += '</div>';

    var isFav = self.favorites.isFavorite(station.id);

    modalBody.innerHTML =
      '<div class="modal-station-header">' +
        '<div class="modal-brand-name">' + escapeHtml(station.rotulo) + '</div>' +
        '<div class="modal-badge-id">' + escapeHtml(I.t('modal.stationId', { id: station.id })) + '</div>' +
      '</div>' +
      '<div class="modal-info-list">' +
        '<div class="modal-info-item"><strong>' + escapeHtml(I.t('modal.address')) + '</strong> <span>' + escapeHtml(station.direccion) + '</span></div>' +
        '<div class="modal-info-item"><strong>' + escapeHtml(I.t('modal.municipality')) + '</strong> <span>' + escapeHtml(station.municipio) + ' (' + escapeHtml(station.provincia) + ')</span></div>' +
        '<div class="modal-info-item"><strong>' + escapeHtml(I.t('modal.postalCode')) + '</strong> <span>' + escapeHtml(station.cp || 'N/A') + '</span></div>' +
        '<div class="modal-info-item"><strong>' + escapeHtml(I.t('modal.hours')) + '</strong> <span>' + escapeHtml(station.horario || I.t('map.noHours')) + '</span></div>' +
        '<div class="modal-info-item"><strong>' + escapeHtml(I.t('modal.saleType')) + '</strong> <span>' + escapeHtml(station.tipoVenta === 'P' ? I.t('modal.saleTypePublic') : I.t('modal.saleTypeRestricted')) + '</span></div>' +
      '</div>' +
      '<h4 class="modal-section-heading">' + escapeHtml(I.t('modal.pricesHeading')) + '</h4>' +
      fuelsTableHtml +
      '<div class="modal-actions-row">' +
        '<button id="modal-toggle-fav" class="btn btn-outline ' + (isFav ? 'active' : '') + '">' +
          escapeHtml(isFav ? I.t('modal.favRemove') : I.t('modal.favAdd')) +
        '</button>' +
        '<a href="https://www.google.com/maps/dir/?api=1&destination=' + station.lat + ',' + station.lng + '" target="_blank" rel="noopener noreferrer" class="btn btn-primary">' +
          escapeHtml(I.t('modal.gmaps')) +
        '</a>' +
      '</div>';

    var favBtn = document.getElementById('modal-toggle-fav');
    if (favBtn) {
      favBtn.onclick = function () {
        var nowFav = self.favorites.toggleFavorite(station.id);
        favBtn.innerHTML = nowFav ? I.t('modal.favRemove') : I.t('modal.favAdd');
        favBtn.classList.toggle('active', nowFav);
        self.onFavoritesChanged();
      };
    }

    modal.classList.remove('hidden');
  },

  /**
   * Open the Share & JSON API modal
   */
  openApiModal: function () {
    var modal = document.getElementById('api-share-modal');
    if (!modal) return;
    this.updateApiModalContent();
    modal.classList.remove('hidden');
  },

  /**
   * Update the share modal content with the current filtered URL
   */
  updateApiModalContent: function () {
    var webInput = document.getElementById('input-shareable-web-url');
    if (!webInput) return;

    var params = this.buildUrlSearchParams();
    var base = window.location.origin + window.location.pathname;
    var fullWebUrl = base + (params.toString() ? '?' + params.toString() : '');
    webInput.value = fullWebUrl;
  },

  /**
   * Reset all filters to their defaults
   */
  resetFilters: function () {
    var self = this;
    self.state.searchText = '';
    self.state.brandQuery = '';
    self.state.provinces = [];
    self.state.municipios = [];
    self.state.groupBy = 'none';
    self.state.only24h = false;
    self.state.onlyFavorites = false;
    self.state.maxPrice = null;
    self.state.maxDistance = null;
    self.state.sortBy = 'price_asc';
    self.state.tablePage = 1;

    var searchInput = document.getElementById('input-main-search');
    if (searchInput) searchInput.value = '';

    // Reset multi-select pickers
    ['province', 'municipio'].forEach(function (type) {
      var ps = self.pickers && self.pickers[type];
      if (!ps) return;
      self.setPickerValues(type, []);
      self.closePicker(type);
    });

    var groupSelect = document.getElementById('filter-group-by');
    if (groupSelect) groupSelect.value = 'none';

    var sortSelect = document.getElementById('select-sort-order');
    if (sortSelect) sortSelect.value = 'price_asc';

    // Stop GPS tracking if it was running (also re-enables locked inputs)
    if (self.state.trackingActive) self.stopTracking();

    self.state.gpsRadius = parseInt((document.getElementById('gps-radius-slider') || {}).value || self.state.gpsRadius, 10);
    self.applyFilters(true);
  },

  /**
   * GPS live-tracking mode (toggle). While active: filters by province/
   * municipality/search are locked & ignored, results are filtered by the
   * configured radius around the current position in real time
   * (watchPosition) — designed to be used while driving.
   */
  requestUserLocation: function () {
    if (this.state.trackingActive) this.stopTracking();
    else this.startTracking();
  },

  startTracking: function () {
    var self = this;
    var I = self.I;
    var locBtn = document.getElementById('btn-get-location');

    if (!navigator.geolocation) {
      alert(I.t('gps.notSupported'));
      return;
    }

    self.state.trackingActive = true;
    self.state.maxDistance = self.state.gpsRadius;
    self._lastFilteredLocation = null;
    self._lastFilteredRadius = self.state.gpsRadius;

    // Lock & gray out the manual filters while tracking
    self.setFiltersLocked(true);
    self.updateRadiusPanelVisibility(true);

    if (locBtn) {
      locBtn.classList.add('active');
      locBtn.innerHTML = I.t('filter.gpsStop');
    }

    self.state.watchId = navigator.geolocation.watchPosition(
      function (pos) { self.onTrackingPosition(pos); },
      function (err) {
        // Specific messages for each GeolocationPositionError code
        var msg;
        if (err.code === 1) msg = I.t('gps.denied');
        else if (err.code === 2) msg = I.t('gps.unavailable');
        else if (err.code === 3) msg = I.t('gps.timeout');
        else msg = I.t('gps.genericError', { code: err.code });
        alert(I.t('gps.prefix') + msg);
        console.warn('Geolocation error:', err.code, err.message);
        self.stopTracking();
      },
      { enableHighAccuracy: true, timeout: 21000, maximumAge: 3000 }
    );

    // Enable the distance sort option while tracking
    var sortSelect = document.getElementById('select-sort-order');
    if (sortSelect) {
      var distOpt = sortSelect.querySelector('option[value="distance_asc"]');
      if (distOpt) distOpt.disabled = false;
    }
  },

  stopTracking: function () {
    var self = this;
    var I = self.I;
    if (self.state.watchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(self.state.watchId);
      self.state.watchId = null;
    }

    self.state.trackingActive = false;
    self.state.userLocation = null;
    self.state.maxDistance = null;
    self._lastFilteredLocation = null;
    self._lastFilteredRadius = null;

    self.setFiltersLocked(false);
    self.updateRadiusPanelVisibility(false);

    var locBtn = document.getElementById('btn-get-location');
    if (locBtn) {
      locBtn.classList.remove('active');
      locBtn.innerHTML = I.t('filter.gps');
    }

    self.map.removeUserLocation();

    // Disable the distance sort option again
    var sortSelect = document.getElementById('select-sort-order');
    if (sortSelect) {
      var distOpt = sortSelect.querySelector('option[value="distance_asc"]');
      if (distOpt && self.state.sortBy === 'distance_asc') {
        self.state.sortBy = 'price_asc';
        sortSelect.value = 'price_asc';
      }
      if (distOpt) distOpt.disabled = true;
    }

    self.applyFilters(false);
  },

  /**
   * Real-time position callback: fires continuously while the user moves.
   * watchPosition (high accuracy) fires several times per second; to avoid
   * re-filtering and re-rendering the list/map on every tick — which on
   * mobile costed performance and destroyed the open station panel — filters
   * are only re-applied when the position changes meaningfully (~25 m) or
   * when the configured radius changes.
   */
  onTrackingPosition: function (pos) {
    if (!this.state.trackingActive) return;
    var self = this;

    var lat = pos.coords.latitude;
    var lng = pos.coords.longitude;
    self.state.userLocation = { lat: lat, lng: lng };

    // Draw the user pulse + radius circle on the map
    self.map.setUserLocation(lat, lng, self.state.maxDistance);

    // Follow the user if the map is currently visible
    if (self.map.map && (self.state.currentView === 'split' || self.state.currentView === 'map')) {
      try {
        var currentZoom = self.map.map.getZoom();
        var targetZoom = currentZoom < 11 ? 12 : currentZoom;
        self.map.map.setView([lat, lng], targetZoom);
      } catch (e) {
        console.warn(window.I18N.t('console.mapViewFailed'), e);
      }
    }

    var prev = self._lastFilteredLocation;
    var radiusChanged = self._lastFilteredRadius !== self.state.maxDistance;
    var movedEnough = !prev ||
      self.api.calculateDistance(prev.lat, prev.lng, lat, lng) >= 0.025; // ~25 m

    if (movedEnough || radiusChanged) {
      self._lastFilteredLocation = { lat: lat, lng: lng };
      self._lastFilteredRadius = self.state.maxDistance;
      self.applyFilters(false);
    }
  },

  /**
   * Enable / disable (and gray out) the manual location filters while the
   * GPS tracking is active.
   */
  setFiltersLocked: function (locked) {
    var searchInput = document.getElementById('input-main-search');
    var provTrigger = document.getElementById('filter-province');
    var munTrigger = document.getElementById('filter-municipio');

    [searchInput, provTrigger, munTrigger].forEach(function (el) {
      if (!el) return;
      el.disabled = locked;
      el.classList.toggle('filter-locked', locked);
    });

    // Lock the search & clear controls inside the picker panels too
    var self = this;
    ['province', 'municipio'].forEach(function (type) {
      var ps = self.pickers && self.pickers[type];
      if (!ps) return;
      if (locked) self.closePicker(type);
      if (ps.search) ps.search.disabled = locked;
      if (ps.clearBtn) ps.clearBtn.disabled = locked;
    });
  },

  /**
   * Show / hide the GPS radius slider panel.
   */
  updateRadiusPanelVisibility: function (visible) {
    var panel = document.getElementById('gps-radius-panel');
    if (!panel) return;

    panel.hidden = !visible;

    var slider = document.getElementById('gps-radius-slider');
    var valueInput = document.getElementById('gps-radius-value');
    if (slider && !visible) slider.value = this.state.gpsRadius;
    if (valueInput) valueInput.value = this.state.gpsRadius;
  },

  /**
   * Switch between views (Split, List, Table, Map)
   */
  switchView: function (viewName) {
    var self = this;
    self.state.currentView = viewName;
    var appLayout = document.getElementById('app-main-layout');
    var viewButtons = document.querySelectorAll('.view-tab-btn');

    viewButtons.forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    if (appLayout) appLayout.setAttribute('data-view', viewName);

    if (viewName === 'tabla') self.renderDataTable();

    // Invalidate the map size on layout shift
    setTimeout(function () { self.map.invalidateSize(); }, 150);

    self.updateUrlParams();
  },

  /**
   * Switch the dark / light theme
   */
  applyTheme: function (theme) {
    var self = this;
    self.state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('fuel_theme', theme);

    var themeToggleBtn = document.getElementById('btn-theme-toggle');
    if (themeToggleBtn) {
      themeToggleBtn.innerHTML = theme === 'dark' ? self.I.t('header.lightMode') : self.I.t('header.darkMode');
    }
  },

  /**
   * Visual Style Selector (🎨 in the header). Reads the css/themes.js
   * manifest (window.AVAILABLE_THEMES); each entry is a full .css file
   * inside css/. The choice is persisted in localStorage, exactly like the
   * dark/light mode toggle.
   */
  initStyleSelector: function () {
    var self = this;
    var select = document.getElementById('style-selector');
    if (!select) return;

    var themes = window.AVAILABLE_THEMES || [{ id: 'default', name: 'Dark Classic', file: 'default.css' }];

    select.innerHTML = themes.map(function (t) {
      return '<option value="' + t.id + '">🎨 ' + escapeHtml(t.name) + '</option>';
    }).join('');

    // Restore the saved style (fall back to the first manifest entry)
    var saved = localStorage.getItem('fuel_style') || localStorage.getItem('miteco_style');
    var chosen = themes.some(function (t) { return t.id === saved; }) ? saved : themes[0].id;
    select.value = chosen;
    self.applyStyleTheme(chosen, themes);

    select.onchange = function () { self.applyStyleTheme(select.value, themes); };
  },

  /**
   * Swap the app stylesheet and remember the choice.
   */
  applyStyleTheme: function (styleId, themes) {
    var list = themes || window.AVAILABLE_THEMES || [];
    var theme = list.find(function (t) { return t.id === styleId; }) || { file: 'default.css' };

    var link = document.getElementById('app-style-link');
    if (link) link.href = 'css/' + theme.file;

    try {
      localStorage.setItem('fuel_style', styleId);
    } catch (e) {
      console.warn(window.I18N ? window.I18N.t('console.styleError') : 'Could not save visual style preference', e);
    }
  },

  /**
   * Build the URL search params object
   */
  buildUrlSearchParams: function () {
    var params = new URLSearchParams();
    if (this.state.country !== window.DEFAULT_COUNTRY) params.set('pais', this.state.country);
    if (this.state.fuelType !== window.COUNTRY_REGISTRY.get(this.state.country).defaultFuel) {
      params.set('combustible', this.state.fuelType);
    }
    if (this.state.provinces.length) params.set('provincia', this.state.provinces.join('|'));
    if (this.state.municipios.length) params.set('municipio', this.state.municipios.join('|'));
    if (this.state.searchText) params.set('buscar', this.state.searchText);
    if (this.state.brandQuery) params.set('rotulo', this.state.brandQuery);
    if (this.state.groupBy !== 'none') params.set('agrupar', this.state.groupBy);
    if (this.state.sortBy !== 'price_asc') params.set('orden', this.state.sortBy);
    if (this.state.currentView !== 'split') params.set('vista', this.state.currentView);
    return params;
  },

  /**
   * Synchronize the URL parameters
   */
  updateUrlParams: function () {
    var params = this.buildUrlSearchParams();
    var newUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '');
    window.history.replaceState({}, '', newUrl);
  },

  /**
   * Read the URL parameters on start
   */
  readUrlParams: function () {
    var self = this;
    var params = new URLSearchParams(window.location.search);

    // Language override (?lang=es)
    var langParam = params.get('lang') || params.get('idioma');
    if (langParam && window.I18N.dictionaries[langParam]) {
      window.I18N.setLanguage(langParam);
      self.I = window.I18N;
    }

    // Country override (?pais=FR) — handled in the constructor, but keep the
    // fuel override here since it depends on the final country.
    var fuelParam = params.get('combustible') || params.get('fuel');
    if (fuelParam && window.FUEL_TYPES[fuelParam] &&
        window.COUNTRY_REGISTRY.supportsFuel(self.state.country, fuelParam)) {
      self.state.fuelType = fuelParam;
    }

    // Provincia / municipio: values separated with "|", e.g.
    //   ?provincia=BARCELONA&municipio=MANLLEU|GIRONA ;
    // a single value also works (backwards compatible with old URLs).
    var provParam = params.get('provincia');
    if (provParam) self.state.provinces = provParam.split('|').map(function (v) { return v.trim(); }).filter(Boolean);
    var munParam = params.get('municipio') || params.get('city');
    if (munParam) self.state.municipios = munParam.split('|').map(function (v) { return v.trim(); }).filter(Boolean);
    if (params.get('buscar') || params.get('q')) self.state.searchText = params.get('buscar') || params.get('q');
    if (params.get('rotulo') || params.get('brand') || params.get('marca')) self.state.brandQuery = params.get('rotulo') || params.get('brand') || params.get('marca');
    if (params.get('agrupar') || params.get('group')) self.state.groupBy = params.get('agrupar') || params.get('group');
    if (params.get('orden') || params.get('sort')) self.state.sortBy = params.get('orden') || params.get('sort');
    if (params.get('vista') || params.get('view')) self.state.currentView = params.get('vista') || params.get('view');
  },

  /**
   * Favorites count & refresh
   */
  onFavoritesChanged: function () {
    var favCountEl = document.getElementById('fav-counter-badge');
    if (favCountEl) favCountEl.textContent = this.favorites.getFavoritesCount();
    if (this.state.onlyFavorites) this.applyFilters(false);
  },

  /**
   * Bind DOM events
   */
  bindEvents: function () {
    var self = this;
    var I = self.I;

    // Search bar debounce
    var searchInput = document.getElementById('input-main-search');
    if (searchInput) {
      if (self.state.searchText) searchInput.value = self.state.searchText;
      searchInput.addEventListener('input', function (e) {
        clearTimeout(self.searchDebounceTimer);
        self.searchDebounceTimer = setTimeout(function () {
          self.state.searchText = e.target.value;
          self.state.tablePage = 1;
          self.applyFilters(true);
        }, 250);
      });
    }

    // Multi-select pickers: close on outside click or Escape
    document.addEventListener('click', function (e) {
      if (!self.pickers) return;
      Object.keys(self.pickers).forEach(function (type) {
        var ps = self.pickers[type];
        if (ps.root && !ps.root.contains(e.target)) self.closePicker(type);
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && self.pickers) self.closeAllPickers();
    });

    // Group By dropdown
    var groupSelect = document.getElementById('filter-group-by');
    if (groupSelect) {
      if (self.state.groupBy) groupSelect.value = self.state.groupBy;
      groupSelect.addEventListener('change', function (e) {
        self.state.groupBy = e.target.value;
        self.state.tablePage = 1;
        self.applyFilters(false);
      });
    }

    // Sort order
    var sortSelect = document.getElementById('select-sort-order');
    if (sortSelect) {
      if (self.state.sortBy) sortSelect.value = self.state.sortBy;
      sortSelect.addEventListener('change', function (e) {
        self.state.sortBy = e.target.value;
        self.applyFilters(false);
      });
    }

    // List (cards) pagination: change page / page size / lazy mode
    var listPrev = document.getElementById('btn-list-prev');
    if (listPrev) {
      listPrev.onclick = function () {
        if (self.state.listPage > 1) {
          self.state.listPage--;
          self.renderListPage();
          listContainerTop();
        }
      };
    }

    var listNext = document.getElementById('btn-list-next');
    if (listNext) {
      listNext.onclick = function () {
        self.state.listPage++;
        self.renderListPage();
        listContainerTop();
      };
    }

    var listSizeSelect = document.getElementById('list-page-size');
    if (listSizeSelect) {
      listSizeSelect.value = self.state.listLazyAll ? 'lazy' : String(self.state.listPageSize);
      listSizeSelect.addEventListener('change', function () {
        var val = listSizeSelect.value;
        if (val === 'lazy') {
          self.state.listLazyAll = true;
          self.state.listShownCount = self.state.listPageSize;
        } else {
          self.state.listLazyAll = false;
          self.state.listPageSize = parseInt(val, 10) || 30;
          self.state.listPage = 1;
        }
        self.renderListPage();
        listContainerTop();
      });
    }

    // Scroll the cards list into view after a manual page change
    function listContainerTop() {
      var list = document.getElementById('stations-cards-list');
      if (list) list.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // Table header sort clicks
    document.querySelectorAll('.th-sortable').forEach(function (th) {
      th.onclick = function () {
        var sortKey = th.dataset.sort;
        if (sortKey === 'price') {
          self.state.sortBy = self.state.sortBy === 'price_asc' ? 'price_desc' : 'price_asc';
        } else if (sortKey === 'rotulo') {
          self.state.sortBy = 'rotulo_asc';
        } else if (sortKey === 'municipio') {
          self.state.sortBy = 'municipio_asc';
        } else if (sortKey === 'dist') {
          self.state.sortBy = 'distance_asc';
        } else if (sortKey === 'rank') {
          self.state.sortBy = 'price_asc';
        }
        if (sortSelect) sortSelect.value = self.state.sortBy;
        self.applyFilters(false);
      };
    });

    // Pagination buttons
    var prevBtn = document.getElementById('btn-page-prev');
    if (prevBtn) {
      prevBtn.onclick = function () {
        if (self.state.tablePage > 1) {
          self.state.tablePage--;
          self.renderDataTable();
        }
      };
    }

    var nextBtn = document.getElementById('btn-page-next');
    if (nextBtn) {
      nextBtn.onclick = function () {
        self.state.tablePage++;
        self.renderDataTable();
      };
    }

    // View switch tabs
    document.querySelectorAll('.view-tab-btn').forEach(function (btn) {
      btn.onclick = function () { self.switchView(btn.dataset.view); };
    });

    // Theme toggle
    var themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
      themeBtn.onclick = function () {
        self.applyTheme(self.state.theme === 'dark' ? 'light' : 'dark');
      };
    }

    // Force refresh button
    var refreshBtn = document.getElementById('btn-refresh-data');
    if (refreshBtn) {
      refreshBtn.onclick = function () { self.loadData(true); };
    }

    // Geolocation button (toggles the real-time GPS tracking mode)
    var locBtn = document.getElementById('btn-get-location');
    if (locBtn) locBtn.onclick = function () { self.requestUserLocation(); };

    // GPS radius slider + editable km box (while tracking mode is active)
    var radiusSlider = document.getElementById('gps-radius-slider');
    var radiusValueInput = document.getElementById('gps-radius-value');

    var applyRadius = function (val) {
      // Clamp to the validated bounds 1..50
      if (isNaN(val) || val < 1) val = 1;
      if (val > 50) val = 50;

      self.state.gpsRadius = val;

      if (radiusSlider) radiusSlider.value = val;
      if (radiusValueInput) radiusValueInput.value = val;

      // Live re-filter with the new radius if tracking is running
      if (self.state.trackingActive) {
        self.state.maxDistance = val;
        if (self.state.userLocation) {
          self.map.setUserLocation(self.state.userLocation.lat, self.state.userLocation.lng, val);
        }
        self.applyFilters(false);
      }
    };

    if (radiusSlider) {
      radiusSlider.value = self.state.gpsRadius;
      radiusSlider.addEventListener('input', function (e) {
        applyRadius(parseInt(e.target.value, 10));
      });
    }

    if (radiusValueInput) {
      radiusValueInput.value = self.state.gpsRadius;
      // Manual numeric entry: press Enter or leave the field to apply
      radiusValueInput.addEventListener('change', function () {
        applyRadius(parseInt(radiusValueInput.value, 10));
      });
      // Strip invalid characters on the fly
      radiusValueInput.addEventListener('input', function () {
        radiusValueInput.value = radiusValueInput.value.replace(/[^0-9]/g, '');
      });
    }

    // Mobile: collapse / expand the map pane
    var mapToggleBtn = document.getElementById('btn-toggle-map');
    if (mapToggleBtn) {
      mapToggleBtn.onclick = function () {
        var pane = mapToggleBtn.closest('.map-pane-container');
        if (!pane) return;
        var nowCollapsed = pane.classList.toggle('map-collapsed');
        var labelSpan = mapToggleBtn.querySelector('span');
        if (labelSpan) {
          labelSpan.textContent = nowCollapsed ? I.t('map.toggleShow') : I.t('map.toggleHide');
        }
        // Give the CSS transition a moment, then recalculate the map canvas
        setTimeout(function () { self.map.invalidateSize(); }, 250);
      };
    }

    // Favorites filter button
    var favTabBtn = document.getElementById('btn-filter-favorites');
    if (favTabBtn) {
      favTabBtn.onclick = function () {
        self.state.onlyFavorites = !self.state.onlyFavorites;
        favTabBtn.classList.toggle('active', self.state.onlyFavorites);
        self.applyFilters(false);
      };
    }

    // API / Share modal open & close
    var openApiModalBtn = document.getElementById('btn-open-api-modal');
    if (openApiModalBtn) openApiModalBtn.onclick = function () { self.openApiModal(); };

    var apiModal = document.getElementById('api-share-modal');
    var apiModalClose = document.getElementById('api-modal-close-btn');
    if (apiModalClose && apiModal) {
      apiModalClose.onclick = function () { apiModal.classList.add('hidden'); };
      apiModal.onclick = function (e) {
        if (e.target === apiModal) apiModal.classList.add('hidden');
      };
    }

    // Copy button inside the share modal
    var copyWebBtn = document.getElementById('btn-copy-web-url');
    if (copyWebBtn) {
      copyWebBtn.onclick = function () {
        var input = document.getElementById('input-shareable-web-url');
        if (input) {
          navigator.clipboard.writeText(input.value);
          copyWebBtn.textContent = I.t('share.copied');
          setTimeout(function () { copyWebBtn.textContent = I.t('share.copy'); }, 2000);
        }
      };
    }

    // Station modal close
    var modal = document.getElementById('station-detail-modal');
    var modalClose = document.getElementById('modal-close-btn');
    if (modalClose && modal) {
      modalClose.onclick = function () { modal.classList.add('hidden'); };
      modal.onclick = function (e) {
        if (e.target === modal) modal.classList.add('hidden');
      };
    }
  }
};

// Instantiate and start on load
window.addEventListener('DOMContentLoaded', function () {
  window.app = new AppController();
  window.app.init();
});
