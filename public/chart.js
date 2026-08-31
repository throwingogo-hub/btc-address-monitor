// TradingView Lightweight Charts: BTC price base with indicator-style sub-panes
// below it. Each balance-band / holder toggle spawns a separate synced pane.
const tv = {
  chart: null,
  priceArea: null,
  priceBar: null,
  panes: {},            // key -> { chart, line, host, header }
  config: null,
  rangeDays: 0,         // 0 == all
  priceStyle: "area",
  bandData: {},         // key -> [{time, value}]
  holderData: {},       // key -> [{time, value}]
  priceData: [],
  candleData: []
};

const tvStaticBuild = document.querySelector('meta[name="btc-monitor-mode"]')?.content === "static";
const tvDataUrl = (name) => tvStaticBuild ? `/data/${name}.json` : `/api/${name}`;

const tvBandMeta = {
  retail: { color: "#f7931a", label: "0.001–1 BTC" },
  holders: { color: "#4caf50", label: "1–10 BTC" },
  large: { color: "#2196f3", label: "10–100 BTC" },
  whales: { color: "#9c27b0", label: "100+ BTC" }
};

const tvHolderMeta = {
  superShort: { color: "#ff5252", label: "Super short" },
  short: { color: "#ff9800", label: "Short" },
  long: { color: "#4caf50", label: "Long" },
  superLong: { color: "#9c27b0", label: "Super long" }
};

const tvEl = {
  wrap: document.querySelector("#tv-chart-wrap"),
  container: document.querySelector("#tv-chart"),
  caption: document.querySelector("#tv-caption"),
  panes: document.querySelector("#tv-panes")
};

const PANE_HEIGHT = 130;

function tvSec(t) {
  return Math.floor(new Date(`${t}T00:00:00Z`).getTime() / 1000);
}

function tvIsDark() {
  return document.documentElement.dataset.theme === "dark";
}

function tvDarkColors() {
  return tvIsDark() ? {
    bg: "#181816", text: "#99978f", grid: "#232321", border: "#34342f"
  } : {
    bg: "#f7f5ef", text: "#69675f", grid: "#e7e3d8", border: "#d7d3c8"
  };
}

function tvChartOptions(height) {
  const c = tvDarkColors();
  return {
    width: tvEl.wrap.clientWidth,
    height,
    layout: {
      background: { type: "solid", color: c.bg },
      textColor: c.text,
      fontFamily: '"Cascadia Code", Consolas, monospace',
      fontSize: 11
    },
    grid: {
      vertLines: { color: c.grid },
      horzLines: { color: c.grid }
    },
    timeScale: { borderColor: c.border, visible: height > 60 },
    rightPriceScale: { borderColor: c.border, scaleMargins: { top: 0.15, bottom: 0.1 } },
    leftPriceScale: { visible: false },
    crosshair: { horzLine: { visible: false } }
  };
}

function tvInit() {
  if (typeof window.LightweightCharts === "undefined") {
    tvEl.caption.textContent = "Chart library failed to load.";
    return false;
  }
  const LWC = window.LightweightCharts;
  tv.chart = LWC.createChart(tvEl.container, tvChartOptions(460));

  // Price (USD) on the right scale.
  tv.priceArea = tv.chart.addAreaSeries({
    priceScaleId: "right",
    lineColor: "#f7931a", topColor: "rgba(247,147,26,0.28)", bottomColor: "rgba(247,147,26,0.02)",
    lineWidth: 2, priceFormat: { type: "price", precision: 0, minMove: 1 }
  });
  tv.priceBar = tv.chart.addCandlestickSeries({
    priceScaleId: "right",
    upColor: "#4caf50", downColor: "#ff3b30", borderUpColor: "#4caf50", borderDownColor: "#ff3b30",
    wickUpColor: "#4caf50", wickDownColor: "#ff3b30", priceFormat: { type: "price", precision: 0, minMove: 1 }
  });

  window.addEventListener("resize", tvResize);
  return true;
}

function tvResize() {
  const width = tvEl.wrap.clientWidth;
  tv.chart.applyOptions({ width });
  for (const pane of Object.values(tv.panes)) {
    pane.chart.applyOptions({ width });
  }
}

function tvResize() {
  if (!tv.chart) return;
  tv.chart.applyOptions({ width: tvEl.wrap.clientWidth });
}

function tvFilterRange(points) {
  if (!tv.rangeDays) return points;
  if (!points.length) return points;
  const cutoff = points[points.length - 1].time - tv.rangeDays * 86400;
  return points.filter((p) => p.time >= cutoff);
}

function tvMapValue(points) {
  return points.map((p) => ({ time: tvSec(p.time), value: p.value }));
}

function tvRenderPrice() {
  const price = tvFilterRange(tv.priceData);
  const candles = tvFilterRange(tv.candleData);
  tv.priceArea.setData(price);
  tv.priceBar.setData(candles);
  tv.priceArea.applyOptions({ visible: tv.priceStyle === "area" });
  tv.priceBar.applyOptions({ visible: tv.priceStyle === "candle" });
  if (price.length) {
    const last = price[price.length - 1], prev = price[price.length - 2];
    const date = new Date(last.time * 1000).toISOString().slice(0, 10);
    let text = `BTC $${Math.round(last.value).toLocaleString()} on ${date}`;
    if (prev) {
      const d = last.value - prev.value, pct = (d / prev.value) * 100;
      text += ` · ${d >= 0 ? "+" : ""}${d.toFixed(2)} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%)`;
    }
    tvEl.caption.textContent = text;
  }
}

