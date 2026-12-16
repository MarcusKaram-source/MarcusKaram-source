import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || "MarcusKaram-source";
const ASSETS_DIR = path.resolve(process.cwd(), "assets");

const PALETTE = {
  bg: "#060A0F",
  panel: "#0B1118",
  panelAlt: "#0E1621",
  border: "#1A2332",
  borderSoft: "#121A26",
  text: "#F8FAFC",
  textSec: "#94A3B8",
  textMuted: "#64748B",
  accent: "#00D4FF",
  live: "#00FFB2",
  heatmap: {
    NONE: "#0D1520",
    FIRST_QUARTILE: "#0A3D56",
    SECOND_QUARTILE: "#0D6E96",
    THIRD_QUARTILE: "#00A6DC",
    FOURTH_QUARTILE: "#00D4FF",
  },
};

const FONT = {
  sans: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif",
  mono: "'JetBrains Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace",
};

/** Escape untrusted text before interpolating into SVG XML nodes/attributes. */
function escapeXml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function resolveToken() {
  if (process.env.GH_STATS_TOKEN) return process.env.GH_STATS_TOKEN.trim();
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  try {
    return execSync("gh auth token", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new Error("No GitHub token found in GH_STATS_TOKEN, GITHUB_TOKEN, or gh auth token.");
  }
}

async function fetchGitHubProfile(login, token) {
  const query = `
    query($login: String!) {
      user(login: $login) {
        login
        repositories(privacy: PUBLIC, isFork: false, first: 30, orderBy: { field: PUSHED_AT, direction: DESC }) {
          totalCount
          nodes {
            name
            stargazerCount
            pushedAt
          }
        }
        contributionsCollection {
          totalCommitContributions
          totalPullRequestContributions
          restrictedContributionsCount
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays {
                date
                contributionCount
                contributionLevel
              }
            }
          }
        }
      }
    }
  `;

  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "mk-profile-skin-generator",
    },
    body: JSON.stringify({ query, variables: { login } }),
  });

  if (!response.ok) {
    throw new Error(`GitHub GraphQL request failed with HTTP ${response.status}`);
  }

  const payload = await response.json();
  if (payload.errors?.length || !payload.data?.user) {
    throw new Error(`GitHub GraphQL error: ${JSON.stringify(payload.errors || "user not found")}`);
  }

  return payload.data.user;
}

function computeStreaks(days) {
  let longest = 0;
  let running = 0;
  let peakDay = 0;

  for (const day of days) {
    if (day.contributionCount > peakDay) peakDay = day.contributionCount;
    if (day.contributionCount > 0) {
      running += 1;
      if (running > longest) longest = running;
    } else {
      running = 0;
    }
  }

  // Allow today to have 0 contributions so far without breaking an active yesterday streak.
  let current = 0;
  let idx = days.length - 1;
  if (idx >= 0 && days[idx].contributionCount === 0) {
    idx -= 1;
  }
  while (idx >= 0 && days[idx].contributionCount > 0) {
    current += 1;
    idx -= 1;
  }

  return { currentStreak: current, longestStreak: longest, peakDay };
}

function computeTelemetry(user) {
  const collection = user.contributionsCollection;
  const weeks = collection.contributionCalendar.weeks;
  const days = weeks.flatMap((w) => w.contributionDays);
  const { currentStreak, longestStreak, peakDay } = computeStreaks(days);

  const weeklyTotals = weeks
    .slice(-26)
    .map((w) => w.contributionDays.reduce((sum, d) => sum + d.contributionCount, 0));

  const flagship =
    user.repositories.nodes.find((r) => r.name === "cairo-bistro-pos-erp") ||
    user.repositories.nodes[0] ||
    null;

  return {
    login: user.login,
    totalContributions: collection.contributionCalendar.totalContributions,
    totalCommits: collection.totalCommitContributions + collection.restrictedContributionsCount,
    totalPRs: collection.totalPullRequestContributions,
    publicRepos: user.repositories.totalCount,
    currentStreak,
    longestStreak,
    peakDay,
    weeklyTotals,
    weeks,
    flagshipUpdated: flagship ? flagship.pushedAt.slice(0, 10) : "2026-12-15",
    syncDate: new Date().toISOString().slice(0, 10),
  };
}

function cornerReticles(w, h, len = 12) {
  return `
  <g stroke="${PALETTE.accent}" stroke-width="1.5" fill="none">
    <path d="M1 ${len} V1 H${len}" />
    <path d="M${w - len} 1 H${w - 1} V${len}" />
    <path d="M1 ${h - len} V${h - 1} H${len}" />
    <path d="M${w - len} ${h - 1} H${w - 1} V${h - len}" />
  </g>`;
}

