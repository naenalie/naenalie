// Generates the animated profile cards in /dashboard from live GitHub data.
// Run: GITHUB_TOKEN=xxx node scripts/generate.mjs [login]
import { writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";

// ---- edit these to change the text on the cards ---------------------------
const CONFIG = {
  role: "Frontend & full-stack dev",
  status: "Building | Learning | Shipping",
};
// ----------------------------------------------------------------------------

const LOGIN = process.argv[2] || process.env.GH_LOGIN || "naenalie";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!TOKEN) throw new Error("Set GITHUB_TOKEN");

const FONT = "ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace";
const C = {
  bg: "#0a0d14", panel: "#0f1420", line: "#1f2a3d", dim: "#5b6b86", text: "#d6deeb",
  cyan: "#38bdf8", pink: "#f472b6", pink2: "#f9a8d4", green: "#34d399", gold: "#fbbf24",
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const r2 = (n) => Math.round(n * 1000) / 1000;

// ---------------------------------------------------------------- data ----
async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json", "User-Agent": "profile-dashboard" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

async function loadData(login) {
  const { user } = await gql(
    `query($login:String!){ user(login:$login){
      login name createdAt
      followers{totalCount} following{totalCount}
      repositories(ownerAffiliations:OWNER, first:100, isFork:false, privacy:PUBLIC){
        totalCount
        nodes{ stargazerCount languages(first:10, orderBy:{field:SIZE,direction:DESC}){ edges{ size node{ name color } } } }
      }
      pullRequests(states:OPEN, first:3, orderBy:{field:UPDATED_AT, direction:DESC}){ totalCount nodes{ title repository{ nameWithOwner } } }
      contributionsCollection{
        totalCommitContributions totalPullRequestContributions totalPullRequestReviewContributions totalIssueContributions
        contributionCalendar{ totalContributions weeks{ contributionDays{ date contributionCount } } }
      }
    }}`,
    { login },
  );

  const repos = user.repositories.nodes;
  const stars = repos.reduce((s, r) => s + r.stargazerCount, 0);
  const langMap = new Map();
  for (const r of repos)
    for (const e of r.languages.edges) {
      const cur = langMap.get(e.node.name) || { name: e.node.name, color: e.node.color || "#8b949e", size: 0 };
      cur.size += e.size;
      langMap.set(e.node.name, cur);
    }
  const totalSize = [...langMap.values()].reduce((s, l) => s + l.size, 0) || 1;
  const langs = [...langMap.values()].sort((a, b) => b.size - a.size).map((l) => ({ ...l, pct: (l.size / totalSize) * 100 }));

  const cc = user.contributionsCollection;
  const weeks = cc.contributionCalendar.weeks.map((w) => w.contributionDays);
  const days = weeks.flat();
  const today = new Date().toISOString().slice(0, 10);
  let best = 0, run = 0;
  for (const d of days) { run = d.contributionCount > 0 ? run + 1 : 0; best = Math.max(best, run); }
  let current = 0;
  const past = days.filter((d) => d.date <= today);
  let i = past.length - 1;
  if (i >= 0 && past[i].contributionCount === 0) i--; // today not counted yet is fine
  for (; i >= 0 && past[i].contributionCount > 0; i--) current++;

  const years = Math.max(0, (Date.now() - new Date(user.createdAt)) / (365.25 * 864e5));
  return {
    login: user.login, name: user.name || user.login, years,
    followers: user.followers.totalCount, following: user.following.totalCount,
    repos: user.repositories.totalCount, stars, langs,
    commits: cc.totalCommitContributions, prs: cc.totalPullRequestContributions,
    reviews: cc.totalPullRequestReviewContributions, issues: cc.totalIssueContributions,
    openPRs: user.pullRequests.nodes.map((p) => ({ title: p.title, repo: p.repository.nameWithOwner })),
    openPRCount: user.pullRequests.totalCount,
    total: cc.contributionCalendar.totalContributions,
    activeDays: days.filter((d) => d.contributionCount > 0).length,
    streak: current, bestStreak: best, weeks,
  };
}

// -------------------------------------------------------------- avatar ----
// Minimal PNG decoder so the cards can pixelate the real GitHub avatar.
function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  let p = 8, w, h, depth, type, inter, plte, trns, idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), t = buf.toString("ascii", p + 4, p + 8), dat = buf.subarray(p + 8, p + 8 + len);
    if (t === "IHDR") { w = dat.readUInt32BE(0); h = dat.readUInt32BE(4); depth = dat[8]; type = dat[9]; inter = dat[12]; }
    else if (t === "PLTE") plte = dat; else if (t === "tRNS") trns = dat; else if (t === "IDAT") idat.push(dat);
    p += 12 + len;
  }
  if (inter || depth === 16) return null;
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = Math.max(1, (ch * depth) >> 3), stride = (w * ch * depth + 7) >> 3;
  const out = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[o + x - bpp] : 0, b = y ? out[o + x - stride] : 0, c = x >= bpp && y ? out[o + x - stride - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      out[o + x] = (raw[src + x] + pred) & 255;
    }
  }
  const px = (x, y) => {
    const o = y * stride;
    const sample = (i) => (depth === 8 ? out[o + i] : (out[o + ((i * depth) >> 3)] >> (8 - depth - ((i * depth) & 7))) & ((1 << depth) - 1));
    if (type === 3) { const i = sample(x); return [plte[i * 3], plte[i * 3 + 1], plte[i * 3 + 2], trns && i < trns.length ? trns[i] : 255]; }
    if (type === 0) { const v = sample(x) * (255 / ((1 << depth) - 1)); return [v, v, v, 255]; }
    if (type === 4) return [out[o + x * 2], out[o + x * 2], out[o + x * 2], out[o + x * 2 + 1]];
    const i = x * ch; return [out[o + i], out[o + i + 1], out[o + i + 2], ch === 4 ? out[o + i + 3] : 255];
  };
  return { w, h, px };
}

