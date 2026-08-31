const fs = require("node:fs");
const path = require("node:path");

const { getDistributionData, getChartSeries } = require("../server");

const ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const OUTPUT_DIR = path.resolve(process.env.PAGE_OUTPUT_DIR || path.join(ROOT, "_site"));

function markStaticHtml(filePath) {
  const html = fs.readFileSync(filePath, "utf8");
  if (html.includes('name="btc-monitor-mode"')) return;
  fs.writeFileSync(
    filePath,
    html.replace("</head>", '  <meta name="btc-monitor-mode" content="static">\n</head>')
  );
}

async function main() {
  const [distribution, series] = await Promise.all([
    getDistributionData(true),
    getChartSeries(true)
  ]);

  distribution.source = {
    ...distribution.source,
    cacheStatus: "cached"
  };

  fs.rmSync(OUTPUT_DIR, { recursive: true, force: true });
  fs.cpSync(PUBLIC_DIR, OUTPUT_DIR, { recursive: true });
  fs.mkdirSync(path.join(OUTPUT_DIR, "data"), { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, "data", "btc-distribution.json"), JSON.stringify(distribution));
  fs.writeFileSync(path.join(OUTPUT_DIR, "data", "btc-series.json"), JSON.stringify(series));
  fs.writeFileSync(path.join(OUTPUT_DIR, ".nojekyll"), "");

  for (const htmlFile of ["index.html", "history.html"]) {
    markStaticHtml(path.join(OUTPUT_DIR, htmlFile));
  }

  console.log(`GitHub Pages site built at ${OUTPUT_DIR}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
