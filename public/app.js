const btc = {
  payload: null
};

const btcStaticBuild = document.querySelector('meta[name="btc-monitor-mode"]')?.content === "static";
const btcDataUrl = (name) => btcStaticBuild ? `/data/${name}.json` : `/api/${name}`;

const elements = {
  statusDot: document.querySelector("#status-dot"),
  statusLabel: document.querySelector("#status-label"),
  statusDetail: document.querySelector("#status-detail"),
  trackedTotal: document.querySelector("#tracked-total"),
  trackedFoot: document.querySelector("#tracked-foot"),
  latestDate: document.querySelector("#latest-date"),
  latestGap: document.querySelector("#latest-gap"),
  largestMove: document.querySelector("#largest-move"),
  largestMoveLabel: document.querySelector("#largest-move-label"),
  rows: document.querySelector("#cohort-rows"),
  headLatest: document.querySelector("#head-latest"),
  headPrevious: document.querySelector("#head-previous"),
  headSeven: document.querySelector("#head-seven"),
  headThirty: document.querySelector("#head-thirty"),
  comparisonNote: document.querySelector("#comparison-note"),
  refreshButton: document.querySelector("#refresh-button"),
  holderRows: document.querySelector("#holder-rows"),
  holderPrev: document.querySelector("#holder-prev"),
  holderNote: document.querySelector("#holder-note")
};

const integerFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const btcFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const shortDateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const retrievedFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const holderBandDefs = [
  { id: "superShort", label: "Super short-term", range: "<1 month", color: "#ff5252" },
  { id: "short", label: "Short-term", range: "1–6 months", color: "#ff9800" },
  { id: "long", label: "Long-term", range: "6 months–7 years", color: "#4caf50" },
  { id: "superLong", label: "Super long-term", range: "7+ years", color: "#9c27b0" }
];
const holderRaw = { series: {}, meta: {} };

function dateValue(value) {
  return new Date(`${value}T00:00:00Z`);
}

function formatDate(value, short = false) {
  return (short ? shortDateFormat : dateFormat).format(dateValue(value));
}

function signed(value) {
  if (value === 0) return "0";
  return `${value > 0 ? "+" : "−"}${btcFormat.format(Math.abs(value))}`;
}

function tone(value) {
  return value > 0 ? "positive" : value < 0 ? "negative" : "neutral";
}

function removeSkeletons() {
  document.querySelectorAll(".skeleton").forEach((el) => el.classList.remove("skeleton"));
}

function renderSummary(payload) {
  const total = payload.cohorts.reduce((sum, cohort) => sum + cohort.btcHeld, 0);
  const largest = [...payload.cohorts].sort((a, b) => Math.abs(b.deltas.thirty) - Math.abs(a.deltas.thirty))[0];
  elements.trackedTotal.textContent = `${btcFormat.format(total)} BTC`;
  elements.trackedFoot.textContent = "Native BTC held by addresses with a non-zero balance";
  elements.latestDate.textContent = formatDate(payload.source.latestDate);
  elements.latestGap.textContent = `Retrieved ${retrievedFormat.format(new Date(payload.source.retrievedAt))}`;
  elements.largestMove.textContent = `${signed(largest.deltas.thirty)} BTC`;
  elements.largestMove.className = `summary-value compact ${tone(largest.deltas.thirty)}`;
  elements.largestMoveLabel.textContent = `${largest.range} since ${formatDate(payload.source.thirtyDayDate, true)}`;
  removeSkeletons();
}

function renderStatus(payload) {
  const status = payload.source.cacheStatus;
  elements.statusDot.className = `status-dot${status === "stale" ? " error" : ""}`;
  elements.statusLabel.textContent = status === "live" ? "Live source connected" : status === "cached" ? "Verified cache loaded" : "Showing last verified snapshot";
  elements.statusDetail.textContent = status === "stale"
    ? `Refresh failed · ${payload.source.warning || "source unavailable"}`
    : `Latest published: ${formatDate(payload.source.latestDate)} UTC · auto-checks every ${payload.source.refreshIntervalHours}h`;
}

function renderTable(payload) {
  elements.headLatest.textContent = formatDate(payload.source.latestDate, true);
  elements.headPrevious.textContent = `${formatDate(payload.source.previousDate, true)} · ${payload.source.previousGapDays}d`;
  elements.headSeven.textContent = `${formatDate(payload.source.sevenDayDate, true)} · ${payload.source.sevenDayGapDays}d`;
  elements.headThirty.textContent = `${formatDate(payload.source.thirtyDayDate, true)} · ${payload.source.thirtyDayGapDays}d`;
  elements.comparisonNote.textContent = `Exact source intervals: previous ${payload.source.previousGapDays}d · weekly ${payload.source.sevenDayGapDays}d · monthly ${payload.source.thirtyDayGapDays}d.`;
  elements.rows.innerHTML = payload.cohorts.map((cohort) => `
    <tr>
      <td><span class="range-name">${cohort.range}</span><span class="range-label">${cohort.label}</span></td>
      <td>${btcFormat.format(cohort.btcHeld)} <span class="btc-unit">BTC</span></td>
      <td><span class="delta ${tone(cohort.deltas.previous)}">${signed(cohort.deltas.previous)}</span></td>
      <td><span class="delta ${tone(cohort.deltas.seven)}">${signed(cohort.deltas.seven)}</span></td>
      <td><span class="delta ${tone(cohort.deltas.thirty)}">${signed(cohort.deltas.thirty)}</span></td>
    </tr>`).join("");
}

