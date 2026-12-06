/**
 * MITECO Fuel Tracker - Registro de fuentes de datos (sistema híbrido de fallback)
 * ==================================================================================
 * Sustituye el antiguo esquema "directa + proxies del mismo origen" por un sistema
 * modular de fuentes ordenadas por prioridad. Cada fuente define:
 *
 *   {
 *     id:        identificador único (string),
 *     label:     nombre legible (para logs y pantalla de carga),
 *     priority:  entero; MENOR = más prioritaria (se intenta antes),
 *     enabled:   boolean; las desactivadas se saltan,
 *     timeoutMs: timeout por intento de transporte,
 *     useProxies: si true, tras la petición directa se intentan proxies CORS
 *                 públicos (útil para endpoints sin cabeceras CORS),
 *     fetch:     async ({ onProgress }) => { stations: [...], dateString?, meta? }
 *                Debe LANZAR (throw) ante cualquier fallo para pasar a la siguiente
 *                fuente. Debe devolver el dataset normalizado al modelo canónico.
 *   }
 *
 * MODELO CANÓNICO: cada adaptador normaliza su API al esquema "crudo" del MINECO/
 * MITECO (las claves que espera MitecoAPI.processDataset en js/api.js):
 *   IDEESS, Rótulo, Dirección, Municipio, Provincia, Localidad, C.P., Horario,
 *   Latitud, "Longitud (WGS84)", "Tipo Venta" y "Precio <Carburante>".
 * Añadir una fuente nueva = llamar a DataSourceRegistry.register({...}).
 * El orden/configuración se puede cambiar con priority / enabled sin tocar nada más.
 */

