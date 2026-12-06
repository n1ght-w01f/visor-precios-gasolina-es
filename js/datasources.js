/**
 * Fuel Prices - Data Source Registry (hybrid multi-API fallback system)
 * =====================================================================
 * Replaces the old "direct + proxies of a single origin" scheme with a
 * modular registry of data sources ordered by priority. Each source defines:
 *
 *   {
 *     id:        unique identifier (string),
 *     label:     readable name (used in logs and the loading screen),
 *     priority:  integer; LOWER = higher priority (tried first),
 *     enabled:   boolean; disabled sources are skipped,
 *     countries: array of country codes this source serves (['ES'], ['FR']...),
 *     timeoutMs: timeout per transport attempt,
 *     useProxies: if true, after the direct request the public CORS proxies
 *                 are attempted (useful for endpoints without CORS headers),
 *     fetch:     async ({ onProgress }) => { stations: [...], dateString?, meta? }
 *                MUST throw on any failure so the flow moves to the next
 *                source. MUST return the dataset normalized to the canonical
 *                model (see "canonical model" below).
 *   }
 *
 * CANONICAL MODEL: every adapter normalizes its API to the raw "MITECO-style"
 * schema expected by FuelDataAPI.processDataset() in js/api.js:
 *   IDEESS, Rótulo, Dirección, Municipio, Provincia, Localidad, C.P., Horario,
 *   Latitud, "Longitud (WGS84)", "Tipo Venta" and "Precio <Fuel>".
 *
 * Included sources (priority order, per country):
 *   ES: 1) MITECO official API (energia.serviciosmin.gob.es, legacy
 *          sedeaplicaciones.minetur.gob.es as mirror) — 2) Gasolina hoy CSV —
 *       3) Precioil — 4) MITECO open data XLS (Geoportal).
 *   FR: 1) data.economie.gouv.fr Opendatasoft instant flux (export JSON) —
 *       2) donnees.roulez-eco.fr official instant ZIP (XML, unzipped in the
 *          browser with fflate loaded on demand).
 *
 * Adding a new source = DataSourceRegistry.register({...}). Priority order,
 * enablement and endpoints are configurable without touching anything else.
 * Fuel price keys are centralized in FUEL_PRICE_KEYS (canonical MITECO names).
 */