// Compute per-cohort deltas over the full daily series for the holder table.
function cohortDeltaFromSeries(points, offsetDays) {
  // points is ascending by time (seconds). Find the latest point, then the
  // point on or before (latest - offsetDays), matching the server's rule.
  if (!points.length) return null;
  const latest = points[points.length - 1];
  const cutoff = latest.time - offsetDays * 86400;
  let prev = null;
  for (let i = points.length - 1; i >= 0; i -= 1) {
    if (points[i].time <= cutoff) { prev = points[i]; break; }
  }
  if (!prev) return null;
  return latest.value - prev.value;
}

function renderHolderTable() {
  const defsToRender = holderBandDefs.filter((def) => holderRaw.series[def.id]?.length);
  if (!defsToRender.length) {
    elements.holderRows.innerHTML = '<tr class="loading-row"><td colspan="5">Holder supply data is being fetched…</td></tr>';
    return;
  }
  elements.holderRows.innerHTML = defsToRender.map((def) => {
    const points = holderRaw.series[def.id];
    const latest = points[points.length - 1];
    const secondLast = points.length > 1 ? points[points.length - 2] : null;
    const prevDelta = secondLast ? latest.value - secondLast.value : null;
    const seven = cohortDeltaFromSeries(points, 7);
    const thirty = cohortDeltaFromSeries(points, 30);
    const cell = (delta) => {
      if (delta == null) return '<td class="number-cell blank-cell" aria-label="No comparison"></td>';
      return `<td class="number-cell"><span class="delta ${tone(delta)}">${signed(delta)}</span></td>`;
    };
    return `<tr>
      <td><span class="range-name" style="color:${def.color}">${def.range}</span><span class="range-label">${def.label}</span></td>
      <td>${btcFormat.format(latest.value)} <span class="btc-unit">BTC</span></td>
      ${cell(prevDelta)}
      ${cell(seven)}
      ${cell(thirty)}
    </tr>`;
  }).join("");
  const latestPoint = Object.values(holderRaw.series).map((s) => s[s.length - 1].time).sort((a, b) => a - b);
  const latestTime = latestPoint.length ? latestPoint[latestPoint.length - 1] : null;
  elements.holderNote.textContent = latestTime
    ? `Holder cohorts are measured by coin age (time since coins last moved on-chain). Long-term = 6 months–7 years; super long = 7+ years. Latest data: ${new Date(latestTime * 1000).toISOString().slice(0, 10)}.`
    : "Holder cohorts are measured by coin age (time since coins last moved on-chain).";
}

