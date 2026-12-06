/**
 * Fuel Prices - Country Registry (multi-country architecture)
 * ===========================================================
 * Each supported country declares:
 *
 *   {
 *     id:          ISO code ('ES', 'FR', ...),
 *     nameKey:     i18n key for its display name,
 *     defaultFuel: fuel key selected when the country becomes active,
 *     mapCenter:   [lat, lng] used when the map is (re)initialized,
 *     mapZoom:     default zoom for the whole-country view,
 *     fuels:       fuel keys offered by this country, in display order,
 *     regionKey:   which station field feeds the "province/region" filter,
 *     cityKey:     which station field feeds the "municipality/city" filter
 *   }
 *
 * Data sources are declared separately in js/datasources.js and tagged with
 * the country codes they serve. Adding a new country = register it here +
 * register its data sources + (optionally) add its fuel labels to i18n.
 * Spain stays fully functional; France is included out of the box.
 */

(function () {
  'use strict';

  var COUNTRIES = {
    ES: {
      id: 'ES',
      nameKey: 'country.spain',
      defaultFuel: 'gasolina95',
      mapCenter: [40.4168, -3.7038],
      mapZoom: 6,
      fuels: ['gasolina95', 'gasoleoA', 'gasolina98', 'gasoleoPremium', 'gasoleoB', 'glp', 'gnc', 'adblue', 'dieselRenovable'],
      regionKey: 'Provincia',
      cityKey: 'Municipio'
    },
    FR: {
      id: 'FR',
      nameKey: 'country.france',
      defaultFuel: 'gasoleoA',
      mapCenter: [46.6, 2.4],
      mapZoom: 6,
      fuels: ['gasoleoA', 'gasolina95', 'gasolina98', 'e10', 'e85', 'glp'],
      regionKey: 'Provincia',   // French "département"
      cityKey: 'Municipio'      // French "ville"
    }
  };

  var CountryRegistry = {
    _countries: {},

    /** Register (or replace) a country definition. */
    register: function (def) {
      if (!def || !def.id) throw new Error('CountryRegistry.register: missing { id }');
      this._countries[def.id] = def;
      return def;
    },

    get: function (id) {
      return this._countries[id] || null;
    },

    has: function (id) {
      return !!this._countries[id];
    },

    /** Country ids in display order. */
    list: function () {
      return Object.keys(this._countries);
    },

    /** True if the fuel key is offered by the country. */
    supportsFuel: function (countryId, fuelKey) {
      var c = this._countries[countryId];
      return !!(c && c.fuels && c.fuels.indexOf(fuelKey) !== -1);
    }
  };

  Object.keys(COUNTRIES).forEach(function (k) { CountryRegistry.register(COUNTRIES[k]); });

  window.COUNTRY_REGISTRY = CountryRegistry;
  window.DEFAULT_COUNTRY = 'ES';
})();