// Returns an N x N grid of hex colours (null = background) from the avatar,
// falling back to a generated emblem if the avatar can't be decoded.
async function avatarGrid(login, N) {
  try {
    const res = await fetch(`https://github.com/${login}.png?size=${N * 6}`);
    const img = decodePNG(Buffer.from(await res.arrayBuffer()));
    if (img) {
      const at = (gx, gy) => img.px(Math.floor(((gx + 0.5) / N) * img.w), Math.floor(((gy + 0.5) / N) * img.h));
      const bg = at(0, 0), light = bg[0] + bg[1] + bg[2] > 600;
      const near = (c) => Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]) < 40;
      const hex = (c) => "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
      return Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => {
        const c = at(x, y);
        return c[3] < 60 || (light && near(c)) ? null : hex(c);
      }));
    }
  } catch {}
  const g = sigil(login), k = N / 5;
  return Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => (g[Math.floor(y / k)][Math.floor(x / k)] ? C.pink : null)));
}

// --------------------------------------------------------------- sigil ----
// A 5x5 mirrored pixel emblem derived from the login, so it is unique per user.
function sigil(login) {
  const h = createHash("md5").update(login).digest();
  const g = [];
  for (let y = 0; y < 5; y++) {
    g.push([]);
    for (let x = 0; x < 3; x++) g[y][x] = (h[y * 3 + x] & 1) === 1;
    g[y][3] = g[y][1]; g[y][4] = g[y][0];
  }
  if (g.flat().filter(Boolean).length < 7) g[2] = [true, true, true, true, true];
  return g;
}

const yearsLabel = (y) => (y < 1 ? `${Math.max(1, Math.round(y * 12))} months` : `${Math.floor(y)} year${Math.floor(y) > 1 ? "s" : ""}`);
const window_ = (w, h, title, body, extraDefs = "") => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${FONT}">
<defs>
  <linearGradient id="frame" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.cyan}" stop-opacity=".9"/><stop offset=".5" stop-color="${C.pink}" stop-opacity=".6"/><stop offset="1" stop-color="${C.cyan}" stop-opacity=".9"/></linearGradient>
  <pattern id="grid" width="22" height="22" patternUnits="userSpaceOnUse"><path d="M22 0H0V22" fill="none" stroke="#ffffff" stroke-opacity=".025"/></pattern>
  ${extraDefs}
</defs>
<style>
  @keyframes blink{50%{opacity:0}} @keyframes pulse{0%,100%{opacity:1}50%{opacity:.25}}
  @keyframes pop{from{opacity:0;transform:scale(.2)}to{opacity:1;transform:scale(1)}}
  @keyframes rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
  .live{animation:pulse 1.6s ease-in-out infinite}.cur{animation:blink 1s steps(1) infinite}
  .t{font-size:13px;fill:${C.text}} .k{fill:${C.cyan}} .d{fill:${C.dim}} .p{fill:${C.pink}}