function renderHeroSvg(t) {
  const w = 880;
  const h = 256;
  const maxWeek = Math.max(...t.weeklyTotals, 1);

  const sparkBars = t.weeklyTotals
    .map((count, i) => {
      const x = 586 + i * 10.1;
      const barH = count === 0 ? 3 : Math.max(6, Math.round((count / maxWeek) * 34));
      const y = 226 - barH;
      const fill = count === 0 ? "#141E2B" : PALETTE.accent;
      return `<rect x="${x.toFixed(1)}" y="${y}" width="6" height="${barH}" rx="1" fill="${fill}" />`;
    })
    .join("\n    ");

  const stats = [
    { x: 586, y: 60, label: "CONTRIBUTIONS (1Y)", value: String(t.totalContributions), color: PALETTE.text },
    { x: 722, y: 60, label: "COMMITS (1Y)", value: String(t.totalCommits), color: PALETTE.text },
    { x: 586, y: 112, label: "ACTIVE STREAK", value: `${t.currentStreak}d`, color: PALETTE.live },
    { x: 722, y: 112, label: "PUBLIC REPOS", value: String(t.publicRepos), color: PALETTE.text },
  ];

  const statCells = stats
    .map(
      (s) => `
    <rect x="${s.x}" y="${s.y}" width="126" height="44" rx="2" fill="${PALETTE.panel}" stroke="${PALETTE.borderSoft}" stroke-width="1" />
    <text x="${s.x + 12}" y="${s.y + 16}" font-family="${FONT.mono}" font-size="9" letter-spacing="1.1" fill="${PALETTE.textMuted}">${escapeXml(s.label)}</text>
    <text x="${s.x + 12}" y="${s.y + 36}" font-family="${FONT.sans}" font-size="18" font-weight="700" fill="${s.color}">${escapeXml(s.value)}</text>`
    )
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Marcus Karam - Software Engineer and Forward Deployed Engineer">
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="3" fill="${PALETTE.bg}" stroke="${PALETTE.border}" />
  ${cornerReticles(w, h, 14)}

  <!-- Identity Monogram + Role -->
  <rect x="36" y="28" width="30" height="30" rx="2" fill="${PALETTE.panel}" stroke="${PALETTE.accent}" stroke-width="1.2" />
  <text x="51" y="47" text-anchor="middle" font-family="${FONT.mono}" font-size="12" font-weight="700" fill="${PALETTE.text}">MK<tspan fill="${PALETTE.accent}">.</tspan></text>
  <text x="78" y="47" font-family="${FONT.mono}" font-size="10.5" letter-spacing="1.7" fill="${PALETTE.accent}">SOFTWARE ENGINEER  /  FORWARD DEPLOYED ENGINEER</text>

  <!-- Display Name -->
  <text x="36" y="102" font-family="${FONT.sans}" font-size="38" font-weight="800" letter-spacing="-0.8" fill="${PALETTE.text}">Marcus Karam<tspan fill="${PALETTE.accent}">.</tspan></text>

  <!-- Engineering Focus -->
  <text x="36" y="134" font-family="${FONT.sans}" font-size="13.5" fill="${PALETTE.textSec}">Building production B2B CRM/ERP systems, autonomous AI</text>
  <text x="36" y="155" font-family="${FONT.sans}" font-size="13.5" fill="${PALETTE.textSec}">automation workflows, and offensive security tooling.</text>

  <!-- Portfolio Command Bar -->
  <rect x="36" y="184" width="500" height="42" rx="2" fill="${PALETTE.panel}" stroke="${PALETTE.border}" />
  <text x="52" y="209" font-family="${FONT.mono}" font-size="12.5" fill="${PALETTE.text}"><tspan fill="${PALETTE.accent}" font-weight="700">&gt; </tspan>https://marcus-karam.vercel.app</text>
  <text x="520" y="209" text-anchor="end" font-family="${FONT.mono}" font-size="10" letter-spacing="1.4" fill="${PALETTE.accent}">PORTFOLIO -&gt;</text>

  <!-- Vertical Split -->
  <line x1="564" y1="24" x2="564" y2="232" stroke="${PALETTE.border}" stroke-width="1" />

  <!-- Right Telemetry Dossier -->
  <circle cx="590" cy="36" r="3.5" fill="${PALETTE.live}" />
  <text x="601" y="40" font-family="${FONT.mono}" font-size="10.5" letter-spacing="1.4" fill="${PALETTE.textSec}">DOSSIER // LIVE</text>
  <text x="848" y="40" text-anchor="end" font-family="${FONT.mono}" font-size="10" fill="${PALETTE.textMuted}">@${escapeXml(t.login)}</text>

  ${statCells}

  <!-- 26-Week Contribution Sparkline -->
  <text x="586" y="180" font-family="${FONT.mono}" font-size="9.5" letter-spacing="1.2" fill="${PALETTE.textMuted}">26W VELOCITY</text>
  <text x="848" y="180" text-anchor="end" font-family="${FONT.mono}" font-size="9.5" letter-spacing="1.1" fill="${PALETTE.textMuted}">PEAK ${t.peakDay}/DAY</text>
  <line x1="586" y1="226" x2="848" y2="226" stroke="${PALETTE.borderSoft}" stroke-width="1" />
  <g>
    ${sparkBars}
  </g>
</svg>
`;
}

function renderFlagshipSvg(t) {
  const w = 880;
  const h = 126;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Flagship System: cairo-bistro-pos-erp">
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="3" fill="${PALETTE.panel}" stroke="${PALETTE.border}" />
  <rect x="1" y="1" width="3" height="${h - 2}" fill="${PALETTE.accent}" />

  <text x="26" y="30" font-family="${FONT.mono}" font-size="10.5" letter-spacing="1.6" fill="${PALETTE.accent}">01 // FLAGSHIP SYSTEM</text>
  <text x="854" y="30" text-anchor="end" font-family="${FONT.mono}" font-size="10" letter-spacing="1.1" fill="${PALETTE.textMuted}">PUSHED ${escapeXml(t.flagshipUpdated)}</text>

  <text x="26" y="61" font-family="${FONT.sans}" font-size="21" font-weight="700" fill="${PALETTE.text}">cairo-bistro-pos-erp</text>
  <rect x="252" y="43" width="128" height="22" rx="2" fill="${PALETTE.panelAlt}" stroke="${PALETTE.border}" />
  <text x="316" y="57.5" text-anchor="middle" font-family="${FONT.mono}" font-size="10" letter-spacing="1" fill="${PALETTE.textSec}">B2B ERP / POS / KDS</text>

  <text x="26" y="84" font-family="${FONT.sans}" font-size="13" fill="${PALETTE.textSec}">Row-locked FEFO inventory ledger, double-entry COGS, dark Kitchen Display System, and Redis-locked auto-PO.</text>

  <text x="26" y="107" font-family="${FONT.mono}" font-size="10.5" fill="${PALETTE.textMuted}">Next.js 15  -&gt;  FastAPI (Python 3.12)  -&gt;  PostgreSQL 16 (FOR UPDATE)  +  Redis 7  +  Caddy 2</text>
  <text x="854" y="107" text-anchor="end" font-family="${FONT.mono}" font-size="10.5" letter-spacing="1.2" fill="${PALETTE.accent}">INSPECT REPO -&gt;</text>
</svg>
`;
}

