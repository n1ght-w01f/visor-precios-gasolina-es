/**
 * Fuel Prices - Map & Leaflet Visualization Module
 * ================================================
 * Handles map initialization (per-country center), custom SVG price pins,
 * marker clustering, interactive popups with navigation shortcuts, station
 * panel persistence across re-renders, and bounds auto-fitting. All UI
 * strings are resolved through I18N.
 */

function FuelMap(mapContainerId) {
  mapContainerId = mapContainerId || 'fuel-map';
  this.containerId = mapContainerId;
  this.map = null;
  this.markersGroup = null;
  this.userMarker = null;
  this.userCircle = null;
  this.currentMarkers = new Map(); // id -> L.Marker
  this.isInitialized = false;
  // --- Station panel persistence across re-renders (mobile bug fix) ---
  this._activePopupStationId = null; // station whose popup is open
  this._rebuildingMarkers = false;   // true while clearLayers() destroys popups
  this._stationById = new Map();     // id -> station of the last render (for popup restore)
  this._lastFuelTypeInfo = null;     // active fuel of the last render
  this._stationPopup = null;         // standalone popup (not bound to any marker)
}

FuelMap.prototype = {

  /**
   * Initialize the Leaflet map instance (center depends on the country)
   */
  init: function (defaultCenter, defaultZoom) {
    defaultCenter = defaultCenter || [40.4168, -3.7038];
    defaultZoom = defaultZoom || 6;
    if (this.isInitialized) return;

    var self = this;
    var mapEl = document.getElementById(this.containerId);
    if (!mapEl) return;

    // Create the Leaflet map — OpenStreetMap standard tiles (free & open, no API key)
    self.map = L.map(self.containerId, {
      center: defaultCenter,
      zoom: defaultZoom,
      zoomControl: false
    });

    // Custom modern zoom control in the top-right
    L.control.zoom({ position: 'topright' }).addTo(self.map);

    // OpenStreetMap-based base layers (all free, no API key needed).
    // Each defines whether it should keep the dark-theme tile inversion.
    self.BASE_LAYERS = {
      osm: {
        name: 'OSM Standard',
        url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
        options: {
          maxZoom: 19, subdomains: 'abc',
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
        },
        invertDark: true
      },
      osmfr: {
        name: 'OSM France',
        url: 'https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png',
        options: {
          maxZoom: 20, subdomains: 'abc',
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> / OpenStreetMap France'
        },
        invertDark: true
      },
      hot: {
        name: 'Humanitarian (HOT)',
        url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
        options: {
          maxZoom: 19, subdomains: 'abc',
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors, style <a href="https://www.hotosm.org/" target="_blank" rel="noopener">HOT</a>'
        },
        invertDark: true
      },
      topo: {
        name: 'Topographic (OpenTopoMap)',
        url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
        options: {
          maxZoom: 17, subdomains: 'abc',
          attribution: '&copy; <a href="https://www.opentopomap.org" target="_blank" rel="noopener">OpenTopoMap</a> (CC-BY-SA), data &copy; OpenStreetMap'
        },
        invertDark: false
      },
      sat: {
        name: 'Satellite (Esri)',
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        options: {
          maxZoom: 18,
          attribution: 'Imagery &copy; <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics'
        },
        invertDark: false
      },
      claro: {
        name: 'Light minimal (Esri)',
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
        options: {
          maxZoom: 16,
          attribution: 'Tiles &copy; <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a> &mdash; Esri, HERE, Garmin, FAO'
        },
        invertDark: true
      }
    };

    // Build all layer instances (inactive ones fetch no tiles)
    self.baseLayers = {};
    var layersByName = {};
    for (var id in self.BASE_LAYERS) {
      if (Object.prototype.hasOwnProperty.call(self.BASE_LAYERS, id)) {
        self.baseLayers[id] = L.tileLayer(self.BASE_LAYERS[id].url, self.BASE_LAYERS[id].options);
        layersByName[self.BASE_LAYERS[id].name] = self.baseLayers[id];
      }
    }

    // Restore the last layer chosen by the user (or default to OSM)
    var initialId = localStorage.getItem('fuel_map_layer') || localStorage.getItem('miteco_map_layer');
    if (!self.BASE_LAYERS[initialId]) initialId = 'osm';
    self.currentBaseId = initialId;
    self.map.addLayer(self.baseLayers[initialId]);

    // Foldable layers list control (bottom-left, away from zoom & app buttons)
    L.control.layers(layersByName, {}, {
      position: 'bottomleft',
      collapsed: true
    }).addTo(self.map);

    // Persist the user's choice + toggle the dark-invert exemption
    self.map.on('baselayerchange', function (e) {
      var key = Object.keys(self.baseLayers).find(function (k) { return self.baseLayers[k] === e.layer; });
      if (!key) return;
      self.currentBaseId = key;
      try {
        localStorage.setItem('fuel_map_layer', key);
      } catch (err) { /* storage may be unavailable */ }
      self.updateTileInvertExemption();
    });
    self.updateTileInvertExemption();

    // Initialize the MarkerClusterGroup with custom styling
    self.markersGroup = L.markerClusterGroup({
      chunkedLoading: true,
      maxClusterRadius: 45,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      iconCreateFunction: function (cluster) {
        var count = cluster.getChildCount();
        var size = 'small';
        if (count > 50) size = 'medium';
        if (count > 200) size = 'large';
        return L.divIcon({
          html: '<div class="fuel-cluster fuel-cluster-' + size + '"><span>' + count + '</span></div>',
          className: 'custom-cluster-icon',
          iconSize: L.point(40, 40)
        });
      }
    });

    self.map.addLayer(self.markersGroup);
    self.isInitialized = true;

    // Track which station has its popup open (bound popups and the standalone
    // popup) and wire each popup's favorite button. On mobile this lets the
    // station panel be restored whenever a re-render (filters, live GPS...)
    // destroys the markers.
    self.map.on('popupopen', function (e) {
      var source = e.popup && e.popup._source;
      var id = (source && source._stationId) || (e.popup && e.popup._stationId);
      if (!id) return;
      self._activePopupStationId = id;
      var btn = document.querySelector('.popup-fav-btn[data-id="' + id + '"]');
      if (btn && window.favoritesManager && !btn.dataset.wired) {
        btn.dataset.wired = '1';
        btn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var nowFav = window.favoritesManager.toggleFavorite(id);
          btn.innerHTML = nowFav ? '★' : '☆';
          btn.classList.toggle('active', nowFav);
          if (window.app) window.app.onFavoritesChanged();
        });
      }
    });
    self.map.on('popupclose', function (e) {
      // Only treat it as "closed by the user" when no marker rebuild is in
      // progress and the closed popup is the one being tracked.
      var source = e.popup && e.popup._source;
      var id = (source && source._stationId) || (e.popup && e.popup._stationId);
      if (self._rebuildingMarkers) return;
      if (id && id !== self._activePopupStationId) return;
      self._activePopupStationId = null;
    });

    // Handle container resize gracefully
    setTimeout(function () { self.map.invalidateSize(); }, 200);
  },

  /**
   * Recentre the map for a country (used when switching countries)
   */
  setCountryView: function (center, zoom) {
    if (!this.map) return;
    this.map.setView(center, zoom);
  },

  /**
   * Some tile styles must NOT be inverted in dark mode (satellite, colored
   * topo maps...). Controlled via a class on the map container.
   */
  updateTileInvertExemption: function () {
    var def = this.BASE_LAYERS[this.currentBaseId];
    var container = document.getElementById(this.containerId);
    if (!container) return;
    container.classList.toggle('no-invert', !(def && def.invertDark));
  },

  /**
   * Determine the marker color badge relative to the price pool
   */
  getPriceTier: function (price, stats) {
    if (!stats || !stats.p25 || !stats.p75) return 'normal';
    if (price <= stats.p25) return 'cheap';       // Top 25% cheapest (green)
    if (price >= stats.p75) return 'expensive';   // Top 25% most expensive (red)
    return 'medium';                              // Middle tier (amber)
  },

  /**
   * Create the custom HTML / SVG marker icon with a price badge
   */
  createPriceMarkerIcon: function (station, tier) {
    var priceFormatted = station.currentPrice ? station.currentPrice.toFixed(3) + '€' : '--';
    var tierClass = 'tier-' + tier;
    // Clean, modern floating pin with a price tag
    var html =
      '<div class="custom-station-pin ' + tierClass + '" id="pin-' + station.id + '">' +
        '<div class="pin-badge"><span class="pin-price">' + priceFormatted + '</span></div>' +
        '<div class="pin-tail"></div>' +
      '</div>';
    return L.divIcon({
      html: html,
      className: 'fuel-pin-wrapper',
      iconSize: [60, 34],
      iconAnchor: [30, 34],
      popupAnchor: [0, -32]
    });
  },

  /**
   * Generate the popup HTML for a station
   */
  createPopupContent: function (station, fuelTypeInfo) {
    var I = window.I18N;
    var isFav = window.favoritesManager ? window.favoritesManager.isFavorite(station.id) : false;
    var favIcon = isFav ? '★' : '☆';
    var favClass = isFav ? 'active' : '';

    // Fuel price pills
    var fuelListHtml = '<div class="popup-fuels-grid">';
    for (var key in window.FUEL_TYPES) {
      if (!Object.prototype.hasOwnProperty.call(window.FUEL_TYPES, key)) continue;
      var fuel = window.FUEL_TYPES[key];
      var price = station.prices[key];
      if (price !== null && price !== undefined) {
        var isCurrentFuel = key === fuelTypeInfo.id;
        fuelListHtml +=
          '<div class="popup-fuel-pill ' + (isCurrentFuel ? 'highlighted' : '') + '">' +
            '<span class="fuel-label">' + escapeHtml(I.fuelShortName(key)) + '</span>' +
            '<span class="fuel-val">' + price.toFixed(3) + ' €</span>' +
          '</div>';
      }
    }
    fuelListHtml += '</div>';

    // Google Maps & Waze navigation URLs
    var mapsUrl = 'https://www.google.com/maps/dir/?api=1&destination=' + station.lat + ',' + station.lng;
    var wazeUrl = 'https://waze.com/ul?ll=' + station.lat + ',' + station.lng + '&navigate=yes';
    var hoursText = station.horario ? escapeHtml(station.horario) : I.t('map.noHours');
    var distanceRow = '';
    if (station.distance !== null && station.distance !== undefined) {
      distanceRow =
        '<div class="popup-info-row">' +
          '<svg class="popup-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polygon points="3 11 22 2 13 21 11 13 3 11"></polygon></svg>' +
          '<span>' + I.t('map.distanceAway', { km: station.distance }) + '</span>' +
        '</div>';
    }

    return (
      '<div class="station-popup-card">' +
        '<div class="popup-header">' +
          '<div class="popup-brand-badge">' + escapeHtml(station.rotulo) + '</div>' +
          '<button class="popup-fav-btn ' + favClass + '" data-id="' + station.id + '" title="' + escapeHtml(I.t('map.favTitle')) + '">' + favIcon + '</button>' +
        '</div>' +
        '<div class="popup-price-hero">' +
          '<span class="popup-fuel-type">' + escapeHtml(I.fuelName(fuelTypeInfo.id)) + '</span>' +
          '<span class="popup-hero-price">' + (station.currentPrice ? station.currentPrice.toFixed(3) : '--') + ' <small>€/L</small></span>' +
        '</div>' +
        '<div class="popup-info-rows">' +
          '<div class="popup-info-row">' +
            '<svg class="popup-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>' +
            '<span>' + escapeHtml(station.direccion) + ', <strong>' + escapeHtml(station.municipio) + '</strong> (' + escapeHtml(station.provincia) + ')</span>' +
          '</div>' +
          '<div class="popup-info-row">' +
            '<svg class="popup-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>' +
            '<span>' + hoursText + (station.is24h ? ' <span class="badge-24h">24H</span>' : '') + '</span>' +
          '</div>' +
          distanceRow +
        '</div>' +
        '<div class="popup-fuels-section">' +
          '<div class="popup-section-title">' + I.t('map.allFuels') + '</div>' +
          fuelListHtml +
        '</div>' +
        '<div class="popup-actions">' +
          '<a href="' + mapsUrl + '" target="_blank" rel="noopener noreferrer" class="btn-nav-action btn-maps">' +
            '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polygon points="3 11 22 2 13 21 11 13 3 11"></polygon></svg>' +
            'Google Maps' +
          '</a>' +
          '<a href="' + wazeUrl + '" target="_blank" rel="noopener noreferrer" class="btn-nav-action btn-waze">' +
            '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><path d="M8 12h8"></path></svg>' +
            'Waze' +
          '</a>' +
        '</div>' +
      '</div>'
    );
  },

  /**
   * Open a station's info panel using a STANDALONE popup (not bound to any
   * marker). Why? Every re-render (filters, live GPS...) destroys markers and
   * MarkerCluster re-groups them ~300 ms later in async chunks; each marker
   * 'remove' event closes its bound popup (bindPopup registers
   * remove: closePopup). A map-level popup never receives those events, so
   * the panel stays open until the user closes it or selects another station.
   *
   * In restore mode autoPan is disabled: a re-render must not yank the
   * camera toward the pin, only keep the panel visible where it was.
   */
  openStationPopupAt: function (station, restoreMode) {
    if (!this.map || !station || !station.hasCoords) return;
    if (!this._stationPopup) {
      this._stationPopup = L.popup({
        maxWidth: 320,
        autoClose: true,
        className: 'station-custom-leaflet-popup'
      });
    }
    var popup = this._stationPopup;
    var prevAutoPan = popup.options.autoPan;
    if (restoreMode) popup.options.autoPan = false;
    try {
      popup._stationId = station.id;
      popup
        .setLatLng([station.lat, station.lng])
        .setContent(this.createPopupContent(station, this._lastFuelTypeInfo || window.FUEL_TYPES.gasolina95));
      this.map.openPopup(popup);
    } finally {
      if (restoreMode) popup.options.autoPan = prevAutoPan;
    }
  },

  /**
   * Update the map markers with a new station dataset
   */
  renderStations: function (stations, fuelTypeInfo, stats, autoFit) {
    if (!this.map || !this.markersGroup) return;
    var self = this;
    autoFit = !!autoFit;

    self._lastFuelTypeInfo = fuelTypeInfo;

    // Remember the open panel to restore it after the rebuild
    var reopenStationId = self._activePopupStationId;
    self._rebuildingMarkers = true;

    // Close the standalone popup during the rebuild: its map layer interferes
    // with MarkerCluster's async painting (chunkedLoading) on large datasets;
    // it is restored right after.
    var stationPopupWasOpen = !!(self._stationPopup && self._stationPopup._map);
    if (stationPopupWasOpen) self.map.closePopup(self._stationPopup);

    self.markersGroup.clearLayers();
    self.currentMarkers.clear();
    self._stationById.clear();

    var validLatLngs = [];

    for (var i = 0; i < stations.length; i++) {
      self._stationById.set(stations[i].id, stations[i]);
    }

    // Limit map pins to 1000 at a time for maximum smoothness
    var maxPins = Math.min(stations.length, 1000);

    for (var j = 0; j < maxPins; j++) {
      var s = stations[j];
      if (!s.hasCoords) continue;

      var tier = self.getPriceTier(s.currentPrice, stats);
      var icon = self.createPriceMarkerIcon(s, tier);

      var marker = L.marker([s.lat, s.lng], {
        icon: icon,
        title: s.rotulo + ' - ' + s.currentPrice.toFixed(3) + '€'
      });
      marker._stationId = s.id; // used to track the open popup (popupopen)

      // Bind the rich popup (direct touch interaction with the pin)
      marker.bindPopup(
        (function (st, ft) { return function () { return self.createPopupContent(st, ft); }; })(s, fuelTypeInfo),
        { maxWidth: 320, className: 'station-custom-leaflet-popup' }
      );

      self.markersGroup.addLayer(marker);
      self.currentMarkers.set(s.id, marker);
      validLatLngs.push([s.lat, s.lng]);
    }

    self._rebuildingMarkers = false;

    // Restore the info panel if the station is still in the dataset.
    if (reopenStationId) {
      var st = self._stationById.get(reopenStationId);
      if (st && st.hasCoords) {
        self.openStationPopupAt(st, true);
      } else {
        // The station is no longer in the results: close the panel.
        if (self._stationPopup && self._stationPopup._map) self.map.closePopup(self._stationPopup);
        self._activePopupStationId = null;
      }
    }

    if (autoFit && validLatLngs.length > 0) {
      self.map.fitBounds(validLatLngs, {
        padding: [40, 40],
        maxZoom: 14
      });
    }
  },

  /**
   * Pan to a station and open its info panel
   */
  flyToStation: function (station) {
    var self = this;
    if (!self.map || !station || !station.hasCoords) return;

    self.map.setView([station.lat, station.lng], 15, { animate: true });

    setTimeout(function () {
      // Always use the fresh data of the last render (computed distance,
      // current price...) in case a re-render (e.g. live GPS) updated the
      // dataset in between.
      var target = self._stationById.get(station.id) || station;
      self.openStationPopupAt(target);
    }, 300);
  },

  /**
   * Set the user location marker and radius circle
   */
  setUserLocation: function (lat, lng, radiusKm) {
    if (!this.map) return;
    var self = this;

    if (self.userMarker) self.map.removeLayer(self.userMarker);
    if (self.userCircle) self.map.removeLayer(self.userCircle);

    // User position pulse icon
    var userIcon = L.divIcon({
      html: '<div class="user-pulse-marker"><div class="pulse-ring"></div><div class="pulse-dot"></div></div>',
      className: 'user-marker-wrapper',
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    });

    self.userMarker = L.marker([lat, lng], { icon: userIcon }).addTo(self.map);
    self.userMarker.bindTooltip(window.I18N.t('map.userLocation'), { permanent: false, direction: 'top' });

    if (radiusKm) {
      self.userCircle = L.circle([lat, lng], {
        radius: radiusKm * 1000,
        color: '#3b82f6',
        fillColor: '#3b82f6',
        fillOpacity: 0.1,
        weight: 1.5,
        dashArray: '4, 6'
      }).addTo(self.map);
    }
  },

  /**
   * Remove the user location marker and radius circle from the map
   */
  removeUserLocation: function () {
    if (!this.map) return;
    if (this.userMarker) {
      this.map.removeLayer(this.userMarker);
      this.userMarker = null;
    }
    if (this.userCircle) {
      this.map.removeLayer(this.userCircle);
      this.userCircle = null;
    }
  },

  /**
   * Trigger a resize when the layout shifts
   */
  invalidateSize: function () {
    if (this.map) {
      this.map.invalidateSize();
    }
  }
};

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

window.FuelMap = FuelMap;
window.fuelMap = new FuelMap('fuel-map');
// Backwards-compatible alias (older code referenced window.mitecoMap)
window.mitecoMap = window.fuelMap;
