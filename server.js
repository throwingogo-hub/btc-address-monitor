const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || "127.0.0.1";
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");
const CACHE_FILE = path.join(DATA_DIR, "latest.json");
const HISTORY_FILE = path.join(DATA_DIR, "history.json");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");

// BGeometrics publishes a free, keyless daily archive of BTC held by address
// balance cohort as static JSON (no API key, no rate limit). Each file is a
// [[timestampMs, btcHeld], ...] series from 2012 to the most recent published
// day. The four display bands are derived from these six native cohorts.
const SOURCE_NAME = "BGeometrics";
const SOURCE_URL = "https://charts.bgeometrics.com/bitcoin_distribution_coins_tables.html";
const FILES_BASE = "https://charts.bgeometrics.com/files/";
const COHORT_FILES = {
  retail: "coin_1.json",          // <1 BTC
  holders: "coin_1_10.json",      // 1–10 BTC
  large: "coin_10_100.json",      // 10–100 BTC
  whale100_1k: "coin_100_1000.json", // 100–1k BTC
  whale1k_10k: "coin_10k_1k.json",   // 1k–10k BTC
  whale10k: "coin_10k.json"          // >10k BTC
};
const SCHEMA_VERSION = 3;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

// Additional free daily series for the chart and holder-cohort tracking.
// All are [[timestampMs, value], ...] JSON served keyless from BGeometrics.
const SERIES_FILES = {
  price: "realized_price_btc_price.json",        // BTC/USD daily (UTC)
  candles: "btc_ohlc_4h.json",                   // BTC/USD 4h OHLC
  lthSupply: "lth_supply.json",                  // Long-term holder supply (BTC)
  sthSupply: "sth_supply.json",                  // Short-term holder supply (BTC)
  // Age-of-coin bands (BTC), used to derive super-short / super-long holders.
  age0d1d: "hw_age_supply_0d_1d_10.json",
  age1d1w: "hw_age_supply_1d_1w_10.json",
  age1w1m: "hw_age_supply_1w_1m_10.json",
  age1m3m: "hw_age_supply_1m_3m_10.json",
  age3m6m: "hw_age_supply_3m_6m_10.json",
  age6m1y: "hw_age_supply_6m_1y_10.json",
  age1y2y: "hw_age_supply_1y_2y_10.json",
  age2y3y: "hw_age_supply_2y_3y_10.json",
  age3y4y: "hw_age_supply_3y_4y_10.json",
  age4y5y: "hw_age_supply_4y_5y_10.json",
  age5y7y: "hw_age_supply_5y_7y_10.json",
  age7y10y: "hw_age_supply_7y_10y_10.json",
  age10y: "hw_age_supply_10y_10.json"
};

// Human labels for the derived holder cohorts (their exact age definitions).
const HOLDER_DEFINITIONS = [
  { id: "superShort", label: "Super short-term holders", range: "<1 month" },
  { id: "short", label: "Short-term holders", range: "1–6 months" },
  { id: "long", label: "Long-term holders", range: "6 months–7 years" },
  { id: "superLong", label: "Super long-term holders", range: "7+ years" }
];
const DISCORD_EMBED_COLOR = 16210458; // #F7931A (Bitcoin orange)

const DEFAULT_CONFIG = {
  discord: {
    enabled: false,
    webhookUrl: "",
    sendTime: "09:00",
    timezone: "Asia/Taipei"
  },
  lastSentAt: null,
  lastError: null
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

let memoryCache = null;
let reportTimer = null;

fs.mkdirSync(DATA_DIR, { recursive: true });

function parseSeriesJson(json) {
  const byDate = new Map();
  if (!Array.isArray(json)) return byDate;
  for (const point of json) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const timestamp = Number(point[0]);
    const value = Number(point[1]);
    if (!Number.isFinite(timestamp) || !Number.isFinite(value)) continue;
    const date = new Date(timestamp).toISOString().slice(0, 10);
    byDate.set(date, value);
  }
  return byDate;
}

