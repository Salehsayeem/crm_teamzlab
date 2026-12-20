import http from "k6/http";
import exec from "k6/execution";
import { check, sleep } from "k6";
import { SharedArray } from "k6/data";
import { Counter, Trend } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:8015";
const TOKENS_PATH = __ENV.TOKENS_PATH;
const SMOKE = __ENV.SMOKE === "1";

const tokens = new SharedArray("load_tokens", function () {
  return JSON.parse(open(TOKENS_PATH));
});

const s1Trend = new Trend("s1_dashboard_ms", true);
const s2Trend = new Trend("s2_today_ms", true);
const s1Stage25 = new Trend("s1_25vu_ms", true);
const s1Stage50 = new Trend("s1_50vu_ms", true);
const s1Stage100 = new Trend("s1_100vu_ms", true);
const s2Stage25 = new Trend("s2_25vu_ms", true);
const s2Stage50 = new Trend("s2_50vu_ms", true);
const s2Stage100 = new Trend("s2_100vu_ms", true);
const s1Reqs = new Counter("s1_reqs");
const s2Reqs = new Counter("s2_reqs");
const s1Reqs25 = new Counter("s1_25_reqs");
const s1Reqs50 = new Counter("s1_50_reqs");
const s1Reqs100 = new Counter("s1_100_reqs");
const s2Reqs25 = new Counter("s2_25_reqs");
const s2Reqs50 = new Counter("s2_50_reqs");
const s2Reqs100 = new Counter("s2_100_reqs");
const rateLimited = new Counter("http_429_count");

const stages = SMOKE
  ? [{ duration: "10s", target: 5 }]
  : [
      { duration: "10s", target: 25 },
      { duration: "4m50s", target: 25 },
      { duration: "10s", target: 50 },
      { duration: "4m50s", target: 50 },
      { duration: "10s", target: 100 },
      { duration: "4m50s", target: 100 },
    ];

export const options = {
  scenarios: {
    s1_dashboard: {
      executor: "ramping-vus",
      startVUs: SMOKE ? 5 : 25,
      stages,
      exec: "runDashboard",
    },
    s2_today: {
      executor: "ramping-vus",
      startVUs: SMOKE ? 5 : 25,
      stages,
      exec: "runToday",
    },
  },
  thresholds: {
    s1_dashboard_ms: ["p(95)<1500"],
    s2_today_ms: ["p(95)<300"],
    http_req_failed: ["rate==0"],
    http_429_count: ["count==0"],
  },
};

const vuTokens = {};
const vuRefreshed = {};

function elapsedMs() {
  return Date.now() - exec.scenario.startTime;
}

function getAuthHeader() {
  const vuId = exec.vu.idInTest;
  const user = tokens[(vuId - 1) % tokens.length];
  if (!vuTokens[vuId]) {
    vuTokens[vuId] = user.token;
  }
  // Refresh once past 10 minutes so 15-min JWT TTL never expires at tail
  if (!SMOKE && !vuRefreshed[vuId] && elapsedMs() > 600_000) {
    vuRefreshed[vuId] = true;
    const res = http.post(`${BASE_URL}/api/v1/auth/refresh`, null, {
      headers: { Cookie: `refresh_token=${user.refresh}` },
    });
    if (res.status === 200) {
      const body = res.json();
      if (body && body.data && body.data.access_token) {
        vuTokens[vuId] = body.data.access_token;
      }
    }
  }
  return { Authorization: `Bearer ${vuTokens[vuId]}` };
}

function stageLabel() {
  const elapsed = elapsedMs() / 1000;
  if (elapsed < 300) return "25";
  if (elapsed < 600) return "50";
  return "100";
}

export function runDashboard() {
  const headers = getAuthHeader();
  const res = http.get(`${BASE_URL}/api/v1/dashboard`, { headers });
  if (res.status === 429) rateLimited.add(1);
  check(res, { "dashboard 200": (r) => r.status === 200 });
  const dur = res.timings.duration;
  s1Trend.add(dur);
  s1Reqs.add(1);
  const st = stageLabel();
  if (st === "25") {
    s1Stage25.add(dur);
    s1Reqs25.add(1);
  } else if (st === "50") {
    s1Stage50.add(dur);
    s1Reqs50.add(1);
  } else {
    s1Stage100.add(dur);
    s1Reqs100.add(1);
  }
  sleep(1.15);
}

export function runToday() {
  const headers = getAuthHeader();
  const res = http.get(`${BASE_URL}/api/v1/activities/today`, { headers });
  if (res.status === 429) rateLimited.add(1);
  check(res, { "today 200": (r) => r.status === 200 });
  const dur = res.timings.duration;
  s2Trend.add(dur);
  s2Reqs.add(1);
  const st = stageLabel();
  if (st === "25") {
    s2Stage25.add(dur);
    s2Reqs25.add(1);
  } else if (st === "50") {
    s2Stage50.add(dur);
    s2Reqs50.add(1);
  } else {
    s2Stage100.add(dur);
    s2Reqs100.add(1);
  }
  sleep(1.15);
}

function fmtMetric(m, cnt) {
  if (!m || !m.values) return "n/a";
  const v = m.values;
  const n = cnt && cnt.values ? cnt.values.count : 0;
  return `n=${n} avg=${(v.avg || 0).toFixed(2)}ms p50=${(v.med || 0).toFixed(2)}ms p95=${(v["p(95)"] || 0).toFixed(2)}ms max=${(v.max || 0).toFixed(2)}ms`;
}

export function handleSummary(data) {
  const m = data.metrics;
  const lines = [
    "=== P4.8 k6 Load Summary ===",
    `s1_dashboard (overall): ${fmtMetric(m.s1_dashboard_ms, m.s1_reqs)}`,
    `  25 VUs : ${fmtMetric(m.s1_25vu_ms, m.s1_25_reqs)}`,
    `  50 VUs : ${fmtMetric(m.s1_50vu_ms, m.s1_50_reqs)}`,
    `  100 VUs: ${fmtMetric(m.s1_100vu_ms, m.s1_100_reqs)}`,
    `s2_today     (overall): ${fmtMetric(m.s2_today_ms, m.s2_reqs)}`,
    `  25 VUs : ${fmtMetric(m.s2_25vu_ms, m.s2_25_reqs)}`,
    `  50 VUs : ${fmtMetric(m.s2_50vu_ms, m.s2_50_reqs)}`,
    `  100 VUs: ${fmtMetric(m.s2_100vu_ms, m.s2_100_reqs)}`,
    `http_reqs: ${m.http_reqs ? m.http_reqs.values.count : 0} (${m.http_reqs ? m.http_reqs.values.rate.toFixed(2) : 0}/s)`,
    `http_req_failed: ${m.http_req_failed ? (m.http_req_failed.values.rate * 100).toFixed(3) : 0}%`,
    `http_429_count: ${m.http_429_count ? m.http_429_count.values.count : 0}`,
  ];
  return { stdout: lines.join("\n") + "\n" };
}
