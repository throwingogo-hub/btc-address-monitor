const historyState = {
  payload: null,
  newestFirst: true
};
const historyStaticBuild = document.querySelector('meta[name="btc-monitor-mode"]')?.content === "static";
const historyDataUrl = (name) => historyStaticBuild ? `/data/${name}.json` : `/api/${name}`;
const holderHistoryState = {
  cohorts: {},
  newestFirst: true
};

const historyElements = {
  statusDot: document.querySelector("#status-dot"),
  statusLabel: document.querySelector("#status-label"),
  statusDetail: document.querySelector("#status-detail"),
  refreshButton: document.querySelector("#refresh-button"),
  calendarCount: document.querySelector("#calendar-count"),
  snapshotCount: document.querySelector("#snapshot-count"),
  missingCount: document.querySelector("#missing-count"),
  archiveSince: document.querySelector("#archive-since"),
  sortButton: document.querySelector("#sort-button"),
  rows: document.querySelector("#history-rows"),
  note: document.querySelector("#history-note")
};

const historyBtcFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const historyDateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const bands = [
  { id: "retail" },
  { id: "holders" },
  { id: "large" },
  { id: "whales" }
];
const holderBands = [
  { id: "superShort", label: "<1 month" },
  { id: "short", label: "1–6 months" },
  { id: "long", label: "6 mo–7 yr" },
  { id: "superLong", label: "7+ years" }
];
const holderHistoryElements = {
  rows: document.querySelector("#holder-history-rows"),
  note: document.querySelector("#holder-history-note")
};

function historyDate(value) { return new Date(`${value}T00:00:00Z`); }
function formatHistoryDate(value) { return historyDateFormat.format(historyDate(value)); }
function historyTone(value) { return value > 0 ? "positive" : value < 0 ? "negative" : "neutral"; }
function signedBtc(value) {
  if (Math.abs(value) < 0.005) return "0.00";
  return `${value > 0 ? "+" : "−"}${historyBtcFormat.format(Math.abs(value))}`;
}

