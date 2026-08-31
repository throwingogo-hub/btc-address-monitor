const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseSeriesJson,
  buildSnapshots,
  mergeSnapshots,
  buildPayload,
  buildReport,
  nextRunMs,
  seriesToPoints,
  buildHolderCohorts
} = require("../server");

function point(date, value) {
  return [Date.parse(`${date}T00:00:00Z`), value];
}

function series(points) {
  return parseSeriesJson(points);
}

test("parser aggregates BTC held into the four non-overlapping bands", () => {
  const snapshots = buildSnapshots({
    retail: series([point("2026-08-30", 10)]),
    holders: series([point("2026-08-30", 20)]),
    large: series([point("2026-08-30", 30)]),
    whale100_1k: series([point("2026-08-30", 6)]),
    whale1k_10k: series([point("2026-08-30", 7)]),
    whale10k: series([point("2026-08-30", 8)])
  });
  assert.deepEqual(snapshots[0].cohorts, { retail: 10, holders: 20, large: 30, whales: 21 });
});

test("whales is the sum of every 100+ BTC cohort", () => {
  const snapshots = buildSnapshots({
    retail: series([point("2026-08-30", 1)]),
    holders: series([point("2026-08-30", 2)]),
    large: series([point("2026-08-30", 3)]),
    whale100_1k: series([point("2026-08-30", 4)]),
    whale1k_10k: series([point("2026-08-30", 5)]),
    whale10k: series([point("2026-08-30", 6)])
  });
  assert.equal(snapshots[0].cohorts.whales, 15);
});

test("a date missing any cohort is dropped, not interpolated", () => {
  const snapshots = buildSnapshots({
    retail: series([point("2026-08-29", 1), point("2026-08-30", 2)]),
    holders: series([point("2026-08-29", 3), point("2026-08-30", 4)]),
    large: series([point("2026-08-29", 5), point("2026-08-30", 6)]),
    whale100_1k: series([point("2026-08-29", 7)]), // missing 08-30
    whale1k_10k: series([point("2026-08-29", 8), point("2026-08-30", 9)]),
    whale10k: series([point("2026-08-29", 9), point("2026-08-30", 10)])
  });
  assert.deepEqual(snapshots.map((snapshot) => snapshot.date), ["2026-08-29"]);
});

test("daily archive keeps old dates and replaces a refreshed date", () => {
  const old = [{ date: "2026-08-29", cohorts: { retail: 1, holders: 2, large: 3, whales: 4 } }];
  const incoming = [
    { date: "2026-08-29", cohorts: { retail: 10, holders: 20, large: 30, whales: 40 } },
    { date: "2026-08-30", cohorts: { retail: 11, holders: 21, large: 31, whales: 41 } }
  ];
  const merged = mergeSnapshots(old, incoming);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].cohorts.retail, 10);
  assert.equal(merged[1].date, "2026-08-30");
});

test("payload uses dated snapshot comparisons and signed deltas", () => {
  const make = (date, retail, holders, large, whales) => ({ date, cohorts: { retail, holders, large, whales } });
  const snapshots = [
    make("2026-07-31", 5, 10, 15, 20),
    make("2026-08-23", 7, 12, 17, 22),
    make("2026-08-29", 8, 13, 18, 23),
    make("2026-08-30", 9, 14, 19, 24)
  ];
  const payload = buildPayload(snapshots, "2026-08-31T00:00:00.000Z");
  assert.equal(payload.source.previousGapDays, 1);
  assert.equal(payload.source.sevenDayDate, "2026-08-23");
  assert.equal(payload.source.thirtyDayDate, "2026-07-31");
  assert.deepEqual(payload.cohorts[0].deltas, { previous: 1, seven: 2, thirty: 4 });
  assert.equal(payload.cohorts[3].btcHeld, 24);
});

test("report builds summary + balance-band embeds with a monospace table", () => {
  const make = (date, retail, holders, large, whales) => ({ date, cohorts: { retail, holders, large, whales } });
  const snapshots = [
    make("2026-08-29", 8, 13, 18, 23),
    make("2026-08-30", 9, 14, 19, 24)
  ];
  const payload = buildPayload(snapshots, "2026-08-31T00:00:00.000Z");
  const report = buildReport(payload, null, "2026-08-31T09:00:00.000Z");

  assert.equal(report.embeds.length, 2); // summary + balance bands (no series => no holder embed)
  assert.equal(report.embeds[0].title, "₿ BTC Balance Monitor");
  assert.equal(report.embeds[0].color, 16210458);
  assert.match(report.embeds[0].description, /Tracked total/);
  assert.match(report.embeds[1].description, /address balance band/i);
  assert.match(report.embeds[1].description, /24/);                 // whales held
  assert.match(report.embeds[1].description, /Band\s+Held BTC/);    // table header
});

