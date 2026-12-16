"""Fetch live GitHub GraphQL telemetry and render assets/telemetry.svg."""

from __future__ import annotations

import html
import json
import os
import subprocess
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

USERNAME = os.environ.get("GITHUB_USERNAME", "MarcusKaram-source")
OUTPUT_PATH = Path(__file__).resolve().parent.parent / "assets" / "telemetry.svg"

GRAPHQL_QUERY = """
query($login: String!) {
  user(login: $login) {
    login
    repositories(privacy: PUBLIC, isFork: false, first: 100) {
      totalCount
      nodes {
        stargazerCount
      }
    }
    contributionsCollection {
      totalCommitContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            date
            contributionCount
          }
        }
      }
    }
  }
}
"""

INTENSITY_COLORS = (
    "#141A21",  # 0 contributions
    "#0E4429",  # low
    "#006D32",  # medium
    "#00A84F",  # high
    "#00E676",  # peak
)


def resolve_token() -> str:
    """Resolve GitHub token from env vars or local gh CLI auth."""
    for var in ("GH_TOKEN", "GITHUB_TOKEN"):
        value = os.environ.get(var, "").strip()
        if value:
            return value
    try:
        token = subprocess.check_output(
            ["gh", "auth", "token"], text=True, stderr=subprocess.DEVNULL
        ).strip()
        if token:
            return token
    except (OSError, subprocess.SubprocessError):
        pass
    raise RuntimeError("Missing GH_TOKEN, GITHUB_TOKEN, or authenticated gh CLI.")


def fetch_github_telemetry(login: str, token: str) -> dict:
    """Query GitHub GraphQL API for user metrics and contribution calendar."""
    body = json.dumps({"query": GRAPHQL_QUERY, "variables": {"login": login}}).encode("utf-8")
    req = urllib.request.Request(
        "https://api.github.com/graphql",
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "mk-industrial-telemetry-updater",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"GitHub GraphQL HTTP {exc.code}: {exc.reason}") from exc

    if payload.get("errors") or not payload.get("data", {}).get("user"):
        raise RuntimeError(f"GitHub GraphQL error: {payload.get('errors')}")
    return payload["data"]["user"]


def compute_streak(days: list[dict]) -> int:
    """Compute current consecutive active contribution days ending today or yesterday."""
    idx = len(days) - 1
    if idx >= 0 and days[idx]["contributionCount"] == 0:
        idx -= 1
    streak = 0
    while idx >= 0 and days[idx]["contributionCount"] > 0:
        streak += 1
        idx -= 1
    return streak


