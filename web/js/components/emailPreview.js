// Instant email preview: mirrors vfex/emailer.py build_html() so edits show immediately.
// (The "Exact render" option fetches the real server-built HTML with the matplotlib charts.)
import { esc } from "../lib/dom.js";
import { cents, compact, int, longDate, mediumDate, pct } from "../lib/format.js";
import { headline, stats } from "../lib/metrics.js";
import { dailyCap } from "./volumeChart.js";

const NAVY = "#002F6C", NAVY_2 = "#1F4E79", STEEL = "#2E75B6", RED = "#C00000";
const PALE = "#DDEBF7", PEACH = "#F8CBAD", UP = "#00B050", DOWN = "#C00000";
const FONT = "Calibri,'Segoe UI',Arial,sans-serif";
const color = (v) => (v > 0 ? UP : v < 0 ? DOWN : NAVY);

export function renderSubject(template, k, company) {
  const values = {
    company: company.toUpperCase(), date: mediumDate(k.asOf), price: cents(k.price),
    change_pct: pct(k.pct).replace("−", "-"), change: k.change == null ? "n/a" : `${k.change >= 0 ? "+" : ""}${k.change.toFixed(2)}`,
    volume: int(k.volume),
  };
  return String(template || "").replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => values[key] ?? m);
}

function band(text, bg, { size = 12, italic = false, align = "left", pad = "6px 10px", bold = true } = {}) {
  return `<tr><td style="background:${bg};color:#fff;font-family:${FONT};font-size:${size}px;padding:${pad};text-align:${align};font-weight:${bold ? "bold" : "normal"};font-style:${italic ? "italic" : "normal"}">${text}</td></tr>`;
}
function metric(label, value, bg, valueColor = NAVY) {
  return `<tr><td style="background:${bg};color:#fff;font-family:${FONT};font-size:7px;line-height:11px;font-weight:bold;text-align:center;text-transform:uppercase">${esc(label)}</td></tr>` +
    `<tr><td style="background:#fff;color:${valueColor};font-family:${FONT};font-size:17px;line-height:25px;font-weight:bold;text-align:center">${esc(value)}</td></tr>`;
}
function statRow(label, value, stripe, valueStyle) {
  const cell = `background:${stripe || "#fff"};font-family:${FONT};font-size:11px;padding:5px 10px;border-bottom:1px solid #e6e6e6;`;
  return `<tr><td style="${cell}color:#404040">${esc(label)}</td><td style="${cell}${valueStyle}">${esc(value)}</td></tr>`;
}