function renderStackSvg() {
  const w = 880;
  const h = 188;

  const col1 = `
  <rect x="24" y="42" width="264" height="130" rx="2" fill="${PALETTE.panel}" stroke="${PALETTE.border}" />
  <text x="38" y="62" font-family="${FONT.mono}" font-size="10" letter-spacing="1.3" fill="${PALETTE.textSec}">01 / FRONTEND &amp; TYPES</text>
  <line x1="38" y1="69" x2="274" y2="69" stroke="${PALETTE.borderSoft}" />
  <rect x="38" y="82" width="3" height="28" fill="#3178C6" />
  <text x="50" y="94" font-family="${FONT.sans}" font-size="14" font-weight="700" fill="${PALETTE.text}">TypeScript</text>
  <text x="50" y="109" font-family="${FONT.mono}" font-size="10" fill="${PALETTE.textMuted}">Strict domain contracts</text>
  <rect x="38" y="126" width="3" height="28" fill="#E2E8F0" />
  <text x="50" y="138" font-family="${FONT.sans}" font-size="14" font-weight="700" fill="${PALETTE.text}">Next.js</text>
  <text x="50" y="153" font-family="${FONT.mono}" font-size="10" fill="${PALETTE.textMuted}">App Router, SSR, EN/AR RTL</text>`;

  const backendItems = [
    { x: 322, y: 82, name: "Node.js", note: "Evented I/O", color: "#339933" },
    { x: 448, y: 82, name: "Fastify", note: "Schema REST", color: "#E2E8F0" },
    { x: 322, y: 126, name: "Python", note: "AI & workers", color: "#3776AB" },
    { x: 448, y: 126, name: "FastAPI", note: "Async APIs", color: "#009688" },
  ];

  const col2Items = backendItems
    .map(
      (item) => `
  <rect x="${item.x}" y="${item.y}" width="3" height="28" fill="${item.color}" />
  <text x="${item.x + 11}" y="${item.y + 12}" font-family="${FONT.sans}" font-size="13.5" font-weight="700" fill="${PALETTE.text}">${escapeXml(item.name)}</text>
  <text x="${item.x + 11}" y="${item.y + 27}" font-family="${FONT.mono}" font-size="10" fill="${PALETTE.textMuted}">${escapeXml(item.note)}</text>`
    )
    .join("");

  const col2 = `
  <rect x="308" y="42" width="264" height="130" rx="2" fill="${PALETTE.panel}" stroke="${PALETTE.border}" />
  <text x="322" y="62" font-family="${FONT.mono}" font-size="10" letter-spacing="1.3" fill="${PALETTE.textSec}">02 / BACKEND &amp; APIS</text>
  <line x1="322" y1="69" x2="558" y2="69" stroke="${PALETTE.borderSoft}" />
  ${col2Items}`;

  const dataItems = [
    { y: 80, name: "PostgreSQL", note: "Row locks & RLS", color: "#4169E1" },
    { y: 110, name: "Redis", note: "Locks, queues, rate limits", color: "#DC382D" },
    { y: 140, name: "Docker", note: "Isolated runtime builds", color: "#2496ED" },
  ];

  const col3Items = dataItems
    .map(
      (item) => `
  <rect x="606" y="${item.y}" width="3" height="18" fill="${item.color}" />
  <text x="617" y="${item.y + 13}" font-family="${FONT.sans}" font-size="13" font-weight="700" fill="${PALETTE.text}">${escapeXml(item.name)}</text>
  <text x="842" y="${item.y + 13}" text-anchor="end" font-family="${FONT.mono}" font-size="9.5" fill="${PALETTE.textMuted}">${escapeXml(item.note)}</text>`
    )
    .join("");

  const col3 = `
  <rect x="592" y="42" width="264" height="130" rx="2" fill="${PALETTE.panel}" stroke="${PALETTE.border}" />
  <text x="606" y="62" font-family="${FONT.mono}" font-size="10" letter-spacing="1.3" fill="${PALETTE.textSec}">03 / DATA &amp; INFRA</text>
  <line x1="606" y1="69" x2="842" y2="69" stroke="${PALETTE.borderSoft}" />
  ${col3Items}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Core Stack: TypeScript, Next.js, Node.js, Fastify, Python, FastAPI, PostgreSQL, Redis, Docker">
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="3" fill="${PALETTE.bg}" stroke="${PALETTE.border}" />
  ${cornerReticles(w, h, 10)}

  <text x="24" y="27" font-family="${FONT.mono}" font-size="10.5" letter-spacing="1.6" fill="${PALETTE.accent}">02 // CORE STACK</text>
  <text x="856" y="27" text-anchor="end" font-family="${FONT.mono}" font-size="10" letter-spacing="1.2" fill="${PALETTE.textMuted}">PRODUCTION RUNTIME MATRIX</text>

  ${col1}
  ${col2}
  ${col3}
</svg>
`;
}