(function () {
  'use strict';

  /* ==========================================================================
     Utilidades de red: fetch con timeout + cadena de transportes
     ========================================================================== */

  class DataSourceError extends Error {
    constructor(message, info = {}) {
      super(message);
      this.name = 'DataSourceError';
      this.status = info.status || null;
      this.url = info.url || null;
      this.transport = info.transport || null;
      this.cause = info.cause || null;
    }
  }

  /**
   * Petición GET con timeout vía AbortController.
   * Un HTTP >= 400 (incluido 503 "Service Unavailable" y equivalentes) lanza error
   * para que el flujo de fallback continúe con el siguiente transporte/fuente.
   */
  async function fetchWithTimeout(url, opts = {}) {
    const { timeoutMs = 15000, headers = {} } = opts;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method: 'GET', headers, signal: controller.signal, cache: 'no-store' });
      if (!res.ok) {
        throw new DataSourceError(`HTTP ${res.status} ${res.statusText || ''}`.trim(), { status: res.status, url });
      }
      return res;
    } catch (err) {
      if (err instanceof DataSourceError) throw err;
      // AbortError por timeout u otro fallo de red / CORS
      const isTimeout = err && err.name === 'AbortError';
      throw new DataSourceError(isTimeout ? `Timeout tras ${timeoutMs} ms` : `Fallo de red o CORS: ${err.message}`,
        { url, cause: err });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Proxies CORS públicos de respaldo (se usan solo si la fuente lo permite y la
   * petición directa falla). `extract` desencapsula el JSON del proxy si procede.
   */
  const PROXY_TRANSPORTS = [
    {
      name: 'proxy-allorigins-raw',
      build: (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
      extractJson: (j) => j
    },
    {
      name: 'proxy-allorigins-get',
      build: (url) => `https://api.allorigins.win/get?url=${encodeURIComponent(url)}`,
      // allorigins /get envuelve el contenido en { contents: "<json en texto>" }
      extractJson: (j) => (j && typeof j.contents === 'string' ? JSON.parse(j.contents) : j && j.contents)
    },
    {
      name: 'proxy-corsproxy',
      build: (url) => `https://corsproxy.io/?${encodeURIComponent(url)}`,
      extractJson: (j) => j
    },
    {
      name: 'proxy-codetabs',
      build: (url) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
      extractJson: (j) => j
    }
  ];

  /**
   * Descarga un texto probando transporte directo y (opcionalmente) proxies.
   * Devuelve { text, transport } o lanza el último error acumulado.
   */
  async function fetchTextWithTransports(url, opts = {}) {
    const { useProxies = true, timeoutMs = 15000, headers = {}, onProgress } = opts;
    const attempts = [{ name: 'directa', url }];
    if (useProxies) {
      for (const p of PROXY_TRANSPORTS) attempts.push({ name: p.name, url: p.build(url), proxy: p });
    }

    const errors = [];
    for (const attempt of attempts) {
      try {
        if (onProgress && attempt.name !== 'directa') {
          onProgress({ transport: attempt.name, message: `${attempt.name}: reintentando descarga...` });
        }
        const res = await fetchWithTimeout(attempt.url, { timeoutMs, headers });
        const text = await res.text();
        return { text, transport: attempt.name, proxy: attempt.proxy || null };
      } catch (err) {
        errors.push(`${attempt.name}: ${err.message}`);
      }
    }
    throw new DataSourceError(`Sin acceso a ${url}. Intentos → ${errors.join(' | ')}`, { url });
  }

  /** Igual que fetchTextWithTransports pero parseando JSON con validación opcional. */
  async function fetchJsonWithTransports(url, opts = {}) {
    const { validate } = opts;
    const { text, transport, proxy } = await fetchTextWithTransports(url, opts);
    let json;
    try {
      json = JSON.parse(text);
    } catch (err) {
      throw new DataSourceError(`La respuesta no es JSON válido (${transport})`, { url, transport, cause: err });
    }
    // Los proxies con encapsulación (p. ej. allorigins /get) devuelven el JSON
    // real dentro de su propio objeto: se extrae aquí.
    let finalJson = json;
    if (proxy && typeof proxy.extractJson === 'function') {
      try { finalJson = proxy.extractJson(json); } catch (e) { finalJson = json; }
    }
    if (validate && !validate(finalJson)) {
      throw new DataSourceError(`Respuesta con estructura inesperada (${transport})`, { url, transport });
    }
    return { json: finalJson, transport };
  }

  /* ==========================================================================
     Parser CSV mínimo (RFC 4180): comillas, comas y saltos de línea entrecomillados
     ========================================================================== */

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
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
     Normalización al modelo canónico (esquema crudo MITECO)
     ========================================================================== */

  // Limpia valores numéricos: admite "1,589" (estilo MITECO) y 1.589 o "1.589"
  // (estilo APIs externas). Devuelve SIEMPRE string o "" — processDataset()
  // en api.js hace el parse final.
  function toPriceString(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number') return isFinite(val) && val > 0 ? String(val) : '';
    const s = String(val).trim();
    return s === '' ? s : s;
  }

  function toCoordString(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number') return isFinite(val) ? String(val) : '';
    return String(val).trim();
  }

  function cleanText(val) {
    return val === null || val === undefined ? '' : String(val).trim();
  }

  function buildCanonicalStation(base) {
    // base: claves del esquema crudo MITECO ya mapeadas por el adaptador
    return {
      'IDEESS': cleanText(base.id),
      'Rótulo': cleanText(base.rotulo),
      'Dirección': cleanText(base.direccion),
      'Municipio': cleanText(base.municipio),
      'Provincia': cleanText(base.provincia),
      'Localidad': cleanText(base.localidad),
      'C.P.': cleanText(base.cp),
      'Horario': cleanText(base.horario),
      'Latitud': toCoordString(base.lat),
      'Longitud (WGS84)': toCoordString(base.lng),
      'Tipo Venta': cleanText(base.tipoVenta) || 'P',
      ...base.prices
    };
  }

  /* ==========================================================================
     Adaptadores incluidos (orden de prioridad)
     ========================================================================== */

  const FUELS_MITECO_KEYS = {
    gasolina95: 'Precio Gasolina 95 E5',
    gasolina98: 'Precio Gasolina 98 E5',
    gasoleoA: 'Precio Gasoleo A',
    gasoleoPremium: 'Precio Gasoleo Premium',
    gasoleoB: 'Precio Gasoleo B',
    glp: 'Precio Gases licuados del petr\u00f3leo',
    gnc: 'Precio Gas Natural Comprimido',
    adblue: 'Precio Adblue',
    dieselRenovable: 'Precio Di\u00e9sel Renovable',
    hidrogeno: 'Precio Hidrogeno'
  };

  const DATASOURCE_CONFIG = {
    // Dominios de la API oficial (MISMO servicio REST del MITECO, esquema idéntico).
    // El primero es el dominio vigente (energia.serviciosmin.gob.es, con CORS);
    // el segundo es el dominio clásico, que llevaba tiempo respondiendo 503:
    // se mantiene como espejo de respaldo por si vuelve a estar operativo.
    mitecoRestUrls: [
      'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/',
      'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/'
    ],
    gasolinaHoyCsvUrl: 'https://preciosgasolina.es/datos/gasolineras-hoy.csv',
    precioilUrl: 'https://api.precioil.es/estaciones?limit=60000',
    // Clave API opcional de Precioil (https://api.precioil.es). Hoy funciona sin
    // clave; si en el futuro exigen key, rellénala y se enviará como X-API-Key.
    precioilApiKey: '',
    mitecoXlsUrl: 'https://geoportalgasolineras.es/resources/files/preciosEESS_es.xls',
    sheetJsCdnUrl: 'https://unpkg.com/xlsx@0.18.5/dist/xlsx.full.min.js',
    // Sanity check: un dataset válido de España tiene miles de estaciones.
    minStations: 50
  };

  const builtInSources = [
    /* ------------------------------------------------------------------ */
    /* 1. API oficial del Gobierno (MITECO - EstacionesTerrestres)         */
    /*    Mismo servicio REST publicado en dos dominios: el vigente        */
    /*    (energia.serviciosmin.gob.es) primero y el clásico               */
    /*    (sedeaplicaciones.minetur.gob.es) como espejo de respaldo.       */
    /* ------------------------------------------------------------------ */
    {
      id: 'miteco-rest',
      label: 'API oficial MITECO (energia.serviciosmin.gob.es)',
      priority: 10,
      enabled: true,
      timeoutMs: 20000,
      useProxies: true,
      async fetch({ onProgress } = {}) {
        const failures = [];
        // Prueba cada dominio oficial (y, si el dominio no tiene CORS, sus
        // proxies de respaldo) antes de dar la fuente por fallida.
        for (const url of DATASOURCE_CONFIG.mitecoRestUrls) {
          try {
            const { json, transport } = await fetchJsonWithTransports(url, {
              timeoutMs: this.timeoutMs,
              useProxies: this.useProxies,
              headers: { 'Accept': 'application/json' },
              onProgress,
              validate: (j) => !!(j && Array.isArray(j.ListaEESSPrecio) && j.ListaEESSPrecio.length)
            });
            const list = json.ListaEESSPrecio || [];
            return {
              stations: list,
              dateString: cleanText(json.Fecha),
              meta: { transport, endpoint: url, count: list.length }
            };
          } catch (err) {
            failures.push(`${url}: ${err.message}`);
          }
        }
        throw new DataSourceError(`Ningún dominio oficial respondió → ${failures.join(' | ')}`);
      }
    },

    /* ------------------------------------------------------------------ */
    /* 2. Gasolina hoy (preciosgasolina.es) — descarga completa en CSV     */
    /* ------------------------------------------------------------------ */
    {
      id: 'gasolina-hoy',
      label: 'Gasolina hoy (preciosgasolina.es · datos/gasolineras-hoy.csv)',
      priority: 20,
      enabled: true,
      timeoutMs: 30000,
      useProxies: true,
      async fetch({ onProgress } = {}) {
        const { text, transport } = await fetchTextWithTransports(DATASOURCE_CONFIG.gasolinaHoyCsvUrl, {
          timeoutMs: this.timeoutMs,
          useProxies: this.useProxies,
          headers: { 'Accept': 'text/csv,*/*' },
          onProgress
        });

        // Las dos primeras líneas son comentarios "# ..." (la 2ª trae "Actualizado:")
        let updated = '';
        const bodyLines = [];
        for (const line of text.split('\n')) {
          const t = line.trim();
          if (t.startsWith('#')) {
            const m = t.match(/Actualizado:\s*([^\|·]+)$/);
            if (m) updated = m[1].trim();
            continue;
          }
          if (t !== '') bodyLines.push(line);
        }

        const rows = parseCsv(bodyLines.join('\n'));
        if (!rows.length) throw new DataSourceError('CSV vacío', { transport });
        const header = rows[0].map(h => h.trim());
        const col = (name) => header.indexOf(name);
        const c = {
          id: col('id_ministerio'), rotulo: col('rotulo'), marca: col('marca'),
          direccion: col('direccion'), municipio: col('municipio'), provincia: col('provincia'),
          comunidad: col('comunidad'), lat: col('latitud'), lng: col('longitud'),
          g95: col('gasolina_95_eur_l'), g98: col('gasolina_98_eur_l'),
          gasA: col('gasoleo_a_eur_l'), gasPrem: col('gasoleo_premium_eur_l'),
          glp: col('glp_eur_l'), gnc: col('gnc_eur_kg'), adblue: col('adblue_eur_l'),
          gasB: col('gasoleo_b_eur_l'), hvo: col('hvo_eur_l'), h24: col('abierta_24h')
        };

        const stations = [];
        for (let i = 1; i < rows.length; i++) {
          const r = rows[i];
          if (!r || !r[c.id]) continue;
          const is24h = (r[c.h24] || '').trim().toLowerCase() === 'si';
          stations.push(buildCanonicalStation({
            id: r[c.id],
            rotulo: r[c.rotulo] || r[c.marca] || 'INDEPENDIENTE',
            direccion: r[c.direccion],
            municipio: r[c.municipio],
            provincia: r[c.provincia],
            localidad: r[c.municipio],
            cp: '', // el CSV de Gasolina hoy no publica el C.P. real
            horario: is24h ? '24H' : '',
            lat: r[c.lat], lng: r[c.lng],
            tipoVenta: 'P',
            prices: {
              [FUELS_MITECO_KEYS.gasolina95]: toPriceString(r[c.g95]),
              [FUELS_MITECO_KEYS.gasolina98]: toPriceString(r[c.g98]),
              [FUELS_MITECO_KEYS.gasoleoA]: toPriceString(r[c.gasA]),
              [FUELS_MITECO_KEYS.gasoleoPremium]: toPriceString(r[c.gasPrem]),
              [FUELS_MITECO_KEYS.gasoleoB]: toPriceString(r[c.gasB]),
              [FUELS_MITECO_KEYS.glp]: toPriceString(r[c.glp]),
              [FUELS_MITECO_KEYS.gnc]: toPriceString(r[c.gnc]),
              [FUELS_MITECO_KEYS.adblue]: toPriceString(r[c.adblue]),
              [FUELS_MITECO_KEYS.dieselRenovable]: toPriceString(r[c.hvo])
            }
          }));
        }
        return { stations, dateString: updated, meta: { transport, count: stations.length } };
      }
    },

    /* ------------------------------------------------------------------ */
    /* 3. Precioil (api.precioil.es) — JSON, CORS abierto, lista completa  */
    /* ------------------------------------------------------------------ */
    {
      id: 'precioil',
      label: 'Precioil (api.precioil.es)',
      priority: 30,
      enabled: true,
      timeoutMs: 40000,
      useProxies: true,
      async fetch({ onProgress } = {}) {
        const headers = { 'Accept': 'application/json' };
        if (DATASOURCE_CONFIG.precioilApiKey) headers['X-API-Key'] = DATASOURCE_CONFIG.precioilApiKey;

        const { json, transport } = await fetchJsonWithTransports(DATASOURCE_CONFIG.precioilUrl, {
          timeoutMs: this.timeoutMs,
          useProxies: this.useProxies,
          headers,
          onProgress,
          validate: (j) => Array.isArray(j) && j.length > 0
        });

        // El listado incluye estaciones de otros países (PT/FR/IT). Las estaciones
        // españolas conservan el ID del Ministerio (IDEESS) y están por debajo de
        // ~17.000 (verificado: ES máx 16.574; extranjero mín 64.971).
        const ES_MAX_ID = 20000;

        const pickPrice = (r, ...keys) => {
          for (const k of keys) {
            const v = r[k];
            if (v !== undefined && v !== null && v !== '') return toPriceString(v);
          }
          return '';
        };

        let latestUpdate = '';
        const stations = [];
        for (const r of json) {
          const idNum = parseInt(r.idEstacion, 10);
          if (!idNum || idNum >= ES_MAX_ID) continue; // fuera de España
          const lu = cleanText(r.lastUpdate);
          if (lu > latestUpdate) latestUpdate = lu;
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
            prices: {
              [FUELS_MITECO_KEYS.gasolina95]: pickPrice(r, 'Gasolina95'),
              [FUELS_MITECO_KEYS.gasolina98]: pickPrice(r, 'Gasolina98'),
              [FUELS_MITECO_KEYS.gasoleoA]: pickPrice(r, 'Diesel'),
              [FUELS_MITECO_KEYS.gasoleoPremium]: pickPrice(r, 'DieselPremium'),
              [FUELS_MITECO_KEYS.gasoleoB]: pickPrice(r, 'DieselB'),
              [FUELS_MITECO_KEYS.glp]: pickPrice(r, 'GLP', 'GPL'),
              [FUELS_MITECO_KEYS.gnc]: pickPrice(r, 'GNC'),
              [FUELS_MITECO_KEYS.dieselRenovable]: pickPrice(r, 'HVO')
            }
          }));
        }
        return { stations, dateString: latestUpdate, meta: { transport, count: stations.length } };
      }
    },

    /* ------------------------------------------------------------------ */
    /* 4. Datos Abiertos MITECO (Geoportal de Gasolineras, XLS oficial)    */
    /*    Recurso del catálogo datosabiertos.miteco.gob.es:                */
    /*    "Precio de carburantes en las gasolineras españolas" → XLS       */
    /*    Requiere SheetJS (se carga perezosamente solo si se llega aquí). */
    /* ------------------------------------------------------------------ */
    {
      id: 'miteco-datosabiertos',
      label: 'Datos Abiertos MITECO (XLS Geoportal de Gasolineras)',
      priority: 40,
      enabled: true,
      timeoutMs: 60000,
      useProxies: true,
      async fetch({ onProgress } = {}) {
        const { text, transport } = await fetchTextWithTransports(DATASOURCE_CONFIG.mitecoXlsUrl, {
          timeoutMs: this.timeoutMs,
          useProxies: this.useProxies,
          onProgress
        });
        const XLSX = await this._ensureSheetJs();
        const wb = XLSX.read(text, { type: 'binary' });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });

        // Localiza la fila de cabecera (empieza por "Provincia")
        let headerRow = -1;
        for (let i = 0; i < Math.min(rows.length, 15); i++) {
          if (String(rows[i][0] || '').trim() === 'Provincia') { headerRow = i; break; }
        }
        if (headerRow < 0) throw new DataSourceError('No se encontró la fila de cabecera del XLS', { transport });

        const header = rows[headerRow].map(h => String(h || '').trim());
        const headerNorm = header.map(h => h.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
        const col = (name) => {
          const target = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
          const idx = headerNorm.indexOf(target);
          return idx >= 0 ? idx : -1;
        };

        const C = {
          provincia: col('Provincia'), municipio: col('Municipio'), localidad: col('Localidad'),
          cp: col('Código postal'), direccion: col('Dirección'), lng: col('Longitud'), lat: col('Latitud'),
          rotulo: col('Rótulo'), tipoVenta: col('Tipo venta'), horario: col('Horario')
        };
        // Precios: mapeo por nombre normalizado (el XLS usa "Precio gasóleo A", etc.)
        const PRICE_COLUMN_MAP = {
          'precio gasolina 95 e5': FUELS_MITECO_KEYS.gasolina95,
          'precio gasolina 98 e5': FUELS_MITECO_KEYS.gasolina98,
          'precio gasoleo a': FUELS_MITECO_KEYS.gasoleoA,
          'precio gasoleo premium': FUELS_MITECO_KEYS.gasoleoPremium,
          'precio gasoleo b': FUELS_MITECO_KEYS.gasoleoB,
          'precio gases licuados del petroleo': FUELS_MITECO_KEYS.glp,
          'precio gas natural comprimido': FUELS_MITECO_KEYS.gnc,
          'precio adblue': FUELS_MITECO_KEYS.adblue,
          'precio diesel renovable': FUELS_MITECO_KEYS.dieselRenovable,
          'precio hidrogeno': FUELS_MITECO_KEYS.hidrogeno
        };
        const priceCols = [];
        headerNorm.forEach((h, idx) => {
          if (PRICE_COLUMN_MAP[h]) priceCols.push([idx, PRICE_COLUMN_MAP[h]]);
        });

        // Fecha de actualización (fila 0: "Fecha:" | "dd/mm/aaaa hh:mm")
        let dateString = '';
        const fechaRow = rows[0];
        if (fechaRow && String(fechaRow[0]).trim() === 'Fecha:') dateString = cleanText(fechaRow[1]);

        const stations = [];
        for (let i = headerRow + 1; i < rows.length; i++) {
          const r = rows[i];
          if (!r || !r[C.rotulo]) continue;
          const prices = {};
          priceCols.forEach(([idx, key]) => { prices[key] = toPriceString(r[idx]); });
          stations.push(buildCanonicalStation({
            id: 'xls_' + i, // el XLS oficial no publica IDEESS
            rotulo: r[C.rotulo],
            direccion: r[C.direccion],
            municipio: r[C.municipio],
            provincia: r[C.provincia],
            localidad: r[C.localidad],
            cp: r[C.cp],
            horario: r[C.horario],
            lat: r[C.lat], lng: r[C.lng],
            tipoVenta: r[C.tipoVenta] || 'P',
            prices
          }));
        }
        return { stations, dateString, meta: { transport, count: stations.length } };
      },

      /** Carga SheetJS desde CDN la primera vez (el resto de la app no lo necesita). */
      _ensureSheetJs() {
        if (window.XLSX) return Promise.resolve(window.XLSX);
        if (!this._sheetJsPromise) {
          this._sheetJsPromise = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = DATASOURCE_CONFIG.sheetJsCdnUrl;
            s.onload = () => resolve(window.XLSX);
            s.onerror = () => reject(new DataSourceError('No se pudo cargar el parser XLS (SheetJS CDN)'));
            document.head.appendChild(s);
          });
        }
        return this._sheetJsPromise;
      }
    }
  ];

  /* ==========================================================================
     Registro de fuentes
     ========================================================================== */

  const DataSourceRegistry = {
    _sources: [],

    /** Registra (o actualiza) una fuente. `def.fetch` es obligatorio. */
    register(def) {
      if (!def || !def.id || typeof def.fetch !== 'function') {
        throw new Error('DataSourceRegistry.register: hace falta { id, fetch }');
      }
      const existing = this._sources.findIndex(s => s.id === def.id);
      if (existing >= 0) this._sources[existing] = { ...this._sources[existing], ...def };
      else this._sources.push(def);
      return def;
    },

    unregister(id) {
      this._sources = this._sources.filter(s => s.id !== id);
    },

    get(id) {
      return this._sources.find(s => s.id === id) || null;
    },

    setEnabled(id, enabled) {
      const s = this.get(id);
      if (s) s.enabled = !!enabled;
    },

    /** Fuentes activas ordenadas por prioridad (menor = antes). */
    getOrderedSources() {
      return this._sources
        .filter(s => s.enabled !== false)
        .sort((a, b) => (a.priority || 100) - (b.priority || 100));
    },

    listAll() {
      return [...this._sources];
    },

    /**
     * Recorre las fuentes por prioridad; devuelve el PRIMER dataset válido.
     * onProgress({ stage, message }) informa de la fuente/transporte en curso.
     */
    async fetchFirstAvailable(onProgress = () => {}, minStations = DATASOURCE_CONFIG.minStations) {
      const sources = this.getOrderedSources();
      const failures = [];
      for (const source of sources) {
        const label = source.label || source.id;
        try {
          onProgress({ stage: 'fetching', source: source.id, message: `Descargando datos de: ${label}...` });
          const result = await source.fetch({ onProgress: (p) => onProgress({ ...p, source: source.id }) });
          const stations = result && result.stations;
          if (!Array.isArray(stations) || stations.length < minStations) {
            throw new DataSourceError(`Dataset inválido o insuficiente (${stations ? stations.length : 0} estaciones)`);
          }
          onProgress({ stage: 'source_ok', source: source.id, message: `Datos recibidos de: ${label} (${stations.length.toLocaleString()} estaciones)` });
          return { ...result, sourceId: source.id, sourceLabel: label };
        } catch (err) {
          console.warn(`[Fuentes de datos] ${source.id} falló → se pasa a la siguiente. Motivo:`, err.message);
          failures.push(`${source.id}: ${err.message}`);
          onProgress({ stage: 'source_failed', source: source.id, message: `${label} no disponible. Probando la siguiente fuente...` });
        }
      }
      const e = new DataSourceError('Ninguna fuente de datos está disponible. Intentos → ' + failures.join(' | '));
      e.failures = failures;
      throw e;
    }
  };

  builtInSources.forEach(s => DataSourceRegistry.register(s));

  // Exposición global (la app es "global scripts", sin módulos)
  window.DataSourceRegistry = DataSourceRegistry;
  window.DATASOURCE_CONFIG = DATASOURCE_CONFIG;
  window.DataSourceError = DataSourceError;
})();
