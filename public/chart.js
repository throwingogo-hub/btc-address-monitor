// Market structure workspace: BTC price above a normalized cohort comparison.
const tv = {
  chart: null,
  comparisonChart: null,
  priceArea: null,
  priceBar: null,
  comparisonSeries: {},
  rangeDays: 365,
  priceStyle: "line",
  activeSignals: new Set(["whales", "long"]),
  bandData: {},
  holderData: {},
  priceData: [],
  candleData: [],
  syncing: false,
  loaded: false
};

const tvStaticBuild = document.querySelector('meta[name="btc-monitor-mode"]')?.content === "static";
const tvDataUrl = (name) => tvStaticBuild ? `/data/${name}.json` : `/api/${name}`;

const tvSignalMeta = {
  retail: { color: "#f7931a", label: "<1 BTC", detail: "Retail addresses", group: "band" },
  holders: { color: "#8bc34a", label: "1–10 BTC", detail: "Wholecoin addresses", group: "band" },
  large: { color: "#42a5f5", label: "10–100 BTC", detail: "Large addresses", group: "band" },
  whales: { color: "#ab78d1", label: "100+ BTC", detail: "Whale addresses", group: "band" },
  superShort: { color: "#ff6b63", label: "<1 month", detail: "Super short-term", group: "holder" },
  short: { color: "#ffb347", label: "1–6 months", detail: "Short-term", group: "holder" },
  long: { color: "#63c98b", label: "6 months–7 years", detail: "Long-term", group: "holder" },
  superLong: { color: "#d563c9", label: "7+ years", detail: "Super long-term", group: "holder" }
};

const tvEl = {
  wrap: document.querySelector("#tv-chart-wrap"),
  container: document.querySelector("#tv-chart"),
  comparison: document.querySelector("#tv-comparison"),
  caption: document.querySelector("#tv-caption"),
  legend: document.querySelector("#tv-legend"),
  price: document.querySelector("#tv-price"),
  priceDate: document.querySelector("#tv-price-date"),
  periodReturn: document.querySelector("#tv-return"),
  returnDetail: document.querySelector("#tv-return-detail"),
  high: document.querySelector("#tv-high"),
  highDate: document.querySelector("#tv-high-date"),
  low: document.querySelector("#tv-low"),
  lowDate: document.querySelector("#tv-low-date")
};

const tvUsd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const tvBtc = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const tvDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function tvSec(value) {
  if (typeof value === "number") return value;
  return Math.floor(new Date(`${value}T00:00:00Z`).getTime() / 1000);
}

function tvIsDark() {
  return document.documentElement.dataset.theme === "dark";
}

function tvColors() {
  return tvIsDark()
    ? { bg: "#181816", text: "#88867f", grid: "#272724", border: "#3a3934", crosshair: "#77746b" }
    : { bg: "#f7f5ef", text: "#77746b", grid: "#e9e5db", border: "#d3cec1", crosshair: "#8a867d" };
}

function tvChartOptions(container, comparison = false) {
  const c = tvColors();
  return {
    width: Math.max(320, container.clientWidth),
    height: container.clientHeight,
    layout: {
      background: { type: "solid", color: c.bg },
      textColor: c.text,
      fontFamily: '"Cascadia Code", "SFMono-Regular", Consolas, monospace',
      fontSize: 11
    },
    grid: {
      vertLines: { color: c.grid },
      horzLines: { color: c.grid }
    },
    timeScale: {
      borderColor: c.border,
      rightOffset: 2,
      barSpacing: comparison ? 5 : 7,
      minBarSpacing: 0.8,
      timeVisible: false,
      secondsVisible: false
    },
    rightPriceScale: {
      borderColor: c.border,
      scaleMargins: comparison ? { top: 0.14, bottom: 0.14 } : { top: 0.1, bottom: 0.08 }
    },
    leftPriceScale: { visible: false },
    crosshair: {
      vertLine: { color: c.crosshair, labelBackgroundColor: "#f7931a" },
      horzLine: { color: c.crosshair, labelBackgroundColor: "#4d4b45" }
    },
    handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true, axisDoubleClickReset: true },
    handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false }
  };
}