</style>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="14" fill="${C.bg}" stroke="url(#frame)" stroke-width="1.5"/>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="14" fill="url(#grid)"/>
<path d="M1 15a14 14 0 0 1 14-14h${w - 30}a14 14 0 0 1 14 14v21H1z" fill="#111827"/>
<line x1="1" y1="36" x2="${w - 1}" y2="36" stroke="${C.line}"/>
<circle cx="22" cy="18.5" r="5.5" fill="#ff5f57"/><circle cx="40" cy="18.5" r="5.5" fill="#febc2e"/><circle cx="58" cy="18.5" r="5.5" fill="#28c840"/>
<text x="${w / 2}" y="23" text-anchor="middle" font-size="12" fill="${C.dim}">${esc(title)}</text>
<g class="live"><circle cx="${w - 62}" cy="18.5" r="4" fill="${C.green}"/><text x="${w - 52}" y="22.5" font-size="11" font-weight="700" fill="${C.green}" letter-spacing="1.5">LIVE</text></g>
${body}
</svg>`;

// ---------------------------------------------------------- card 1: scan --
function scanCard(d) {
  const W = 900, H = 420;
  // left: a looping reconstruction. Scattered pixels fly in and assemble the real
  // avatar, the image locks and gets scanned, then it dissolves and starts over.
  const N = d.pix.length, cell = 11, gap = 1.5, size = N * (cell + gap);
  const ox = 40 + (320 - size) / 2, oy = 58 + (300 - size) / 2;
  const CYC = 10, LOCK = 0.42, FREE = 0.82; // cycle seconds, phase boundaries
  const A = `dur="${CYC}s" repeatCount="indefinite"`;
  let seed = createHash("md5").update(d.login).digest().readUInt32LE(0);
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const between = (a, b) => a + rand() * (b - a);
  let px = "";
  d.pix.forEach((row, y) => row.forEach((col, x) => {
    const X = r2(ox + x * (cell + gap)), Y = r2(oy + y * (cell + gap));
    px += `<rect x="${X}" y="${Y}" width="${cell}" height="${cell}" rx="2" fill="#ffffff" fill-opacity=".035"/>`;
    if (!col) {
      if (rand() < 0.22) // background noise sparkles
        px += `<rect x="${X}" y="${Y}" width="${cell}" height="${cell}" rx="2" fill="${C.cyan}" opacity="0"><animate attributeName="opacity" values="0;0;.55;0" keyTimes="0;.8;.86;1" dur="${r2(between(1.6, 4.5))}s" begin="${r2(between(0, 4))}s" repeatCount="indefinite"/></rect>`;
      return;
    }
    const a = r2(between(0.1, LOCK - 0.04)), s = r2(Math.max(0.01, a - between(0.06, 0.12)));
    const l = r2(between(FREE, 0.9)), e = r2(l + 0.05);
    const dx = r2(between(-150, 150)), dy = r2(between(-150, 150)), ex = r2(between(-50, 50)), ey = r2(between(-130, -40));
    const kt = `0;${s};${a};${l};${e};1`;
    px += `<rect x="${X}" y="${Y}" width="${cell}" height="${cell}" rx="2" fill="${col}" opacity="0">
      <animateTransform attributeName="transform" type="translate" values="${dx} ${dy};${dx} ${dy};0 0;0 0;${ex} ${ey};${ex} ${ey}" keyTimes="${kt}" ${A}/>
      <animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="${kt}" ${A}/>
      <animate attributeName="fill" values="${C.cyan};${C.cyan};#ffffff;${col};${col}" keyTimes="0;${s};${a};${r2(a + 0.03)};1" ${A}/></rect>`;
  }));
  const beam = `<g clip-path="url(#lp)"><rect x="40" y="40" width="320" height="46" fill="url(#beam)" opacity="0">
    <animate attributeName="y" values="40;40;320;40;40" keyTimes="0;${LOCK};${r2((LOCK + FREE) / 2)};${FREE};1" ${A}/>
    <animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;${r2(LOCK - 0.01)};${LOCK};${FREE};${r2(FREE + 0.01)};1" ${A}/></rect></g>`;
  // status line + progress bar synced to the cycle
  const phase = (label, color, from, to) =>
    `<text x="44" y="374" font-size="10" font-weight="700" fill="${color}" letter-spacing="2" opacity="0">${label}<animate attributeName="opacity" values="0;1;0" keyTimes="0;${from};${to}" calcMode="discrete" ${A}/></text>`;
  const status = `${phase("◌ RECONSTRUCTING SIGNAL…", C.cyan, 0.001, LOCK)}${phase("● SIGNAL LOCKED ✓", C.green, LOCK, FREE)}${phase("◌ RELEASING PIXELS…", C.pink, FREE, 0.999)}
    <rect x="44" y="380" width="312" height="3" rx="1.5" fill="#1f2a3d"/>
    <rect x="44" y="380" width="0" height="3" rx="1.5" fill="${C.cyan}"><animate attributeName="width" values="0;312;312;0;0" keyTimes="0;${LOCK};${FREE};0.95;1" ${A}/>
      <animate attributeName="fill" values="${C.cyan};${C.green};${C.pink}" keyTimes="0;${LOCK};${FREE}" calcMode="discrete" ${A}/></rect>`;

  // right: system info typed line by line
  const L = (k, v) => ({ k, v: String(v) });
  const rows = [
    L("Subject", d.name), L("Handle", "@" + d.login), L("Role", CONFIG.role), L("Status", CONFIG.status),
    L("Uptime", yearsLabel(d.years) + " on GitHub"), L("Languages", d.langs.slice(0, 4).map((l) => l.name).join(", ")),
    null,
    L("Repos", `${d.repos} public · ★ ${d.stars} stars`), L("Followers", `${d.followers} · following ${d.following}`),
    L("Contributions", `${d.total} this year`), L("Active days", d.activeDays),
    L("Streak", `${d.streak} days · best ${d.bestStreak} days`),
  ];
  // right: synced to the same cycle. Lines type in with a caret while values
  // decode from glitch glyphs, a highlight sweeps them while locked, then they erase.
  const rx = 400, real = rows.filter(Boolean), slot = (LOCK - 0.05) / real.length;
  const GLYPHS = "█▓▒░#@%&$<>/*+=01";
  const scramble = (s) => [...s].map((c) => (c === " " ? " " : GLYPHS[Math.floor(rand() * GLYPHS.length)])).join("");
  const firstY = 92, lastY = 92 + (real.length - 1) * 24 + 10;
  let info = "", clips = "", y = firstY, n = 0;
  rows.forEach((row) => {
    if (!row) { y += 10; return; }
    const i = n++;
    const t0 = r2(0.03 + i * slot), t1 = r2(t0 + slot * 0.85), dec = r2(t1 + 0.035);
    const e0 = r2(FREE + (real.length - 1 - i) * 0.008), e1 = r2(e0 + 0.025);
    const hit = r2(LOCK + ((y - firstY) / (lastY - firstY)) * (FREE - LOCK) * 0.5); // highlight passes (down sweep)
    clips += `<clipPath id="c${i}"><rect x="${rx - 4}" y="${y - 14}" width="0" height="20"><animate attributeName="width" values="0;0;470;470;0;0" keyTimes="0;${t0};${t1};${e0};${e1};1" ${A}/></rect></clipPath>`;
    info += `<g clip-path="url(#c${i})">
      <text x="${rx}" y="${y}" class="t k" font-weight="700">${esc(row.k)}<animate attributeName="fill" values="${C.cyan};${C.pink};${C.cyan}" keyTimes="0;${hit};${r2(hit + 0.03)}" calcMode="discrete" ${A}/></text>
      <text x="${rx + 112}" y="${y}" class="t d" font-size="11">..........</text>
      <text x="${rx + 200}" y="${y}" class="t" fill="${C.cyan}" opacity="0">${esc(scramble(row.v))}<animate attributeName="opacity" values="0;1;0" keyTimes="0;${t0};${dec}" calcMode="discrete" ${A}/></text>
      <text x="${rx + 200}" y="${y}" class="t" opacity="0">${esc(row.v)}<animate attributeName="opacity" values="0;1;0" keyTimes="0;${dec};${e1}" calcMode="discrete" ${A}/><animate attributeName="fill" values="${C.text};#ffffff;${C.text}" keyTimes="0;${hit};${r2(hit + 0.03)}" calcMode="discrete" ${A}/></text></g>
      <rect x="${rx}" y="${y - 11}" width="7" height="13" fill="${C.pink}" opacity="0"><animate attributeName="x" values="${rx};${rx};${rx + 466};${rx + 466}" keyTimes="0;${t0};${t1};1" ${A}/><animate attributeName="opacity" values="0;1;0" keyTimes="0;${t0};${t1}" calcMode="discrete" ${A}/></rect>`;
    y += 24;
  });
  // highlight bar sweeping the rows while locked (down then up, like the beam)
  info += `<rect x="394" y="${firstY - 16}" width="472" height="22" rx="4" fill="${C.cyan}" fill-opacity=".1" stroke="${C.cyan}" stroke-opacity=".35" opacity="0">
    <animate attributeName="y" values="${firstY - 16};${firstY - 16};${lastY - 16};${firstY - 16};${firstY - 16}" keyTimes="0;${LOCK};${r2((LOCK + FREE) / 2)};${FREE};1" ${A}/>
    <animate attributeName="opacity" values="0;1;0" keyTimes="0;${LOCK};${FREE}" calcMode="discrete" ${A}/></rect>`;
  const promptY = Math.min(y + 18, 380);
  const prompt = (msg, color, from, to) =>
    `<text x="${rx}" y="${promptY}" class="t" opacity="0"><tspan fill="${C.green}">${esc(d.login)}@github</tspan><tspan class="d">:~$ </tspan><tspan fill="${color}">${msg}</tspan><tspan class="cur" fill="${C.pink}"> █</tspan><animate attributeName="opacity" values="0;1;0" keyTimes="0;${from};${to}" calcMode="discrete" ${A}/></text>`;
  info += prompt("scanning profile…", C.cyan, 0.001, LOCK) + prompt("scan complete ✓", C.green, LOCK, FREE) + prompt("purging cache…", C.pink, FREE, 0.999);
  const body = `
<rect x="28" y="52" width="344" height="340" rx="10" fill="${C.panel}" stroke="${C.line}"/>
<text x="44" y="72" font-size="10" font-weight="700" fill="${C.cyan}" letter-spacing="2">VISUAL.MAP</text>
<rect x="388" y="52" width="484" height="340" rx="10" fill="${C.panel}" stroke="${C.line}"/>
<text x="404" y="72" font-size="10" font-weight="700" fill="${C.cyan}" letter-spacing="2">SYSTEM.INFO</text>
<g clip-path="url(#lp)">${px}</g>${beam}${status}
<defs>${clips}</defs>${info}
<text x="${W - 24}" y="${H - 12}" text-anchor="end" font-size="10" fill="${C.dim}">auto-updated ${new Date().toISOString().slice(0, 10)}</text>`;
  const defs = `<linearGradient id="beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.cyan}" stop-opacity="0"/><stop offset=".5" stop-color="${C.cyan}" stop-opacity=".35"/><stop offset="1" stop-color="${C.cyan}" stop-opacity="0"/></linearGradient>
  <clipPath id="lp"><rect x="29" y="53" width="342" height="338" rx="10"/></clipPath>`;
  return window_(W, H, `${d.login}@github ~ $ ./profile-scan --live`, body, defs);
}

