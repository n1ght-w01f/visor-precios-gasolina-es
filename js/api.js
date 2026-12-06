/**
 * Fuel Prices - Data & State Management Module
 * ============================================
 * Handles resilient data fetching through the multi-source fallback registry
 * (see js/datasources.js), per-country IndexedDB caching, normalization to the
 * internal station model, geospatial distance calculations and fast
 * in-memory filtering. All UI strings are resolved through I18N.
 */

var API_CONFIG = {
  // Endpoints and per-source proxies live in js/datasources.js (the modular
  // multi-API fallback system). Only the local cache is configured here.
  CACHE_DB_NAME: 'FuelPriceDB',
  CACHE_STORE_NAME: 'fuel_stations',
  CACHE_META_KEY: 'fuel_cache_metadata',
  CACHE_TTL_MS: 30 * 60 * 1000 // 30 minutes cache TTL
};

// Fuel type metadata. Labels are resolved through I18N (see js/i18n.js):
// I18N.fuelName(id) / I18N.fuelShortName(id). `apiKey` is the canonical raw
// field name this fuel reads from (open-data schemas are mapped to these
// names by the adapters in js/datasources.js). The per-country pill bar is
// driven by the CountryRegistry (js/countries.js).
var FUEL_TYPES = {
  'gasolina95': { id: 'gasolina95', color: '#10b981', category: 'petrol', apiKey: 'Precio Gasolina 95 E5' },
  'gasoleoA': { id: 'gasoleoA', color: '#3b82f6', category: 'diesel', apiKey: 'Precio Gasoleo A' },
  'gasolina98': { id: 'gasolina98', color: '#8b5cf6', category: 'petrol', apiKey: 'Precio Gasolina 98 E5' },
  'gasoleoPremium': { id: 'gasoleoPremium', color: '#6366f1', category: 'diesel', apiKey: 'Precio Gasoleo Premium' },
  'gasoleoB': { id: 'gasoleoB', color: '#f59e0b', category: 'diesel', apiKey: 'Precio Gasoleo B' },
  'glp': { id: 'glp', color: '#ec4899', category: 'gas', apiKey: 'Precio Gases licuados del petr\u00f3leo' },
  'gnc': { id: 'gnc', color: '#14b8a6', category: 'gas', apiKey: 'Precio Gas Natural Comprimido' },
  'adblue': { id: 'adblue', color: '#06b6d4', category: 'eco', apiKey: 'Precio Adblue' },
  'dieselRenovable': { id: 'dieselRenovable', color: '#84cc16', category: 'eco', apiKey: 'Precio Di\u00e9sel Renovable' },
  'hidrogeno': { id: 'hidrogeno', color: '#0ea5e9', category: 'eco', apiKey: 'Precio Hidrogeno' },
  'e10': { id: 'e10', color: '#facc15', category: 'petrol', apiKey: 'Precio Gasolina 95 E10' },
  'e85': { id: 'e85', color: '#a3e635', category: 'eco', apiKey: 'Precio Gasolina 95 E85' }
};

// Popular brands removed by request: users filter by fuel type,
// province and municipality only. Text search still supports brand names
// manually (e.g. typing "esclatoil" honors whatever the official data says).

function FuelDataAPI() {
  this.rawStations = [];
  this.processedStations = [];
  this.provinces = new Set();
  this.municipalities = new Map(); // region -> Set of municipalities
  this.lastUpdated = null;
  this.db = null;
  this.currentSourceName = null;
}