function previousCalendarDate(value) {
  const date = historyDate(value);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function calendarRows(series) {
  if (!series.length) return [];
  const byDate = new Map(series.map((point) => [point.date, point]));
  const cursor = historyDate(series[0].date);
  const end = historyDate(series[series.length - 1].date);
  const rows = [];

  while (cursor <= end) {
    const date = cursor.toISOString().slice(0, 10);
    rows.push({ date, point: byDate.get(date) || null });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return rows;
}

function heldCell(point, band) {
  if (!point) return '<td class="number-cell blank-cell" aria-label="No data"></td>';
  return `<td class="number-cell held-cell">${historyBtcFormat.format(point[band.id])}</td>`;
}

function deltaCell(point, previous, band) {
  if (!point || !previous) return '<td class="number-cell blank-cell" aria-label="No previous-day comparison"></td>';
  const delta = point[band.id] - previous[band.id];
  return `<td class="number-cell delta-cell ${historyTone(delta)}">${signedBtc(delta)}</td>`;
}

function renderHistory() {
  const series = historyState.payload?.series || [];
  const byDate = new Map(series.map((point) => [point.date, point]));
  const calendar = calendarRows(series);
  historyElements.calendarCount.textContent = String(calendar.length);
  historyElements.snapshotCount.textContent = String(series.length);
  historyElements.missingCount.textContent = String(calendar.length - series.length);
  historyElements.archiveSince.textContent = series.length ? formatHistoryDate(series[0].date) : "—";
  const ordered = historyState.newestFirst ? [...calendar].reverse() : calendar;

  historyElements.rows.innerHTML = ordered.map(({ date, point }) => {
    const previous = point ? byDate.get(previousCalendarDate(date)) || null : null;
    const cells = bands.map((band) => `${heldCell(point, band)}${deltaCell(point, previous, band)}`).join("");
    return `<tr class="${point ? "data-row" : "missing-row"}"><th scope="row"><time datetime="${date}">${formatHistoryDate(date)}</time></th>${cells}</tr>`;
  }).join("");

  historyElements.note.textContent = "Blank cells mean no source snapshot was published for that date. A delta is shown only when that date and the immediately preceding calendar day both have verified data.";
}

// Build a continuous calendar aligning all four holder cohorts by date. Each row
// is { date, values: {superShort,short,long,superLong}|null }.
function holderCalendar(holderCohorts) {
  const cohortMaps = {};
  let allDates = new Set();
  for (const band of holderBands) {
    const points = holderCohorts?.[band.id] || [];
    const map = new Map(points.map((p) => [p.time, p.value]));
    cohortMaps[band.id] = map;
    for (const date of map.keys()) allDates.add(date);
  }
  allDates = [...allDates].sort();
  if (!allDates.length) return { rows: [], present: 0 };

  const present = allDates.length;
  const cursor = historyDate(allDates[0]);
  const end = historyDate(allDates[allDates.length - 1]);
  const rows = [];
  while (cursor <= end) {
    const date = cursor.toISOString().slice(0, 10);
    const values = {};
    let any = false;
    for (const band of holderBands) {
      values[band.id] = cohortMaps[band.id].has(date) ? cohortMaps[band.id].get(date) : null;
      if (values[band.id] != null) any = true;
    }
    rows.push({ date, values: any ? values : null });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return { rows, present, missing: rows.length - present };
}

function renderHolderHistory(holderCohorts, newestFirst) {
  const { rows } = holderCalendar(holderCohorts);
  if (!rows.length) {
    holderHistoryElements.rows.innerHTML = '<tr class="loading-row"><td colspan="9">No holder supply data is available.</td></tr>';
    return;
  }
  const byDate = new Map(rows.map((r) => [r.date, r.values]));
  const ordered = newestFirst ? [...rows].reverse() : rows;
  holderHistoryElements.rows.innerHTML = ordered.map(({ date, values }) => {
    const prev = byDate.get(previousCalendarDate(date)) || null;
    const cells = holderBands.map((band) => {
      const value = values?.[band.id];
      const heldCell = value == null
        ? '<td class="number-cell blank-cell" aria-label="No data"></td>'
        : `<td class="number-cell held-cell">${historyBtcFormat.format(value)}</td>`;
      const prevValue = prev?.[band.id] ?? null;
      let deltaCellMarkup;
      if (value == null || prevValue == null) {
        deltaCellMarkup = '<td class="number-cell blank-cell" aria-label="No previous-day comparison"></td>';
      } else {
        const delta = value - prevValue;
        deltaCellMarkup = `<td class="number-cell delta-cell ${historyTone(delta)}">${signedBtc(delta)}</td>`;
      }
      return heldCell + deltaCellMarkup;
    }).join("");
    const rowClass = values == null ? "missing-row" : "data-row";
    return `<tr class="${rowClass}"><th scope="row"><time datetime="${date}">${formatHistoryDate(date)}</time></th>${cells}</tr>`;
  }).join("");
  holderHistoryElements.note.textContent = "Holders are measured by coin age (time since coins last moved on-chain). Blank cells mean no snapshot was published for that date; a delta is blank unless both adjacent calendar days have data.";
}

function renderHistoryStatus(payload) {
  const stale = payload.source.cacheStatus === "stale";
  historyElements.statusDot.className = `status-dot${stale ? " error" : ""}`;
  historyElements.statusLabel.textContent = stale ? "Showing saved archive" : "Daily archive active";
  historyElements.statusDetail.textContent = stale
    ? `Source refresh failed · ${payload.source.warning || "unavailable"}`
    : `Latest: ${formatHistoryDate(payload.source.latestDate)} UTC · auto-checks every ${payload.source.refreshIntervalHours}h`;
}

function showHistoryError(error) {
  historyElements.statusDot.className = "status-dot error";
  historyElements.statusLabel.textContent = "Archive unavailable";
  historyElements.statusDetail.textContent = error.message;
  historyElements.rows.innerHTML = '<tr class="loading-row"><td colspan="9">No verified BTC history is available. Try Refresh.</td></tr>';
}

async function loadHistory(force = false) {
  historyElements.refreshButton.disabled = true;
  historyElements.refreshButton.classList.add("spinning");
  historyElements.statusDot.className = "status-dot loading";
  try {
    const endpoint = historyStaticBuild ? historyDataUrl("btc-distribution") : `${historyDataUrl("btc-distribution")}${force ? "?refresh=1" : ""}`;
    const response = await fetch(endpoint, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.detail || payload.error || "Request failed.");
    historyState.payload = payload;
    renderHistoryStatus(payload);
    renderHistory();
  } catch (error) {
    showHistoryError(error);
  } finally {
    historyElements.refreshButton.disabled = false;
    historyElements.refreshButton.classList.remove("spinning");
  }
}

async function loadHolderHistory() {
  try {
    const response = await fetch(historyDataUrl("btc-series"), { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Failed to load holder history.");
    holderHistoryState.cohorts = data.holderCohorts || {};
    renderHolderHistory(holderHistoryState.cohorts, holderHistoryState.newestFirst);
  } catch (error) {
    holderHistoryElements.rows.innerHTML = `<tr class="loading-row"><td colspan="9">${error.message}</td></tr>`;
  }
}

historyElements.sortButton.addEventListener("click", () => {
  historyState.newestFirst = !historyState.newestFirst;
  historyElements.sortButton.textContent = historyState.newestFirst ? "Newest first ↓" : "Oldest first ↑";
  renderHistory();
  holderHistoryState.newestFirst = historyState.newestFirst;
  renderHolderHistory(holderHistoryState.cohorts, holderHistoryState.newestFirst);
});
historyElements.refreshButton.addEventListener("click", () => loadHistory(true));

function setHistoryTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("btc-monitor-theme", theme);
}
document.querySelector("#theme-toggle").addEventListener("click", () => setHistoryTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
const savedHistoryTheme = localStorage.getItem("btc-monitor-theme");
setHistoryTheme(savedHistoryTheme || (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"));

loadHistory();
loadHolderHistory();
setInterval(() => { loadHistory(true); loadHolderHistory(); }, 6 * 60 * 60 * 1000);