// ----------------------------------------------------- card 2: character --
const CLASSES = { TypeScript: "Paladin", JavaScript: "Rogue", Python: "Wizard", "C#": "Knight", Java: "Warrior", HTML: "Bard", CSS: "Illusionist", Go: "Ranger", Rust: "Berserker", "C++": "Artificer", Kotlin: "Monk", Swift: "Druid", PHP: "Necromancer", Dart: "Cleric" };
const stat = (x, k = 1.6) => Math.max(1, Math.min(20, 1 + Math.round(Math.log2(1 + x) * k)));

function characterCard(d) {
  const W = 900;
  const top = d.langs[0]?.name || "Code";
  const xp = d.commits + d.prs * 4 + d.reviews * 3 + d.issues * 2 + d.stars * 5 + d.followers * 5 + d.repos * 3;
  let lvl = 1; while (10 * lvl * lvl <= xp) lvl++;
  const lo = 10 * (lvl - 1) ** 2, hi = 10 * lvl * lvl, prog = (xp - lo) / (hi - lo);
  const attrs = [
    ["STR", stat(d.commits), `${d.commits} commits`],
    ["DEX", stat(d.prs), `${d.prs} pull requests`],
    ["INT", stat(d.reviews + d.issues), `${d.reviews} reviews · ${d.issues} issues`],
    ["WIS", Math.min(20, 3 + Math.floor(d.years * 3)), `${yearsLabel(d.years)} on GitHub`],
    ["CHA", stat(d.followers + d.stars * 2), `${d.followers} followers · ${d.stars} stars`],
    ["CON", stat(d.bestStreak, 2.2), `${d.bestStreak} day best streak`],
  ];
  // avatar
  let av = "";
  const ps = 180 / d.pix.length;
  d.pix.forEach((row, y) => row.forEach((col, x) => {
    if (col) av += `<rect x="${r2(52 + x * ps)}" y="${r2(76 + y * ps)}" width="${r2(ps + 0.3)}" height="${r2(ps + 0.3)}" fill="${col}"/>`;
  }));
  const avatar = `<rect x="38" y="62" width="208" height="208" rx="10" fill="#f8f5f2" stroke="${C.green}" stroke-width="3"/>
  <g>${av}<animateTransform attributeName="transform" type="translate" values="0 0;0 -3;0 0" dur="2.4s" repeatCount="indefinite"/></g>
  <text x="38" y="304" font-size="24" font-weight="800" fill="${C.text}" letter-spacing="2">${esc(d.login.toUpperCase())}</text>
  <text x="38" y="326" font-size="12" font-weight="700" fill="${C.green}" letter-spacing="1">LEVEL ${lvl} ${esc(top.toUpperCase())} ${esc((CLASSES[top] || "Adventurer").toUpperCase())}</text>
  <text x="38" y="344" font-size="11" fill="${C.dim}">class from top language · ${esc(top)}</text>`;

  let bars = `<text x="290" y="72" font-size="13" fill="${C.dim}" letter-spacing="3">ATTRIBUTES</text>`;
  attrs.forEach(([k, v, note], i) => {
    const y = 92 + i * 44;
    bars += `<text x="290" y="${y + 17}" font-size="20" font-weight="800" fill="${C.text}">${k}</text>
      <text x="348" y="${y + 17}" font-size="18" font-weight="800" fill="${C.text}">${v}</text>`;
    for (let s = 0; s < 20; s++) {
      const on = s < v, x = 390 + s * 23;
      bars += `<rect x="${x}" y="${y + 3}" width="18" height="16" rx="3" fill="#2a3346"/>`;
      if (on) bars += `<rect x="${x}" y="${y + 3}" width="18" height="16" rx="3" fill="${C.green}" style="opacity:0;transform-box:fill-box;transform-origin:center;animation:pop .25s ${r2(0.3 + i * 0.15 + s * 0.045)}s ease-out forwards"/>`;
    }
    bars += `<text x="390" y="${y + 33}" font-size="10.5" fill="${C.dim}">${esc(note)}</text>`;
  });
  const xpY = 368, xpW = 456;
  bars += `<text x="290" y="${xpY}" font-size="14" fill="${C.dim}" letter-spacing="2">XP  LV ${lvl} › ${lvl + 1}</text>
    <text x="${390 + xpW}" y="${xpY}" text-anchor="end" font-size="11" fill="${C.dim}">${xp - lo} / ${hi - lo} xp this level</text>
    <rect x="290" y="${xpY + 10}" width="${xpW + 100}" height="16" rx="5" fill="#2a3346"/>
    <rect x="290" y="${xpY + 10}" width="0" height="16" rx="5" fill="${C.gold}"><animate attributeName="width" from="0" to="${r2((xpW + 100) * prog)}" dur="1.4s" begin="1.4s" fill="freeze" calcMode="spline" keySplines=".2 .8 .2 1" keyTimes="0;1"/></rect>`;

  // quest log + inventory
  let y = 430;
  let low = `<text x="38" y="${y}" font-size="20" font-weight="800" fill="${C.green}" letter-spacing="3">QUEST LOG</text>
    <text x="38" y="${y + 22}" font-size="12" fill="${C.dim}">${d.openPRCount} open pull request${d.openPRCount === 1 ? "" : "s"} · ${d.prs} opened in the last year</text>`;
  y += 38;
  const quests = d.openPRs.length ? d.openPRs : [{ title: "No open quests — time to start something new", repo: "" }];
  quests.forEach((q, i) => {
    const t = q.title.length > 70 ? q.title.slice(0, 68) + "…" : q.title;
    low += `<g style="opacity:0;animation:rise .4s ${r2(2 + i * 0.2)}s forwards"><rect x="38" y="${y}" width="824" height="32" rx="7" fill="${C.panel}" stroke="${C.line}"/>
      <rect x="52" y="${y + 10}" width="12" height="12" rx="2" fill="none" stroke="${C.gold}" stroke-width="2"/>
      <text x="76" y="${y + 21}" font-size="12" fill="${C.text}">${esc(t)}</text>
      <text x="850" y="${y + 21}" text-anchor="end" font-size="11" fill="${C.dim}">${esc(q.repo)}</text></g>`;
    y += 40;
  });
  y += 22;
  low += `<text x="38" y="${y}" font-size="20" font-weight="800" fill="${C.green}" letter-spacing="3">INVENTORY</text>`;
  y += 16;
  const inv = d.langs.slice(0, 6);
  inv.forEach((l, i) => {
    const cx = 38 + (i % 3) * 278, cy = y + Math.floor(i / 3) * 56;
    low += `<g style="opacity:0;animation:rise .4s ${r2(2.4 + i * 0.12)}s forwards"><rect x="${cx}" y="${cy}" width="268" height="46" rx="8" fill="${C.panel}" stroke="${C.line}"/>
      <rect x="${cx + 12}" y="${cy + 9}" width="28" height="28" rx="6" fill="${l.color}"/>
      <text x="${cx + 26}" y="${cy + 28}" text-anchor="middle" font-size="11" font-weight="800" fill="#0b0f17">${esc(l.name.slice(0, 2).toUpperCase())}</text>
      <text x="${cx + 52}" y="${cy + 20}" font-size="13" font-weight="700" fill="${C.text}">${esc(l.name)}</text>
      <rect x="${cx + 52}" y="${cy + 29}" width="200" height="5" rx="2.5" fill="#2a3346"/>
      <rect x="${cx + 52}" y="${cy + 29}" width="${r2(Math.max(3, 2 * l.pct))}" height="5" rx="2.5" fill="${l.color}"/>
      <text x="${cx + 252}" y="${cy + 20}" text-anchor="end" font-size="11" fill="${C.dim}">${l.pct.toFixed(0)}%</text></g>`;
  });
  const H = y + Math.ceil(inv.length / 3) * 56 + 18;
  return window_(W, H, `${d.login}@github ~ $ ./character-sheet`, avatar + bars + low);
}