FuelDataAPI.prototype = {

  /**
   * Initialize IndexedDB instance
   */
  initDB: function () {
    var self = this;
    if (self.db) return Promise.resolve(self.db);
    return new Promise(function (resolve) {
      var request;
      try {
        request = indexedDB.open(API_CONFIG.CACHE_DB_NAME, 1);
      } catch (e) {
        console.warn(window.I18N ? window.I18N.t('console.cacheError') : 'IndexedDB error', e);
        resolve(null);
        return;
      }
      request.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(API_CONFIG.CACHE_STORE_NAME)) {
          db.createObjectStore(API_CONFIG.CACHE_STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = function (e) {
        self.db = e.target.result;
        resolve(self.db);
      };
      request.onerror = function (e) {
        console.warn(window.I18N ? window.I18N.t('console.cacheError') : 'IndexedDB error', e);
        resolve(null);
      };
    });
  },

  /**
   * Save a country dataset to IndexedDB
   */
  saveToCache: function (stations, updateTime, countryId) {
    var self = this;
    try {
      return self.initDB().then(function (db) {
        if (!db) return;
        var tx = db.transaction(API_CONFIG.CACHE_STORE_NAME, 'readwrite');
        var store = tx.objectStore(API_CONFIG.CACHE_STORE_NAME);
        store.clear();
        store.put({ id: 'dataset_' + countryId, data: stations, timestamp: updateTime || Date.now() });
        localStorage.setItem(API_CONFIG.CACHE_META_KEY, JSON.stringify({
          timestamp: updateTime || Date.now(),
          count: stations.length,
          country: countryId
        }));
      });
    } catch (err) {
      console.warn(window.I18N ? window.I18N.t('console.cacheSaveError') : 'Cache save error:', err);
      return Promise.resolve();
    }
  },

  /**
   * Load a country dataset from IndexedDB. Falls back to the legacy
   * pre-multi-country key ("dataset") for the default country.
   */
  loadFromCache: function (countryId) {
    return this.initDB().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(API_CONFIG.CACHE_STORE_NAME, 'readonly');
          var store = tx.objectStore(API_CONFIG.CACHE_STORE_NAME);
          var req = store.get('dataset_' + countryId);
          req.onsuccess = function () {
            if (req.result && req.result.data) { resolve(req.result); return; }
            // Legacy single-country cache (only for the default country)
            if (countryId === window.DEFAULT_COUNTRY) {
              var legacy = store.get('dataset');
              legacy.onsuccess = function () {
                resolve(legacy.result && legacy.result.data ? legacy.result : null);
              };
              legacy.onerror = function () { resolve(null); };
              return;
          }
            resolve(null);
          };
          req.onerror = function () { resolve(null); };
        } catch (e) {
          resolve(null);
        }
      });
    }).catch(function () { return null; });
  },

  /**
   * Fetch data with resilient multi-source fallback (per country):
   *  1. Fresh local cache (IndexedDB) when not forced.
   *  2. Walks the source registry ordered by priority for the country
   *     (see js/datasources.js). Every adapter manages its own transports
   *     (direct + CORS proxies) and timeouts; any failure (network, timeout,
   *     HTTP 503/5xx, unexpected format, empty dataset) automatically moves
   *     to the next source.
   *  3. If every source fails, use the "stale" cache from a previous session.
   */
  fetchFuelData: function (onProgress, forceRefresh, countryId) {
    onProgress = onProgress || function () {};
    countryId = countryId || window.DEFAULT_COUNTRY;
    var self = this;
    var I = window.I18N;

    // 1. Check local cache first if not forced
    if (!forceRefresh) {
      onProgress({ stage: 'cache_check', country: countryId, message: I.t('loading.checkingCache') });
      return self.loadFromCache(countryId).then(function (cached) {
        if (cached && (Date.now() - cached.timestamp < API_CONFIG.CACHE_TTL_MS)) {
          onProgress({ stage: 'cache_hit', message: I.t('loading.cacheHit', { n: cached.data.length }) });
          self.rawStations = cached.data;
          self.lastUpdated = new Date(cached.timestamp);
          self.processDataset();
          return { source: 'cache', country: countryId, count: self.processedStations.length, timestamp: self.lastUpdated };
        }
        return self.fetchFromSources(onProgress, countryId);
      });
    }
    return self.fetchFromSources(onProgress, countryId);
  },

  /** Walk the source registry (step 2 of the fallback chain). */
  fetchFromSources: function (onProgress, countryId) {
    var self = this;
    var I = window.I18N;
    onProgress({ stage: 'fetching', country: countryId, message: I.t('loading.connecting') });

    var registry = window.DataSourceRegistry;
    var fetchPromise;
    if (registry && typeof registry.fetchFirstAvailable === 'function') {
      fetchPromise = registry.fetchFirstAvailable(onProgress, { country: countryId });
    } else {
      fetchPromise = Promise.reject(new Error('DataSourceRegistry not available'));
    }

    return fetchPromise.then(function (result) {
      onProgress({ stage: 'processing', message: I.t('loading.processing') });
      self.rawStations = result.stations;
      self.currentSourceName = result.sourceLabel || result.sourceId || 'unknown';
      self.lastUpdated = new Date();
      self.processDataset();
      return self.saveToCache(self.rawStations, self.lastUpdated.getTime(), countryId).then(function () {
        onProgress({ stage: 'ready', message: I.t('loading.ready', { source: self.currentSourceName }) });
        console.info(I.t('console.datasetVia', { source: self.currentSourceName }), result.meta || '');
        return {
          source: result.sourceId,
          sourceLabel: result.sourceLabel,
          meta: result.meta || null,
          country: countryId,
          count: self.processedStations.length,
          timestamp: self.lastUpdated,
          dateString: result.dateString || self.lastUpdated.toLocaleString()
        };
      });
    }).catch(function (err) {
      console.warn(I.t('console.allSourcesFailed'), err.message);
      // 3. Fallback to the stale cache of this country
      return self.loadFromCache(countryId).then(function (staleCached) {
        if (staleCached && staleCached.data) {
          onProgress({ stage: 'cache_stale', message: I.t('loading.staleCache') });
          self.rawStations = staleCached.data;
          self.lastUpdated = new Date(staleCached.timestamp);
          self.processDataset();
          return { source: 'stale_cache', country: countryId, count: self.processedStations.length, timestamp: self.lastUpdated };
        }
        throw new Error(I.t('loading.failed', { message: 'no data source available' }).replace('❌ ', ''));
      });
    });
  },

  /**
   * Text normalizer (strips accents, lowercases, trims) used by the search
   * index and the accent-insensitive field lookups.
   */
  normalizeText: function (text) {
    if (!text) return '';
    return text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  },

  /**
   * Parse a price value into a float. Accepts the Spanish decimal comma
   * format ("1,589") and plain numbers/dot decimals ("1.589") used by the
   * other adapters. Returns null for missing/invalid values.
   */
  parsePrice: function (val) {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'number') return isFinite(val) && val > 0 ? val : null;
    var clean = String(val).replace(',', '.').trim();
    var num = parseFloat(clean);
    return isNaN(num) || num <= 0 ? null : num;
  },

  /**
   * Parse a coordinate into a float. Accepts the Spanish decimal comma
   * format ("39,211417") and plain numbers. Scaled open-data values
   * (degrees × 100000) are already normalized by the adapters.
   */
  parseCoord: function (val) {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'number') return isFinite(val) ? val : null;
    var clean = String(val).replace(',', '.').trim();
    var num = parseFloat(clean);
    return isNaN(num) ? null : num;
  },

  /**
   * Process raw stations (canonical schema) into optimized in-memory objects
   */
  processDataset: function () {
    var self = this;
    self.provinces = new Set();
    self.municipalities = new Map();

    self.processedStations = self.rawStations.map(function (s, index) {
      var lat = self.parseCoord(s['Latitud']);
      var lng = self.parseCoord(s['Longitud (WGS84)']);

      var rotulo = (s['R\u00f3tulo'] || s['Rótulo'] || 'INDEPENDENT').trim();
      var municipio = (s['Municipio'] || '').trim();
      var provincia = (s['Provincia'] || '').trim();
      var localidad = (s['Localidad'] || '').trim();
      var direccion = (s['Direcci\u00f3n'] || s['Dirección'] || '').trim();
      var cp = (s['C.P.'] || '').trim();
      var horario = (s['Horario'] || '').trim();
      var id = s['IDEESS'] || ('station_' + index);

      // Build the structured per-fuel price map
      var prices = {};
      var hasAnyPrice = false;
      for (var fuelKey in FUEL_TYPES) {
        if (!Object.prototype.hasOwnProperty.call(FUEL_TYPES, fuelKey)) continue;
        var apiKey = FUEL_TYPES[fuelKey].apiKey;
        var rawPrice = s[apiKey];
        if (!rawPrice) {
          // Accent-insensitive key fallback (open-data XLS headers, etc.)
          var keys = Object.keys(s);
          for (var k = 0; k < keys.length; k++) {
            if (self.normalizeText(keys[k]) === self.normalizeText(apiKey)) {
              rawPrice = s[keys[k]];
              break;
            }
          }
        }
        var price = self.parsePrice(rawPrice);
        prices[fuelKey] = price;
        if (price !== null) hasAnyPrice = true;
      }

      if (provincia) {
        self.provinces.add(provincia);
        if (!self.municipalities.has(provincia)) {
          self.municipalities.set(provincia, new Set());
        }
        if (municipio) {
          self.municipalities.get(provincia).add(municipio);
        }
      }

      // 24h flag
      var is24h = /24\s*h|24\s*horas|L-D:\s*24H/i.test(horario);

      return {
        id: id,
        rotulo: rotulo,
        rotuloNorm: self.normalizeText(rotulo),
        municipio: municipio,
        municipioNorm: self.normalizeText(municipio),
        provincia: provincia,
        provinciaNorm: self.normalizeText(provincia),
        localidad: localidad,
        direccion: direccion,
        cp: cp,
        horario: horario,
        is24h: is24h,
        lat: lat,
        lng: lng,
        hasCoords: lat !== null && lng !== null && lat > 20 && lat < 55 && lng > -20 && lng < 15,
        tipoVenta: s['Tipo Venta'] || 'P',
        prices: prices,
        hasAnyPrice: hasAnyPrice,
        // Search index combining all searchable properties
        searchIndex: self.normalizeText(rotulo + ' ' + municipio + ' ' + provincia + ' ' + localidad + ' ' + direccion + ' ' + cp)
      };
    });
  },

  /**
   * Haversine formula to compute the distance in km between two GPS points
   */
  calculateDistance: function (lat1, lon1, lat2, lon2) {
    if (lat1 === null || lon1 === null || lat2 === null || lon2 === null) return null;
    var R = 6371; // Earth radius in km
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLon = (lon2 - lon1) * Math.PI / 180;
    var a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  },

  /**
   * Filter and sort stations with high performance
   */
  filterStations: function (criteria) {
    criteria = criteria || {};
    var self = this;
    var I = window.I18N;
    var fuelType = criteria.fuelType || 'gasolina95';
    var searchText = criteria.searchText || '';
    var brandQuery = criteria.brandQuery || '';
    var province = criteria.province || '';
    var municipio = criteria.municipio || '';
    var only24h = criteria.only24h || false;
    var userLocation = criteria.userLocation || null; // { lat, lng }
    var maxDistance = criteria.maxDistance !== undefined ? criteria.maxDistance : null; // km
    var maxPrice = criteria.maxPrice !== undefined ? criteria.maxPrice : null;
    var sortBy = criteria.sortBy || 'price_asc';
    var limit = criteria.limit !== undefined ? criteria.limit : 200;
    var favoriteIds = criteria.favoriteIds || [];

    // Province & Municipality accept a single value OR an array of values
    // (multi-select pickers). A station passes when it matches ANY entry.
    var provinces = Array.isArray(province) ? province : (province ? [province] : []);
    var municipios = Array.isArray(municipio) ? municipio : (municipio ? [municipio] : []);

    var normSearch = self.normalizeText(searchText);
    var brandRegex = brandQuery ? new RegExp(brandQuery, 'i') : null;
    var onlyFavorites = criteria.onlyFavorites || false;

    var filtered = [];
    var fuelPrices = [];

    for (var i = 0; i < self.processedStations.length; i++) {
      var s = self.processedStations[i];

      // Favorite filter if requested
      if (onlyFavorites && favoriteIds.indexOf(s.id) === -1) continue;

      // Fuel type check: must sell the selected fuel
      var price = s.prices[fuelType];
      if (price === null || price === undefined) continue;

      // Max price filter
      if (maxPrice !== null && price > maxPrice) continue;

      // 24 hours filter
      if (only24h && !s.is24h) continue;

      // Province/region filter (multi-select: match ANY chosen entry)
      if (provinces.length && provinces.indexOf(s.provincia) === -1) continue;

      // Municipality/city filter (multi-select: match ANY chosen entry)
      if (municipios.length && municipios.indexOf(s.municipio) === -1) continue;

      // Brand quick filter
      if (brandRegex && !brandRegex.test(s.rotulo)) continue;

      // Text search in the multi-field index
      if (normSearch && s.searchIndex.indexOf(normSearch) === -1) continue;

      // Distance calculation
      var distance = null;
      if (userLocation && userLocation.lat && userLocation.lng && s.hasCoords) {
        distance = self.calculateDistance(userLocation.lat, userLocation.lng, s.lat, s.lng);
      }

      // Distance radius filter: strictly exclude stations whose real distance
      // cannot be computed (broken/missing coordinates) and any station
      // beyond the configured radius.
      if (maxDistance !== null) {
        if (distance === null) continue;
        if (distance > maxDistance) continue;
      }

      fuelPrices.push(price);
      filtered.push(Object.assign({}, s, {
        currentPrice: price,
        distance: distance !== null ? Math.round(distance * 10) / 10 : null
      }));
    }

    // Compute statistics for the filtered pool
    var stats = self.computePriceStats(fuelPrices);

    // Sorting
    filtered.sort(function (a, b) {
      if (sortBy === 'price_asc') return a.currentPrice - b.currentPrice;
      if (sortBy === 'price_desc') return b.currentPrice - a.currentPrice;
      if (sortBy === 'distance_asc') {
        if (a.distance === null && b.distance === null) return 0;
        if (a.distance === null) return 1;
        if (b.distance === null) return -1;
        return a.distance - b.distance;
      }
      if (sortBy === 'rotulo_asc') return a.rotulo.localeCompare(b.rotulo);
      if (sortBy === 'municipio_asc') return a.municipio.localeCompare(b.municipio);
      return 0;
    });

    // Grouping helper if requested
    var groupBy = criteria.groupBy || 'none';
    var groupedData = null;
    if (groupBy && groupBy !== 'none') {
      groupedData = self.groupStations(filtered, groupBy);
    }

    return {
      totalMatches: filtered.length,
      stations: limit > 0 ? filtered.slice(0, limit) : filtered,
      allStationsForMap: filtered,
      groupedData: groupedData,
      groupBy: groupBy,
      stats: stats,
      fuelTypeInfo: FUEL_TYPES[fuelType]
    };
  },

  /**
   * Group stations by a given field (municipio, rotulo, provincia)
   */
  groupStations: function (stations, groupBy) {
    var groupsMap = new Map();

    stations.forEach(function (s) {
      var groupKey = 'N/A';
      if (groupBy === 'municipio') groupKey = s.municipio || 'N/A';
      else if (groupBy === 'rotulo') groupKey = s.rotulo || 'N/A';
      else if (groupBy === 'provincia') groupKey = s.provincia || 'N/A';

      if (!groupsMap.has(groupKey)) {
        groupsMap.set(groupKey, { groupKey: groupKey, count: 0, prices: [], stations: [] });
      }
      var g = groupsMap.get(groupKey);
      g.count++;
      g.prices.push(s.currentPrice);
      g.stations.push(s);
    });

    var groups = [];
    groupsMap.forEach(function (g) {
      var minPrice = Math.min.apply(null, g.prices);
      var maxPrice = Math.max.apply(null, g.prices);
      var sum = g.prices.reduce(function (a, b) { return a + b; }, 0);
      var avgPrice = sum / g.prices.length;
      groups.push({
        groupKey: g.groupKey,
        count: g.count,
        minPrice: Math.round(minPrice * 1000) / 1000,
        maxPrice: Math.round(maxPrice * 1000) / 1000,
        avgPrice: Math.round(avgPrice * 1000) / 1000,
        stations: g.stations
      });
    });

    // Sort groups by minimum price ascending
    groups.sort(function (a, b) { return a.minPrice - b.minPrice; });
    return groups;
  },

  /**
   * Compute min, avg, max, quartiles and savings
   */
  computePriceStats: function (prices) {
    if (!prices || prices.length === 0) {
      return { min: 0, avg: 0, max: 0, count: 0, savings50L: 0, p25: 0, p75: 0 };
    }

    var sum = 0;
    var min = Infinity;
    var max = -Infinity;
    for (var i = 0; i < prices.length; i++) {
      var p = prices[i];
      sum += p;
      if (p < min) min = p;
      if (p > max) max = p;
    }

    var avg = sum / prices.length;
    var sorted = prices.slice().sort(function (a, b) { return a - b; });
    var p25 = sorted[Math.floor(sorted.length * 0.25)] || min;
    var p75 = sorted[Math.floor(sorted.length * 0.75)] || max;
    var savings50L = Math.max(0, (avg - min) * 50);

    return {
      min: Math.round(min * 1000) / 1000,
      avg: Math.round(avg * 1000) / 1000,
      max: Math.round(max * 1000) / 1000,
      p25: Math.round(p25 * 1000) / 1000,
      p75: Math.round(p75 * 1000) / 1000,
      count: prices.length,
      savings50L: Math.round(savings50L * 100) / 100
    };
  },

  /**
   * Get the sorted list of all provinces/regions
   */
  getProvincesList: function () {
    var arr = Array.from(this.provinces);
    return arr.sort(function (a, b) { return a.localeCompare(b); });
  },

  /**
   * Get municipalities for a specific province/region
   */
  getMunicipalitiesList: function (province) {
    if (!province || !this.municipalities.has(province)) return [];
    var arr = Array.from(this.municipalities.get(province));
    return arr.sort(function (a, b) { return a.localeCompare(b); });
  },

  /**
   * Get every municipality in the dataset (union of all regions), sorted
   * alphabetically. Used by the multi-select municipality picker when no
   * region restrictions are active.
   */
  getAllMunicipalitiesList: function () {
    var union = new Set();
    this.municipalities.forEach(function (set) {
      set.forEach(function (m) { union.add(m); });
    });
    var arr = Array.from(union);
    return arr.sort(function (a, b) { return a.localeCompare(b); });
  }
};

// Export the shared instance
window.FuelDataAPI = FuelDataAPI;
window.fuelDataAPI = new FuelDataAPI();
// Backwards-compatible alias (older code referenced window.mitecoAPI)
window.mitecoAPI = window.fuelDataAPI;
window.FUEL_TYPES = FUEL_TYPES;