function buildSnapshots(seriesByBand) {
  const dates = new Set();
  for (const series of Object.values(seriesByBand)) {
    for (const date of series.keys()) dates.add(date);
  }

  const snapshots = [];
  for (const date of dates) {
    const retail = seriesByBand.retail.get(date);
    const holders = seriesByBand.holders.get(date);
    const large = seriesByBand.large.get(date);
    const whale100_1k = seriesByBand.whale100_1k.get(date);
    const whale1k_10k = seriesByBand.whale1k_10k.get(date);
    const whale10k = seriesByBand.whale10k.get(date);
    if ([retail, holders, large, whale100_1k, whale1k_10k, whale10k].some((value) => !Number.isFinite(value))) {
      continue;
    }
    snapshots.push({
      date,
      cohorts: {
        retail,
        holders,
        large,
        whales: whale100_1k + whale1k_10k + whale10k
      }
    });
  }

  return snapshots.sort((a, b) => a.date.localeCompare(b.date));
}

function isValidSnapshot(snapshot) {
  return /^\d{4}-\d{2}-\d{2}$/.test(snapshot?.date || "") &&
    ["retail", "holders", "large", "whales"].every((key) => Number.isFinite(snapshot?.cohorts?.[key]));
}

function mergeSnapshots(archived, incoming) {
  const merged = new Map();
  [...archived, ...incoming].filter(isValidSnapshot).forEach((snapshot) => merged.set(snapshot.date, snapshot));
  return [...merged.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function readHistory() {
  // Only trust the archive when the on-disk cache is at the current schema.
  // Older schema versions used a different cohort definition (0.001–1 BTC),
  // so their archived numbers must not be mixed with the current bands.
  try {
    const cached = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    if (cached?.payload?.schemaVersion !== SCHEMA_VERSION) return [];
  } catch {
    return [];
  }
  try {
    const history = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    if (Array.isArray(history)) return history.filter(isValidSnapshot);
  } catch {
    // Fall through to empty archive; a live fetch will rebuild it.
  }
  return [];
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

function onOrBefore(snapshots, targetDate) {
  for (let index = snapshots.length - 1; index >= 0; index -= 1) {
    if (snapshots[index].date <= targetDate) return snapshots[index];
  }
  return snapshots[0];
}

function subtractDays(dateString, count) {
  const date = new Date(`${dateString}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - count);
  return date.toISOString().slice(0, 10);
}

function buildPayload(snapshots, retrievedAt, cacheStatus = "live") {
  if (snapshots.length < 2) throw new Error("The source returned too few dated snapshots.");
  const latest = snapshots.at(-1);
  const previous = snapshots.at(-2);
  const seven = onOrBefore(snapshots, subtractDays(latest.date, 7));
  const thirty = onOrBefore(snapshots, subtractDays(latest.date, 30));
  const definitions = [
    { id: "retail", label: "Retail balance band", range: "<1 BTC" },
    { id: "holders", label: "Wholecoin balance band", range: "1–10 BTC" },
    { id: "large", label: "Large balance band", range: "10–100 BTC" },
    { id: "whales", label: "Whale balance band", range: "100+ BTC" }
  ];

  return {
    schemaVersion: SCHEMA_VERSION,
    source: {
      name: SOURCE_NAME,
      url: SOURCE_URL,
      retrievedAt,
      cacheStatus,
      latestDate: latest.date,
      previousDate: previous.date,
      sevenDayDate: seven.date,
      thirtyDayDate: thirty.date,
      previousGapDays: daysBetween(previous.date, latest.date),
      sevenDayGapDays: daysBetween(seven.date, latest.date),
      thirtyDayGapDays: daysBetween(thirty.date, latest.date),
      refreshIntervalHours: CACHE_TTL_MS / 3600000
    },
    cohorts: definitions.map((definition) => ({
      ...definition,
      btcHeld: latest.cohorts[definition.id],
      deltas: {
        previous: latest.cohorts[definition.id] - previous.cohorts[definition.id],
        seven: latest.cohorts[definition.id] - seven.cohorts[definition.id],
        thirty: latest.cohorts[definition.id] - thirty.cohorts[definition.id]
      }
    })),
    series: snapshots.map((snapshot) => ({ date: snapshot.date, ...snapshot.cohorts }))
  };
}

async function fetchFreshData() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const fetchJson = async (fileName) => {
      const response = await fetch(`${FILES_BASE}${fileName}`, {
        signal: controller.signal,
        headers: {
          "user-agent": "BTCAddressMonitor/1.0 (+local analytical dashboard)",
          accept: "application/json"
        }
      });
      if (!response.ok) throw new Error(`${fileName} returned HTTP ${response.status}.`);
      return response.json();
    };

    const [retail, holders, large, whale100_1k, whale1k_10k, whale10k] = await Promise.all([
      fetchJson(COHORT_FILES.retail),
      fetchJson(COHORT_FILES.holders),
      fetchJson(COHORT_FILES.large),
      fetchJson(COHORT_FILES.whale100_1k),
      fetchJson(COHORT_FILES.whale1k_10k),
      fetchJson(COHORT_FILES.whale10k)
    ]);

    const fetchedSnapshots = buildSnapshots({
      retail: parseSeriesJson(retail),
      holders: parseSeriesJson(holders),
      large: parseSeriesJson(large),
      whale100_1k: parseSeriesJson(whale100_1k),
      whale1k_10k: parseSeriesJson(whale1k_10k),
      whale10k: parseSeriesJson(whale10k)
    });

    const snapshots = mergeSnapshots(readHistory(), fetchedSnapshots);
    const retrievedAt = new Date().toISOString();
    const payload = buildPayload(snapshots, retrievedAt, "live");
    memoryCache = { savedAt: Date.now(), payload };
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(snapshots, null, 2));
    fs.writeFileSync(CACHE_FILE, JSON.stringify(memoryCache, null, 2));
    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

function readDiskCache() {
  try {
    const cached = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    if (cached?.payload?.schemaVersion !== SCHEMA_VERSION || !cached?.payload?.cohorts || !cached?.savedAt) {
      return null;
    }
    return cached;
  } catch {
    return null;
  }
}

async function getDistributionData(forceRefresh = false) {
  if (!memoryCache) memoryCache = readDiskCache();
  const freshEnough = memoryCache && Date.now() - memoryCache.savedAt < CACHE_TTL_MS;
  if (!forceRefresh && freshEnough) {
    return {
      ...memoryCache.payload,
      source: {
        ...memoryCache.payload.source,
        cacheStatus: "cached",
        refreshIntervalHours: CACHE_TTL_MS / 3600000
      }
    };
  }
  try {
    return await fetchFreshData();
  } catch (error) {
    if (memoryCache) {
      return {
        ...memoryCache.payload,
        source: {
          ...memoryCache.payload.source,
          cacheStatus: "stale",
          warning: error.message,
          refreshIntervalHours: CACHE_TTL_MS / 3600000
        }
      };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Chart series (price, balance bands, holder cohorts)
// ---------------------------------------------------------------------------

let seriesCache = null;

function seriesToPoints(series) {
  const points = [];
  for (const point of series) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const timestamp = Number(point[0]);
    if (!Number.isFinite(timestamp)) continue;
    const raw = point[1];
    if (raw == null) continue;               // embargoed / missing value
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    const time = new Date(timestamp).toISOString().slice(0, 10);
    points.push({ time, value });
  }
  return points;
}

function buildHolderCohorts(ageSeries) {
  // Derive the four holder buckets by summing the exact age bands.
  const bandKeys = ["age0d1d", "age1d1w", "age1w1m", "age1m3m", "age3m6m", "age6m1y",
    "age1y2y", "age2y3y", "age3y4y", "age4y5y", "age5y7y", "age7y10y", "age10y"];
  const present = bandKeys.filter((key) => ageSeries[key] instanceof Map);
  if (present.length < bandKeys.length) return { superShort: [], short: [], long: [], superLong: [] };

  const allDates = new Set();
  for (const key of present) {
    for (const date of ageSeries[key].keys()) allDates.add(date);
  }
  const dates = [...allDates].sort();
  // Filter out dates where any needed band is missing.
  const complete = dates.filter((date) => present.every((key) => ageSeries[key].has(date)));
  const seriesFor = (keys) => complete.map((date) => ({ time: date, value: ageSum(ageSeries, date, keys) }));
  return {
    superShort: seriesFor(["age0d1d", "age1d1w", "age1w1m"]),
    short: seriesFor(["age1m3m", "age3m6m"]),
    long: seriesFor(["age6m1y", "age1y2y", "age2y3y", "age3y4y", "age4y5y", "age5y7y"]),
    superLong: seriesFor(["age7y10y", "age10y"])
  };
}

function ageSum(ageSeries, date, keys) {
  return keys.reduce((acc, key) => acc + (ageSeries[key].get(date) || 0), 0);
}

async function fetchChartSeries() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const fetchJson = async (fileName) => {
      const response = await fetch(`${FILES_BASE}${fileName}`, {
        signal: controller.signal,
        headers: {
          "user-agent": "BTCAddressMonitor/1.0 (+local analytical dashboard)",
          accept: "application/json"
        }
      });
      if (!response.ok) throw new Error(`${fileName} returned HTTP ${response.status}.`);
      return response.json();
    };

    const raw = {};
    await Promise.all(Object.entries(SERIES_FILES).map(async ([key, fileName]) => {
      raw[key] = await fetchJson(fileName);
    }));

    const ageSeries = {};
    for (const key of ["age0d1d", "age1d1w", "age1w1m", "age1m3m", "age3m6m", "age6m1y",
      "age1y2y", "age2y3y", "age3y4y", "age4y5y", "age5y7y", "age7y10y", "age10y"]) {
      ageSeries[key] = parseSeriesJson(raw[key]);
    }

    const holderSeries = buildHolderCohorts(ageSeries);
    const result = {
      schemaVersion: SCHEMA_VERSION,
      price: seriesToPoints(raw.price),
      candles: raw.candles
        .filter((bar) => Array.isArray(bar) && bar.length >= 5 && bar.slice(1, 5).every((v) => Number.isFinite(Number(v))))
        .map((bar) => ({ time: Math.floor(Number(bar[0]) / 1000), open: Number(bar[1]), high: Number(bar[2]), low: Number(bar[3]), close: Number(bar[4]) })),
      lth: seriesToPoints(raw.lthSupply),
      sth: seriesToPoints(raw.sthSupply),
      holderCohorts: {
        superShort: holderSeries.superShort,
        short: holderSeries.short,
        long: holderSeries.long,
        superLong: holderSeries.superLong
      },
      holderDefinitions: HOLDER_DEFINITIONS,
      updatedAt: new Date().toISOString()
    };
    seriesCache = { savedAt: Date.now(), result };
    return result;
  } finally {
    clearTimeout(timeout);
  }
}

async function getChartSeries(forceRefresh = false) {
  const freshEnough = seriesCache && Date.now() - seriesCache.savedAt < CACHE_TTL_MS;
  if (!forceRefresh && freshEnough) return seriesCache.result;
  try {
    return await fetchChartSeries();
  } catch (error) {
    if (seriesCache) {
      return { ...seriesCache.result, updatedAt: new Date().toISOString(), warning: error.message };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Discord daily report
// ---------------------------------------------------------------------------

function readConfig() {
  try {
    const stored = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
    return {
      ...DEFAULT_CONFIG,
      ...stored,
      discord: { ...DEFAULT_CONFIG.discord, ...(stored.discord || {}) }
    };
  } catch {
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  }
}

function writeConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

function envFlag(value) {
  return /^(1|true|yes|on)$/i.test(String(value || "").trim());
}

// Runtime configuration: persisted file merged with environment overrides.
function effectiveConfig() {
  const config = readConfig();
  if (process.env.DISCORD_WEBHOOK_URL) config.discord.webhookUrl = process.env.DISCORD_WEBHOOK_URL.trim();
  if (process.env.DISCORD_REPORT_ENABLED) config.discord.enabled = envFlag(process.env.DISCORD_REPORT_ENABLED);
  if (process.env.DISCORD_REPORT_TIME && /^\d{2}:\d{2}$/.test(process.env.DISCORD_REPORT_TIME)) {
    config.discord.sendTime = process.env.DISCORD_REPORT_TIME;
  }
  if (process.env.DISCORD_REPORT_TIMEZONE) config.discord.timezone = process.env.DISCORD_REPORT_TIMEZONE;
  return config;
}

function isValidTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
    return true;
  } catch {
    return false;
  }
}

// The zone's offset in milliseconds, east-positive (wall clock - UTC), at an instant.
function offsetMs(instantMs, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).formatToParts(new Date(instantMs));
  const values = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = part.value;
  }
  const wallAsUtc = Date.UTC(+values.year, +values.month - 1, +values.day, +values.hour, +values.minute, +values.second);
  return wallAsUtc - instantMs;
}

function wallToUtcMs(year, monthIndex, day, hour, minute, second, timeZone) {
  let utc = Date.UTC(year, monthIndex, day, hour, minute, second);
  for (let pass = 0; pass < 3; pass += 1) {
    utc = Date.UTC(year, monthIndex, day, hour, minute, second) - offsetMs(utc, timeZone);
  }
  return utc;
}

// The next instant (ms) strictly after nowMs when the wall clock in timeZone equals hh:mm.
function nextRunMs(hhmm, timeZone, nowMs) {
  const [hour, minute] = hhmm.split(":").map(Number);
  const now = new Date(nowMs);
  const nowParts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const nowValues = {};
  for (const part of nowParts) {
    if (part.type !== "literal") nowValues[part.type] = part.value;
  }
  const todayUtc = Date.UTC(+nowValues.year, +nowValues.month - 1, +nowValues.day);

  for (let offsetDays = 0; offsetDays < 8; offsetDays += 1) {
    const day = new Date(todayUtc + offsetDays * 86400000);
    const candidate = wallToUtcMs(
      day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(),
      hour, minute, 0, timeZone
    );
    if (candidate > nowMs) return candidate;
  }
  // Fallback (should not happen): next week's occurrence.
  const day = new Date(todayUtc + 7 * 86400000);
  return wallToUtcMs(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute, 0, timeZone);
}

const btcFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const intFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function signedBtc(value) {
  if (value == null) return "n/a";
  if (value === 0) return "0.00";
  const magnitude = btcFormat.format(Math.abs(value));
  return `${value > 0 ? "+" : "−"}${magnitude}`;
}

function signedInt(value) {
  if (value == null) return "n/a";
  if (value === 0) return "0";
  const magnitude = intFormat.format(Math.abs(value));
  return `${value > 0 ? "+" : "-"}${magnitude}`;
}

function padRight(text, width) {
  const s = String(text);
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

function padLeft(text, width) {
  const s = String(text);
  return s.length >= width ? s : " ".repeat(width - s.length) + s;
}

function tableLine(cells) {
  // cells: [ [text, width, "left"|"right"], ... ]
  return cells.map(([text, width, align]) => (align === "right" ? padLeft(text, width) : padRight(text, width))).join("");
}

function buildBalanceTable(payload) {
  const header = tableLine([
    ["Band", 11, "left"], ["Held BTC", 12, "right"], ["Prev", 10, "right"],
    ["7d", 10, "right"], ["30d", 10, "right"]
  ]);
  const separator = "-".repeat(header.length);
  const rows = payload.cohorts.map((c) => tableLine([
    [c.range.replace(/–/g, "-"), 11, "left"],
    [intFormat.format(c.btcHeld), 12, "right"],
    [signedInt(c.deltas.previous), 10, "right"],
    [signedInt(c.deltas.seven), 10, "right"],
    [signedInt(c.deltas.thirty), 10, "right"]
  ]));
  return `\`\`\`\n${header}\n${separator}\n${rows.join("\n")}\n\`\`\``;
}

function buildHolderTable(series) {
  if (!series?.holderCohorts) return "";
  const defs = [
    { id: "superShort", label: "<1 month" },
    { id: "short", label: "1-6 months" },
    { id: "long", label: "6 months-7y" },
    { id: "superLong", label: "7+ years" }
  ];
  const header = tableLine([
    ["Cohort", 14, "left"], ["Held BTC", 13, "right"], ["Prev", 10, "right"],
    ["7d", 10, "right"], ["30d", 11, "right"]
  ]);
  const separator = "-".repeat(header.length);
  const rows = defs.map((def) => {
    const points = series.holderCohorts[def.id] || [];
    if (!points.length) return null;
    const latest = points[points.length - 1];
    const prev = points.length > 1 ? points[points.length - 2] : null;
    const prevDelta = prev ? latest.value - prev.value : null;
    return tableLine([
      [def.label, 14, "left"],
      [intFormat.format(latest.value), 13, "right"],
      [signedInt(prevDelta), 10, "right"],
      [signedInt(pointDelta(points, 7)), 10, "right"],
      [signedInt(pointDelta(points, 30)), 11, "right"]
    ]);
  }).filter(Boolean);
  if (!rows.length) return "";
  return `\`\`\`\n${header}\n${separator}\n${rows.join("\n")}\n\`\`\``;
}

function buildReport(payload, series, sentAtIso) {
  const total = payload.cohorts.reduce((sum, cohort) => sum + cohort.btcHeld, 0);
  const largest = [...payload.cohorts].sort((a, b) => Math.abs(b.deltas.thirty) - Math.abs(a.deltas.thirty))[0];

  const embeds = [];

  // 1) Summary embed.
  embeds.push({
    title: "₿ BTC Balance Monitor",
    description: [
      `**Latest snapshot:** ${payload.source.latestDate}`,
      `**Tracked total:** ${intFormat.format(total)} BTC`,
      `**Largest 30d move:** ${largest.range.replace(/–/g, "-")} ${signedInt(largest.deltas.thirty)} BTC`,
      `**BTC price:** $${intFormat.format(payload.chartPrice || 0)}` + (payload.chartPriceDate ? ` (${payload.chartPriceDate})` : "")
    ].join("\n"),
    color: DISCORD_EMBED_COLOR,
    footer: { text: `Source: ${payload.source.name} · Informational only · ${payload.source.latestDate}` }
  });

  // 2) Balance bands embed.
  embeds.push({
    title: "Address balance bands",
    description: "BTC held by address balance band, and the change over previous day / 7 days / 30 days.\n\n" + buildBalanceTable(payload),
    color: DISCORD_EMBED_COLOR
  });

  // 3) Holder cohorts embed (when series available).
  const holderTable = buildHolderTable(series);
  if (holderTable) {
    embeds.push({
      title: "Holders by coin age",
      description: "BTC held by how long coins have sat unmoved.\n\n" + holderTable,
      color: 0x9c27b0
    });
  }

  const report = { content: null, embeds };
  return report;
}

function pointDelta(points, offsetDays) {
  if (!points?.length) return null;
  const latest = points[points.length - 1];
  const latestTime = numericTime(latest.time);
  const cutoff = latestTime - offsetDays * 86400;
  let prev = null;
  for (let i = points.length - 1; i >= 0; i -= 1) {
    if (numericTime(points[i].time) <= cutoff) { prev = points[i]; break; }
  }
  return prev ? latest.value - prev.value : null;
}

// Normalize a lightweight-charts "time" (ISO date string or seconds since epoch).
function numericTime(time) {
  if (typeof time === "number") return time;
  return Math.floor(Date.parse(`${time}T00:00:00Z`) / 1000);
}

async function sendDailyReport() {
  const config = effectiveConfig();
  if (!config.discord.webhookUrl) {
    throw new Error("No Discord webhook URL is configured.");
  }
  const payload = await getDistributionData(false);
  const series = await getChartSeries(false).catch(() => null);
  // Attach the latest BTC/USD price to the payload for the summary embed.
  const latestPrice = series?.price?.at(-1);
  if (latestPrice) {
    payload.chartPrice = latestPrice.value;
    payload.chartPriceDate = latestPrice.time;
  }
  const report = buildReport(payload, series, new Date().toISOString());
  const response = await fetch(config.discord.webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(report)
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Discord returned HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
  }
  const saved = readConfig();
  saved.lastSentAt = new Date().toISOString();
  saved.lastError = null;
  writeConfig(saved);
  return { status: response.status };
}

function scheduleReport() {
  if (reportTimer) {
    clearTimeout(reportTimer);
    reportTimer = null;
  }
  const config = effectiveConfig();
  if (!config.discord.enabled || !config.discord.webhookUrl) return;
  const delay = Math.max(1000, nextRunMs(config.discord.sendTime, config.discord.timezone, Date.now()) - Date.now());
  reportTimer = setTimeout(() => {
    sendDailyReport()
      .then(() => {
        const saved = readConfig();
        saved.lastError = null;
        writeConfig(saved);
      })
      .catch((error) => {
        const saved = readConfig();
        saved.lastError = error.message;
        writeConfig(saved);
        console.warn(`Discord report failed: ${error.message}`);
      })
      .finally(() => scheduleReport());
  }, delay);
  reportTimer.unref();
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) {
        reject(new Error("Request body too large."));
        request.destroy();
      }
    });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

function publicConfigView(config) {
  const nextRun = config.discord.enabled && config.discord.webhookUrl
    ? new Date(nextRunMs(config.discord.sendTime, config.discord.timezone, Date.now())).toISOString()
    : null;
  return {
    enabled: config.discord.enabled,
    webhookConfigured: Boolean(config.discord.webhookUrl),
    sendTime: config.discord.sendTime,
    timezone: config.discord.timezone,
    nextRunAt: nextRun,
    lastSentAt: config.lastSentAt || null,
    lastError: config.lastError || null
  };
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(JSON.stringify(value));
}

function serveStatic(response, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const resolved = path.resolve(PUBLIC_DIR, relative);
  if (!resolved.startsWith(`${path.resolve(PUBLIC_DIR)}${path.sep}`) && resolved !== path.resolve(PUBLIC_DIR, "index.html")) {
    response.writeHead(403).end("Forbidden");
    return;
  }
  fs.readFile(resolved, (error, data) => {
    if (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 500).end(error.code === "ENOENT" ? "Not found" : "Server error");
      return;
    }
    response.writeHead(200, {
      "content-type": MIME_TYPES[path.extname(resolved)] || "application/octet-stream",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff"
    });
    response.end(data);
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);

  if (url.pathname === "/healthz") {
    sendJson(response, 200, { status: "ok" });
    return;
  }

  if (url.pathname === "/api/btc-distribution") {
    try {
      const payload = await getDistributionData(url.searchParams.get("refresh") === "1");
      sendJson(response, 200, payload);
    } catch (error) {
      sendJson(response, 502, {
        error: "Live distribution data is unavailable.",
        detail: error.message,
        source: SOURCE_URL
      });
    }
    return;
  }

  if (url.pathname === "/api/btc-series") {
    try {
      const payload = await getChartSeries(url.searchParams.get("refresh") === "1");
      sendJson(response, 200, payload);
    } catch (error) {
      sendJson(response, 502, {
        error: "Chart series data is unavailable.",
        detail: error.message
      });
    }
    return;
  }

  if (url.pathname === "/api/report-config") {
    if (request.method === "GET") {
      sendJson(response, 200, publicConfigView(effectiveConfig()));
      return;
    }
    if (request.method === "PUT") {
      try {
        const body = JSON.parse((await readBody(request)) || "{}");
        const config = readConfig();

        if (typeof body.enabled === "boolean") config.discord.enabled = body.enabled;
        if (typeof body.sendTime === "string" && /^\d{2}:\d{2}$/.test(body.sendTime)) {
          const [h, m] = body.sendTime.split(":").map(Number);
          if (h >= 0 && h <= 23 && m >= 0 && m <= 59) config.discord.sendTime = body.sendTime;
        }
        if (typeof body.timezone === "string" && isValidTimeZone(body.timezone)) {
          config.discord.timezone = body.timezone;
        }
        if (typeof body.webhookUrl === "string" && body.webhookUrl.trim() !== "") {
          const candidate = body.webhookUrl.trim();
          if (!/^https:\/\/discord(app)?\.com\/api\/webhooks\/\d+\//i.test(candidate)) {
            sendJson(response, 400, { error: "That does not look like a valid Discord webhook URL." });
            return;
          }
          config.discord.webhookUrl = candidate;
        }

        writeConfig(config);
        scheduleReport();
        sendJson(response, 200, publicConfigView(effectiveConfig()));
      } catch (error) {
        sendJson(response, 400, { error: error.message });
      }
      return;
    }
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  if (url.pathname === "/api/report-test" && request.method === "POST") {
    try {
      const result = await sendDailyReport();
      sendJson(response, 200, { ok: true, status: result.status });
    } catch (error) {
      sendJson(response, 502, { ok: false, error: error.message });
    }
    return;
  }

  serveStatic(response, decodeURIComponent(url.pathname));
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`BTC Address Monitor running at http://${HOST}:${PORT}`);
    scheduleReport();
  });
  const refreshTimer = setInterval(() => {
    fetchFreshData().catch((error) => console.warn(`Scheduled refresh failed: ${error.message}`));
  }, CACHE_TTL_MS);
  refreshTimer.unref();

  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = {
  parseSeriesJson,
  buildSnapshots,
  mergeSnapshots,
  buildPayload,
  getDistributionData,
  buildReport,
  nextRunMs,
  effectiveConfig,
  readConfig,
  sendDailyReport,
  seriesToPoints,
  buildHolderCohorts,
  getChartSeries,
  fetchChartSeries
};