// -------------------------------------------------------- card 3: signal --
function signalCard(d) {
  const W = 900, cols = d.weeks.length, cell = 13, step = 16;
  const ox = Math.round((W - cols * step) / 2) + 1, oy = 78;
  const DUR = 26, TRAVEL = 0.9, RESET = 0.97;
  // serpentine route through every cell, row by row
  const route = [];
  for (let r = 0; r < 7; r++) for (let k = 0; k < cols; k++) route.push([r % 2 ? cols - 1 - k : k, r]);
  const center = ([c, r]) => [ox + c * step + cell / 2, oy + r * step + cell / 2];
  const N = route.length;
  const tAt = (i) => (i / (N - 1)) * TRAVEL;
  const pathD = route.map((p, i) => `${i ? "L" : "M"}${center(p).join(" ")}`).join("");

  const max = Math.max(1, ...d.weeks.flat().map((x) => x.contributionCount));
  const shade = (n) => (n === 0 ? "#151c2a" : ["#0e4429", "#006d32", "#26a641", "#39d353"][Math.min(3, Math.floor((n / max) * 3.999))]);
  let cells = "", fx = "";
  const eaten = [];
  route.forEach(([c, r], i) => {
    const day = d.weeks[c]?.[r];
    if (!day) return;
    const x = ox + c * step, y = oy + r * step;
    cells += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="3" fill="#151c2a"/>`;
    if (day.contributionCount > 0) {
      const t = tAt(i);
      eaten.push({ t, n: day.contributionCount });
      cells += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="3" fill="${shade(day.contributionCount)}"><animate attributeName="opacity" values="1;1;0;0;1" keyTimes="0;${r2(t)};${r2(t + 0.004)};${RESET};1" dur="${DUR}s" repeatCount="indefinite"/></rect>`;
      const [cx, cy] = center([c, r]);
      fx += `<circle cx="${cx}" cy="${cy}" r="0" fill="none" stroke="${C.pink2}" stroke-width="2"><animate attributeName="r" values="0;0;14;14" keyTimes="0;${r2(t)};${r2(Math.min(t + 0.02, 0.99))};1" dur="${DUR}s" repeatCount="indefinite"/><animate attributeName="opacity" values="0;0;1;0;0" keyTimes="0;${r2(t)};${r2(t + 0.001)};${r2(Math.min(t + 0.02, 0.99))};1" dur="${DUR}s" repeatCount="indefinite"/></circle>
        <text x="${cx}" y="${cy - 8}" text-anchor="middle" font-size="10" font-weight="800" fill="${C.gold}" opacity="0">+${day.contributionCount}<animate attributeName="opacity" values="0;0;1;0;0" keyTimes="0;${r2(t)};${r2(t + 0.001)};${r2(Math.min(t + 0.03, 0.99))};1" dur="${DUR}s" repeatCount="indefinite"/><animateTransform attributeName="transform" type="translate" values="0 0;0 0;0 -14;0 -14" keyTimes="0;${r2(t)};${r2(Math.min(t + 0.03, 0.99))};1" dur="${DUR}s" repeatCount="indefinite"/></text>`;
    }
  });

  // live score counter
  let score = "", sum = 0;
  const marks = [{ t: 0, v: 0 }, ...eaten.map((e) => ({ t: e.t, v: (sum += e.n) }))];
  marks.forEach((m, i) => {
    const a = m.t, b = i + 1 < marks.length ? marks[i + 1].t : RESET;
    const vals = a === 0 ? `1;0;${i + 1 < marks.length ? 0 : 1}` : `0;1;0`;
    const kt = a === 0 ? `0;${r2(b)};${RESET}` : `0;${r2(a)};${r2(b)}`;
    score += `<text x="${W - 30}" y="62" text-anchor="end" font-size="13" font-weight="800" fill="${C.gold}" letter-spacing="2" opacity="${a === 0 ? 1 : 0}">SCORE ${String(m.v).padStart(4, "0")}<animate attributeName="opacity" values="${vals}" keyTimes="${kt}" calcMode="discrete" dur="${DUR}s" repeatCount="indefinite"/></text>`;
  });

  // the mosquito: flips to face its direction on each row
  const flipVals = [], flipTimes = [];
  for (let r = 0; r < 7; r++) { flipVals.push(r % 2 ? "-1 1" : "1 1"); flipTimes.push(r2(tAt(r * cols))); }
  flipTimes[0] = 0;
  const bug = `<g>
    <animateMotion path="${pathD}" dur="${DUR}s" repeatCount="indefinite" keyPoints="0;1;1" keyTimes="0;${TRAVEL};1" calcMode="linear"/>
    <animate attributeName="opacity" values="1;1;0;0;1" keyTimes="0;${TRAVEL};${r2(TRAVEL + 0.01)};${RESET};1" dur="${DUR}s" repeatCount="indefinite"/>
    <g><animateTransform attributeName="transform" type="scale" values="${flipVals.join(";")}" keyTimes="${flipTimes.join(";")}" calcMode="discrete" dur="${DUR}s" repeatCount="indefinite"/>
      <circle r="16" fill="${C.pink}" opacity=".18"><animate attributeName="r" values="13;18;13" dur=".8s" repeatCount="indefinite"/></circle>
      <line x1="-22" y1="-3" x2="-11" y2="-3" stroke="${C.cyan}" stroke-width="2" stroke-linecap="round" opacity=".7"/><line x1="-26" y1="3" x2="-12" y2="3" stroke="${C.cyan}" stroke-width="2" stroke-linecap="round" opacity=".45"/>
      <g fill="#bae6fd" fill-opacity=".75" stroke="${C.cyan}" stroke-width="1">
        <ellipse cx="-2" cy="-9" rx="5" ry="9" transform="rotate(-30 -2 -9)"><animate attributeName="ry" values="9;3;9" dur=".12s" repeatCount="indefinite"/></ellipse>
        <ellipse cx="3" cy="-9" rx="4" ry="8" transform="rotate(20 3 -9)"><animate attributeName="ry" values="3;8;3" dur=".12s" repeatCount="indefinite"/></ellipse>
      </g>
      <g stroke="#1e293b" stroke-width="1.2" stroke-linecap="round"><path d="M-3 4l-5 7M1 5l-2 8M4 4l4 7"/></g>
      <ellipse cx="-4" cy="1" rx="8" ry="4.5" fill="${C.pink}"/>
      <path d="M-11 1h3M-9 -1v4" stroke="${C.pink2}" stroke-width="1.5"/>
      <circle cx="6" cy="-1" r="5" fill="${C.pink2}"/><circle cx="7.5" cy="-2" r="1.6" fill="#0b0f17"/>
      <line x1="10" y1="0" x2="18" y2="2" stroke="${C.pink2}" stroke-width="1.5" stroke-linecap="round"/>
    </g></g>`;

  const tiles = [["CONTRIBUTIONS", d.total], ["STREAK", `${d.streak} DAYS`], ["BEST STREAK", `${d.bestStreak} DAYS`], ["ACTIVE DAYS", d.activeDays]];
  let tl = "";
  tiles.forEach(([k, v], i) => {
    const x = 30 + i * 212;
    tl += `<g style="opacity:0;animation:rise .5s ${r2(0.3 + i * 0.15)}s forwards"><rect x="${x}" y="212" width="200" height="70" rx="10" fill="${C.panel}" stroke="${C.line}"/>
      <text x="${x + 16}" y="236" font-size="10" fill="${C.dim}" letter-spacing="2">${k}</text>
      <text x="${x + 16}" y="266" font-size="22" font-weight="800" fill="${C.text}">${esc(v)}</text></g>`;
  });
  let pu = `<text x="30" y="318" font-size="11" fill="${C.dim}" letter-spacing="2">POWER-UPS</text>`;
  d.langs.slice(0, 4).forEach((l, i) => {
    const x = 130 + i * 170;
    pu += `<rect x="${x}" y="300" width="158" height="28" rx="14" fill="${l.color}" fill-opacity=".12" stroke="${l.color}"/>
      <circle cx="${x + 16}" cy="314" r="6" fill="${l.color}"><animate attributeName="r" values="5;7;5" dur="${1.4 + i * 0.3}s" repeatCount="indefinite"/></circle>
      <text x="${x + 30}" y="318" font-size="12" font-weight="700" fill="${C.text}">${esc(l.name)}</text>`;
  });
  const body = `
<text x="30" y="62" font-size="13" font-weight="800" fill="${C.cyan}" letter-spacing="3">SIGNAL RUN · @${esc(d.login.toUpperCase())}</text>
${score}
<text x="${W - 30}" y="44" text-anchor="end" font-size="0">.</text>
${cells}${fx}${bug}${tl}${pu}
<text x="30" y="356" font-size="11" fill="${C.dim}">a hungry mosquito flies my real contribution grid and eats every busy day · hi-score ${d.total}</text>`;
  return window_(W, 372, `${d.login}@github ~ $ ./signal-run --play`, body);
}

// ---------------------------------------------------------------- main ----
const data = await loadData(LOGIN);
data.pix = await avatarGrid(LOGIN, 20);
await mkdir("dashboard", { recursive: true });
await writeFile("dashboard/scan.svg", scanCard(data));
await writeFile("dashboard/character.svg", characterCard(data));
await writeFile("dashboard/signal-run.svg", signalCard(data));
console.log(`Generated cards for ${data.login}: ${data.total} contributions, ${data.repos} repos, streak ${data.streak}/${data.bestStreak}`);