function tvInit() {
  if (typeof window.LightweightCharts === "undefined") {
    tvEl.caption.textContent = "Chart library failed to load.";
    return false;
  }

  const LWC = window.LightweightCharts;
  tv.chart = LWC.createChart(tvEl.container, tvChartOptions(tvEl.container));
  tv.comparisonChart = LWC.createChart(tvEl.comparison, tvChartOptions(tvEl.comparison, true));

  tv.priceArea = tv.chart.addAreaSeries({
    priceScaleId: "right",
    lineColor: "#f7931a",
    topColor: "rgba(247,147,26,0.24)",
    bottomColor: "rgba(247,147,26,0.015)",
    lineWidth: 3,
    priceFormat: { type: "price", precision: 0, minMove: 1 },
    priceLineVisible: true,
    lastValueVisible: true
  });

  tv.priceBar = tv.chart.addCandlestickSeries({
    priceScaleId: "right",
    upColor: "#63c98b",
    downColor: "#ff6b63",
    borderUpColor: "#63c98b",
    borderDownColor: "#ff6b63",
    wickUpColor: "#63c98b",
    wickDownColor: "#ff6b63",
    priceFormat: { type: "price", precision: 0, minMove: 1 },
    visible: false
  });

  for (const [key, meta] of Object.entries(tvSignalMeta)) {
    tv.comparisonSeries[key] = tv.comparisonChart.addLineSeries({
      color: meta.color,
      lineWidth: 2,
      priceFormat: { type: "price", precision: 1, minMove: 0.1 },
      priceLineVisible: false,
      lastValueVisible: true,
      visible: tv.activeSignals.has(key)
    });
  }

  tvSyncCharts();
  const resize = () => tvResize();
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(resize);
    observer.observe(tvEl.wrap);
    observer.observe(tvEl.comparison);
  } else {
    window.addEventListener("resize", resize);
  }
  return true;
}

function tvSyncCharts() {
  const priceScale = tv.chart.timeScale();
  const comparisonScale = tv.comparisonChart.timeScale();
  const sync = (target, range) => {
    if (!range || tv.syncing) return;
    tv.syncing = true;
    target.setVisibleRange(range);
    tv.syncing = false;
  };
  priceScale.subscribeVisibleTimeRangeChange((range) => sync(comparisonScale, range));
}

function tvResize() {
  if (!tv.chart || !tv.comparisonChart) return;
  tv.chart.applyOptions({ width: Math.max(320, tvEl.wrap.clientWidth), height: tvEl.wrap.clientHeight });
  tv.comparisonChart.applyOptions({ width: Math.max(320, tvEl.comparison.clientWidth), height: tvEl.comparison.clientHeight });
}

function tvFilterRange(points) {
  if (!points.length || !tv.rangeDays) return points;
  const cutoff = points[points.length - 1].time - tv.rangeDays * 86400;
  return points.filter((point) => point.time >= cutoff);
}

function tvMapValue(points) {
  return points.map((point) => ({ time: tvSec(point.time), value: Number(point.value) }))
    .filter((point) => Number.isFinite(point.time) && Number.isFinite(point.value));
}

function tvFormatDate(seconds) {
  return tvDate.format(new Date(seconds * 1000));
}

function tvSignalData(key) {
  const meta = tvSignalMeta[key];
  return meta.group === "band" ? tv.bandData[key] || [] : tv.holderData[key] || [];
}

function tvNormalize(points) {
  const filtered = tvFilterRange(points);
  if (!filtered.length || !filtered[0].value) return [];
  const start = filtered[0].value;
  return filtered.map((point) => ({ time: point.time, value: (point.value / start) * 100 }));
}

function tvRenderSummary(price) {
  if (!price.length) return;
  const first = price[0];
  const latest = price[price.length - 1];
  const high = price.reduce((best, point) => point.value > best.value ? point : best, price[0]);
  const low = price.reduce((best, point) => point.value < best.value ? point : best, price[0]);
  const periodChange = ((latest.value / first.value) - 1) * 100;
  const previous = price[price.length - 2];
  const dailyChange = previous ? latest.value - previous.value : 0;
  const dailyPercent = previous ? (dailyChange / previous.value) * 100 : 0;

  tvEl.price.textContent = tvUsd.format(latest.value);
  tvEl.priceDate.textContent = `Close · ${tvFormatDate(latest.time)}`;
  tvEl.periodReturn.textContent = `${periodChange >= 0 ? "+" : ""}${periodChange.toFixed(2)}%`;
  tvEl.periodReturn.className = periodChange >= 0 ? "positive" : "negative";
  tvEl.returnDetail.textContent = `${tvFormatDate(first.time)} → ${tvFormatDate(latest.time)}`;
  tvEl.high.textContent = tvUsd.format(high.value);
  tvEl.highDate.textContent = tvFormatDate(high.time);
  tvEl.low.textContent = tvUsd.format(low.value);
  tvEl.lowDate.textContent = tvFormatDate(low.time);
  tvEl.caption.textContent = `Latest daily move ${dailyChange >= 0 ? "+" : ""}${tvUsd.format(dailyChange)} · ${dailyPercent >= 0 ? "+" : ""}${dailyPercent.toFixed(2)}% · drag to pan, pinch or use the axes to scale`;
}

function tvRenderPrice() {
  const price = tvFilterRange(tv.priceData);
  const candles = tvFilterRange(tv.candleData);
  tv.priceArea.setData(price);
  tv.priceBar.setData(candles);
  tv.priceArea.applyOptions({ visible: tv.priceStyle === "line" });
  tv.priceBar.applyOptions({ visible: tv.priceStyle === "candle" });
  tvRenderSummary(price);
}