(function () {
  'use strict';

  /* Canonical price keys (the raw MITECO field names the internal parser expects) */
  var FUEL_PRICE_KEYS = {
    gasolina95: 'Precio Gasolina 95 E5',
    gasolina98: 'Precio Gasolina 98 E5',
    gasoleoA: 'Precio Gasoleo A',
    gasoleoPremium: 'Precio Gasoleo Premium',
    gasoleoB: 'Precio Gasoleo B',
    glp: 'Precio Gases licuados del petr\u00f3leo',
    gnc: 'Precio Gas Natural Comprimido',
    adblue: 'Precio Adblue',
    dieselRenovable: 'Precio Di\u00e9sel Renovable',
    hidrogeno: 'Precio Hidrogeno',
    e10: 'Precio Gasolina 95 E10',
    e85: 'Precio Gasolina 95 E85'
  };

  /* ==========================================================================
     Network utilities: fetch with timeout + transport chain
     ========================================================================== */

  function DataSourceError(message, info) {
    info = info || {};
    var err = new Error(message);
    err.name = 'DataSourceError';
    err.status = info.status || null;
    err.url = info.url || null;
    err.transport = info.transport || null;
    err.cause = info.cause || null;
    return err;
  }

  /** i18n helper for user-visible progress messages (console stays English). */
  function msg(key, params) {
    if (window.I18N && typeof window.I18N.t === 'function') return window.I18N.t(key, params);
    return key;
  }

  /**
   * GET request with an AbortController timeout.
   * Any HTTP >= 400 (including 503 "Service Unavailable" and equivalents)
   * throws so the fallback flow continues with the next transport/source.
   */
  function fetchWithTimeout(url, opts) {
    opts = opts || {};
    var timeoutMs = opts.timeoutMs || 15000;
    var headers = opts.headers || {};
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
    return fetch(url, { method: 'GET', headers: headers, signal: controller.signal, cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) {
          throw DataSourceError(('HTTP ' + res.status + ' ' + (res.statusText || '')).trim(), { status: res.status, url: url });
        }
        return res;
      })
      .catch(function (err) {
        if (err && err.name === 'DataSourceError') throw err;
        var isTimeout = err && err.name === 'AbortError';
        throw DataSourceError(isTimeout ? ('Timeout after ' + timeoutMs + ' ms') : ('Network or CORS failure: ' + (err && err.message)), { url: url, cause: err });
      })
      .finally(function () { clearTimeout(timer); });
  }

  /**
   * Public CORS proxies used as a backup when a source allows it and the
   * direct request fails. `extractJson` unwraps proxy envelope formats.
   */
  var PROXY_TRANSPORTS = [
    {
      name: 'proxy-allorigins-raw',
      build: function (url) { return 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url); },
      extractJson: function (j) { return j; }
    },
    {
      name: 'proxy-allorigins-get',
      build: function (url) { return 'https://api.allorigins.win/get?url=' + encodeURIComponent(url); },
      // allorigins /get wraps the payload in { contents: "<json as text>" }
      extractJson: function (j) { return (j && typeof j.contents === 'string') ? JSON.parse(j.contents) : (j && j.contents); }
    },
    {
      name: 'proxy-corsproxy',
      build: function (url) { return 'https://corsproxy.io/?' + encodeURIComponent(url); },
      extractJson: function (j) { return j; }
    },
    {
      name: 'proxy-codetabs',
      build: function (url) { return 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(url); },
      extractJson: function (j) { return j; }
    }
  ];

  /**
   * Download a text resource trying the direct transport and (optionally) the
   * proxies. Returns { text, transport, proxy } or throws the last error.
   */
  function fetchTextWithTransports(url, opts) {
    opts = opts || {};
    var useProxies = opts.useProxies !== false;
    var timeoutMs = opts.timeoutMs || 15000;
    var headers = opts.headers || {};
    var onProgress = opts.onProgress;

    var attempts = [{ name: 'direct', url: url }];
    if (useProxies) {
      PROXY_TRANSPORTS.forEach(function (p) {
        attempts.push({ name: p.name, url: p.build(url), proxy: p });
      });
    }

    var errors = [];
    var chain = Promise.reject();
    attempts.forEach(function (attempt) {
      chain = chain.catch(function () {
        if (onProgress && attempt.name !== 'direct') {
          onProgress({ transport: attempt.name, message: msg('loading.proxyRetry', { proxy: attempt.name }) });
        }
        return fetchWithTimeout(attempt.url, { timeoutMs: timeoutMs, headers: headers })
          .then(function (res) { return res.text(); })
          .then(function (text) { return { text: text, transport: attempt.name, proxy: attempt.proxy || null }; });
      }).catch(function (err) {
        errors.push(attempt.name + ': ' + (err && err.message));
        throw err; // keep the chain alive until every attempt has run
      });
    });

    return chain.catch(function (lastErr) {
      // lastErr belongs to the final attempt only; surface the full summary
      throw DataSourceError('No access to ' + url + '. Attempts \u2192 ' + errors.join(' | '), { url: url });
    });
  }

  /** Same as fetchTextWithTransports but parsing JSON with optional validation. */
  function fetchJsonWithTransports(url, opts) {
    opts = opts || {};
    var validate = opts.validate;
    return fetchTextWithTransports(url, opts).then(function (res) {
      var json;
      try {
        json = JSON.parse(res.text);
      } catch (err) {
        throw DataSourceError('Response is not valid JSON (' + res.transport + ')', { url: url, transport: res.transport, cause: err });
      }
      var finalJson = json;
      if (res.proxy && typeof res.proxy.extractJson === 'function') {
        try { finalJson = res.proxy.extractJson(json); } catch (e) { finalJson = json; }
      }
      if (validate && !validate(finalJson)) {
        throw DataSourceError('Unexpected response structure (' + res.transport + ')', { url: url, transport: res.transport });
      }
      return { json: finalJson, transport: res.transport };
    });
  }

  /* ==========================================================================
     Minimal CSV parser (RFC 4180): quotes, commas, embedded line breaks
     ========================================================================== */

  function parseCsv(text) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += c;
        }
      } else if (c === '"') {
        inQuotes = true;
      } else if (c === ',') {
        row.push(field); field = '';
      } else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else {
        field += c;
      }
    }
    if (field !== '' || row.length) { row.push(field); if (row.length > 1 || row[0] !== '') rows.push(row); }
    return rows;
  }

  /* ==========================================================================
     Normalization helpers -> canonical model (raw MITECO schema)
     ========================================================================== */

  // Price values: accepts "1,589" (MITECO style) and 1.589 / "1.589" (other
  // APIs). Always returns a string (or "") — processDataset() parses it.
  function toPriceString(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number') return isFinite(val) && val > 0 ? String(val) : '';
    var s = String(val).trim();
    return s;
  }

  // Coordinates: French open data ships SCALED integers/decimals ("4365100"
  // or "4725741.3021458" = degrees * 100000) while Spanish data uses decimal
  // strings with a comma. Normalizes everything to plain decimal strings.
  function toCoordString(val) {
    if (val === null || val === undefined || val === '') return '';
    if (typeof val === 'number') return isFinite(val) ? String(val) : '';
    var s = String(val).trim();
    if (!s) return '';
    var num = parseFloat(s.replace(',', '.'));
    if (isNaN(num)) return '';
    if (Math.abs(num) > 180) num = num / 100000; // scaled open data values
    return String(num);
  }

  function cleanText(val) {
    return val === null || val === undefined ? '' : String(val).trim();
  }

  function buildCanonicalStation(base) {
    // base: keys of the canonical raw schema already mapped by the adapter;
    // `base.prices` holds the canonical price fields injected via spread.
    var station = {
      'IDEESS': cleanText(base.id),
      'R\u00f3tulo': cleanText(base.rotulo),
      'Direcci\u00f3n': cleanText(base.direccion),
      'Municipio': cleanText(base.municipio),
      'Provincia': cleanText(base.provincia),
      'Localidad': cleanText(base.localidad),
      'C.P.': cleanText(base.cp),
      'Horario': cleanText(base.horario),
      'Latitud': toCoordString(base.lat),
      'Longitud (WGS84)': toCoordString(base.lng),
      'Tipo Venta': cleanText(base.tipoVenta) || 'P'
    };
    if (base.prices) {
      for (var key in base.prices) {
        if (Object.prototype.hasOwnProperty.call(base.prices, key)) {
          station[key] = base.prices[key];
        }
      }
    }
    return station;
  }

  /* ==========================================================================
     Included data sources (ordered by priority, tagged per country)
     ========================================================================== */

  var DATASOURCE_CONFIG = {
    // Official MITECO/MINETUR REST service published on two domains with an
    // identical schema: the current domain first (CORS enabled) and the
    // legacy domain as a mirror that spent a long time returning 503.
    mitecoRestUrls: [
      'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/',
      'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/'
    ],
    gasolinaHoyCsvUrl: 'https://preciosgasolina.es/datos/gasolineras-hoy.csv',
    precioilUrl: 'https://api.precioil.es/estaciones?limit=60000',
    // Optional Precioil API key (https://api.precioil.es). It currently works
    // without a key; if one becomes mandatory, fill it in and it will be sent
    // as the X-API-Key header.
    precioilApiKey: '',
    mitecoXlsUrl: 'https://geoportalgasolineras.es/resources/files/preciosEESS_es.xls',
    sheetJsCdnUrl: 'https://unpkg.com/xlsx@0.18.5/dist/xlsx.full.min.js',
    // France — official open data:
    frOdsDatasetUrl: 'https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2',
    frRoulezEcoZipUrl: 'https://donnees.roulez-eco.fr/opendata/instantane',
    fflateCdnUrl: 'https://unpkg.com/fflate@0.8.2/umd/index.js',
    // Sanity check: a valid country dataset has thousands of stations.
    minStations: 50
  };

  var builtInSources = [
    /* ------------------------------------------------------------------ */
    /* SPAIN 1. Official Government API (MITECO - EstacionesTerrestres)    */
    /* ------------------------------------------------------------------ */
    {
      id: 'miteco-rest',
      label: 'MITECO official API (energia.serviciosmin.gob.es)',
      priority: 10,
      enabled: true,
      countries: ['ES'],
      timeoutMs: 20000,
      useProxies: true,
      fetch: function () {
        var self = this;
        var failures = [];
        // Try each official domain (and, for domains without CORS, their
        // proxy backups) before declaring the source failed.
        var chain = Promise.reject();
        DATASOURCE_CONFIG.mitecoRestUrls.forEach(function (url) {
          chain = chain.catch(function () {
            return fetchJsonWithTransports(url, {
              timeoutMs: self.timeoutMs,
              useProxies: self.useProxies,
              headers: { 'Accept': 'application/json' },
              onProgress: self._onProgress,
              validate: function (j) { return !!(j && Array.isArray(j.ListaEESSPrecio) && j.ListaEESSPrecio.length); }
            }).then(function (res) {
              var list = res.json.ListaEESSPrecio || [];
              return {
                stations: list,
                dateString: cleanText(res.json.Fecha),
                meta: { transport: res.transport, endpoint: url, count: list.length }
              };
            });
          }).catch(function (err) {
            failures.push(url + ': ' + (err && err.message));
            throw err; // keep the chain rejected so the next domain is attempted
          });
        });
        // Every domain failed (or one succeeded mid-chain): summarize.
        return chain.catch(function () {
          throw DataSourceError('No official domain responded \u2192 ' + failures.join(' | '));
        });
      }
    },

    /* ------------------------------------------------------------------ */
    /* SPAIN 2. Gasolina hoy (preciosgasolina.es) — full CSV download      */
    /* ------------------------------------------------------------------ */
    {
      id: 'gasolina-hoy',
      label: 'Gasolina hoy (preciosgasolina.es, full CSV)',
      priority: 20,
      enabled: true,
      countries: ['ES'],
      timeoutMs: 30000,
      useProxies: true,
      fetch: function () {
        return fetchTextWithTransports(DATASOURCE_CONFIG.gasolinaHoyCsvUrl, {
          timeoutMs: this.timeoutMs,
          useProxies: this.useProxies,
          headers: { 'Accept': 'text/csv,*/*' },
          onProgress: this._onProgress
        }).then(function (res) {
          // The first two lines are "# ..." comments (the 2nd holds "Actualizado:")
          var updated = '';
          var bodyLines = [];
          res.text.split('\n').forEach(function (line) {
            var t = line.trim();
            if (t.indexOf('#') === 0) {
              var m = t.match(/Actualizado:\s*([^\|·]+)$/);
              if (m) updated = m[1].trim();
              return;
            }
            if (t !== '') bodyLines.push(line);
          });

          var rows = parseCsv(bodyLines.join('\n'));
          if (!rows.length) throw DataSourceError('Empty CSV', { transport: res.transport });
          var header = rows[0].map(function (h) { return h.trim(); });
          function col(name) { return header.indexOf(name); }
          var c = {
            id: col('id_ministerio'), rotulo: col('rotulo'), marca: col('marca'),
            direccion: col('direccion'), municipio: col('municipio'), provincia: col('provincia'),
            lat: col('latitud'), lng: col('longitud'),
            g95: col('gasolina_95_eur_l'), g98: col('gasolina_98_eur_l'),
            gasA: col('gasoleo_a_eur_l'), gasPrem: col('gasoleo_premium_eur_l'),
            glp: col('glp_eur_l'), gnc: col('gnc_eur_kg'), adblue: col('adblue_eur_l'),
            gasB: col('gasoleo_b_eur_l'), hvo: col('hvo_eur_l'), h24: col('abierta_24h')
          };

          var stations = [];
          for (var i = 1; i < rows.length; i++) {
            var r = rows[i];
            if (!r || !r[c.id]) continue;
            var is24h = (r[c.h24] || '').trim().toLowerCase() === 'si';
            var prices = {};
            prices[FUEL_PRICE_KEYS.gasolina95] = toPriceString(r[c.g95]);
            prices[FUEL_PRICE_KEYS.gasolina98] = toPriceString(r[c.g98]);
            prices[FUEL_PRICE_KEYS.gasoleoA] = toPriceString(r[c.gasA]);
            prices[FUEL_PRICE_KEYS.gasoleoPremium] = toPriceString(r[c.gasPrem]);
            prices[FUEL_PRICE_KEYS.gasoleoB] = toPriceString(r[c.gasB]);
            prices[FUEL_PRICE_KEYS.glp] = toPriceString(r[c.glp]);
            prices[FUEL_PRICE_KEYS.gnc] = toPriceString(r[c.gnc]);
            prices[FUEL_PRICE_KEYS.adblue] = toPriceString(r[c.adblue]);
            prices[FUEL_PRICE_KEYS.dieselRenovable] = toPriceString(r[c.hvo]);
            stations.push(buildCanonicalStation({
              id: r[c.id],
              rotulo: r[c.rotulo] || r[c.marca] || 'INDEPENDIENTE',
              direccion: r[c.direccion],
              municipio: r[c.municipio],
              provincia: r[c.provincia],
              localidad: r[c.municipio],
              cp: '', // the Gasolina hoy CSV does not publish real postal codes
              horario: is24h ? '24H' : '',
              lat: r[c.lat], lng: r[c.lng],
              tipoVenta: 'P',
              prices: prices
            }));
          }
          return { stations: stations, dateString: updated, meta: { transport: res.transport, count: stations.length } };
        });
      }
    },

    /* ------------------------------------------------------------------ */
    /* SPAIN 3. Precioil (api.precioil.es) — JSON, open CORS, full list    */
    /* ------------------------------------------------------------------ */
    {
      id: 'precioil',
      label: 'Precioil (api.precioil.es)',
      priority: 30,
      enabled: true,
      countries: ['ES'],
      timeoutMs: 40000,
      useProxies: true,
      fetch: function () {
        var self = this;
        var headers = { 'Accept': 'application/json' };
        if (DATASOURCE_CONFIG.precioilApiKey) headers['X-API-Key'] = DATASOURCE_CONFIG.precioilApiKey;

        return fetchJsonWithTransports(DATASOURCE_CONFIG.precioilUrl, {
          timeoutMs: self.timeoutMs,
          useProxies: self.useProxies,
          headers: headers,
          onProgress: self._onProgress,
          validate: function (j) { return Array.isArray(j) && j.length > 0; }
        }).then(function (res) {
          // The list includes stations from other countries (PT/FR/IT). Spanish
          // stations keep the Ministry ID (IDEESS) and sit below ~17,000
          // (verified: ES max 16,574; foreign min 64,971).
          var ES_MAX_ID = 20000;

          function pickPrice(r, keys) {
            for (var k = 0; k < keys.length; k++) {
              var v = r[keys[k]];
              if (v !== undefined && v !== null && v !== '') return toPriceString(v);
            }
            return '';
          }

          var latestUpdate = '';
          var stations = [];
          res.json.forEach(function (r) {
            var idNum = parseInt(r.idEstacion, 10);
            if (!idNum || idNum >= ES_MAX_ID) return; // outside Spain
            var lu = cleanText(r.lastUpdate);
            if (lu > latestUpdate) latestUpdate = lu;
            var prices = {};
            prices[FUEL_PRICE_KEYS.gasolina95] = pickPrice(r, ['Gasolina95']);
            prices[FUEL_PRICE_KEYS.gasolina98] = pickPrice(r, ['Gasolina98']);
            prices[FUEL_PRICE_KEYS.gasoleoA] = pickPrice(r, ['Diesel']);
            prices[FUEL_PRICE_KEYS.gasoleoPremium] = pickPrice(r, ['DieselPremium']);
            prices[FUEL_PRICE_KEYS.gasoleoB] = pickPrice(r, ['DieselB']);
            prices[FUEL_PRICE_KEYS.glp] = pickPrice(r, ['GLP', 'GPL']);
            prices[FUEL_PRICE_KEYS.gnc] = pickPrice(r, ['GNC']);
            prices[FUEL_PRICE_KEYS.dieselRenovable] = pickPrice(r, ['HVO']);
            stations.push(buildCanonicalStation({
              id: idNum,
              rotulo: cleanText(r.marca) || cleanText(r.nombreEstacion) || 'INDEPENDIENTE',
              direccion: r.direccion,
              municipio: cleanText(r.nombreMunicipio) || cleanText(r.localidad),
              provincia: r.provincia,
              localidad: cleanText(r.localidad) || cleanText(r.nombreMunicipio),
              cp: r.codPostal,
              horario: r.horario,
              lat: r.latitud, lng: r.longitud,
              tipoVenta: r.tipoVenta || 'P',
              prices: prices
            }));
          });
          return { stations: stations, dateString: latestUpdate, meta: { transport: res.transport, count: stations.length } };
        });
      }
    },

    /* ------------------------------------------------------------------ */
    /* SPAIN 4. MITECO open data (Geoportal XLS — catalog resource)        */
    /* Requires SheetJS, lazily loaded from CDN only when reached.         */
    /* ------------------------------------------------------------------ */
    {
      id: 'miteco-datosabiertos',
      label: 'MITECO open data (Geoportal XLS)',
      priority: 40,
      enabled: true,
      countries: ['ES'],
      timeoutMs: 60000,
      useProxies: true,
      fetch: function () {
        var self = this;
        return fetchTextWithTransports(DATASOURCE_CONFIG.mitecoXlsUrl, {
          timeoutMs: self.timeoutMs,
          useProxies: self.useProxies,
          onProgress: self._onProgress
        }).then(function (res) {
          return self._ensureSheetJs().then(function (XLSX) {
            var wb = XLSX.read(res.text, { type: 'binary' });
            var sheet = wb.Sheets[wb.SheetNames[0]];
            var rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });

            // Locate the header row (starts with "Provincia")
            var headerRow = -1;
            for (var i = 0; i < Math.min(rows.length, 15); i++) {
              if (String(rows[i][0] || '').trim() === 'Provincia') { headerRow = i; break; }
            }
            if (headerRow < 0) throw DataSourceError('XLS header row not found', { transport: res.transport });

            var header = rows[headerRow].map(function (h) { return String(h || '').trim(); });
            var headerNorm = header.map(function (h) {
              return h.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
            });
            function col(name) {
              var target = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
              return headerNorm.indexOf(target);
            }

            var C = {
              provincia: col('Provincia'), municipio: col('Municipio'), localidad: col('Localidad'),
              cp: col('C\u00f3digo postal'), direccion: col('Direcci\u00f3n'), lng: col('Longitud'), lat: col('Latitud'),
              rotulo: col('R\u00f3tulo'), tipoVenta: col('Tipo venta'), horario: col('Horario')
            };
            // Prices: mapped by normalized header name (XLS uses "Precio gasóleo A", etc.)
            var PRICE_COLUMN_MAP = {};
            PRICE_COLUMN_MAP['precio gasolina 95 e5'] = FUEL_PRICE_KEYS.gasolina95;
            PRICE_COLUMN_MAP['precio gasolina 98 e5'] = FUEL_PRICE_KEYS.gasolina98;
            PRICE_COLUMN_MAP['precio gasoleo a'] = FUEL_PRICE_KEYS.gasoleoA;
            PRICE_COLUMN_MAP['precio gasoleo premium'] = FUEL_PRICE_KEYS.gasoleoPremium;
            PRICE_COLUMN_MAP['precio gasoleo b'] = FUEL_PRICE_KEYS.gasoleoB;
            PRICE_COLUMN_MAP['precio gases licuados del petroleo'] = FUEL_PRICE_KEYS.glp;
            PRICE_COLUMN_MAP['precio gas natural comprimido'] = FUEL_PRICE_KEYS.gnc;
            PRICE_COLUMN_MAP['precio adblue'] = FUEL_PRICE_KEYS.adblue;
            PRICE_COLUMN_MAP['precio diesel renovable'] = FUEL_PRICE_KEYS.dieselRenovable;
            PRICE_COLUMN_MAP['precio hidrogeno'] = FUEL_PRICE_KEYS.hidrogeno;
            var priceCols = [];
            headerNorm.forEach(function (h, idx) {
              if (PRICE_COLUMN_MAP[h]) priceCols.push([idx, PRICE_COLUMN_MAP[h]]);
            });

            // Update date (row 0: "Fecha:" | "dd/mm/aaaa hh:mm")
            var dateString = '';
            var fechaRow = rows[0];
            if (fechaRow && String(fechaRow[0]).trim() === 'Fecha:') dateString = cleanText(fechaRow[1]);

            var stations = [];
            for (var r = headerRow + 1; r < rows.length; r++) {
              var row = rows[r];
              if (!row || !row[C.rotulo]) continue;
              var prices = {};
              priceCols.forEach(function (pc) { prices[pc[1]] = toPriceString(row[pc[0]]); });
              stations.push(buildCanonicalStation({
                id: 'xls_' + r, // the official XLS does not publish IDEESS
                rotulo: row[C.rotulo],
                direccion: row[C.direccion],
                municipio: row[C.municipio],
                provincia: row[C.provincia],
                localidad: row[C.localidad],
                cp: row[C.cp],
                horario: row[C.horario],
                lat: row[C.lat], lng: row[C.lng],
                tipoVenta: row[C.tipoVenta] || 'P',
                prices: prices
              }));
            }
            return { stations: stations, dateString: dateString, meta: { transport: res.transport, count: stations.length } };
          });
        });
      },

      /** Load SheetJS from CDN on first use (the rest of the app ignores it). */
      _ensureSheetJs: function () {
        if (window.XLSX) return Promise.resolve(window.XLSX);
        if (!this._sheetJsPromise) {
          this._sheetJsPromise = new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.src = DATASOURCE_CONFIG.sheetJsCdnUrl;
            s.onload = function () { resolve(window.XLSX); };
            s.onerror = function () { reject(DataSourceError('Could not load the XLS parser (SheetJS CDN)')); };
            document.head.appendChild(s);
          });
        }
        return this._sheetJsPromise;
      }
    },

    /* ------------------------------------------------------------------ */
    /* FRANCE 1. data.economie.gouv.fr (Opendatasoft v2.1, instant flux)   */
    /* Single-request JSON export of ~9,800 stations with flattened prices */
    /* and SCALED integer coordinates (values × 100000).                   */
    /* ------------------------------------------------------------------ */
    {
      id: 'fr-economie-ods',
      label: 'data.economie.gouv.fr (Opendatasoft instant flux)',
      priority: 10,
      enabled: true,
      countries: ['FR'],
      timeoutMs: 45000,
      useProxies: true,
      fetch: function () {
        var self = this;
        var select = [
          'id', 'latitude', 'longitude', 'cp', 'pop', 'adresse', 'ville',
          'departement', 'region', 'horaires_automate_24_24',
          'gazole_prix', 'sp95_prix', 'sp98_prix', 'e10_prix', 'e85_prix', 'gplc_prix',
          'gazole_maj', 'sp95_maj', 'sp98_maj', 'e10_maj', 'e85_maj', 'gplc_maj'
        ].join(',');
        var url = DATASOURCE_CONFIG.frOdsDatasetUrl + '/exports/json?select=' + encodeURIComponent(select);

        return fetchJsonWithTransports(url, {
          timeoutMs: self.timeoutMs,
          useProxies: self.useProxies,
          headers: { 'Accept': 'application/json' },
          onProgress: self._onProgress,
          validate: function (j) { return Array.isArray(j) && j.length > 0; }
        }).then(function (res) {
          var latestUpdate = '';
          var stations = [];
          res.json.forEach(function (r) {
            var prices = {};
            prices[FUEL_PRICE_KEYS.gasoleoA] = toPriceString(r.gazole_prix);
            prices[FUEL_PRICE_KEYS.gasolina95] = toPriceString(r.sp95_prix);
            prices[FUEL_PRICE_KEYS.gasolina98] = toPriceString(r.sp98_prix);
            prices[FUEL_PRICE_KEYS.e10] = toPriceString(r.e10_prix);
            prices[FUEL_PRICE_KEYS.e85] = toPriceString(r.e85_prix);
            prices[FUEL_PRICE_KEYS.glp] = toPriceString(r.gplc_prix);
            var is24h = !!r.horaires_automate_24_24;
            var lu = [r.gazole_maj, r.sp95_maj, r.sp98_maj, r.e10_maj, r.e85_maj, r.gplc_maj]
              .filter(Boolean).sort().pop();
            if (lu && lu > latestUpdate) latestUpdate = lu;
            stations.push(buildCanonicalStation({
              id: r.id,
              // The French instant flux does not publish brand names; the
              // address is the most identifiable field available.
              rotulo: cleanText(r.adresse) || 'Station',
              direccion: cleanText(r.adresse),
              municipio: cleanText(r.ville),
              provincia: cleanText(r.departement),
              localidad: cleanText(r.ville),
              cp: cleanText(r.cp),
              horario: is24h ? '24H' : '',
              lat: r.latitude, lng: r.longitude, // scaled values handled by toCoordString
              tipoVenta: (r.pop === 'A') ? 'R' : 'P', // A = automate-only
              prices: prices
            }));
          });
          return { stations: stations, dateString: latestUpdate, meta: { transport: res.transport, count: stations.length } };
        });
      }
    },

    /* ------------------------------------------------------------------ */
    /* FRANCE 2. Official fallback: donnees.roulez-eco.fr instant ZIP      */
    /* (XML inside a ZIP, ISO-8859-1; unzipped in-browser with fflate)     */
    /* ------------------------------------------------------------------ */
    {
      id: 'fr-roulez-eco-xml',
      label: 'donnees.roulez-eco.fr (official instant ZIP)',
      priority: 20,
      enabled: true,
      countries: ['FR'],
      timeoutMs: 60000,
      useProxies: true,
      fetch: function () {
        var self = this;
        return fetchTextWithTransports(DATASOURCE_CONFIG.frRoulezEcoZipUrl, {
          timeoutMs: self.timeoutMs,
          useProxies: self.useProxies,
          onProgress: self._onProgress
        }).then(function (res) {
          return self._ensureFflate().then(function (fflate) {
            // text arrives as a binary string; rebuild bytes and unzip
            var bytes = new Uint8Array(res.text.length);
            for (var i = 0; i < res.text.length; i++) bytes[i] = res.text.charCodeAt(i) & 0xff;
            var entries = fflate.unzipSync(bytes);
            var xmlName = Object.keys(entries).find(function (n) { return /\.xml$/i.test(n); });
            if (!xmlName) throw DataSourceError('No XML file inside the official ZIP', { transport: res.transport });
            var xmlText = new TextDecoder('windows-1252').decode(entries[xmlName]);
            return self._parseFrenchXml(xmlText, res.transport);
          });
        });
      },

      _parseFrenchXml: function (xmlText, transport) {
        var dom = new DOMParser().parseFromString(xmlText, 'text/xml');
        var pdvNodes = dom.getElementsByTagName('pdv');
        if (!pdvNodes.length) throw DataSourceError('No <pdv> nodes in the official XML', { transport: transport });

        var FUEL_NAME_MAP = {};
        FUEL_NAME_MAP['Gazole'] = FUEL_PRICE_KEYS.gasoleoA;
        FUEL_NAME_MAP['SP95'] = FUEL_PRICE_KEYS.gasolina95;
        FUEL_NAME_MAP['SP98'] = FUEL_PRICE_KEYS.gasolina98;
        FUEL_NAME_MAP['E10'] = FUEL_PRICE_KEYS.e10;
        FUEL_NAME_MAP['E85'] = FUEL_PRICE_KEYS.e85;
        FUEL_NAME_MAP['GPLc'] = FUEL_PRICE_KEYS.glp;

        var latestUpdate = '';
        var stations = [];
        for (var i = 0; i < pdvNodes.length; i++) {
          var pdv = pdvNodes[i];
          var prices = {};
          var prixNodes = pdv.getElementsByTagName('prix');
          for (var p = 0; p < prixNodes.length; p++) {
            var fuelName = prixNodes[p].getAttribute('nom');
            var key = FUEL_NAME_MAP[fuelName];
            if (key) prices[key] = toPriceString(prixNodes[p].getAttribute('valeur'));
            var maj = prixNodes[p].getAttribute('maj');
            if (maj && maj > latestUpdate) latestUpdate = maj;
          }
          var is24h = pdv.getElementsByTagName('horaires')[0];
          var automate24 = is24h && is24h.getAttribute('automate-24-24') === '1';
          stations.push(buildCanonicalStation({
            id: pdv.getAttribute('id'),
            rotulo: cleanText(pdv.getElementsByTagName('adresse')[0] && pdv.getElementsByTagName('adresse')[0].textContent) || 'Station',
            direccion: cleanText(pdv.getElementsByTagName('adresse')[0] && pdv.getElementsByTagName('adresse')[0].textContent),
            municipio: cleanText(pdv.getElementsByTagName('ville')[0] && pdv.getElementsByTagName('ville')[0].textContent),
            provincia: '', // the XML flux does not include the department
            localidad: cleanText(pdv.getElementsByTagName('ville')[0] && pdv.getElementsByTagName('ville')[0].textContent),
            cp: pdv.getAttribute('cp'),
            horario: automate24 ? '24H' : '',
            lat: pdv.getAttribute('latitude'),
            lng: pdv.getAttribute('longitude'),
            tipoVenta: (pdv.getAttribute('pop') === 'A') ? 'R' : 'P',
            prices: prices
          }));
        }
        return { stations: stations, dateString: latestUpdate, meta: { transport: transport, count: stations.length } };
      },

      /** Load fflate (ZIP reader) from CDN on first use. */
      _ensureFflate: function () {
        if (window.fflate) return Promise.resolve(window.fflate);
        if (!this._fflatePromise) {
          this._fflatePromise = new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.src = DATASOURCE_CONFIG.fflateCdnUrl;
            s.onload = function () { resolve(window.fflate); };
            s.onerror = function () { reject(DataSourceError('Could not load the ZIP reader (fflate CDN)')); };
            document.head.appendChild(s);
          });
        }
        return this._fflatePromise;
      }
    }
  ];

  /* ==========================================================================
     Registry
     ========================================================================== */

  var DataSourceRegistry = {
    _sources: [],

    /** Register (or update) a source. `def.fetch` is mandatory. */
    register: function (def) {
      if (!def || !def.id || typeof def.fetch !== 'function') {
        throw new Error('DataSourceRegistry.register: needs { id, fetch }');
      }
      var idx = -1;
      for (var i = 0; i < this._sources.length; i++) {
        if (this._sources[i].id === def.id) { idx = i; break; }
      }
      if (idx >= 0) {
        var merged = Object.assign({}, this._sources[idx], def);
        this._sources[idx] = merged;
      } else {
        this._sources.push(def);
      }
      return def;
    },

    unregister: function (id) {
      this._sources = this._sources.filter(function (s) { return s.id !== id; });
    },

    get: function (id) {
      for (var i = 0; i < this._sources.length; i++) {
        if (this._sources[i].id === id) return this._sources[i];
      }
      return null;
    },

    setEnabled: function (id, enabled) {
      var s = this.get(id);
      if (s) s.enabled = !!enabled;
    },

    /** Active sources for a country, sorted by priority (lower = first). */
    getOrderedSources: function (countryId) {
      return this._sources
        .filter(function (s) {
          if (s.enabled === false) return false;
          if (countryId && s.countries && s.countries.indexOf(countryId) === -1) return false;
          return true;
        })
        .sort(function (a, b) { return (a.priority || 100) - (b.priority || 100); });
    },

    listAll: function () {
      return this._sources.slice();
    },

    /**
     * Walk the sources of a country by priority; resolve with the FIRST valid
     * dataset. onProgress({ stage, message }) reports the current
     * source/transport; every failure is logged and skipped.
     */
    fetchFirstAvailable: function (onProgress, options) {
      onProgress = onProgress || function () {};
      options = options || {};
      var countryId = options.country || null;
      var minStations = options.minStations !== undefined ? options.minStations : DATASOURCE_CONFIG.minStations;
      var sources = this.getOrderedSources(countryId);
      var failures = [];

      var chain = Promise.reject();
      sources.forEach(function (source) {
        chain = chain.catch(function () {
          var label = source.label || source.id;
          onProgress({ stage: 'fetching', source: source.id, message: msg('loading.downloading', { source: label }) });
          // expose the per-attempt progress callback to the adapter
          source._onProgress = function (p) { onProgress(Object.assign({}, p, { source: source.id })); };
          return Promise.resolve()
            .then(function () { return source.fetch({ onProgress: source._onProgress }); })
            .then(function (result) {
              var stations = result && result.stations;
              if (!Array.isArray(stations) || stations.length < minStations) {
                throw DataSourceError('Invalid or too-small dataset (' + (stations ? stations.length : 0) + ' stations)');
              }
              onProgress({
                stage: 'source_ok', source: source.id,
                message: msg('loading.sourceOk', { source: label, n: stations.length.toLocaleString() })
              });
              return Object.assign({}, result, { sourceId: source.id, sourceLabel: label });
            })
            .catch(function (err) {
              console.warn('[Data sources] ' + source.id + ' failed \u2192 moving to the next source. Reason:', err && err.message);
              failures.push(source.id + ': ' + (err && err.message));
              onProgress({ stage: 'source_failed', source: source.id, message: msg('loading.sourceFailed', { source: label }) });
              throw err; // keep the chain rejected so the next source runs
            });
        });
      });

      // Every source failed (or one succeeded mid-chain): summarize.
      return chain.then(function (result) { return result; }).catch(function () {
        var err = DataSourceError('No data source is available. Attempts \u2192 ' + failures.join(' | '));
        err.failures = failures;
        throw err;
      });
    }
  };

  builtInSources.forEach(function (s) { DataSourceRegistry.register(s); });

  // Global exposure (the app uses global scripts, no modules)
  window.DataSourceRegistry = DataSourceRegistry;
  window.DATASOURCE_CONFIG = DATASOURCE_CONFIG;
  window.DataSourceError = DataSourceError;
  window.FUEL_PRICE_KEYS = FUEL_PRICE_KEYS;
})();