def bucket_recent_calendar(
    weeks: list[dict], source_weeks: int = 32, target_cols: int = 16
) -> tuple[list[list[int]], list[tuple[int, str]]]:
    """Fold the most recent ~7.5 months (32 weeks) into 16 bold bi-weekly columns."""
    recent_weeks = weeks[-source_weeks:] if len(weeks) >= source_weeks else weeks
    buckets: list[list[int]] = [[0] * 7 for _ in range(target_cols)]
    month_anchors: list[tuple[int, str]] = []
    seen_months: set[str] = set()
    total_weeks = max(len(recent_weeks), 1)

    for w_idx, week in enumerate(recent_weeks):
        col = min(target_cols - 1, (w_idx * target_cols) // total_weeks)
        days = week.get("contributionDays", [])
        if days:
            month_abbr = datetime.strptime(days[0]["date"], "%Y-%m-%d").strftime("%b").upper()
            month_key = days[0]["date"][:7]
            if month_key not in seen_months:
                seen_months.add(month_key)
                if not month_anchors or (col - month_anchors[-1][0]) >= 2:
                    month_anchors.append((col, month_abbr))
        for d_idx, day in enumerate(days[:7]):
            buckets[col][d_idx] += int(day["contributionCount"])

    return buckets, month_anchors


def level_color(count: int, max_cell: int) -> str:
    """Map contribution count to the 5-step obsidian-emerald ramp."""
    if count <= 0:
        return INTENSITY_COLORS[0]
    ratio = count / max(max_cell, 1)
    if ratio <= 0.25:
        return INTENSITY_COLORS[1]
    if ratio <= 0.50:
        return INTENSITY_COLORS[2]
    if ratio <= 0.75:
        return INTENSITY_COLORS[3]
    return INTENSITY_COLORS[4]


def format_num(value: int) -> str:
    return f"{value:,}"


def render_telemetry_svg(user: dict) -> str:
    """Render self-contained 434x368 telemetry SVG matching CORE ARCHITECTURE card."""
    collection = user["contributionsCollection"]
    cal = collection["contributionCalendar"]
    weeks = cal["weeks"]
    days = [d for w in weeks for d in w.get("contributionDays", [])]

    commits = int(collection["totalCommitContributions"]) + int(collection["restrictedContributionsCount"])
    contributions = int(cal["totalContributions"])
    streak = compute_streak(days)
    repos = int(user["repositories"]["totalCount"])
    stars = sum(int(n["stargazerCount"]) for n in user["repositories"]["nodes"])

    buckets, month_anchors = bucket_recent_calendar(weeks, source_weeks=32, target_cols=16)
    max_cell = max((val for col in buckets for val in col), default=1)

    activity_level = "OPTIMAL" if streak >= 3 or contributions >= 50 else "ACTIVE" if contributions > 0 else "IDLE"

    # Metrics strip: 5 columns across x=20..414 (width 394)
    metrics = [
        ("CONTRIBUTIONS:", format_num(contributions), 102),
        ("COMMITS:", format_num(commits), 80),
        ("STREAK:", f"{streak} DAYS", 84),
        ("REPOS:", format_num(repos), 64),
        ("STARS:", format_num(stars), 64),
    ]
    metric_svg: list[str] = []
    cur_x = 20
    for idx, (label, val, col_w) in enumerate(metrics):
        if idx > 0:
            metric_svg.append(
                f'  <line x1="{cur_x}" y1="78" x2="{cur_x}" y2="122" stroke="#21262D" stroke-width="1" />'
            )
        metric_svg.append(
            f'  <text x="{cur_x + 10}" y="93" class="mono" font-size="8.5" fill="#6E7681">{html.escape(label)}</text>'
        )
        val_color = "#00E676" if label == "STREAK:" and streak > 0 else "#F0F6FC"
        metric_svg.append(
            f'  <text x="{cur_x + 10}" y="114" class="mono" font-size="14" font-weight="700" fill="{val_color}">{html.escape(val)}</text>'
        )
        cur_x += col_w

    # 16x7 bold emerald activity matrix filling x=28..406 and y=142..285
    start_x = 28
    start_y = 142
    cell = 17
    step_x = 24  # 16*24 - 7 = 377 -> ends at x=405
    step_y = 21  # 7*21 - 4 = 143 -> ends at y=285
    grid_rects: list[str] = []
    for c_idx, col_vals in enumerate(buckets):
        cx = start_x + c_idx * step_x
        for r_idx, count in enumerate(col_vals):
            cy = start_y + r_idx * step_y
            fill = level_color(count, max_cell)
            stroke = ' stroke="#1C222B" stroke-width="0.7"' if count == 0 else ""
            grid_rects.append(
                f'  <rect x="{cx}" y="{cy}" width="{cell}" height="{cell}" rx="2.5" fill="{fill}"{stroke} />'
            )

    month_svg = [
        f'  <text x="{start_x + col * step_x}" y="302" class="mono" font-size="9" letter-spacing="0.6" fill="#6E7681">{html.escape(abbr)}</text>'
        for col, abbr in month_anchors
    ]

    legend_swatches = "".join(
        f'<rect x="{99 + i * 14}" y="328" width="10" height="10" rx="2" fill="{c}" />'
        for i, c in enumerate(INTENSITY_COLORS)
    )

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="434" height="368" viewBox="0 0 434 368" role="img" aria-label="GitHub Telemetry: {contributions} contributions, {commits} commits, {streak} day streak">
  <defs>
    <pattern id="tel-grid" width="22" height="22" patternUnits="userSpaceOnUse">
      <path d="M 22 0 L 0 0 0 22" fill="none" stroke="#12171F" stroke-width="0.7" />
    </pattern>
    <style>
      .mono {{ font-family: 'JetBrains Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace; }}
    </style>
  </defs>

  <rect x="0.5" y="0.5" width="433" height="367" fill="#090B0E" />
  <rect x="1" y="1" width="432" height="366" fill="url(#tel-grid)" />
  <rect x="0.5" y="0.5" width="433" height="367" fill="none" stroke="#21262D" stroke-width="1" />

  <!-- Corner Brackets -->
  <g stroke="#8B949E" stroke-width="1.5" fill="none">
    <path d="M1 12 V1 H12" />
    <path d="M422 1 H433 V12" />
    <path d="M1 356 V367 H12" />
    <path d="M422 367 H433 V356" />
  </g>

  <text x="20" y="32" class="mono" font-size="14.5" font-weight="700" letter-spacing="1" fill="#F0F6FC">TELEMETRY</text>
  <text x="20" y="49" class="mono" font-size="9.5" letter-spacing="0.8" fill="#6E7681">GITHUB METRICS &amp; ACTIVITY PIPELINE</text>
  <line x1="20" y1="60" x2="414" y2="60" stroke="#21262D" stroke-width="1" />

  <!-- Metrics Strip -->
  <rect x="20" y="72" width="394" height="56" fill="#0D1117" stroke="#21262D" stroke-width="1" />
{chr(10).join(metric_svg)}

  <!-- Contribution Matrix -->
{chr(10).join(grid_rects)}

  <!-- Month Axis -->
{chr(10).join(month_svg)}

  <!-- Key & Status Footer -->
  <rect x="20" y="316" width="394" height="34" fill="#0D1117" stroke="#21262D" stroke-width="1" />
  <text x="32" y="337" class="mono" font-size="9" fill="#6E7681">KEY: LESS [</text>
  {legend_swatches}
  <text x="174" y="337" class="mono" font-size="9" fill="#6E7681">] MORE  //  ACTIVITY: <tspan fill="#00E676" font-weight="700">{html.escape(activity_level)}</tspan></text>
</svg>
"""


def main() -> None:
    token = resolve_token()
    user = fetch_github_telemetry(USERNAME, token)
    svg = render_telemetry_svg(user)
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(svg, encoding="utf-8")
    print(f"Updated {OUTPUT_PATH} for {user['login']}")


if __name__ == "__main__":
    main()