function tvRenderLegend() {
  const active = [...tv.activeSignals];
  if (!active.length) {
    tvEl.legend.innerHTML = '<div class="legend-empty">Select one or more cohorts to compare relative movement.</div>';
    return;
  }

  tvEl.legend.innerHTML = active.map((key) => {
    const meta = tvSignalMeta[key];
    const raw = tvFilterRange(tvSignalData(key));
    if (!raw.length) return "";
    const first = raw[0];
    const latest = raw[raw.length - 1];
    const change = ((latest.value / first.value) - 1) * 100;
    return `<div class="legend-item" style="--signal:${meta.color}">
      <i class="legend-swatch"></i>
      <span class="legend-copy"><strong>${meta.label}</strong><small>${tvBtc.format(latest.value)} BTC · ${meta.detail}</small></span>
      <span class="legend-change">${change >= 0 ? "+" : ""}${change.toFixed(2)}%</span>
    </div>`;
  }).join("");
}

function tvRenderComparison() {
  for (const key of Object.keys(tvSignalMeta)) {
    const active = tv.activeSignals.has(key);
    tv.comparisonSeries[key].applyOptions({ visible: active });
    tv.comparisonSeries[key].setData(active ? tvNormalize(tvSignalData(key)) : []);
  }
  tvRenderLegend();
}

function tvFit() {
  tv.chart.timeScale().fitContent();
  const visibleRange = tv.chart.timeScale().getVisibleRange();
  if (visibleRange) tv.comparisonChart.timeScale().setVisibleRange(visibleRange);
}

function tvRenderAll() {
  if (!tv.loaded) return;
  tv.syncing = true;
  tvRenderPrice();
  tvRenderComparison();
  tv.syncing = false;
  tvFit();
}

async function tvFetchJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function tvLoad() {
  if (!tvInit()) return;
  try {
    const [seriesRes, distRes] = await Promise.all([
      tvFetchJson(tvDataUrl("btc-series")),
      tvFetchJson(tvDataUrl("btc-distribution"))
    ]);

    tv.priceData = tvMapValue(seriesRes.price || []);
    tv.candleData = (seriesRes.candles || []).map((bar) => ({ ...bar, time: Number(bar.time) }));

    for (const key of ["superShort", "short", "long", "superLong"]) {
      tv.holderData[key] = tvMapValue(seriesRes.holderCohorts?.[key] || []);
    }

    const distribution = distRes.series || [];
    for (const key of ["retail", "holders", "large", "whales"]) {
      tv.bandData[key] = distribution.map((point) => ({ time: tvSec(point.date), value: Number(point[key]) }))
        .filter((point) => Number.isFinite(point.value));
    }

    tv.loaded = true;
    tvRenderAll();
  } catch (error) {
    tvEl.caption.textContent = `Chart load failed: ${error.message}`;
    tvEl.legend.innerHTML = '<div class="legend-empty">Supply comparison is unavailable.</div>';
  }
}

function tvSetRange(days) {
  tv.rangeDays = days;
  tvRenderAll();
}

function tvSetPriceStyle(style) {
  tv.priceStyle = style;
  if (!tv.loaded) return;
  tvRenderPrice();
  tvFit();
}

function tvToggleSignal(key, active) {
  if (active) tv.activeSignals.add(key);
  else tv.activeSignals.delete(key);
  if (tv.loaded) {
    tvRenderComparison();
    tvFit();
  }
}

function tvUpdateTheme() {
  if (!tv.chart || !tv.comparisonChart) return;
  const c = tvColors();
  const options = {
    layout: { background: { type: "solid", color: c.bg }, textColor: c.text },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    timeScale: { borderColor: c.border },
    rightPriceScale: { borderColor: c.border },
    crosshair: {
      vertLine: { color: c.crosshair, labelBackgroundColor: "#f7931a" },
      horzLine: { color: c.crosshair, labelBackgroundColor: "#4d4b45" }
    }
  };
  tv.chart.applyOptions(options);
  tv.comparisonChart.applyOptions(options);
}

function tvBind() {
  document.querySelectorAll('.chart-toggle[data-group="price"]').forEach((button) => {
    button.setAttribute("aria-pressed", String(button.classList.contains("active")));
    button.addEventListener("click", () => {
      document.querySelectorAll('.chart-toggle[data-group="price"]').forEach((candidate) => {
        const active = candidate === button;
        candidate.classList.toggle("active", active);
        candidate.setAttribute("aria-pressed", String(active));
      });
      tvSetPriceStyle(button.dataset.key);
    });
  });

  document.querySelectorAll(".signal-toggle").forEach((button) => {
    const key = button.dataset.key;
    const initial = tv.activeSignals.has(key);
    button.classList.toggle("active", initial);
    button.setAttribute("aria-pressed", String(initial));
    button.addEventListener("click", () => {
      const active = !button.classList.contains("active");
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
      tvToggleSignal(key, active);
    });
  });

  document.querySelectorAll(".range-control button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.classList.contains("active")));
    button.addEventListener("click", () => {
      document.querySelectorAll(".range-control button").forEach((candidate) => {
        const active = candidate === button;
        candidate.classList.toggle("active", active);
        candidate.setAttribute("aria-pressed", String(active));
      });
      tvSetRange(Number(button.dataset.days));
    });
  });
}

tvBind();
tvLoad();