test("report adds a holder-cohort embed when series data is present", () => {
  const make = (date, retail, holders, large, whales) => ({ date, cohorts: { retail, holders, large, whales } });
  const payload = buildPayload([
    make("2026-08-29", 8, 13, 18, 23),
    make("2026-08-30", 9, 14, 19, 24)
  ], "2026-08-31T00:00:00.000Z");
  const day = Math.floor(Date.parse("2026-08-30T00:00:00Z") / 1000);
  const series = { holderCohorts: { superShort: [{ time: day - 86400, value: 100 }, { time: day, value: 130 }] } };
  const report = buildReport(payload, series, "2026-08-31T09:00:00.000Z");

  assert.equal(report.embeds.length, 3); // summary + balance + holders
  const holderEmbed = report.embeds[2];
  assert.equal(holderEmbed.title, "Holders by coin age");
  assert.match(holderEmbed.description, /<1 month/);
  assert.match(holderEmbed.description, /130/);      // latest value
  assert.match(holderEmbed.description, /\+30/);     // prev-day delta
});

test("nextRunMs schedules the next wall-clock time strictly after now", () => {
  // 2026-08-31 00:00:00Z is 08:00 in Asia/Taipei (UTC+8).
  const now = Date.parse("2026-08-31T00:00:00Z");
  const next = nextRunMs("09:00", "Asia/Taipei", now);
  assert.equal(new Date(next).toISOString(), "2026-08-31T01:00:00.000Z"); // 09:00 Taipei == 01:00Z
});

test("nextRunMs rolls to the next day when the time already passed", () => {
  // 2026-08-31 02:00:00Z is 10:00 in Taipei; next 09:00 is tomorrow.
  const now = Date.parse("2026-08-31T02:00:00Z");
  const next = nextRunMs("09:00", "Asia/Taipei", now);
  assert.equal(new Date(next).toISOString(), "2026-09-01T01:00:00.000Z");
});

test("seriesToPoints drops null values and maps to {time, value}", () => {
  const series = [
    [Date.parse("2026-08-27T00:00:00Z"), 10],
    [Date.parse("2026-08-28T00:00:00Z"), null],
    [Date.parse("2026-08-29T00:00:00Z"), 30]
  ];
  assert.deepEqual(seriesToPoints(series), [
    { time: "2026-08-27", value: 10 },
    { time: "2026-08-29", value: 30 }
  ]);
});

test("buildHolderCohorts derives super-short/short/long/super-long from age bands", () => {
  const day = "2026-08-28";
  const mk = (value) => new Map([[day, value]]);
  const ageSeries = {
    age0d1d: mk(1), age1d1w: mk(2), age1w1m: mk(3), age1m3m: mk(4), age3m6m: mk(5),
    age6m1y: mk(6), age1y2y: mk(7), age2y3y: mk(8), age3y4y: mk(9), age4y5y: mk(10),
    age5y7y: mk(11), age7y10y: mk(12), age10y: mk(13)
  };
  const result = buildHolderCohorts(ageSeries);
  assert.equal(result.superShort[0].value, 6);   // 1+2+3
  assert.equal(result.short[0].value, 9);        // 4+5
  assert.equal(result.long[0].value, 51);        // 6+7+8+9+10+11
  assert.equal(result.superLong[0].value, 25);   // 12+13
  assert.equal(result.superShort[0].time, day);
});

test("buildHolderCohorts drops dates missing any age band", () => {
  const mk = (value) => new Map([["2026-08-28", value]]);
  const ageSeries = {
    age0d1d: mk(1), age1d1w: mk(2), age1w1m: mk(3), age1m3m: mk(4),
    age3m6m: mk(5), age6m1y: mk(6), age1y2y: mk(7), age2y3y: mk(8),
    age3y4y: mk(9), age4y5y: mk(10), age5y7y: mk(11), age7y10y: mk(12)
    // age10y missing -> date is incomplete
  };
  const result = buildHolderCohorts(ageSeries);
  assert.equal(result.superShort.length, 0);
});