function priceSvg(days, target, w = 587, hgt = 228) {
  const m = { t: 14, r: 12, b: 24, l: 34 }, pw = w - m.l - m.r, ph = hgt - m.t - m.b, n = days.length;
  const x = (i) => m.l + (n > 1 ? (i / (n - 1)) * pw : pw / 2), y = (v) => m.t + ph - (v / 35) * ph;
  const grid = [0, 5, 10, 15, 20, 25, 30, 35].map((v) =>
    `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(v)}" y2="${y(v)}" stroke="#e5e5e5"/><text x="${m.l - 5}" y="${y(v) + 3}" font-size="8" text-anchor="end" fill="#595959">${v.toFixed(2)}</text>`).join("");
  const path = days.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.price).toFixed(1)}`).join("");
  // Evenly spaced date labels that always end on the last trading date (same rule as the email PNG).
  const step = Math.max(1, Math.ceil(n / 9));
  const idx = [];
  for (let i = 0; i < n; i += step) idx.push(i);
  if (n && idx.at(-1) !== n - 1) {
    if (idx.length > 1 && n - 1 - idx.at(-1) < step / 2) idx.pop();
    idx.push(n - 1);
  }
  const labels = idx.map((i) => {
    const anchor = i === n - 1 && n > 1 ? "end" : i === 0 ? "start" : "middle";
    return `<text x="${x(i)}" y="${m.t + ph + 14}" font-size="8" text-anchor="${anchor}" fill="#595959">${esc(mediumDate(days[i].date).slice(0, 6))}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}" style="display:block;font-family:Segoe UI,Arial">
    <text x="${w / 2}" y="10" font-size="9" font-weight="bold" font-style="italic" text-anchor="middle" fill="${NAVY}">INFRACO SHARE PRICE TREND | US$ CENTS</text>
    ${grid}<line x1="${m.l}" x2="${m.l + pw}" y1="${y(target)}" y2="${y(target)}" stroke="${RED}" stroke-dasharray="5 3" stroke-width="1.4"/>
    <path d="${path}" fill="none" stroke="#1F2D3D" stroke-width="1.5"/>${labels}</svg>`;
}

function volumeSvg(days, w = 898, hgt = 250) {
  const m = { t: 22, r: 12, b: 22, l: 50 }, pw = w - m.l - m.r, ph = hgt - m.t - m.b, n = days.length;
  const cap = dailyCap(days), slot = pw / n, bw = Math.max(1, slot - 1);
  const y = (v) => m.t + ph - (Math.min(v, cap) / cap) * ph;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * cap);
  const grid = ticks.map((v) => `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(v)}" y2="${y(v)}" stroke="#e5e5e5"/><text x="${m.l - 5}" y="${y(v) + 3}" font-size="8" text-anchor="end" fill="#595959">${compact(v)}</text>`).join("");
  const bars = days.map((d, i) => (d.volume ? `<rect x="${(m.l + i * slot).toFixed(1)}" y="${y(d.volume).toFixed(1)}" width="${bw.toFixed(1)}" height="${(m.t + ph - y(d.volume)).toFixed(1)}" fill="${RED}"/>` : "")).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}" style="display:block;font-family:Segoe UI,Arial">
    <text x="${w / 2}" y="13" font-size="10" font-weight="bold" text-anchor="middle" fill="${RED}">TRADING VOLUMES</text>${grid}${bars}</svg>`;
}

export function buildPreviewHtml({ days, target, company, email }) {
  const k = headline(days, target), st = stats(days);
  const name = esc(company.toUpperCase());
  const today = new Date();
  const reportDate = `${String(today.getDate()).padStart(2, "0")}&nbsp; ${today.toLocaleString("en-GB", { month: "long" })} ${today.getFullYear()}`;
  const metrics = [
    metric("Current Price (US¢)", cents(k.price), STEEL),
    metric("Daily % Change", pct(k.pct), NAVY_2, color(k.pct)),
    metric("Volume Traded", int(k.volume), STEEL),
    metric("MTD Volume Traded", int(k.mtd), STEEL),
    metric("YTD Volume Traded", int(k.ytd), STEEL),
    metric("30-Day High (US¢)", cents(k.high), NAVY_2, UP),
    metric("30-Day Low (US¢)", cents(k.low), RED, DOWN),
    metric("Period Return", pct(k.periodReturn), NAVY, color(k.periodReturn)),
  ].join("");
  const sum = [["Average Price (US¢)", cents(st.average)], ["Median Price (US¢)", cents(st.median)],
    ["Standard Deviation", cents(st.stdDev)], ["Price Range (US¢)", cents(st.range)],
    ["Volatility (%)", `${(st.volatility * 100).toFixed(2)}%`], ["Trading Days", int(st.tradingDays)]]
    .map(([l, v], i) => statRow(l, v, i % 2 ? null : PALE, `color:${NAVY};font-weight:bold;text-align:right`)).join("");
  const vol = [["Total Volume Traded(YTD)", int(k.ytd)], ["Average Daily Volume", int(st.avgDailyVolume)],
    ["Highest Volume Day", int(st.highestVolume)], ["Lowest Volume Day", int(st.lowestVolume)],
    ["Total Value Traded (US¢)", int(st.totalValue)], ["Avg Daily Value (US¢)", int(st.avgDailyValue)]]
    .map(([l, v], i) => statRow(l, v, i % 2 ? null : PEACH, `color:${RED};font-weight:bold;text-align:center`)).join("");
  const charts = email.includeCharts !== false;
  const noChart = (alt) => `<div style="font-family:${FONT};font-size:11px;color:#808080;padding:20px">${alt} not included (charts switched off)</div>`;
  const attachments = [email.attachExcel && "Full Excel dashboard attached", email.attachCsv && "CSV data attached"].filter(Boolean).join(" · ");

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;background:#fff}</style></head><body>
<table role="presentation" width="900" cellpadding="0" cellspacing="0" style="width:900px;border-collapse:collapse">
${band(`${name}&nbsp; | &nbsp;SHARE PRICE DASHBOARD`, NAVY, { size: 20, pad: "9px 10px" })}
${band(`Reporting Date: ${reportDate} &nbsp;•&nbsp; Listed on the Victoria Falls Stock Exchange &nbsp;•&nbsp; Currency: US$ Cents`, RED, { size: 10, italic: true, bold: false, pad: "7px 10px" })}
<tr><td style="height:8px"></td></tr>
<tr><td><table role="presentation" width="900" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
  <td width="305" valign="top" style="border:1px solid ${NAVY}"><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    ${band("KEY METRICS", NAVY, { size: 10, align: "center", pad: "3px" })}${metrics}</table></td>
  <td width="4"></td>
  <td width="591" valign="top" style="border:1px solid #d9d9d9"><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    ${band(`SHARE PRICE TREND &nbsp;•&nbsp; ${esc(longDate(k.firstDate))} — ${esc(longDate(k.asOf))}`, NAVY_2, { size: 10, align: "center", pad: "3px" })}
    <tr><td style="padding:2px 2px 0">${charts ? priceSvg(days, target) : noChart("Share price chart")}</td></tr></table></td>
</tr></table></td></tr>
<tr><td style="height:14px"></td></tr>
<tr><td><table role="presentation" width="900" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
  <td width="440" valign="top"><table width="440" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    <tr><td colspan="2" style="background:${NAVY};color:#fff;font-family:${FONT};font-size:11px;font-weight:bold;padding:6px 10px">SUMMARY STATISTICS</td></tr>${sum}</table></td>
  <td width="460" valign="top"><table width="460" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    <tr><td colspan="2" style="background:${RED};color:#fff;font-family:${FONT};font-size:11px;font-weight:bold;padding:6px 10px;text-align:center">VOLUME ANALYSIS</td></tr>${vol}</table></td>
</tr></table></td></tr>
<tr><td style="height:12px"></td></tr>
${band(`${name} Share Price Dashboard &nbsp;•&nbsp; VFEX Platform`, NAVY, { size: 8, italic: true, bold: false, align: "center", pad: "7px" })}
<tr><td style="height:12px"></td></tr>
${band("TRADING VOLUME ANALYSIS &nbsp;•&nbsp; Daily Shares Traded", RED, { size: 11, align: "center", pad: "7px" })}
<tr><td style="padding:6px 0;border-left:1px solid #d9d9d9;border-right:1px solid #d9d9d9">${charts ? volumeSvg(days) : noChart("Volume chart")}</td></tr>
${band(`© ${name} ${today.getFullYear()} &nbsp;•&nbsp; Generated automatically${attachments ? ` &nbsp;•&nbsp; ${attachments}` : ""}`, NAVY, { size: 8, italic: true, bold: false, align: "center", pad: "7px" })}
</table></body></html>`;
}