async function loadHolderData() {
  try {
    const response = await fetch(btcDataUrl("btc-series"), { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Failed to load holder supply.");
    holderRaw.meta = data.holderDefinitions || [];
    // Keyed by cohort id; values are [{time, value}] in seconds (or iso date).
    const mapPoints = (points) => points.map((p) => ({
      time: typeof p.time === "string" ? Math.floor(new Date(`${p.time}T00:00:00Z`).getTime() / 1000) : p.time,
      value: p.value
    }));
    for (const def of holderBandDefs) {
      holderRaw.series[def.id] = mapPoints(data.holderCohorts?.[def.id] || []);
    }
    renderHolderTable();
  } catch (error) {
    elements.holderRows.innerHTML = `<tr class="loading-row"><td colspan="5">${error.message}</td></tr>`;
  }
}

function render(payload) {
  btc.payload = payload;
  renderStatus(payload);
  renderSummary(payload);
  renderTable(payload);
}

function showError(error) {
  elements.statusDot.className = "status-dot error";
  elements.statusLabel.textContent = "Data source unavailable";
  elements.statusDetail.textContent = error.message;
  elements.rows.innerHTML = `<tr class="loading-row"><td colspan="5">No BTC balances are shown because verified source data could not be loaded. Try Refresh.</td></tr>`;
  removeSkeletons();
}

async function loadData(force = false) {
  elements.refreshButton.disabled = true;
  elements.refreshButton.classList.add("spinning");
  elements.statusDot.className = "status-dot loading";
  try {
    const endpoint = btcStaticBuild ? btcDataUrl("btc-distribution") : `${btcDataUrl("btc-distribution")}${force ? "?refresh=1" : ""}`;
    const response = await fetch(endpoint, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.detail || payload.error || "Request failed.");
    render(payload);
  } catch (error) {
    showError(error);
  } finally {
    elements.refreshButton.disabled = false;
    elements.refreshButton.classList.remove("spinning");
  }
}

elements.refreshButton.addEventListener("click", () => loadData(true));

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector("#theme-select").value = theme;
  localStorage.setItem("btc-monitor-theme", theme);
  if (typeof window.tvUpdateTheme === "function") window.tvUpdateTheme();
}

document.querySelector("#theme-toggle").addEventListener("click", () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
document.querySelector("#theme-select").addEventListener("change", (event) => setTheme(event.target.value));
document.querySelector("#density-select").addEventListener("change", (event) => {
  document.documentElement.dataset.density = event.target.value;
  localStorage.setItem("btc-monitor-density", event.target.value);
});

const tweaksTrigger = document.querySelector("#tweaks-trigger");
const tweaksPanel = document.querySelector("#tweaks-panel");
function closeTweaks() { tweaksPanel.hidden = true; tweaksTrigger.hidden = false; tweaksTrigger.setAttribute("aria-expanded", "false"); }
tweaksTrigger.addEventListener("click", () => { tweaksPanel.hidden = false; tweaksTrigger.hidden = true; tweaksTrigger.setAttribute("aria-expanded", "true"); });
document.querySelector("#tweaks-close").addEventListener("click", closeTweaks);

const savedTheme = localStorage.getItem("btc-monitor-theme");
const preferredTheme = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
setTheme(savedTheme || preferredTheme);
const savedDensity = localStorage.getItem("btc-monitor-density") || "comfortable";
document.documentElement.dataset.density = savedDensity;
document.querySelector("#density-select").value = savedDensity;

// --- Discord daily report settings ---
const discordElements = {
  enabled: document.querySelector("#discord-enabled"),
  webhook: document.querySelector("#discord-webhook"),
  time: document.querySelector("#discord-time"),
  timezone: document.querySelector("#discord-tz"),
  status: document.querySelector("#discord-status"),
  save: document.querySelector("#discord-save"),
  test: document.querySelector("#discord-test")
};

function discordStatus(message, kind = "") {
  discordElements.status.textContent = message;
  discordElements.status.className = `discord-status ${kind}`.trim();
}

function formatNextRun(iso) {
  if (!iso) return "No scheduled report";
  const date = new Date(iso);
  return `Next report ${date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
}

async function loadReportConfig() {
  try {
    const response = await fetch("/api/report-config", { cache: "no-store" });
    const config = await response.json();
    if (!response.ok) throw new Error(config.error || "Failed to load report settings.");
    discordElements.webhook.placeholder = config.webhookConfigured
      ? "Webhook is configured (leave blank to keep)"
      : "https://discord.com/api/webhooks/…";
    discordElements.time.value = config.sendTime;
    discordElements.timezone.value = config.timezone;
    discordElements.enabled.checked = config.enabled;
    discordStatus(`${config.enabled ? "Enabled · " : "Disabled · "}${formatNextRun(config.nextRunAt)}${config.lastSentAt ? ` · last sent ${new Date(config.lastSentAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}`);
  } catch (error) {
    discordStatus(error.message, "error");
  }
}

async function saveReportConfig() {
  const timezone = discordElements.timezone.value.trim();
  if (!timezone) {
    discordStatus("Enter a timezone (e.g. Asia/Taipei).", "error");
    return;
  }
  const body = {
    enabled: discordElements.enabled.checked,
    sendTime: discordElements.time.value || "09:00",
    timezone
  };
  if (discordElements.webhook.value.trim()) {
    body.webhookUrl = discordElements.webhook.value.trim();
  }
  discordElements.save.disabled = true;
  try {
    const response = await fetch("/api/report-config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const config = await response.json();
    if (!response.ok) throw new Error(config.error || "Failed to save.");
    discordStatus(`Saved · ${formatNextRun(config.nextRunAt)}`);
  } catch (error) {
    discordStatus(error.message, "error");
  } finally {
    discordElements.save.disabled = false;
  }
}

async function testReport() {
  discordElements.test.disabled = true;
  discordStatus("Sending test report…");
  try {
    const response = await fetch("/api/report-test", { method: "POST" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Test failed.");
    discordStatus("Test report sent ✓", "ok");
  } catch (error) {
    discordStatus(error.message, "error");
  } finally {
    discordElements.test.disabled = false;
  }
}

if (btcStaticBuild) {
  discordElements.enabled.disabled = true;
  discordElements.webhook.disabled = true;
  discordElements.time.disabled = true;
  discordElements.timezone.disabled = true;
  discordElements.save.disabled = true;
  discordElements.test.disabled = true;
  discordElements.webhook.value = "";
  discordElements.webhook.placeholder = "Available in the self-hosted Docker edition";
  discordStatus("Discord reports are disabled on static GitHub Pages to keep webhook secrets private.");
} else {
  discordElements.save.addEventListener("click", saveReportConfig);
  discordElements.test.addEventListener("click", testReport);
  loadReportConfig();
}

loadData();
loadHolderData();
setInterval(() => { loadData(true); loadHolderData(); }, 6 * 60 * 60 * 1000);
