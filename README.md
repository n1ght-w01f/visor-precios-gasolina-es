# ⛽ Fuel Prices — European fuel price viewer

Static web app (plain HTML + CSS + JS, no frameworks, no backend) that downloads and displays live fuel prices for service stations from **official open data**. **Spain (ES)** is fully supported, and **France (FR)** is now built in on top of a **multi-country architecture**. The interface ships in **English (default), Spanish and French**, with automatic browser-language detection.

---

## 🌍 Countries & languages

### Countries
A country selector (top header) switches the whole dataset, fuel set and map center:

| Country | Primary source (official) | Fallbacks |
|---|---|---|
| **ES** 🇪🇸 | MITECO/MINETUR REST API — `energia.serviciosmin.gob.es/ServiciosRESTCarburantes/.../EstacionesTerrestres/` (current domain, CORS enabled). Legacy mirror `sedeaplicaciones.minetur.gob.es` kept as a backup (it spent a long time returning 503) | Gasolina hoy full CSV (`preciosgasolina.es/datos/gasolineras-hoy.csv`, CC BY 4.0) → Precioil (`api.precioil.es`) → MITECO open-data XLS (Geoportal, SheetJS loaded on demand) |
| **FR** 🇫🇷 | `data.economie.gouv.fr` Opendatasoft API v2.1, dataset `prix-des-carburants-en-france-flux-instantane-v2` (single-request JSON export, ~9,800 stations) | Official `donnees.roulez-eco.fr/opendata/instantane` ZIP (XML, unzipped in-browser with fflate loaded on demand) |

Every source declares which countries it serves, a priority (lower = tried first) and its own transports (direct request + public CORS proxies when the endpoint lacks CORS headers). Any failure — network error, timeout, **HTTP 503** or other error codes, unexpected format, or a too-small dataset — automatically moves to the next source. The loading screen reports which source is being tried, and the console logs every rejection reason.

### Languages
- **English (`en`)** is the default language.
- **Spanish (`es`)** and **French (`fr`)** are included.
- On load, the UI language is resolved: saved preference → browser language (`navigator.languages`) → English.
- The language selector (🌐 EN/ES/FR in the header) switches language instantly, without reloading; the choice is persisted.
- URL overrides: `?lang=es` and `?pais=FR` (country).

---

## What does it do?

- Downloads the official dataset with **thousands of service stations** for the selected country.
- Search, filter and compare prices by fuel, region or city.
- Shows stations on an **interactive map** with color-coded markers (green = cheap, amber = average, red = expensive).
- Computes statistics: minimum, average, maximum price and **potential savings** per 50L tank versus the average.
- Sort and group results by city, brand or region.
- Stores favorite stations in the browser (no account needed).
- Generates a shareable link with all applied filters.

---

## How it works internally

### Data download with multi-source fallback (`js/api.js` + `js/datasources.js`)
1. Local cache first (IndexedDB, **per country**, 30-minute TTL).
2. The **source registry** is walked in priority order for the active country. Each adapter normalizes its API to the app's **internal model** (the canonical MITECO raw schema: `IDEESS`, `Rótulo`, `Dirección`, `Municipio`, `Provincia`, `C.P.`, `Horario`, `Latitud`, `Longitud (WGS84)`, `Tipo Venta`, `Precio <Fuel>`), so filters, map, list and stats work identically for every country.
3. French coordinates arrive as **scaled integers (degrees × 100000)** and are normalized automatically; prices, addresses, departments (→ region filter), cities (→ municipality filter) and hours are normalized the same way.
4. If **all** sources fail, the last session's **stale cache** is used; with no cache at all, the error screen offers a retry.

### Adding a new source or country
Any source is one object:

```js
DataSourceRegistry.register({
  id: 'my-source',            // unique id
  label: 'My new API',        // shown in logs + loading screen
  priority: 25,               // LOWER = tried earlier (built-ins: 10, 20, 30, 40)
  enabled: true,
  countries: ['ES'],          // which countries this source serves
  timeoutMs: 20000,
  useProxies: true,           // use public CORS proxies if the direct request fails
  async fetch() {
    // ...download + normalize...
    return { stations: [...], dateString: '2026-01-01 12:00' };
  }
});
```

Helper utilities for adapters (`buildCanonicalStation`, `toPriceString`, `toCoordString` — which divides scaled coordinates by 100000, `parseCsv`, `fetchJsonWithTransports`...) and the canonical price-key map (`FUEL_PRICE_KEYS`) are exposed by `js/datasources.js`. Adding a new **country** = `CountryRegistry.register({...})` in `js/countries.js` (default fuel, map center, fuel list) + its data sources + i18n labels.

All endpoints and options (Precioil API key, URLs, parser CDNs) are centralized in the `DATASOURCE_CONFIG` object at the top of `js/datasources.js`.