function renderTelemetrySvg(t) {
  const w = 880;
  const h = 248;

  const summary = [
    { label: "CONTRIBUTIONS", value: String(t.totalContributions) },
    { label: "COMMITS", value: String(t.totalCommits) },
    { label: "PULL REQUESTS", value: String(t.totalPRs) },
    { label: "CURRENT STREAK", value: `${t.currentStreak}d` },
    { label: "BEST STREAK", value: `${t.longestStreak}d` },
  ];

  const colW = 832 / summary.length;
  const summaryCells = summary
    .map((item, i) => {
      const x = 24 + i * colW;
      const divider =
        i > 0
          ? `<line x1="${x.toFixed(1)}" y1="48" x2="${x.toFixed(1)}" y2="80" stroke="${PALETTE.border}" />`
          : "";
      return `${divider}
    <text x="${(x + 14).toFixed(1)}" y="59" font-family="${FONT.mono}" font-size="9" letter-spacing="1.2" fill="${PALETTE.textMuted}">${escapeXml(item.label)}</text>
    <text x="${(x + 14).toFixed(1)}" y="78" font-family="${FONT.sans}" font-size="16" font-weight="700" fill="${PALETTE.text}">${escapeXml(item.value)}</text>`;
    })
    .join("");

  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const startX = 65;
  const startY = 112;
  const cellSize = 11;
  const step = 15;

  let monthLabels = "";
  let prevMonth = -1;
  let lastLabelX = -100;
  const cells = [];

  t.weeks.forEach((week, wIdx) => {
    const firstDay = week.contributionDays[0];
    if (firstDay) {
      const monthIdx = Number(firstDay.date.slice(5, 7)) - 1;
      if (monthIdx !== prevMonth && wIdx < t.weeks.length - 1) {
        const mx = startX + wIdx * step;
        if (mx - lastLabelX >= 36) {
          monthLabels += `<text x="${mx}" y="103" font-family="${FONT.mono}" font-size="9" fill="${PALETTE.textMuted}">${months[monthIdx]}</text>`;
          lastLabelX = mx;
        }
        prevMonth = monthIdx;
      }
    }

    week.contributionDays.forEach((day, dIdx) => {
      const cx = startX + wIdx * step;
      const cy = startY + dIdx * step;
      const fill = PALETTE.heatmap[day.contributionLevel] || PALETTE.heatmap.NONE;
      const stroke = day.contributionCount === 0 ? ` stroke="#141F2E" stroke-width="0.6"` : "";
      cells.push(`<rect x="${cx}" y="${cy}" width="${cellSize}" height="${cellSize}" rx="2" fill="${fill}"${stroke} />`);
    });
  });

  const legendColors = [
    PALETTE.heatmap.NONE,
    PALETTE.heatmap.FIRST_QUARTILE,
    PALETTE.heatmap.SECOND_QUARTILE,
    PALETTE.heatmap.THIRD_QUARTILE,
    PALETTE.heatmap.FOURTH_QUARTILE,
  ];
  const legendSwatches = legendColors
    .map((c, idx) => `<rect x="${746 + idx * 14}" y="223" width="10" height="10" rx="2" fill="${c}" stroke="#141F2E" stroke-width="0.5" />`)
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="GitHub 53-Week Contribution Telemetry">
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="3" fill="${PALETTE.bg}" stroke="${PALETTE.border}" />
  ${cornerReticles(w, h, 10)}

  <text x="24" y="27" font-family="${FONT.mono}" font-size="10.5" letter-spacing="1.6" fill="${PALETTE.accent}">03 // CONTRIBUTION TELEMETRY</text>
  <text x="856" y="27" text-anchor="end" font-family="${FONT.mono}" font-size="10" letter-spacing="1.1" fill="${PALETTE.textMuted}">SYNCED ${escapeXml(t.syncDate)} UTC</text>

  <rect x="24" y="42" width="832" height="44" rx="2" fill="${PALETTE.panel}" stroke="${PALETTE.border}" />
  ${summaryCells}

  <!-- Day Axis -->
  <text x="24" y="136" font-family="${FONT.mono}" font-size="9" fill="${PALETTE.textMuted}">Mon</text>
  <text x="24" y="166" font-family="${FONT.mono}" font-size="9" fill="${PALETTE.textMuted}">Wed</text>
  <text x="24" y="196" font-family="${FONT.mono}" font-size="9" fill="${PALETTE.textMuted}">Fri</text>

  ${monthLabels}
  ${cells.join("\n  ")}

  <text x="24" y="232" font-family="${FONT.mono}" font-size="9" letter-spacing="1.1" fill="${PALETTE.textMuted}">SOURCE: GITHUB GRAPHQL API (@${escapeXml(t.login)})</text>
  <text x="738" y="232" text-anchor="end" font-family="${FONT.mono}" font-size="9" fill="${PALETTE.textMuted}">LESS</text>
  ${legendSwatches}
  <text x="856" y="232" text-anchor="end" font-family="${FONT.mono}" font-size="9" fill="${PALETTE.textMuted}">MORE</text>
</svg>
`;
}

async function main() {
  const token = resolveToken();
  const user = await fetchGitHubProfile(USERNAME, token);
  const telemetry = computeTelemetry(user);

  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  fs.writeFileSync(path.join(ASSETS_DIR, "hero.svg"), renderHeroSvg(telemetry), "utf8");
  fs.writeFileSync(path.join(ASSETS_DIR, "flagship.svg"), renderFlagshipSvg(telemetry), "utf8");
  fs.writeFileSync(path.join(ASSETS_DIR, "stack.svg"), renderStackSvg(), "utf8");
  fs.writeFileSync(path.join(ASSETS_DIR, "telemetry.svg"), renderTelemetrySvg(telemetry), "utf8");

  console.log(
    `Generated 4 SVGs for ${telemetry.login}: ${telemetry.totalContributions} contributions, ${telemetry.totalCommits} commits, ${telemetry.currentStreak}d streak, peak ${telemetry.peakDay}/day.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