// A synced pane shares its visible time range with the main price chart.
function tvSyncPane(pane) {
  const main = tv.chart.timeScale();
  main.subscribeVisibleLogicalRangeChange((range) => {
    if (range) pane.chart.timeScale().setVisibleLogicalRange(range);
  });
  pane.chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
    if (range) main.setVisibleLogicalRange(range);
  });
}

function tvCreatePane(key, meta) {
  const LWC = window.LightweightCharts;

  const host = document.createElement("div");
  host.className = "indicator-pane";
  host.innerHTML = `<div class="indicator-pane-head" style="color:${meta.color}"><span class="indicator-pane-dot" style="background:${meta.color}"></span><span class="indicator-pane-label">${meta.label}</span></div>`;
  const chartHost = document.createElement("div");
  chartHost.className = "indicator-pane-chart";
  host.appendChild(chartHost);
  tvEl.panes.appendChild(host);

  const chart = LWC.createChart(chartHost, tvChartOptions(PANE_HEIGHT));
  const line = chart.addLineSeries({
    color: meta.color,
    lineWidth: 2,
    priceFormat: { type: "price", precision: 0, minMove: 1 },
    priceLineVisible: false,
    lastValueVisible: true
  });
  const pane = { chart, line, host, chartHost, header: host.querySelector(".indicator-pane-head") };
  tvSyncPane(pane);
  return pane;
}

function tvDestroyPane(key) {
  const pane = tv.panes[key];
  if (!pane) return;
  pane.chart.remove();
  pane.host.remove();
  delete tv.panes[key];
}

function tvRenderPanes() {
  for (const [key, meta] of Object.entries(tvBandMeta)) {
    if (tv.panes[key]) {
      const data = tvFilterRange(tv.bandData[key] || []);
      tv.panes[key].line.setData(data);
    }
  }
  for (const [key, meta] of Object.entries(tvHolderMeta)) {
    if (tv.panes[key]) {
      const data = tvFilterRange(tv.holderData[key] || []);
      tv.panes[key].line.setData(data);
    }
  }
}

function tvSetPane(key, meta, on, which) {
  if (on) {
    if (!tv.panes[key]) {
      tv.panes[key] = tvCreatePane(key, meta);
    }
    tv.panes[key].line.setData(tvFilterRange(which === "band" ? tv.bandData[key] : tv.holderData[key] || []));
  } else {
    tvDestroyPane(key);
  }
}

async function tvLoad() {
  if (!tvInit()) return;
  try {
    const [seriesRes, distRes] = await Promise.all([
      fetch(tvDataUrl("btc-series"), { cache: "no-store" }).then((r) => r.json()),
      fetch(tvDataUrl("btc-distribution"), { cache: "no-store" }).then((r) => r.json())
    ]);
    tv.priceData = tvMapValue(seriesRes.price || []);
    tv.candleData = seriesRes.candles || [];

    // Holder series.
    tv.holderData = {};
    for (const key of Object.keys(tvHolderMeta)) {
      const co = seriesRes.holderCohorts?.[key];
      tv.holderData[key] = tvMapValue(co || []);
    }

    // Balance band series from the distribution payload's series (by cohort).
    tv.bandData = {};
    const series = distRes.series || [];
    for (const key of Object.keys(tvBandMeta)) {
      tv.bandData[key] = series.map((p) => ({ time: tvSec(p.date), value: p[key] }));
    }

    tvRenderPrice();
    tv.chart.timeScale().fitContent();
  } catch (error) {
    tvEl.caption.textContent = `Chart load failed: ${error.message}`;
  }
}

function tvSetRange(days) {
  tv.rangeDays = days;
  tvRenderPrice();
  tvRenderPanes();
}

function tvToggleBand(key, on) {
  tvSetPane(key, tvBandMeta[key], on, "band");
}

function tvToggleHolder(key, on) {
  tvSetPane(key, tvHolderMeta[key], on, "holder");
}

function tvSetPriceStyle(style) {
  tv.priceStyle = style;
  tv.priceArea.applyOptions({ visible: style === "area" });
  tv.priceBar.applyOptions({ visible: style === "candle" });
}

function tvUpdateTheme() {
  if (!tv.chart) return;
  const c = tvDarkColors();
  tv.chart.applyOptions({
    layout: { background: { type: "solid", color: c.bg }, textColor: c.text },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } }
  });
  for (const pane of Object.values(tv.panes)) {
    pane.chart.applyOptions({
      layout: { background: { type: "solid", color: c.bg }, textColor: c.text },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } }
    });
  }
}

// Wire toolbar toggles.
function tvBind() {
  document.querySelectorAll(".chart-toggle").forEach((button) => {
    button.addEventListener("click", () => {
      const key = button.dataset.key, group = button.dataset.group;
      const on = !button.classList.contains("active");
      button.classList.toggle("active", on);
      if (group === "price") { tvSetPriceStyle(key); return; }
      if (group === "band") tvToggleBand(key, on);
      else if (group === "holder") tvToggleHolder(key, on);
    });
  });
  document.querySelectorAll(".range-control button").forEach((button) => {
    button.addEventListener("click", () => {
      const days = Number(button.dataset.days);
      document.querySelectorAll(".range-control button").forEach((b) => b.classList.toggle("active", b === button));
      tvSetRange(days);
    });
  });
}

tvBind();
tvLoad();