### Filters & live search (`js/app.js`)
All filters apply **in memory** over the already-downloaded records. No extra requests while filtering. Available filters:
- Free text search (rotulo/brand, city, address, postal code; accent-insensitive).
- Paginated results list: **10/30/50 per page** or ♾️ lazy "load all on scroll".
- Province/region multi-select with type-to-search.
- Municipality/city multi-select with type-to-search (mix cities of different regions).
- Fuel type (country-specific pill bar).
- **Real-time GPS mode**: continuous position tracking (`watchPosition`) with a configurable radius (1–50 km). Manual location filters are locked while active; re-filters are throttled to actual movement (~25 m) to save battery and keep the station panel stable.
- Sorting (cheapest, most expensive, distance, brand, city) and grouping (none, city, brand, region).
- Favorites-only view.

### Interactive map (`js/map.js`)
Leaflet with free tiles (no API key): OSM, OSM France, Humanitarian (HOT), Topographic, Satellite and light minimal. Markers are clustered with **MarkerCluster**; the marker color reflects the price relative to the current search. Tapping a marker opens a popup with all available fuels and Google Maps / Waze navigation buttons. The station info panel stays open until the user closes it or selects another station — including across data re-renders while the GPS mode is active. On small screens the map is shown first, with a hide/show toggle.

### Table view (`js/app.js` → `renderDataTable`)
Full paginated table (50 rows/page), sortable headers, and expandable groups with per-group statistics when grouping is active.

### i18n (`js/i18n.js`)
Flat dictionary per language (`en` is canonical; `es`/`fr` fall back to `en` per key). Static markup is translated through `data-i18n*` attributes; dynamic strings use `I18N.t('key', {params})`, plus `I18N.fuelName(id)` / `I18N.fuelShortName(id)` for fuel labels.

---

## GET parameters — direct & shareable links

| Parameter | Values | Description |
|---|---|---|
| `pais` | `ES`, `FR` | Active country (view + dataset) |
| `lang` | `en`, `es`, `fr` | Interface language |
| `combustible` | e.g. `gasolina95`, `gasoleoA`, `e10`... | Fuel to display (must be offered by the country) |
| `buscar` | Free text | Search in brand, city, address and postal code |
| `rotulo` | Free text (use `\|` for OR, e.g. `REPSOL\|CAMPSA`) | Brand-specific filter |
| `provincia` | Exact name(s) separated by `\|` | Region filter (multi-select) |
| `municipio` | Exact name(s) separated by `\|` | City filter (multi-select) |
| `orden` | `price_asc`, `price_desc`, `rotulo_asc`, `municipio_asc`, `distance_asc` | Sort order |
| `agrupar` | `none`, `municipio`, `rotulo`, `provincia` | Grouping |
| `vista` | `split`, `list`, `tabla`, `map` | Initial view |

**Example — two French cities, diesel, grouped by city:**
```
https://your-user.github.io/your-repo/?pais=FR&municipio=Nimes|Arles&agrupar=municipio&combustible=gasoleoA
```

---

## Project files

```
./
├── index.html            → Single-page app structure (i18n attributes + selectors)
├── css/
│   ├── themes.js         → Style manifest (every .css in this folder = one style)
│   ├── default.css       → "Dark Classic" style (default)
│   ├── editorial.css     → "Paper Route" style
│   └── readme.md         → How to create and add new styles
└── js/
    ├── i18n.js           → Translations (en/es/fr), detection, DOM application
    ├── countries.js      → Country registry (fuel sets, map centers)
    ├── api.js            → Cache, filtering and search engine over the internal model
    ├── datasources.js    → Multi-source fallback registry + country adapters
    ├── map.js            → Leaflet map (free layers), markers, popups
    ├── chart.js          → Price distribution histogram and statistics
    └── app.js            → Main controller: UI, events, table, selectors, URL
```

---

## Official data sources

- **Spain:** Ministerio para la Transición Ecológica y el Reto Demográfico (MITECO) — Geoportal de Gasolineras (updated several times a day; ~11,500 stations).
- **France:** Ministère de l'Économie / données ouvertes — flux instantané des prix des carburants (`data.economie.gouv.fr`, updated several times a day; ~9,800 stations) and `donnees.roulez-eco.fr`.

## Known limitations

- First load (cold cache) downloads between ~3.5 and ~12 MB depending on the country and source that responds. Slow connections may need a few seconds.
- Some Spanish ISPs temporarily block Cloudflare IP ranges under a judicial order (LaLiga case). When `api.preciosgasolina.es` / `preciosgasolina.es` is hit by that block, source 2 fails and the fallback automatically moves on to Precioil or the other sources.
- The official MITECO API is served from two domains: `energia.serviciosmin.gob.es` (current, CORS) and `sedeaplicaciones.minetur.gob.es` (legacy, no CORS, with 503 episodes). The app tries the first and uses the second as a mirror only.
- The French instant flux does not publish brand names: stations are identified by address.
- GPS distance features require explicit user permission and HTTPS.
