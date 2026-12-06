/**
 * Fuel Prices - Internationalization (i18n) Module
 * =================================================
 * Lightweight, dependency-free translation layer.
 *
 *  - Supported languages: English (en, default), Spanish (es), French (fr).
 *  - On startup the UI language is resolved in this order:
 *      1. Saved preference (localStorage "fuel_lang").
 *      2. Browser/device language (navigator.languages / navigator.language),
 *         matching "en", "es" or "fr" prefixes.
 *      3. English ("en").
 *  - Static markup is translated through data-i18n attributes:
 *      data-i18n              -> textContent
 *      data-i18n-placeholder  -> placeholder attribute
 *      data-i18n-title        -> title attribute
 *      data-i18n-aria-label   -> aria-label attribute
 *  - Dynamic strings in JS use I18N.t('key') (with {param} interpolation).
 *  - The language switcher calls I18N.setLanguage(lang), which persists the
 *    choice and re-applies every translation without a reload.
 */

(function () {
  'use strict';

  var I18N = {
    lang: 'en',
    STORAGE_KEY: 'fuel_lang',

    /* ==================================================================
       Dictionaries. English is the canonical key set: every key used by
       the app MUST exist here. es/fr fall back to en for missing keys.
       ================================================================== */
    dictionaries: {
      en: {
        'app.name': 'Fuel Prices',
        'app.title': 'Fuel Prices Europe | Live Station Prices & Map',
        'app.badge': 'OFFICIAL DATA',
        'app.subtitle': 'Live price comparison of 20,000+ service stations across Europe',
        'loading.brand': '⛽ Fuel Prices',
        'loading.subtitle': 'Official open data',
        'loading.checkingCache': 'Checking local cache...',
        'loading.cacheHit': 'Loading {n} stations from cache...',
        'loading.connecting': 'Connecting to data sources...',
        'loading.downloading': 'Downloading: {source}...',
        'loading.sourceFailed': '{source} not available. Trying the next source...',
        'loading.sourceOk': 'Data received from: {source} ({n} stations)',
        'loading.proxyRetry': '{proxy}: retrying download...',
        'loading.processing': 'Indexing and optimizing 10,000+ stations...',
        'loading.ready': 'Data ready and up to date! (source: {source})',
        'loading.staleCache': 'Warning: using previously saved data due to a connection failure.',
        'loading.failed': '❌ Failed to load station data: {message}.',
        'loading.retry': 'Retry',
        'header.updated': 'Updated: ',
        'header.refresh': '🔄 Refresh',
        'header.lightMode': '☀️ Light mode',
        'header.darkMode': '🌙 Dark mode',
        'header.styles': 'Styles…',
        'header.language': 'Language',
        'header.country': 'Country',
        'fuel.gasolina95': 'Petrol 95 E5',
        'fuel.gasolina95.short': 'P95 E5',
        'fuel.gasoleoA': 'Diesel',
        'fuel.gasoleoA.short': 'Diesel',
        'fuel.gasolina98': 'Petrol 98 E5',
        'fuel.gasolina98.short': 'P98 E5',
        'fuel.gasoleoPremium': 'Premium Diesel',
        'fuel.gasoleoPremium.short': 'Diesel+',
        'fuel.gasoleoB': 'Diesel B (Agricultural)',
        'fuel.gasoleoB.short': 'Diesel B',
        'fuel.glp': 'LPG (Autogas)',
        'fuel.glp.short': 'LPG',
        'fuel.gnc': 'CNG (Compressed Gas)',
        'fuel.gnc.short': 'CNG',
        'fuel.adblue': 'AdBlue',
        'fuel.adblue.short': 'AdBlue',
        'fuel.dieselRenovable': 'Renewable Diesel (HVO)',
        'fuel.dieselRenovable.short': 'HVO',
        'fuel.hidrogeno': 'Hydrogen (H2)',
        'fuel.hidrogeno.short': 'H2',
        'fuel.e10': 'Petrol E10',
        'fuel.e10.short': 'E10',
        'fuel.e85': 'Bioethanol E85',
        'fuel.e85.short': 'E85',
        'search.placeholder': 'Search by city, brand, address or postal code...',
        'filter.provinces': 'All Provinces / Regions',
        'filter.municipalities': 'All Municipalities / Cities',
        'filter.provinceTitle': 'Filter by province or region (multi-select)',
        'filter.municipalityTitle': 'Filter by municipality or city (multi-select)',
        'filter.searchProvince': '🔍 Search province/region…',
        'filter.searchMunicipality': '🔍 Search municipality/city…',
        'filter.clearProvinces': '✖ Clear all',
        'filter.clearMunicipalities': '✖ Clear all',
        'filter.selectedSingular': '{n} selected',
        'filter.selectedPlural': '{n} selected',
        'filter.gps': '📍 My location',
        'filter.gpsStop': '🛑 Stop GPS tracking',
        'filter.radius': '📡 Radius',
        'filter.radiusKmTitle': 'Radius in km (1 - 50). Type the value and press Enter.',
        'filter.selectedOne': 'selection',
        'filter.selectedMany': 'selections',
        'filter.noResults': 'No results for “{q}”',
        'filter.moreNote': '…{n} more. Type to search.',
        'sort.priceAsc': '💰 Price: cheapest first',
        'sort.priceDesc': '📈 Price: most expensive first',
        'sort.distanceAsc': '📍 Distance: nearest',
        'sort.rotuloAsc': '🔤 Brand: alphabetical',
        'sort.municipioAsc': '🏘️ City: alphabetical',
        'group.none': 'No grouping',
        'group.municipio': '📂 Group by Municipality',
        'group.rotulo': '🏢 Group by Brand',
        'group.provincia': '🗺️ Group by Province',
        'favorites.button': '⭐ Favorites ({n})',
        'view.split': 'Split',
        'view.list': 'List',
        'view.table': '📊 Table',
        'view.map': 'Map',
        'share.button': '🔗 Share',
        'stats.min': 'Minimum price',
        'stats.avg': 'Average price',
        'stats.max': 'Maximum price',
        'stats.savings': '💡 Potential savings per tank (50L) versus the average:',
        'bargain.badge': '🌟 CHEAPEST IN THIS SEARCH',
        'results.header': '{n} stations found',
        'results.loading': 'Loading stations...',
        'list.empty.title': 'No stations found',
        'list.empty.body': 'Try changing the filters, searching another city or selecting another fuel.',
        'list.reset': 'Reset filters',
        'list.pageSize10': '10 per page',
        'list.pageSize30': '30 per page',
        'list.pageSize50': '50 per page',
        'list.pageSizeLazy': '♾️ All (lazy load on scroll)',
        'list.countPager': 'Stations {from} – {to} of {total}',
        'list.countLazy': 'Showing {shown} of {total} stations',
        'list.indicatorPager': 'Page {page} / {total}',
        'list.indicatorLazy': '♾️ Continuous loading',
        'list.sentinel': '⬇ Keep scrolling to load more… ({shown} / {total})',
        'list.loadMore': '⬇ Load more',
        'card.rank1': '#1 Cheapest',
        'card.badgeRank': '#{n}',
        'card.badgeCheap': '💎 Cheapest',
        'card.badgeExpensive': 'High',
        'card.viewMap': 'View on map',
        'card.allPrices': 'All prices',
        'card.navigate': 'Directions',
        'card.noHours': 'No schedule',
        'table.header.rank': '#',
        'table.header.brand': 'Brand / Company',
        'table.header.city': 'Municipality / City',
        'table.header.province': 'Province / Region',
        'table.header.address': 'Address',
        'table.header.hours': 'Hours',
        'table.header.price': 'Price (€/L)',
        'table.header.distance': 'Distance',
        'table.header.actions': 'Actions',
        'table.empty': 'No stations found with the current filters.',
        'table.counter': '{n} stations found',
        'table.groupNone': 'Not grouped',
        'table.groupMunicipalities': '📂 {n} Municipalities',
        'table.groupBrands': '🏢 {n} Brands',
        'table.groupProvinces': '🗺️ {n} Provinces',
        'table.stations': '{n} stations',
        'table.min': 'Min:',
        'table.avg': 'Avg:',
        'table.max': 'Max:',
        'table.showing': 'Showing {from} - {to} of {total}',
        'table.showingZero': '0 stations',
        'table.prev': '◀ Previous',
        'table.next': 'Next ▶',
        'table.pageOf': 'Page {page} of {total}',
        'table.groupedView': 'Grouped view',
        'table.viewMap': 'View on map',
        'table.details': 'View all prices',
        'table.navigate': 'Directions',
        'modal.close': 'Close modal',
        'modal.address': 'Address:',
        'modal.municipality': 'Municipality:',
        'modal.postalCode': 'Postal code:',
        'modal.hours': 'Hours:',
        'modal.saleType': 'Sale type:',
        'modal.saleTypePublic': 'Public',
        'modal.saleTypeRestricted': 'Restricted / Cooperative',
        'modal.pricesHeading': 'Updated price table',
        'modal.notAvailable': 'Not available',
        'modal.favAdd': '☆ Save to favorites',
        'modal.favRemove': '★ Remove from favorites',
        'modal.gmaps': 'Open in Google Maps',
        'modal.stationId': 'ID: {id}',
        'share.title': '🔗 Share Query',
        'share.body': 'Copy this link to share the current search with all its applied filters. Anyone opening it will see exactly the same result.',
        'share.label': '🌐 Shareable web link (with current filters):',
        'share.copy': '📋 Copy link',
        'share.copied': '✓ Copied!',
        'map.favTitle': 'Save to favorites',
        'map.allFuels': 'All available fuels:',
        'map.distanceAway': 'Within <strong>{km} km</strong> of your location',
        'map.noHours': 'No schedule available',
        'map.userLocation': 'Your current location',
        'map.toggleHide': 'Hide map',
        'map.toggleShow': 'Show map',
        'gps.notSupported': 'Your browser does not support geolocation.',
        'gps.denied': 'Location permission denied. Click the padlock icon in the address bar and allow location access.',
        'gps.unavailable': 'Could not determine your position. Check that GPS and internet are working.',
        'gps.timeout': 'The location request took too long. Keep trying or adjust the radius.',
        'gps.genericError': 'Geolocation error (code {code}).',
        'gps.prefix': '📍 ',
        'distance.kmAway': 'km',
        'fuelTypes.legend': 'All available fuels:',
        'country.spain': 'Spain 🇪🇸',
        'country.france': 'France 🇫🇷',
        'error.generic': 'Unexpected error',
        'console.allSourcesFailed': 'All data sources failed:',
        'console.datasetVia': 'Dataset loaded via: {source}',
        'console.nextSource': '{source} failed → moving to the next source. Reason: {reason}',
        'console.cacheError': 'IndexedDB error, falling back to memory cache',
        'console.cacheSaveError': 'Error saving to cache:',
        'console.mapViewFailed': 'Map setView failed (map may not be rendered yet):',
        'console.clipboardError': 'Could not save favorites to localStorage',
        'console.styleError': 'Could not save visual style preference',
        'console.favError': 'Could not save favorites to localStorage'
      },

      es: {
        'app.name': 'Precios Carburantes',
        'app.title': 'Precios de Carburantes Europa | Precios en vivo y mapa',
        'app.badge': 'DATOS OFICIALES',
        'app.subtitle': 'Comparador en tiempo real de más de 20.000 estaciones de servicio en Europa',
        'loading.brand': '⛽ Precios Carburantes',
        'loading.subtitle': 'Datos abiertos oficiales',
        'loading.checkingCache': 'Comprobando caché local...',
        'loading.cacheHit': 'Cargando {n} estaciones desde caché...',
        'loading.connecting': 'Conectando con las fuentes de datos...',
        'loading.downloading': 'Descargando datos de: {source}...',
        'loading.sourceFailed': '{source} no disponible. Probando la siguiente fuente...',
        'loading.sourceOk': 'Datos recibidos de: {source} ({n} estaciones)',
        'loading.proxyRetry': '{proxy}: reintentando descarga...',
        'loading.processing': 'Indexando y optimizando 10.000+ estaciones...',
        'loading.ready': '¡Datos listos y actualizados! (fuente: {source})',
        'loading.staleCache': 'Aviso: usando datos guardados previamente por fallo de conexión.',
        'loading.failed': '❌ Error al cargar datos de estaciones: {message}.',
        'loading.retry': 'Reintentar',
        'header.updated': 'Actualizado: ',
        'header.refresh': '🔄 Refrescar',
        'header.lightMode': '☀️ Modo claro',
        'header.darkMode': '🌙 Modo oscuro',
        'header.styles': 'Estilos…',
        'header.language': 'Idioma',
        'header.country': 'País',
        'fuel.gasolina95': 'Gasolina 95 E5',
        'fuel.gasolina95.short': 'G95 E5',
        'fuel.gasoleoA': 'Gasóleo A (Diésel)',
        'fuel.gasoleoA.short': 'Diésel A',
        'fuel.gasolina98': 'Gasolina 98 E5',
        'fuel.gasolina98.short': 'G98 E5',
        'fuel.gasoleoPremium': 'Gasóleo Premium',
        'fuel.gasoleoPremium.short': 'Diésel +',
        'fuel.gasoleoB': 'Gasóleo B (Agrícola)',
        'fuel.gasoleoB.short': 'Diésel B',
        'fuel.glp': 'GLP (Autogás)',
        'fuel.glp.short': 'GLP',
        'fuel.gnc': 'GNC (Gas Comprimido)',
        'fuel.gnc.short': 'GNC',
        'fuel.adblue': 'AdBlue',
        'fuel.adblue.short': 'AdBlue',
        'fuel.dieselRenovable': 'Diésel Renovable (HVO)',
        'fuel.dieselRenovable.short': 'HVO',
        'fuel.hidrogeno': 'Hidrógeno (H2)',
        'fuel.hidrogeno.short': 'H2',
        'fuel.e10': 'Gasolina E10',
        'fuel.e10.short': 'E10',
        'fuel.e85': 'Bioetanol E85',
        'fuel.e85.short': 'E85',
        'search.placeholder': 'Buscar por municipio, marca, dirección o C.P...',
        'filter.provinces': 'Todas las Provincias / Regiones',
        'filter.municipalities': 'Todos los Municipios / Ciudades',
        'filter.provinceTitle': 'Filtrar por provincia o región (puedes elegir varias)',
        'filter.municipalityTitle': 'Filtrar por municipio o ciudad (puedes elegir varios)',
        'filter.searchProvince': '🔍 Buscar provincia/región…',
        'filter.searchMunicipality': '🔍 Buscar municipio/ciudad…',
        'filter.clearProvinces': '✖ Quitar todas',
        'filter.clearMunicipalities': '✖ Quitar todos',
        'filter.selectedSingular': '{n} seleccionadas',
        'filter.selectedPlural': '{n} seleccionados',
        'filter.gps': '📍 Mi ubicación',
        'filter.gpsStop': '🛑 Dejar de seguir GPS',
        'filter.radius': '📡 Radio',
        'filter.radiusKmTitle': 'Radio en kilómetros (1 - 50). Escribe el valor y pulsa Enter.',
        'filter.selectedOne': 'selección',
        'filter.selectedMany': 'selecciones',
        'filter.noResults': 'Sin resultados para “{q}”',
        'filter.moreNote': '…{n} más. Escribe para buscar.',
        'sort.priceAsc': '💰 Precio: más barato primero',
        'sort.priceDesc': '📈 Precio: más caro primero',
        'sort.distanceAsc': '📍 Distancia: más cercana',
        'sort.rotuloAsc': '🔤 Marca: alfabético',
        'sort.municipioAsc': '🏘️ Municipio: alfabético',
        'group.none': 'Sin agrupar',
        'group.municipio': '📂 Agrupar por Municipio',
        'group.rotulo': '🏢 Agrupar por Rótulo / Marca',
        'group.provincia': '🗺️ Agrupar por Provincia',
        'favorites.button': '⭐ Favoritas ({n})',
        'view.split': 'Dividido',
        'view.list': 'Lista',
        'view.table': '📊 Tabla',
        'view.map': 'Mapa',
        'share.button': '🔗 Compartir',
        'stats.min': 'Precio mínimo',
        'stats.avg': 'Precio medio',
        'stats.max': 'Precio máximo',
        'stats.savings': '💡 Ahorro potencial por depósito (50L) frente a la media:',
        'bargain.badge': '🌟 MÁS BARATA EN ESTA BÚSQUEDA',
        'results.header': '{n} estaciones encontradas',
        'results.loading': 'Cargando gasolineras...',
        'list.empty.title': 'No se han encontrado gasolineras',
        'list.empty.body': 'Prueba a cambiar los filtros, buscar en otro municipio o seleccionar otro tipo de combustible.',
        'list.reset': 'Restablecer filtros',
        'list.pageSize10': '10 por página',
        'list.pageSize30': '30 por página',
        'list.pageSize50': '50 por página',
        'list.pageSizeLazy': '♾️ Todas (cargan al bajar, lazy)',
        'list.countPager': 'Estaciones {from} – {to} de {total}',
        'list.countLazy': 'Mostrando {shown} de {total} estaciones',
        'list.indicatorPager': 'Página {page} / {total}',
        'list.indicatorLazy': '♾️ Carga continua',
        'list.sentinel': '⬇ Sigue bajando para cargar más… ({shown} / {total})',
        'list.loadMore': '⬇ Cargar más',
        'card.rank1': '#1 Más Económica',
        'card.badgeRank': '#{n}',
        'card.badgeCheap': '💎 Más barata',
        'card.badgeExpensive': 'Alto',
        'card.viewMap': 'Ver en mapa',
        'card.allPrices': 'Todos los precios',
        'card.navigate': 'Cómo llegar',
        'card.noHours': 'Sin horario',
        'table.header.rank': '#',
        'table.header.brand': 'Rótulo / Empresa',
        'table.header.city': 'Municipio / Localidad',
        'table.header.province': 'Provincia / Región',
        'table.header.address': 'Dirección',
        'table.header.hours': 'Horario',
        'table.header.price': 'Precio (€/L)',
        'table.header.distance': 'Distancia',
        'table.header.actions': 'Acciones',
        'table.empty': 'No se encontraron gasolineras con los filtros actuales.',
        'table.counter': '{n} estaciones encontradas',
        'table.groupNone': 'Sin agrupar',
        'table.groupMunicipalities': '📂 {n} Municipios',
        'table.groupBrands': '🏢 {n} Marcas',
        'table.groupProvinces': '🗺️ {n} Provincias',
        'table.stations': '{n} estaciones',
        'table.min': 'Mín:',
        'table.avg': 'Media:',
        'table.max': 'Máx:',
        'table.showing': 'Mostrando {from} - {to} de {total}',
        'table.showingZero': '0 estaciones',
        'table.prev': '◀ Anterior',
        'table.next': 'Siguiente ▶',
        'table.pageOf': 'Página {page} de {total}',
        'table.groupedView': 'Vista Agrupada',
        'table.viewMap': 'Ver en mapa',
        'table.details': 'Ver todos los precios',
        'table.navigate': 'Cómo llegar',
        'modal.close': 'Cerrar modal',
        'modal.address': 'Dirección:',
        'modal.municipality': 'Municipio:',
        'modal.postalCode': 'Código Postal:',
        'modal.hours': 'Horario:',
        'modal.saleType': 'Tipo de Venta:',
        'modal.saleTypePublic': 'Pública',
        'modal.saleTypeRestricted': 'Restringida/Cooperativa',
        'modal.pricesHeading': 'Tabla de Precios Actualizados',
        'modal.notAvailable': 'No disponible',
        'modal.favAdd': '☆ Guardar en favoritas',
        'modal.favRemove': '★ Quitar de favoritas',
        'modal.gmaps': 'Abrir en Google Maps',
        'modal.stationId': 'ID: {id}',
        'share.title': '🔗 Compartir Consulta',
        'share.body': 'Copia este enlace para compartir con cualquier persona esta búsqueda con todos sus filtros aplicados. Al abrirlo, se reconstruirá exactamente el mismo resultado.',
        'share.label': '🌐 Enlace Web Compartible (con los filtros actuales):',
        'share.copy': '📋 Copiar Enlace',
        'share.copied': '✓ ¡Copiado!',
        'map.favTitle': 'Guardar en favoritas',
        'map.allFuels': 'Todos los combustibles disponibles:',
        'map.distanceAway': 'A <strong>{km} km</strong> de tu ubicación',
        'map.noHours': 'Horario no especificado',
        'map.userLocation': 'Tu ubicación actual',
        'map.toggleHide': 'Ocultar mapa',
        'map.toggleShow': 'Mostrar mapa',
        'gps.notSupported': 'Tu navegador no soporta geolocalización.',
        'gps.denied': 'Permiso de ubicación denegado. Haz clic en el icono del candado en la barra de direcciones y permite el acceso a la ubicación.',
        'gps.unavailable': 'No se pudo determinar tu posición. Comprueba que el GPS o la conexión a internet funcionan correctamente.',
        'gps.timeout': 'La solicitud de ubicación está tardando demasiado. Sigue intentando o ajusta el radio.',
        'gps.genericError': 'Error de geolocalización (código {code}).',
        'gps.prefix': '📍 ',
        'distance.kmAway': 'km',
        'fuelTypes.legend': 'Todos los combustibles disponibles:',
        'country.spain': 'España 🇪🇸',
        'country.france': 'Francia 🇫🇷',
        'error.generic': 'Error inesperado',
        'console.allSourcesFailed': 'Todas las fuentes de datos han fallado:',
        'console.datasetVia': 'Dataset cargado vía: {source}',
        'console.nextSource': '{source} falló → se pasa a la siguiente. Motivo: {reason}',
        'console.cacheError': 'Error de IndexedDB, se usa caché en memoria',
        'console.cacheSaveError': 'Error guardando en caché:',
        'console.mapViewFailed': 'setView del mapa falló (puede no estar renderizado aún):',
        'console.clipboardError': 'No se pudo guardar favoritas en localStorage',
        'console.styleError': 'No se pudo guardar la preferencia de estilo visual',
        'console.favError': 'No se pudo guardar favoritas en localStorage'
      },

      fr: {
        'app.name': 'Prix Carburants',
        'app.title': 'Prix des Carburants Europe | Prix en direct et carte',
        'app.badge': 'DONNÉES OFFICIELLES',
        'app.subtitle': 'Comparateur en temps réel de plus de 20 000 stations-service en Europe',
        'loading.brand': '⛽ Prix Carburants',
        'loading.subtitle': 'Données ouvertes officielles',
        'loading.checkingCache': 'Vérification du cache local...',
        'loading.cacheHit': 'Chargement de {n} stations depuis le cache...',
        'loading.connecting': 'Connexion aux sources de données...',
        'loading.downloading': 'Téléchargement des données de : {source}...',
        'loading.sourceFailed': '{source} indisponible. Essai de la source suivante...',
        'loading.sourceOk': 'Données reçues de : {source} ({n} stations)',
        'loading.proxyRetry': '{proxy} : nouvelle tentative de téléchargement...',
        'loading.processing': 'Indexation et optimisation de plus de 10 000 stations...',
        'loading.ready': 'Données prêtes et à jour ! (source : {source})',
        'loading.staleCache': 'Attention : utilisation des données enregistrées suite à un échec de connexion.',
        'loading.failed': '❌ Échec du chargement des données : {message}.',
        'loading.retry': 'Réessayer',
        'header.updated': 'Mis à jour : ',
        'header.refresh': '🔄 Actualiser',
        'header.lightMode': '☀️ Mode clair',
        'header.darkMode': '🌙 Mode sombre',
        'header.styles': 'Styles…',
        'header.language': 'Langue',
        'header.country': 'Pays',
        'fuel.gasolina95': 'Essence 95 E5',
        'fuel.gasolina95.short': 'E95 E5',
        'fuel.gasoleoA': 'Gazole (Diesel)',
        'fuel.gasoleoA.short': 'Gazole',
        'fuel.gasolina98': 'Essence 98 E5',
        'fuel.gasolina98.short': 'E98 E5',
        'fuel.gasoleoPremium': 'Diesel Premium',
        'fuel.gasoleoPremium.short': 'Diesel+',
        'fuel.gasoleoB': 'Gazole B (Agricole)',
        'fuel.gasoleoB.short': 'Gazole B',
        'fuel.glp': 'GPL (Autogaz)',
        'fuel.glp.short': 'GPL',
        'fuel.gnc': 'GNC (Gaz Comprimé)',
        'fuel.gnc.short': 'GNC',
        'fuel.adblue': 'AdBlue',
        'fuel.adblue.short': 'AdBlue',
        'fuel.dieselRenovable': 'Diesel Renouvelable (HVO)',
        'fuel.dieselRenovable.short': 'HVO',
        'fuel.hidrogeno': 'Hydrogène (H2)',
        'fuel.hidrogeno.short': 'H2',
        'fuel.e10': 'Essence E10',
        'fuel.e10.short': 'E10',
        'fuel.e85': 'Bioéthanol E85',
        'fuel.e85.short': 'E85',
        'search.placeholder': 'Rechercher par ville, enseigne, adresse ou code postal...',
        'filter.provinces': 'Tous les Départements / Régions',
        'filter.municipalities': 'Toutes les Communes / Villes',
        'filter.provinceTitle': 'Filtrer par département ou région (choix multiples)',
        'filter.municipalityTitle': 'Filtrer par commune ou ville (choix multiples)',
        'filter.searchProvince': '🔍 Rechercher un département/région…',
        'filter.searchMunicipality': '🔍 Rechercher une commune/ville…',
        'filter.clearProvinces': '✖ Tout effacer',
        'filter.clearMunicipalities': '✖ Tout effacer',
        'filter.selectedSingular': '{n} sélectionnée',
        'filter.selectedPlural': '{n} sélectionnés',
        'filter.gps': '📍 Ma position',
        'filter.gpsStop': '🛑 Arrêter le suivi GPS',
        'filter.radius': '📡 Rayon',
        'filter.radiusKmTitle': 'Rayon en km (1 - 50). Saisissez la valeur et appuyez sur Entrée.',
        'filter.selectedOne': 'sélection',
        'filter.selectedMany': 'sélections',
        'filter.noResults': 'Aucun résultat pour « {q} »',
        'filter.moreNote': '…{n} de plus. Tapez pour rechercher.',
        'sort.priceAsc': '💰 Prix : moins cher d’abord',
        'sort.priceDesc': '📈 Prix : plus cher d’abord',
        'sort.distanceAsc': '📍 Distance : la plus proche',
        'sort.rotuloAsc': '🔤 Enseigne : alphabétique',
        'sort.municipioAsc': '🏘️ Commune : alphabétique',
        'group.none': 'Sans regroupement',
        'group.municipio': '📂 Grouper par Commune',
        'group.rotulo': '🏢 Grouper par Enseigne',
        'group.provincia': '🗺️ Grouper par Département',
        'favorites.button': '⭐ Favoris ({n})',
        'view.split': 'Divisé',
        'view.list': 'Liste',
        'view.table': '📊 Tableau',
        'view.map': 'Carte',
        'share.button': '🔗 Partager',
        'stats.min': 'Prix minimum',
        'stats.avg': 'Prix moyen',
        'stats.max': 'Prix maximum',
        'stats.savings': '💡 Économie potentielle par plein (50L) par rapport à la moyenne :',
        'bargain.badge': '🌟 MOINS CHER DE CETTE RECHERCHE',
        'results.header': '{n} stations trouvées',
        'results.loading': 'Chargement des stations...',
        'list.empty.title': 'Aucune station trouvée',
        'list.empty.body': 'Essayez de modifier les filtres, de chercher dans une autre commune ou de choisir un autre carburant.',
        'list.reset': 'Réinitialiser les filtres',
        'list.pageSize10': '10 par page',
        'list.pageSize30': '30 par page',
        'list.pageSize50': '50 par page',
        'list.pageSizeLazy': '♾️ Tout (chargement au défilement)',
        'list.countPager': 'Stations {from} – {to} sur {total}',
        'list.countLazy': 'Affichage de {shown} sur {total} stations',
        'list.indicatorPager': 'Page {page} / {total}',
        'list.indicatorLazy': '♾️ Chargement continu',
        'list.sentinel': '⬇ Continuez à défiler pour charger plus… ({shown} / {total})',
        'list.loadMore': '⬇ Charger plus',
        'card.rank1': '#1 La moins chère',
        'card.badgeRank': '#{n}',
        'card.badgeCheap': '💎 Moins chère',
        'card.badgeExpensive': 'Élevé',
        'card.viewMap': 'Voir sur la carte',
        'card.allPrices': 'Tous les prix',
        'card.navigate': 'Itinéraire',
        'card.noHours': 'Sans horaire',
        'table.header.rank': '#',
        'table.header.brand': 'Enseigne / Société',
        'table.header.city': 'Commune / Ville',
        'table.header.province': 'Département / Région',
        'table.header.address': 'Adresse',
        'table.header.hours': 'Horaires',
        'table.header.price': 'Prix (€/L)',
        'table.header.distance': 'Distance',
        'table.header.actions': 'Actions',
        'table.empty': 'Aucune station trouvée avec les filtres actuels.',
        'table.counter': '{n} stations trouvées',
        'table.groupNone': 'Sans regroupement',
        'table.groupMunicipalities': '📂 {n} Communes',
        'table.groupBrands': '🏢 {n} Enseignes',
        'table.groupProvinces': '🗺️ {n} Départements',
        'table.stations': '{n} stations',
        'table.min': 'Min :',
        'table.avg': 'Moy. :',
        'table.max': 'Max :',
        'table.showing': 'Affichage {from} - {to} sur {total}',
        'table.showingZero': '0 stations',
        'table.prev': '◀ Précédent',
        'table.next': 'Suivant ▶',
        'table.pageOf': 'Page {page} sur {total}',
        'table.groupedView': 'Vue groupée',
        'table.viewMap': 'Voir sur la carte',
        'table.details': 'Voir tous les prix',
        'table.navigate': 'Itinéraire',
        'modal.close': 'Fermer la fenêtre',
        'modal.address': 'Adresse :',
        'modal.municipality': 'Commune :',
        'modal.postalCode': 'Code postal :',
        'modal.hours': 'Horaires :',
        'modal.saleType': 'Type de vente :',
        'modal.saleTypePublic': 'Publique',
        'modal.saleTypeRestricted': 'Restreinte / Coopérative',
        'modal.pricesHeading': 'Table des prix mis à jour',
        'modal.notAvailable': 'Non disponible',
        'modal.favAdd': '☆ Ajouter aux favoris',
        'modal.favRemove': '★ Retirer des favoris',
        'modal.gmaps': 'Ouvrir dans Google Maps',
        'modal.stationId': 'ID : {id}',
        'share.title': '🔗 Partager la recherche',
        'share.body': 'Copiez ce lien pour partager cette recherche avec tous ses filtres appliqués. En l’ouvrant, le même résultat sera reconstruit exactement.',
        'share.label': '🌐 Lien web partageable (avec les filtres actuels) :',
        'share.copy': '📋 Copier le lien',
        'share.copied': '✓ Copié !',
        'map.favTitle': 'Ajouter aux favoris',
        'map.allFuels': 'Tous les carburants disponibles :',
        'map.distanceAway': 'À <strong>{km} km</strong> de votre position',
        'map.noHours': 'Horaire non précisé',
        'map.userLocation': 'Votre position actuelle',
        'map.toggleHide': 'Masquer la carte',
        'map.toggleShow': 'Afficher la carte',
        'gps.notSupported': 'Votre navigateur ne prend pas en charge la géolocalisation.',
        'gps.denied': 'Autorisation de localisation refusée. Cliquez sur le cadenas dans la barre d’adresse et autorisez l’accès à la position.',
        'gps.unavailable': 'Impossible de déterminer votre position. Vérifiez le GPS et la connexion internet.',
        'gps.timeout': 'La demande de localisation prend trop de temps. Réessayez ou ajustez le rayon.',
        'gps.genericError': 'Erreur de géolocalisation (code {code}).',
        'gps.prefix': '📍 ',
        'distance.kmAway': 'km',
        'fuelTypes.legend': 'Tous les carburants disponibles :',
        'country.spain': 'Espagne 🇪🇸',
        'country.france': 'France 🇫🇷',
        'error.generic': 'Erreur inattendue',
        'console.allSourcesFailed': 'Toutes les sources de données ont échoué :',
        'console.datasetVia': 'Jeu de données chargé via : {source}',
        'console.nextSource': '{source} a échoué → passage à la source suivante. Raison : {reason}',
        'console.cacheError': 'Erreur IndexedDB, utilisation du cache mémoire',
        'console.cacheSaveError': 'Erreur d’enregistrement dans le cache :',
        'console.mapViewFailed': 'setView de la carte a échoué (peut-être non rendue) :',
        'console.clipboardError': 'Impossible d’enregistrer les favoris dans localStorage',
        'console.styleError': 'Impossible d’enregistrer la préférence de style',
        'console.favError': 'Impossible d’enregistrer les favoris dans localStorage'
      }
    },

    /**
     * Resolve the UI language at startup:
     * saved preference > browser language > "en".
     */
    detectLanguage: function () {
      try {
        var saved = localStorage.getItem(this.STORAGE_KEY);
        if (saved && this.dictionaries[saved]) return saved;
      } catch (e) { /* storage may be unavailable */ }

      var candidates = [];
      if (navigator.languages && navigator.languages.length) {
        candidates = navigator.languages.slice();
      } else if (navigator.language) {
        candidates = [navigator.language];
      }
      for (var i = 0; i < candidates.length; i++) {
        var code = String(candidates[i] || '').toLowerCase();
        if (this.dictionaries[code]) return code;                 // "en", "es", "fr"
        var prefix = code.split('-')[0];
        if (this.dictionaries[prefix]) return prefix;             // "es-ES" → "es"
      }
      return 'en';
    },

    /** Translate a key with optional {param} interpolation; falls back to en. */
    t: function (key, params) {
      var dict = this.dictionaries[this.lang] || {};
      var text = dict[key];
      if (text === undefined) text = this.dictionaries.en[key];
      if (text === undefined) return key;
      if (params) {
        for (var p in params) {
          if (Object.prototype.hasOwnProperty.call(params, p)) {
            text = text.split('{' + p + '}').join(String(params[p]));
          }
        }
      }
      return text;
    },

    /** Localized display name of a fuel type. */
    fuelName: function (fuelId) { return this.t('fuel.' + fuelId); },

    /** Localized short label of a fuel type (pills, popups, cards). */
    fuelShortName: function (fuelId) { return this.t('fuel.' + fuelId + '.short'); },

    /** Apply translations to every element carrying data-i18n* attributes. */
    apply: function () {
      var nodes = document.querySelectorAll('[data-i18n]');
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var key = el.getAttribute('data-i18n');
        if (key) el.textContent = this.t(key);
      }
      nodes = document.querySelectorAll('[data-i18n-placeholder]');
      for (var j = 0; j < nodes.length; j++) {
        var p = nodes[j];
        var pk = p.getAttribute('data-i18n-placeholder');
        if (pk) p.setAttribute('placeholder', this.t(pk));
      }
      nodes = document.querySelectorAll('[data-i18n-title]');
      for (var k = 0; k < nodes.length; k++) {
        var e2 = nodes[k];
        var tk = e2.getAttribute('data-i18n-title');
        if (tk) e2.setAttribute('title', this.t(tk));
      }
      nodes = document.querySelectorAll('[data-i18n-aria-label]');
      for (var m = 0; m < nodes.length; m++) {
        var e3 = nodes[m];
        var ak = e3.getAttribute('data-i18n-aria-label');
        if (ak) e3.setAttribute('aria-label', this.t(ak));
      }
      document.documentElement.setAttribute('lang', this.lang);
      var titleKey = document.body && document.body.getAttribute('data-i18n-document-title');
      if (titleKey) document.title = this.t(titleKey);
    },

    /** Change the UI language, persist it and re-apply every translation. */
    setLanguage: function (lang) {
      if (!this.dictionaries[lang]) return false;
      this.lang = lang;
      try { localStorage.setItem(this.STORAGE_KEY, lang); } catch (e) { /* ignore */ }
      this.apply();
      if (window.app && typeof window.app.onLanguageChanged === 'function') {
        window.app.onLanguageChanged(lang);
      }
      return true;
    },

    /** List of supported language codes (for the selector UI). */
    supportedLanguages: function () {
      return Object.keys(this.dictionaries);
    }
  };

  // Boot: detect and apply as soon as the DOM is available. The script tag
  // sits before the other app scripts, so I18N is ready when they run.
  I18N.lang = I18N.detectLanguage();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { I18N.apply(); });
  } else {
    I18N.apply();
  }

  window.I18N = I18N;
})();
