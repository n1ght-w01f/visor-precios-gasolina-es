/**
 * Fuel Prices - Analytics & Charts Module
 * =======================================
 * Lightweight SVG-based visual analytics: price distribution histogram,
 * dynamic fuel savings calculation and summary stat cards. All UI strings
 * are resolved through I18N.
 */

function FuelAnalytics(canvasContainerId) {
  this.containerId = canvasContainerId || 'price-chart-container';
}

FuelAnalytics.prototype = {

  /**
   * Render an interactive histogram of the price distribution
   */
  renderHistogram: function (stations, stats, fuelTypeInfo) {
    var I = window.I18N;
    var container = document.getElementById(this.containerId);
    if (!container) return;

    if (!stations || stations.length === 0 || !stats || stats.count === 0) {
      container.innerHTML = '<div class="chart-empty">' + I.t('list.empty.title') + '</div>';
      return;
    }

    var prices = stations.map(function (s) { return s.currentPrice; })
      .filter(function (p) { return p !== null && !isNaN(p); });
    if (prices.length === 0) return;

    var min = stats.min;
    var max = stats.max;
    var binsCount = 12;
    var step = (max - min) / binsCount || 0.01;

    var bins = new Array(binsCount).fill(0);
    for (var i = 0; i < prices.length; i++) {
      var p = prices[i];
      var idx = Math.floor((p - min) / step);
      if (idx >= binsCount) idx = binsCount - 1;
      if (idx < 0) idx = 0;
      bins[idx]++;
    }

    var maxCount = Math.max.apply(null, bins.concat([1]));
    // Extra headroom so the count labels above the bars never get clipped
    var chartHeight = 150;
    var chartWidth = 320;
    var topMargin = 24;
    var bottomMargin = 22;

    var barsSvg = '';
    var barWidth = (chartWidth - (binsCount * 3)) / binsCount;

    bins.forEach(function (count, i) {
      var heightPercent = count / maxCount;
      var barH = Math.max(4, Math.round(heightPercent * (chartHeight - topMargin - bottomMargin)));
      var x = i * (barWidth + 3) + 15;
      var y = chartHeight - bottomMargin - barH;
      var textY = Math.max(y - 5, 11);
      var priceStart = (min + i * step).toFixed(2);
      var priceEnd = (min + (i + 1) * step).toFixed(2);

      // Color gradation based on price
      var barColor = '#10b981'; // green for cheap
      if (i > binsCount * 0.7) barColor = '#ef4444'; // red for expensive
      else if (i > binsCount * 0.35) barColor = '#f59e0b'; // amber for mid

      barsSvg +=
        '<g class="chart-bar-group">' +
          '<rect x="' + x + '" y="' + y + '" width="' + barWidth + '" height="' + barH + '" rx="3" fill="' + barColor + '" class="chart-bar">' +
            '<title>' + count + ' · ' + priceStart + '€ - ' + priceEnd + '€</title>' +
          '</rect>' +
          '<text x="' + (x + barWidth / 2) + '" y="' + textY + '" text-anchor="middle" font-size="9" fill="var(--text-muted)" class="bar-count-text">' + (count > 0 ? count : '') + '</text>' +
        '</g>';
    });

    var axisY = chartHeight - 17;

    var svg =
      '<div class="histogram-wrapper">' +
        '<div class="histogram-header">' +
          '<span class="histogram-title">' + I.fuelName(fuelTypeInfo.id) + '</span>' +
          '<span class="histogram-subtitle">' + I.t('table.stations', { n: stats.count }) + '</span>' +
        '</div>' +
        '<svg viewBox="0 0 ' + (chartWidth + 30) + ' ' + chartHeight + '" class="histogram-svg">' +
          '<line x1="10" y1="' + axisY + '" x2="' + (chartWidth + 20) + '" y2="' + axisY + '" stroke="var(--border-color)" stroke-width="1" />' +
          barsSvg +
          '<text x="15" y="' + (chartHeight - 5) + '" font-size="10" fill="var(--text-muted)">' + I.t('table.min') + ' ' + min.toFixed(3) + '€</text>' +
          '<text x="' + ((chartWidth + 30) / 2) + '" y="' + (chartHeight - 5) + '" text-anchor="middle" font-size="10" fill="var(--text-muted)">' + I.t('table.avg') + ' ' + stats.avg.toFixed(3) + '€</text>' +
          '<text x="' + (chartWidth + 15) + '" y="' + (chartHeight - 5) + '" text-anchor="end" font-size="10" fill="var(--text-muted)">' + I.t('table.max') + ' ' + max.toFixed(3) + '€</text>' +
        '</svg>' +
      '</div>';

    container.innerHTML = svg;
  },

  /**
   * Update the summary statistics UI elements
   */
  updateStatsCards: function (stats, fuelTypeInfo, cheapestStation) {
    var I = window.I18N;
    var minEl = document.getElementById('stat-min-price');
    var avgEl = document.getElementById('stat-avg-price');
    var maxEl = document.getElementById('stat-max-price');
    var savingsEl = document.getElementById('stat-savings-50l');
    var countEl = document.getElementById('stat-total-count');
    var fuelLabelEl = document.getElementById('stat-fuel-label');

    if (minEl) minEl.textContent = stats && stats.min ? stats.min.toFixed(3) + ' €' : '--';
    if (avgEl) avgEl.textContent = stats && stats.avg ? stats.avg.toFixed(3) + ' €' : '--';
    if (maxEl) maxEl.textContent = stats && stats.max ? stats.max.toFixed(3) + ' €' : '--';
    if (savingsEl) savingsEl.textContent = stats && stats.savings50L ? stats.savings50L.toFixed(2) + ' €' : '0.00 €';
    if (countEl) countEl.textContent = stats && stats.count ? stats.count.toLocaleString() : '0';
    if (fuelLabelEl && fuelTypeInfo) fuelLabelEl.textContent = I.fuelShortName(fuelTypeInfo.id);

    // Highlight the top bargain card if available
    var bargainContainer = document.getElementById('top-bargain-container');
    if (bargainContainer && cheapestStation) {
      bargainContainer.innerHTML =
        '<div class="top-bargain-card">' +
          '<div class="bargain-badge">' + I.t('bargain.badge') + '</div>' +
          '<div class="bargain-content">' +
            '<div class="bargain-brand">' + escapeHtml(cheapestStation.rotulo) + '</div>' +
            '<div class="bargain-loc">' + escapeHtml(cheapestStation.direccion) + ', ' + escapeHtml(cheapestStation.municipio) + '</div>' +
            '<div class="bargain-price">' + cheapestStation.currentPrice.toFixed(3) + ' <small>€/litro</small></div>' +
          '</div>' +
        '</div>';
    } else if (bargainContainer) {
      bargainContainer.innerHTML = '';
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

window.FuelAnalytics = FuelAnalytics;
window.fuelAnalytics = new FuelAnalytics('price-chart-container');
// Backwards-compatible alias (older code referenced window.mitecoAnalytics)
window.mitecoAnalytics = window.fuelAnalytics;
