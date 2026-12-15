#!/usr/bin/env node
/* global console, process */
/**
 * geo-dynamics build.mjs — рендерит отчёт «Динамика видимости в ИИ»
 * из dynamics.json в самодостаточный HTML (A4, print-ready).
 *
 * usage: node build.mjs <dynamics.json> <report.html>
 */
import fs from 'node:fs';
import monitoring from './monitoring.cjs';
import { URL } from 'node:url';

const [, , jsonPath, outPath] = process.argv;
if (!jsonPath || !outPath) {
  console.error('usage: node build.mjs <dynamics.json> <report.html>');
  process.exit(1);
}
const d = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
if (!d || typeof d !== 'object' || Array.isArray(d) ||
    typeof d.brand?.name !== 'string' || !d.brand.name.trim() ||
    typeof d.hero?.title !== 'string' || !Array.isArray(d.hero?.kpis) ||
    !Array.isArray(d.conclusions?.items) || !d.conclusions.items.length) {
  console.error('Expected brand.name, hero.title, hero.kpis[], conclusions.items[] (non-empty).');
  process.exit(1);
}


const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
// **жирный** → <b>
// **жирный** и *курсив* (двойные звёздочки съедаются первыми, так что одиночные
// остаются только у настоящего курсива — иначе они утекали в текст как есть)
const md = (s) =>
  esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>');
const tone = (t) => (t === 'pos' ? 'pos' : t === 'neg' ? 'neg' : 'mut');

const metricChange = (pair) => {
  if (!Array.isArray(pair) || pair.length !== 2 || pair.some(v => v == null || v === '')) return null;
  const values = pair.map(v => Number.parseFloat(String(v).replace(',', '.')));
  return values.every(Number.isFinite) ? values[1] - values[0] : null;
};
const coverageChange = (r) => {
  if (metricChange(r.reach) == null) return null;
  const bases = r._coverage_bases;
  if (Array.isArray(bases) && bases.length === 2 && bases.every(n => Number.isFinite(n) && n > 0)) {
    const counts = (r.mentions || []).map(v => Number.parseFloat(String(v).replace(',', '.')));
    if (counts.length === 2 && counts.every(Number.isFinite)) return 100 * (counts[1] / bases[1] - counts[0] / bases[0]);
  }
  const counts = (r.mentions || []).map(v => String(v).match(/^(\d+)\s+из\s+(\d+)/));
  if (counts.length === 2 && counts.every(m => m && Number(m[2]) > 0))
    return 100 * (Number(counts[1][1]) / Number(counts[1][2]) - Number(counts[0][1]) / Number(counts[0][2]));
  return metricChange(r.reach);
};
const changeDir = (v) => v == null || Math.abs(v) < 1e-9 ? 'mut' : v < 0 ? 'neg' : 'pos';
const deltaText = (v) => v == null ? '—' : `${v < -1e-9 ? '−' : v > 1e-9 ? '+' : ''}${Math.abs(v).toFixed(1).replace('.', ',')} пп`;

// Пара «до → после»; before:null/'' — режим «первый замер», рендерится одно значение
const pairHtml = (pair) =>
  pair[0] == null || pair[0] === ''
    ? `<b${String(pair[1] ?? '').length > 12 ? ' class="val-long"' : ''}>${esc(pair[1])}</b>`
    : `<span class="before">${esc(pair[0])}</span><span class="arr-g"> → </span><b>${esc(pair[1])}</b>`;

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

/* ---------- фрагменты ---------- */

function safeUrl(value) {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function logoHtml() {
  const b = d.brand || {};
  const mark = safeUrl(b.logo_url)
    ? `<img class="logo-img" src="${esc(safeUrl(b.logo_url))}" alt="">`
    : `<span class="logo-dot">${esc((b.name || '?').trim()[0] || '?')}</span>`;
  return `<div class="logo">${mark}<span>${esc(b.name || '')}</span></div>`;
}

function header() {
  const label = d.comparison_label || d.report_date_label || '';
  return `<div class="hdr">${logoHtml()}<div class="hdr-date">${esc(label)}</div></div>`;
}

function kpiStrip(kpis) {
  kpis = [...(kpis || [])].sort((a, b) => Number(/ОХВАТ/.test(b.label)) - Number(/ОХВАТ/.test(a.label)));
  kpis = kpis.map(k => /SOV|VOICE|ДОЛЯ ГОЛОСА/i.test(k.label) ? {...k, tone:'mut', value_tone:'mut'} : k);
  const cells = (kpis || [])
    .map(
      (k) => `
    <div class="kpi">
      <div class="kpi-v${String(k.value ?? '').length > 9 ? ' kpi-v-sm' : ''} ${k.value_tone === 'pos' ? 'pos' : k.value_tone === 'neg' ? 'neg' : ''}">${md(k.value)}</div>
      <div class="cap">${esc(k.label)}</div>
      <div class="kpi-n ${tone(k.tone)}">${md(k.note)}</div>
    </div>`
    )
    .join('');
  return `<div class="strip kpis" style="grid-template-columns:repeat(${(kpis || []).length},1fr)">${cells}</div>`;
}

function summaryBlock(s) {
  if (!s) return '';
  const tiles = [...(s.tiles || [])].sort((a, b) => Number(/ОХВАТ/.test(b.label)) - Number(/ОХВАТ/.test(a.label)))
    .map(t => /SOV|VOICE|ДОЛЯ ГОЛОСА/i.test(t.label) ? {...t, tone:'mut'} : t)
    .map(
      (t) => `
    <div class="tile">
      <div class="tile-ba">${pairHtml([t.before, t.after])}</div>
      <div class="cap">${esc(t.label)}</div>
      <div class="tile-n ${tone(t.tone)}">${md(t.note)}</div>
    </div>`
    )
    .join('');
  return `
  <div class="eyebrow">${esc(s.eyebrow || 'СВОДКА')}</div>
  <h2>${md(s.title)}</h2>
  <p class="sublead">${md(s.lead || '')}</p>
  <div class="strip tiles" style="grid-template-columns:repeat(${(s.tiles || []).length},1fr)">${tiles}</div>`;
}

function pairCell(pair, cls) {
  return `<td class="num ${cls}">${pairHtml(pair)}</td>`;
}

// Возвращает МАССИВ страниц: длинные таблицы (>8 строк) разбиваются,
// шапка секции — на первой странице, заметки — на последней.
function dynamicsTablePages(p, entityLabel, defaultEyebrow) {
  // Кластер может содержать лидера по числу ответов с упоминанием. Рисуем его
  // второй строкой с теми же тремя метриками и сохраняем пару при пагинации.
  const hasClusterLeaders = entityLabel === 'КЛАСТЕР' && (p.rows || []).some((r) => r.leader);
  const tableRows = hasClusterLeaders
    ? (p.rows || []).flatMap((r) => r.leader
      ? [r, {
          name: `Лидер: ${r.leader.name}`,
          sublabel: r.leader.sublabel || '',
          _coverage_bases: r.leader._coverage_bases || r._coverage_bases,
          sov: r.leader.sov,
          reach: r.leader.reach,
          mentions: r.leader.mentions,
          delta: r.leader.delta ?? '—',
          dir: r.leader.dir || 'mut',
          is_prompt: true,
        }]
      : [r])
    : (p.rows || []);
  // Оценка видимости всегда определяется охватом, даже если передан старый dir по SoV.
  // Нестандартные таблицы с другими метриками сохраняют собственную схему.
  const cols = p.cols || ['SHARE OF VOICE', 'ОХВАТ ОТВЕТОВ', 'УПОМИНАНИЯ'];
  const coverageTable = /SOV|VOICE|ДОЛЯ ГОЛОСА/i.test(cols[0]) && /ОХВАТ/i.test(cols[1]);
  const order = coverageTable ? ['reach', 'sov', 'mentions'] : ['sov', 'reach', 'mentions'];
  const orderedCols = coverageTable ? [cols[1], cols[0], cols[2]] : cols;
  const snapshot = coverageTable
    ? tableRows.every(r => coverageChange(r) == null)
    : tableRows.every(r => r.delta === '—' || r.delta == null);
  const rowHtml = (r) => {
    const change = coverageChange(r);
    const dir = coverageTable ? changeDir(change) : r.dir;
    const wash = dir === 'pos' ? 'wash-pos' : dir === 'neg' ? 'wash-neg' : 'wash-gray';
    const delta = coverageTable ? deltaText(change) : r.delta;
    const arrow = dir === 'neg' ? '▼ ' : dir === 'pos' ? '▲ ' : '';
    return `<tr${r.is_brand ? ' class="brand-row"' : r.is_prompt ? ' class="prompt-row"' : ''}>
      <td class="name-cell"><div class="row-name">${esc(r.name)}</div><div class="row-sub">${esc(r.sublabel || '')}</div></td>
      ${order.map(key => pairCell(r[key], coverageTable ? `coverage-metric ${key === 'sov' ? 'wash-gray' : wash}` : (r.is_brand ? 'wash-brand' : wash))).join('')}
      ${snapshot ? '' : `<td class="num delta ${tone(dir)} ${coverageTable ? 'coverage-metric ' : ''}${wash}">${arrow}${esc(delta ?? '—')}</td>`}
    </tr>`;
  };
  entityLabel = p.entity_label || entityLabel;
  const deltaCol = coverageTable ? 'Δ ОХВАТА' : (p.delta_col || 'Δ');
  const thead = `<thead><tr>
      <th>${esc(entityLabel)}</th>${orderedCols.map((c) => `<th class="num">${esc(c)}</th>`).join('')}${snapshot ? '' : `<th class="num">${esc(deltaCol)}</th>`}
    </tr></thead>`;
  const limit = Math.max(1, Math.min(hasClusterLeaders ? 12 : 10, Number(p.per_page) || (hasClusterLeaders ? 12 : 10)));
  const parts = [];
  if (entityLabel === 'КЛАСТЕР' || p.adaptive_height) {
    // Полные названия: высота строки определяется переносами, а не порогом базы.
    let rows = [], mm = 0;
    const cap = () => parts.length ? 205 : (hasClusterLeaders ? 185 : 165);
    const heightOf = (r) => Math.max(15, Math.ceil(String(r.name || '').length / 16) * 5.4
      + Math.ceil(String(r.sublabel || '').length / 22) * 4 + 9
      + (p.visibility_first && (Math.abs(metricChange(r.reach) ?? 0) > 0.049 || Math.abs(metricChange(r.mentions) ?? 0) > 0.049) ? 5 : 0));
    for (const [idx, r] of tableRows.entries()) {
      const height = heightOf(r);
      if (height > 205) throw new Error('clusters: full row exceeds one page; use a wider detail layout');
      const next = tableRows[idx + 1];
      const groupStart = !r.is_prompt && next?.is_prompt;
      const keepWithNext = groupStart ? heightOf(next) : 0;
      if (rows.length && (rows.length >= limit || mm + height + keepWithNext > cap())) { parts.push(rows); rows = []; mm = 0; }
      rows.push(r); mm += height;
    }
    if (rows.length) parts.push(rows);
  } else parts.push(...chunk(tableRows, limit));
  // Таблицы на 9+ строк не оставляют места заметкам под собой (страница обрезает
  // лишнее по overflow:hidden) — поджимаем вертикальные отступы строк.
  const dense = tableRows.length > 8 ? ' dense' : '';
  return parts.map((rows, i) => {
    const head =
      i === 0
        ? `<div class="eyebrow">${esc(p.eyebrow || defaultEyebrow)}</div>
           <h2>${md(p.title)}</h2>
           <p class="sublead">${md(p.lead || '')}</p>`
        : '';
    const notes =
      i === parts.length - 1 && (p.notes || []).length
        ? `<div class="notes">${notesList(p.notes, 'small')}</div>`
        : '';
    return `${head}<table class="${dense.trim()}">${thead}<tbody>${rows.map(rowHtml).join('')}</tbody></table>${notes}`;
  });
}

// Полное приложение: исходный текст каждого промпта и все метрики без сокращений.
function promptDetailPages(p) {
  const rows = p.rows || [], seen = new Set();
  const maxCards = Math.max(1, Math.min(5, Number(p.per_page) || 5));
  const lineCount = (text, width) => String(text || '').split('\n').reduce((sum, line) => {
    let n = 1, used = 0;
    for (const word of line.split(/\s+/)) {
      if (used && used + word.length + 1 > width) { n++; used = 0; }
      n += Math.floor(word.length / width); used += word.length % width + 1;
    }
    return sum + n;
  }, 0);
  const batches = []; let batch = [], mm = 0;
  for (const r of rows) {
    if (!r._entity_id || seen.has(r._entity_id) || !String(r.name || '').trim())
      throw new Error('prompt_details: unique prompt UUID and full text required');
    seen.add(r._entity_id);
    for (const k of ['sov', 'reach', 'mentions'])
      if (!Array.isArray(r[k]) || r[k].length !== 2) throw new Error(`prompt_details: pair ${k} required`);
    const h = 32 + lineCount(r.name, 80) * 5.8 + lineCount(r.sublabel, 92) * 4.5;
    if (h > 230) throw new Error(`prompt_details: prompt ${r._entity_id} exceeds a full page; preserve text and use dedicated continuation`);
    const cap = batches.length ? 220 : 185;
    if (batch.length && (batch.length >= maxCards || mm + h > cap)) {
      batches.push(batch); batch = []; mm = 0;
    }
    batch.push(r); mm += h;
  }
  if (batch.length) batches.push(batch);
  return batches.map((items, i) => {
    const head = `<div class="eyebrow">${esc(p.eyebrow || 'ПОЛНЫЙ СПИСОК ПРОМПТОВ')}${i ? ' · ПРОДОЛЖЕНИЕ' : ''}</div>
      <h2>${md(p.title || 'Динамика по каждому промпту')}</h2>
      ${i === 0 ? `<p class="sublead">${md(p.lead || 'Все промпты исходного набора, включая нулевые базы. В каждой паре: предыдущий → текущий замер.')}</p>` : ''}`;
    return head + items.map(r => `<div class="card prompt-detail" data-prompt-id="${esc(r._entity_id)}">
      <div class="prompt-full">${esc(r.name)}</div><div class="prompt-sub">${esc(r.sublabel || '')}</div>
      <div class="prompt-metrics">
       <div><div class="cap">ОХВАТ ОТВЕТОВ</div>${pairHtml(r.reach)}</div>
       <div><div class="cap">ДОЛЯ ГОЛОСА</div>${pairHtml(r.sov)}</div>
       <div><div class="cap">УПОМИНАНИЯ</div>${pairHtml(r.mentions)}</div>
       <div><div class="cap">Δ ОХВАТА</div><b class="${changeDir(coverageChange(r))}">${esc(deltaText(coverageChange(r)))}</b></div>
      </div></div>`).join('');
  });
}

function driverCard(c) {
  const reachStat = (c.stats || []).find(s => /^ОХВАТ$/i.test(s.label));
  if (reachStat && String(reachStat.value).includes('→')) {
    const change = Array.isArray(c.reach) ? coverageChange(c) : metricChange(String(reachStat.value).split('→')); 
    c = {...c, dir:changeDir(change), badge:changeDir(change) === 'mut' ? 'БЕЗ ИЗМЕНЕНИЙ' : deltaText(change)};
  }
  const stats = (c.stats || [])
    .map((s) => `<span class="stat"><span class="stat-l">${esc(s.label)}</span> <b>${esc(s.value)}</b></span>`)
    .join('');
  const quality = c.quality_levels ? competitorCardQuality(c.quality_levels) : '';
  return `
  <div class="card">
    <div class="card-head">
      <div class="card-title">${esc(c.name)}</div>
      <div class="badge ${tone(c.dir)}">${esc(c.badge)}</div>
    </div>
    <p class="card-text">${md(c.text)}</p>
    ${quality}
    <div class="stats">${stats}</div>
  </div>`;
}

function moversPage(m) {
  const group = (grp, cls) => {
    if (!grp || !(grp.items || []).length) return '';
    const items = grp.items
      .map(
        (i) => `<div class="mv-item"><div class="mv-text">${md(i.text)}</div><div class="mv-sub">${esc(i.sub || '')}</div></div>`
      )
      .join('');
    return `<div class="mv ${cls}"><div class="mv-head ${cls === 'mv-pos' ? 'pos' : 'neg'}">${esc(grp.label)}</div>${items}</div>`;
  };
  const notes = (m.notes || []).length ? `<div class="notes">${notesList(m.notes, 'small')}</div>` : '';
  // Оценка высоты (мм). Win + loss + заметки часто не влезают на A4, а страница
  // режет лишнее по overflow:hidden — тогда зона провала уходит на продолжение.
  const estL = (txt, cpl) => Math.max(1, Math.ceil(String(txt || '').replace(/\*\*/g, '').length / cpl));
  const grpMm = (g) =>
    !g || !(g.items || []).length ? 0 : 21 + g.items.reduce((mm, i) => mm + 10 + estL(i.text, 62) * 5.1, 0);
  const headMm = 26.5 + estL(m.lead, 92) * 5.5;
  const notesMm = (m.notes || []).length ? 8 + m.notes.reduce((mm, n) => mm + estL(n, 88) * 5.4 + 5, 0) : 0;
  const winHtml = group(m.win, 'mv-pos');
  const lossHtml = group(m.loss, 'mv-neg');
  const head = `
  <div class="eyebrow">${esc(m.eyebrow || 'ЗАПРОСЫ')}</div>
  <h2>${md(m.title)}</h2>
  <p class="sublead">${md(m.lead || '')}</p>`;

  if (headMm + grpMm(m.win) + grpMm(m.loss) + notesMm <= 266.8)
    return [`${head}${winHtml}${lossHtml}${notes}`];

  return [
    `${head}${winHtml}`,
    `<div class="eyebrow">${esc(m.eyebrow || 'ЗАПРОСЫ')} · ПРОДОЛЖЕНИЕ</div>${lossHtml}${notes}`,
  ];
}

// Единая лестница качества присутствия из раздела «Восприятие бренда».
// Уровни взаимоисключающие; частота упоминаний сама по себе не задаёт уровень.
const PRESENCE_LEVELS = [
  { key: 'mention', label: 'Упоминание', color: '#6b7280',
    meaning: 'Бренд назван без аргументов или сравнения.' },
  { key: 'alternative', label: 'Вторичная альтернатива', color: '#eba63b',
    meaning: 'Назван слабее конкурента, с негативом либо выбор ушёл другому.' },
  { key: 'argued', label: 'С аргументами', color: '#4f7deb',
    meaning: 'Есть конкретные причины выбрать бренд или условная рекомендация.' },
  { key: 'primary', label: 'Основная рекомендация', color: '#5eb5a3',
    meaning: 'ИИ прямо называет бренд своим выбором.' },
  { key: 'leader', label: 'Эталон', color: '#56b587',
    meaning: 'Бренд выигрывает в явном сравнении с другими упомянутыми конкурентами.' },
];

const presenceCount = (levels, key) => {
  const n = Number(levels?.[key] ?? 0);
  if (!Number.isInteger(n) || n < 0) throw new Error(`presence_quality: invalid ${key} count`);
  return n;
};
const presenceTotal = (levels) =>
  PRESENCE_LEVELS.reduce((sum, level) => sum + presenceCount(levels, level.key), 0);
const presencePct = (count, total) => total ? Math.round(count / total * 100) : 0;
const presenceStrong = (levels) =>
  presenceCount(levels, 'argued') + presenceCount(levels, 'primary') + presenceCount(levels, 'leader');
const presenceNumber = (n, unit) => `${n} ${unit}`;

function presenceQualityPage(p) {
  const total = presenceTotal(p.levels);
  if (!total) return '';
  const previousTotal = p.before_levels ? presenceTotal(p.before_levels) : 0;
  const rows = PRESENCE_LEVELS.map((level) => {
    const count = presenceCount(p.levels, level.key);
    const pct = presencePct(count, total);
    const beforeCount = previousTotal ? presenceCount(p.before_levels, level.key) : null;
    const delta = beforeCount == null ? '' : (() => {
      const diff = count / total * 100 - beforeCount / previousTotal * 100;
      const sign = diff > 0.049 ? '+' : diff < -0.049 ? '−' : '';
      return `<span class="presence-delta">${sign}${Math.abs(diff).toFixed(1).replace('.', ',')} п.п.</span>`;
    })();
    return `<div class="presence-row">
      <div class="presence-row-head"><b>${esc(level.label)}</b><span>${delta}<strong>${pct}%</strong> <small>${esc(presenceNumber(count, count === 1 ? 'ответ' : count >= 2 && count <= 4 ? 'ответа' : 'ответов'))}</small></span></div>
      <div class="presence-meaning">${esc(level.meaning)}</div>
      <div class="presence-track"><div class="presence-fill" style="width:${count / total * 100}%;background:${level.color}"></div></div>
    </div>`;
  }).join('');
  const strong = presenceStrong(p.levels);
  const rivals = p.rivals?.names?.length
    ? `<div class="presence-card"><b>${esc(p.rivals.title || 'Кому достался сильный уровень рядом с брендом')}</b>
       <p>${esc(p.rivals.text || `${p.rivals.responses ?? 'Несколько'} ответов: ${p.rivals.names.join(', ')}.`)}</p></div>`
    : '';
  return `<div class="eyebrow">${esc(p.eyebrow || 'ПРОФИЛЬ БРЕНДА И КОНКУРЕНТОВ · ВОСПРИЯТИЕ')}</div>
    <h2>${md(p.title || 'Качество присутствия бренда')}</h2>
    <p class="sublead">${md(p.lead || `Каждый из ${total} ответов с упоминанием бренда отнесён к одному уровню.`)}</p>
    <div class="presence-strong"><div><div class="presence-strong-label">СИЛЬНЫЕ УРОВНИ ПРИСУТСТВИЯ</div>
      <small>«С аргументами» + «Основная рекомендация» + «Эталон»</small></div>
      <b>${strong} из ${total} · ${presencePct(strong, total)}%</b></div>
    ${rows}${rivals}
    ${p.note ? `<p class="presence-note">${md(p.note)}</p>` : ''}`;
}

function competitorCardQuality(levels) {
  const total = presenceTotal(levels);
  if (!total) return '';
  const strong = presenceStrong(levels);
  const bar = PRESENCE_LEVELS.map((level) => {
    const count = presenceCount(levels, level.key);
    return count ? `<span style="width:${count / total * 100}%;background:${level.color}"></span>` : '';
  }).join('');
  const breakdown = PRESENCE_LEVELS
    .map((level) => ({ label: level.label.toLowerCase(), count: presenceCount(levels, level.key) }))
    .filter((level) => level.count)
    .map((level) => `${level.count} · ${level.label}`).join(' · ');
  return `<div class="competitor-card-quality">
    <div class="competitor-card-quality-head"><b>КАЧЕСТВО ПРИСУТСТВИЯ</b><span>${presencePct(strong, total)}% сильных · ${strong} из ${total}</span></div>
    <div class="presence-segments">${bar}</div>
    <div class="presence-breakdown">${esc(breakdown)}</div>
  </div>`;
}

function competitorQualityExplainer(p) {
  const hasQuality = (p.cards || []).some((card) => card.quality_levels);
  if (!hasQuality) return '';
  return `<div class="presence-card competitor-quality-explainer">
    <b>Как читать эту картину</b>
    ${p.quality_context ? `<p>${md(p.quality_context)}</p>` : ''}
    <div class="presence-definitions">${PRESENCE_LEVELS.map((level) =>
      `<p><b>${esc(level.label)}</b> — ${esc(level.meaning)}</p>`).join('')}</div>
  </div>`;
}

function sourcesBlock(s) {
  // Снапшот (базовый замер): дельт нет — колонку Δ не рисуем.
  const snapshot = (s.rows || []).every((r) => r.delta === '—' || r.delta == null);
  const rows = (s.rows || [])
    .map((r) => {
      const dArrow = r.dir === 'neg' ? '▼' : r.dir === 'pos' ? '▲' : '—';
      const deltaHtml = r.delta === '—' ? '—' : `${dArrow} ${esc(r.delta)}`;
      return `<tr>
      <td class="name-cell"><div class="row-name">${esc(r.name)}</div><div class="row-sub">${esc(r.sublabel || '')}</div></td>
      <td class="num wash-gray">${pairHtml([r.before, r.after])}</td>
      <td class="num wash-gray">${pairHtml([r.share_before, r.share_after])}</td>
      ${snapshot ? '' : `<td class="num delta ${r.delta === '—' ? 'mut' : tone(r.dir)} wash-gray">${deltaHtml}</td>`}
    </tr>`;
    })
    .join('');
  const notes = (s.notes || []).length ? `<div class="notes">${notesList(s.notes, 'small')}</div>` : '';
  return `
  <div class="eyebrow">${esc(s.eyebrow || 'ИСТОЧНИКИ')}</div>
  <h2>${md(s.title)}</h2>
  <p class="sublead">${md(s.lead || '')}</p>
  <table>
    <thead><tr><th>КЛАСС ИСТОЧНИКА</th><th class="num">${esc(s.col_label || 'ЦИТАТ')}</th><th class="num">ДОЛЯ ЦИТАТ</th>${snapshot ? '' : '<th class="num">Δ</th>'}</tr></thead>
    <tbody>${rows}</tbody>
  </table>${notes}`;
}

function perceptionBlock(p) {
  const tiles = (p.tiles || [])
    .map(
      (t) => `
    <div class="tile">
      <div class="tile-ba">${pairHtml([t.before, t.after])}</div>
      <div class="cap">${esc(t.label)}</div>
      <div class="tile-n ${tone(t.tone)}">${md(t.note)}</div>
    </div>`
    )
    .join('');
  const notes = (p.notes || []).length ? `<div class="notes">${notesList(p.notes, 'small')}</div>` : '';
  const examples = (p.examples || []).length
    ? `<div class="examples-head">ФРАГМЕНТЫ ОТВЕТОВ ИИ</div>${p.examples.map((q) =>
        `<div class="quote"><p class="quote-t">«${esc(q.text)}»</p><div class="quote-src">${esc(q.provider)} · ${esc(q.prompt)}</div>${q.source_url ? `<div class="quote-source">Источник: <a href="${esc(safeUrl(q.source_url)).replace(/"/g, '&quot;')}">${esc(q.source_title || q.source_url)}</a></div>` : ''}</div>`
      ).join('')}`
    : '';
  return `
  <div class="section-gap"></div>
  <div class="eyebrow">${esc(p.eyebrow || 'ВОСПРИЯТИЕ')}</div>
  <h2>${md(p.title)}</h2>
  <p class="sublead">${md(p.lead || '')}</p>
  <div class="strip tiles" style="grid-template-columns:repeat(${(p.tiles || []).length},1fr)">${tiles}</div>
  ${notes}${examples}`;
}

function brandProfilePage(p) {
  const paras = (p.paragraphs || []).map((t) => `<p class="profile-p">${md(t)}</p>`).join('');
  const chips = (p.attributes || []).length
    ? `<div class="chips">${p.attributes.map((a) => `<span class="chip ${tone(a.tone)}">${esc(a.text)}</span>`).join('')}</div>`
    : '';
  const quotes = (p.quotes || [])
    .map((q) => `<div class="quote"><p class="quote-t">${md(q.text)}</p><div class="quote-src">${esc(q.source)}</div></div>`)
    .join('');
  const notes = (p.notes || []).length ? `<div class="notes">${notesList(p.notes, 'small')}</div>` : '';
  // Оценка высоты (мм): портрет + чипы + цитаты редко влезают на одну A4 —
  // при переполнении цитаты уезжают на страницу-продолжение.
  const estL = (txt, cpl) => Math.max(1, Math.ceil(String(txt || '').replace(/\*\*/g, '').length / cpl));
  const headMm = 26.5 + estL(p.lead, 92) * 5.5;
  const cardMm = 16 + (p.paragraphs || []).reduce((mm, t) => mm + estL(t, 76) * 5.8 + 4, 0)
    + ((p.attributes || []).length ? 5 + Math.ceil((p.attributes || []).length / 2.6) * 8 : 0);
  const quotesMm = (p.quotes || []).reduce((mm, q) => mm + 15 + estL(q.text, 88) * 5.1, 0);
  const notesMm = (p.notes || []).length ? 8 + p.notes.reduce((mm, n) => mm + estL(n, 88) * 5.4 + 5, 0) : 0;
  const head = `
  <div class="eyebrow">${esc(p.eyebrow || 'ПРОФИЛЬ БРЕНДА И КОНКУРЕНТОВ')}</div>
  <h2>${md(p.title)}</h2>
  <p class="sublead">${md(p.lead || '')}</p>`;

  if (headMm + cardMm + quotesMm + notesMm <= 266.8)
    return [`${head}<div class="card">${paras}${chips}</div>${quotes}${notes}`];

  return [
    `${head}<div class="card">${paras}${chips}</div>`,
    `<div class="eyebrow">${esc(p.eyebrow || 'ПРОФИЛЬ БРЕНДА И КОНКУРЕНТОВ')} · ПРЯМАЯ РЕЧЬ</div>${quotes}${notes}`,
  ];
}

function reputationPage(r) {
  const tiles = (r.tiles || [])
    .map(
      (t) => `
    <div class="tile">
      <div class="tile-ba">${pairHtml([t.before, t.after])}</div>
      <div class="cap">${esc(t.label)}</div>
      <div class="tile-n ${tone(t.tone)}">${md(t.note)}</div>
    </div>`
    )
    .join('');
  // Негатив по платформам: число негативных ответов и доля негатива, «до → после»
  const platRows = (r.platforms || [])
    .map(
      (p) => `<tr>
      <td class="name-cell"><div class="row-name">${esc(p.name)}</div><div class="row-sub">${esc(p.sublabel || '')}</div></td>
      <td class="num wash-gray">${pairHtml(p.counts)}</td>
      <td class="num wash-gray">${pairHtml(p.share)}</td>
      <td class="num delta ${p.delta === '—' ? 'mut' : tone(p.dir)} wash-gray">${p.delta === '—' ? '—' : `${p.dir === 'pos' ? '▼' : '▲'} ${esc(p.delta)}`}</td>
    </tr>`
    )
    .join('');
  const platTable = platRows
    ? `<table class="rep-table"><thead><tr><th>ПЛАТФОРМА</th><th class="num">НЕГАТИВ. ОТВЕТОВ</th><th class="num">ДОЛЯ НЕГАТИВА</th><th class="num">Δ</th></tr></thead><tbody>${platRows}</tbody></table>`
    : '';
  // Линии критики с динамикой: частота темы «до → после» + бейдж сдвига
  const lineRows = (r.lines || [])
    .map(
      (l) => `<tr>
      <td class="name-cell"><div class="row-name">${esc(l.name)}</div><div class="row-sub">${esc(l.sublabel || '')}</div></td>
      <td class="num wash-gray">${pairHtml([l.before, l.after])}</td>
      <td class="num delta ${tone(l.dir)}">${esc(l.shift)}</td>
    </tr>`
    )
    .join('');
  const linesTable = lineRows
    ? `<table class="rep-table"><thead><tr><th>${esc(r.lines_label || 'ЛИНИЯ КРИТИКИ')}</th><th class="num">УПОМИНАНИЙ ТЕМЫ</th><th class="num">СДВИГ</th></tr></thead><tbody>${lineRows}</tbody></table>`
    : '';
  const items = (r.items || [])
    .map(
      (i) =>
        `<div class="mv-item"><div class="mv-text">${md(i.text)}</div><div class="mv-sub">${esc(i.sub || '')}</div>${(i.quotes || [])
          .map((q) => `<div class="mv-quote">${md(q)}</div>`)
          .join('')}</div>`
    )
    .join('');
  const itemsCard = items
    ? `<div class="mv mv-neg"><div class="mv-head neg">${esc(r.items_label || 'ЗА ЧТО КРИТИКУЮТ')}</div>${items}</div>`
    : '';
  const notes = (r.notes || []).length ? `<div class="notes">${notesList(r.notes, 'small')}</div>` : '';
  // Оценка высоты первой страницы (мм): если не помещается — темы/линии и заметки
  // уходят на страницу-продолжение, чтобы контент никогда не обрезался.
  const estL = (txt, cpl) => Math.max(1, Math.ceil(String(txt || '').length / cpl));
  const leadMm = 42 + estL(r.lead, 80) * 5.5;
  const tilesMm = (r.tiles || []).length ? 42 : 0;
  const platMm = (r.platforms || []).length ? 14 + (r.platforms || []).length * 13 : 0;
  const linesMm = (r.lines || []).length ? 14 + (r.lines || []).length * 12 : 0;
  const itemsMm = (r.items || []).length
    ? 16 + (r.items || []).reduce((mm, i) => mm + 13 + (i.quotes || []).length * 8, 0)
    : 0;
  const notesMm = (r.notes || []).reduce((mm, n) => mm + estL(n, 85) * 5.5 + 5, 0);
  const out = [];
  if (leadMm + tilesMm + platMm + linesMm + itemsMm + notesMm > 268) {
    out.push(`
  <div class="eyebrow">${esc(r.eyebrow || 'РЕПУТАЦИЯ')}</div>
  <h2>${md(r.title)}</h2>
  <p class="sublead">${md(r.lead || '')}</p>
  ${tiles ? `<div class="strip tiles" style="grid-template-columns:repeat(${(r.tiles || []).length},1fr)">${tiles}</div>` : ''}
  ${platTable}`);
    out.push(`
  <div class="eyebrow">${esc(r.eyebrow || 'РЕПУТАЦИЯ')} · ПРОДОЛЖЕНИЕ</div>
  ${linesTable}${itemsCard}${notes}`);
  } else {
    out.push(`
  <div class="eyebrow">${esc(r.eyebrow || 'РЕПУТАЦИЯ')}</div>
  <h2>${md(r.title)}</h2>
  <p class="sublead">${md(r.lead || '')}</p>
  ${tiles ? `<div class="strip tiles" style="grid-template-columns:repeat(${(r.tiles || []).length},1fr)">${tiles}</div>` : ''}
  ${platTable}${linesTable}${itemsCard}${notes}`);
  }

  // Контекст негатива: частоты кластеров; старые co-citation домены не публикуются.
  if ((r.hotspots || []).length) {
    const hs = (r.hotspots || [])
      .map(
        (h) => `<tr>
        <td class="name-cell"><div class="row-name">${esc(h.name)}</div><div class="row-sub">${esc(h.sublabel || '')}</div></td>
        <td class="num wash-gray"><b>${esc(h.negatives)}</b></td>
        <td class="num delta ${Number(String(h.share).replace('%','')) >= 15 ? 'neg' : 'mut'} wash-gray">${esc(h.share)}</td>
      </tr>`
      )
      .join('');
    const hsTable = hs
      ? `<table class="rep-table"><thead><tr><th>КЛАСТЕР</th><th class="num">НЕГАТИВ. ОТВЕТОВ</th><th class="num">ДОЛЯ НЕГАТИВА В ТЕМЕ</th></tr></thead><tbody>${hs}</tbody></table>`
      : '';
    const srcNotes = (r.sources_notes || []).length ? `<div class="notes">${notesList(r.sources_notes, 'small')}</div>` : '';
    out.push(`
  <div class="eyebrow">${esc(r.sources_eyebrow || 'ИСТОЧНИКИ НЕГАТИВА')}</div>
  <h2>${md(r.sources_title || 'Где сосредоточены негативные ответы')}</h2>
  <p class="sublead">${md(r.sources_lead || '')}</p>
  ${hsTable}${srcNotes}`);
  }

  // Источник критики подтверждается текстом самой прочитанной страницы.
  // Одного цитирования URL в негативном ответе для этой секции недостаточно.
  const examples = r.negative_source_examples || [];
  for (const e of examples) {
    if (!e.title || !/^https?:\/\//i.test(e.url || '') || !e.snippet || !e.theme || e.snippet_zone !== 'body'
      || e._independently_read !== true || e._source_quote_verified !== true || e._confirmed_negative_theme !== true
      || !Array.isArray(e._response_ids) || !e._response_ids.length || new Set(e._response_ids).size !== e._response_ids.length || e._response_ids.some((id) => typeof id !== 'string' || !id.trim())) {
      throw new Error(`reputation.negative_source_examples: independently read body quote and response evidence required for ${e.title}`);
    }
  }
  const exampleGroups = [];
  let exampleGroup = [], exampleMm = 0;
  for (const e of examples) {
    const mm = 25 + estL(e.title, 55) * 5 + estL(e.url, 82) * 4
      + estL(e.theme, 85) * 4.5 + estL(e.snippet, 85) * 5.5;
    if (mm > 185) throw new Error(`reputation.negative_source_examples: shorten excerpt ${e.title}`);
    if (exampleGroup.length && (exampleGroup.length >= 3 || exampleMm + mm > 185)) {
      exampleGroups.push(exampleGroup); exampleGroup = []; exampleMm = 0;
    }
    exampleGroup.push(e); exampleMm += mm;
  }
  if (exampleGroup.length) exampleGroups.push(exampleGroup);
  exampleGroups.forEach((items, i) => {
    const cards = items.map((e) => `<div class="card pattern-card negative-source-card">
      <div class="card-title">${esc(e.title)}</div>
      <div class="row-sub source-url"><a href="${esc(safeUrl(e.url)).replace(/"/g, '&quot;')}">${esc(e.url)}</a></div>
      <p class="card-text"><b>Тема:</b> ${esc(e.theme)}</p>
      <div class="pattern-quote">${esc(e.snippet)}</div>
    </div>`).join('');
    out.push(`<div class="eyebrow">ИСТОЧНИКИ КРИТИКИ${i ? ' · ПРОДОЛЖЕНИЕ' : ''}</div>
      <h2>Фрагменты источников о негативных темах</h2>
      ${i ? '' : '<p class="sublead">Фрагменты процитированных страниц, подтверждающие конкретные негативные темы. Условия и модель указаны в каждой карточке.</p>'}
      ${cards}`);
  });

  // Наблюдаемые паттерны: частоты и дословные примеры, без рекомендаций.
  const patterns = r.patterns || [];
  for (const p of patterns) {
    const ids = p._response_ids || [];
    if (!Array.isArray(ids) || !Number.isInteger(p.count) || p.count < 1 || ids.length !== p.count || new Set(ids).size !== ids.length || ids.some((id) => typeof id !== 'string' || !id.trim())) {
      throw new Error(`reputation.patterns: count must equal unique _response_ids for ${p.title}`);
    }
    if ((p.quotes || []).length > 2 || (p.quotes || []).some((q) => !q.text || !q.provider || !q.prompt || !ids.includes(q.response_id))) {
      throw new Error(`reputation.patterns: optional audit quotes must link to counted response_ids for ${p.title}`);
    }
  }
  // До трёх компактных карточек; длинные тексты переходят на новую страницу.
  const patternGroups = [];
  let group = [], usedMm = 0;
  for (const p of patterns) {
    const mm = 25 + estL(p.title, 55) * 5 + estL(p.text, 85) * 5.5;
    if (mm > 185) throw new Error(`reputation.patterns: shorten card ${p.title}`);
    if (group.length && (group.length >= 3 || usedMm + mm > 185)) {
      patternGroups.push(group); group = []; usedMm = 0;
    }
    group.push(p); usedMm += mm;
  }
  if (group.length) patternGroups.push(group);
  patternGroups.forEach((items, i) => {
    const cards = items.map((p) => `
    <div class="card pattern-card">
      <div class="card-head">
        <div class="card-title">${esc(p.title)}</div>
        <div class="pattern-count">${esc(p.count)} ${p.count % 10 === 1 && p.count % 100 !== 11 ? 'ответ' : p.count % 10 >= 2 && p.count % 10 <= 4 && (p.count % 100 < 12 || p.count % 100 > 14) ? 'ответа' : 'ответов'}</div>
      </div>
      <p class="card-text">${md(p.text)}</p>
    </div>`).join('');
    out.push(`
  <div class="eyebrow">${esc(r.patterns_eyebrow || 'ПАТТЕРНЫ НЕГАТИВА')}${i ? ' · ПРОДОЛЖЕНИЕ' : ''}</div>
  <h2>${md(r.patterns_title || 'Повторяющиеся паттерны негатива')}</h2>
  ${i ? '' : `<p class="sublead">${md(r.patterns_lead || 'Наблюдаемые претензии в ответах ИИ; они не доказывают наличие дефекта продукта.')}</p>`}
  ${cards}`);
  });
  return out;
}

// Матрица «кластеры × платформы»: SoV (+ охват) бренда в каждой теме на каждой платформе
// Возвращает МАССИВ страниц. Матрица «строки × колонки» бывает не только
// «кластеры × платформы» на 3-6 строк, но и «запросы × платформы» на два-три
// десятка — такая сетка не влезает на страницу, а лишнее молча срезалось бы по
// overflow:hidden вместе с заметками. Поэтому режем так же, как длинные таблицы:
// шапка секции — на первой странице, заметки — на последней.
function matrixPages(m) {
  const head = (m.columns || []).map((c) => `<th class="num">${esc(c)}</th>`).join('');
  const rowHtml = (r) => `<tr>
      <td class="name-cell"><div class="row-name">${esc(r.name)}</div><div class="row-sub">${esc(r.sublabel || '')}</div></td>
      ${(r.cells || [])
        .map((c) => `<td class="num wash-gray"><b>${esc(c.v)}</b>${c.s ? `<div class="cell-sub">${esc(c.s)}</div>` : ''}</td>`)
        .join('')}
    </tr>`;
  const thead = `<thead><tr><th>${esc(m.row_label || 'КЛАСТЕР')}</th>${head}</tr></thead>`;
  const all = m.rows || [];
  const dense = all.length > 8 ? ' dense' : '';
  // Высота строки плавает: подпись в ячейке (`cell.s`) добавляет вторую строку,
  // а длинное имя (полный текст промпта) переносится на 2-3 строки. Считаем
  // ёмкость страницы по худшему случаю, иначе низ таблицы срежется.
  const hasCellSubs = all.some((r) => (r.cells || []).some((c) => c.s));
  const longestName = all.reduce((mx, r) => Math.max(mx, (r.name || '').length), 0);
  // При `dense` (>8 строк) вертикальные отступы ужимаются с 4mm до 2.3mm —
  // тогда на страницу влезает 10 строк с подписями в ячейках, а не 8.
  const perPage = hasCellSubs ? (dense ? 10 : 8) : longestName > 90 ? 8 : longestName > 55 ? 10 : 12;
  const parts = chunk(all, perPage);
  return parts.map((rows, i) => {
    const head0 =
      i === 0
        ? `<div class="eyebrow">${esc(m.eyebrow || 'ПЛАТФОРМЫ × ТЕМЫ')}</div>
           <h2>${md(m.title)}</h2>
           <p class="sublead">${md(m.lead || '')}</p>`
        : '';
    const notes =
      i === parts.length - 1 && (m.notes || []).length
        ? `<div class="notes">${notesList(m.notes, 'small')}</div>`
        : '';
    return `${head0}<table class="matrix-table${dense}">${thead}<tbody>${rows.map(rowHtml).join('')}</tbody></table>${notes}`;
  });
}

// Врезка «Внешние факторы» — контекст между прогонами (апдейты платформ и т.п.)
function contextCallout(c) {
  if (!c || !(c.items || []).length) return '';
  const items = c.items
    .map((i) => `<div class="callout-item"><div class="callout-t">${md(i.title)}</div><p class="callout-x">${md(i.text)}</p></div>`)
    .join('');
  const note = c.note ? `<p class="callout-note">${md(c.note)}</p>` : '';
  return `<div class="callout"><div class="callout-label">${esc(c.label || 'ВНЕШНИЙ ФАКТОР')}</div>${items}${note}</div>`;
}

function citeDelta(r) {
  if (r.before == null || r.before === '') return { text: '—', cls: 'mut' };
  const b = Number(r.before) || 0;
  const a = Number(r.after) || 0;
  if (b === 0 && a > 0) return { text: '▲ новый', cls: 'pos' };
  const diff = a - b;
  if (diff > 0) return { text: `▲ +${diff}`, cls: 'pos' };
  if (diff < 0) return { text: `▼ −${Math.abs(diff)}`, cls: 'neg' };
  return { text: '—', cls: 'mut' };
}

// Статус проверки «бренд на странице»: чип в колонке таблицы.
const CHECK_CHIP = {
  confirmed: { text: '✓ упомянут', cls: 'pos' },
  own: { text: 'свой сайт', cls: 'pos' },
};

function checkChip(status) {
  const c = CHECK_CHIP[status];
  return c ? `<span class="chip chk ${c.cls}">${c.text}</span>` : '';
}

// Сводка проверки над таблицей: сколько страниц открыли и где нашли бренд.
function verificationStrip(v) {
  if (!v || v.confirmed == null || v.confirmed === '') return '';
  return `<div class="vf"><div class="vf-label">СТРАНИЦЫ С ПОДТВЕРЖДЁННЫМ УПОМИНАНИЕМ БРЕНДА</div>
    <div class="vf-row"><div class="vf-item"><div class="vf-v pos">${esc(String(v.confirmed))}</div>
    <div class="vf-l">подтверждённых страниц</div></div></div></div>`;
}

function citationsTable(rows, colLabel) {
  // Снапшот (базовый замер): у всех строк нет «до» — колонку Δ не рисуем вовсе.
  const snapshot = rows.every((r) => r.before == null || r.before === '');
  const hasCheck = rows.some((r) => r.check);
  const body = rows
    .map((r) => {
      const del = citeDelta(r);
      const snip = r.snippet ? `<div class="row-snip">${md(r.snippet)}</div>` : '';
      return `<tr>
      <td class="name-cell"><div class="row-name">${esc(r.title)}</div><div class="row-sub">${esc(r.url)}</div>${snip}</td>
      ${hasCheck ? `<td class="chk-cell">${checkChip(r.check)}</td>` : ''}
      <td class="num wash-gray">${pairHtml([r.before, r.after])}</td>
      ${snapshot ? '' : `<td class="num delta ${del.cls} wash-gray">${del.text}</td>`}
    </tr>`;
    })
    .join('');
  return `<table class="cite-table">
    <thead><tr><th>СТРАНИЦА</th>${hasCheck ? '<th class="chk-cell">БРЕНД НА СТРАНИЦЕ</th>' : ''}<th class="num">${esc(colLabel || 'ЦИТАТ')}</th>${snapshot ? '' : '<th class="num">Δ</th>'}</tr></thead>
    <tbody>${body}</tbody>
  </table>`;
}

function notesList(notes, cls) {
  return (notes || [])
    .map((n) => `<div class="note ${cls || ''}"><span class="note-arr">→</span><p>${md(n)}</p></div>`)
    .join('');
}

function footer() {
  return `<div class="ftr">${esc(d.footer || '')}</div>`;
}

/* ---------- сборка страниц ---------- */

const pages = [];
const analysis = d.monitoring ? monitoring.render(d, {esc, chunk, kpiStrip}) : null;

// Стр. 1 — хиро + сводка
pages.push(`
  ${header()}
  <div class="eyebrow">${esc(d.hero.eyebrow || 'ДИНАМИКА ВИДИМОСТИ В ИИ')}</div>
  <h1>${md(d.hero.title)}</h1>
  <p class="lead">${md(d.hero.lead)}</p>
  ${kpiStrip(d.hero.kpis)}
  ${summaryBlock(d.summary)}
`);

// Стр. 2 — по платформам
if (d.platforms && (d.platforms.rows || []).length)
  pages.push(...dynamicsTablePages(d.platforms, 'ПЛАТФОРМА', 'ПО ПЛАТФОРМАМ'));

// Стр. 3+ — разбор по драйверам (3 карточки на страницу)
if (d.drivers && (d.drivers.cards || []).length) {
  chunk(d.drivers.cards, 3).forEach((cards, i) => {
    const head =
      i === 0
        ? `<div class="eyebrow">${esc(d.drivers.eyebrow || 'РАЗБОР ПО ДРАЙВЕРАМ')}</div>
           <h2>${md(d.drivers.title)}</h2>
           <p class="sublead">${md(d.drivers.lead || '')}</p>`
        : '';
    pages.push(`${head}${cards.map(driverCard).join('')}`);
  });
}

// Стр. — динамика по кластерам промптов
if (d.clusters && (d.clusters.rows || []).length)
  pages.push(...dynamicsTablePages(d.clusters, 'КЛАСТЕР', 'ПО КЛАСТЕРАМ'));

// Стр. — матрица «кластеры × платформы»
if (d.matrix && (d.matrix.rows || []).length) pages.push(...matrixPages(d.matrix));

// Стр. — динамика конкурентов (топ-группа, строка бренда подсвечена)
if (d.competitors && (d.competitors.rows || []).length)
  pages.push(...dynamicsTablePages(d.competitors, 'КОНКУРЕНТ', 'КОНКУРЕНТЫ'));

// Стр. — сводка запросов или прежний блок win/loss — сразу после таблицы конкурентов
if (analysis) pages.push(analysis.overview);
else if (d.movers && ((d.movers.win || {}).items || (d.movers.loss || {}).items))
  pages.push(...moversPage(d.movers));

// Единый раздел «Профиль бренда и конкурентов»: бренд, его лестница, затем
// конкуренты с лестницей прямо в каждой карточке.
if (d.brand_profile) pages.push(...brandProfilePage(d.brand_profile));
if (analysis) pages.push(analysis.objections);
if (d.presence_quality && presenceTotal(d.presence_quality.levels) > 0)
  pages.push(presenceQualityPage(d.presence_quality));

// Стр. — профили топ-конкурентов (3 карточки на страницу)
if (d.competitor_profiles && (d.competitor_profiles.cards || []).length) {
  const groups = chunk(d.competitor_profiles.cards, 3);
  groups.forEach((cards, i) => {
    const head =
      i === 0
        ? `<div class="eyebrow">${esc(d.competitor_profiles.eyebrow || 'ПРОФИЛЬ БРЕНДА И КОНКУРЕНТОВ')}</div>
           <h2>${md(d.competitor_profiles.title)}</h2>
           <p class="sublead">${md(d.competitor_profiles.lead || '')}</p>`
        : '';
    const explainer = i === groups.length - 1 ? competitorQualityExplainer(d.competitor_profiles) : '';
    pages.push(`${head}${cards.map(driverCard).join('')}${explainer}`);
  });
}

// Стр. — структура источников + восприятие (компактные, на одной странице)
if (analysis || d.sources || d.perception) {
  const hasSources = d.sources && (d.sources.rows || []).length;
  const hasPerception = d.perception && (d.perception.tiles || []).length;
  // Оценка высоты (мм): два блока живут на одной странице, только если влезают —
  // иначе восприятие уезжает отдельной страницей (иначе обрежется по overflow).
  const estL = (txt, cpl) => Math.max(1, Math.ceil(String(txt || '').replace(/\*\*/g, '').length / cpl));
  const blockMm = (b, rowMm) =>
    !b ? 0 : 26.5 + estL(b.lead, 92) * 5.5 + 6 + (b.rows || []).length * rowMm
      + ((b.notes || []).length ? 8 + b.notes.reduce((mm, n) => mm + estL(n, 88) * 5.4 + 5, 0) : 0);
  const srcMm = hasSources ? blockMm(d.sources, 20) : 0;
  const percMm = hasPerception
    ? 10 + 26.5 + estL(d.perception.lead, 92) * 5.5 + 34
      + ((d.perception.notes || []).length
        ? 8 + d.perception.notes.reduce((mm, n) => mm + estL(n, 88) * 5.4 + 5, 0)
        : 0)
    : 0;

  if (analysis) {
    if (hasSources) pages.push(sourcesBlock(d.sources));
    pages.push(analysis.domains);
    if (hasPerception) pages.push(perceptionBlock(d.perception));
  } else if (hasSources && hasPerception && srcMm + percMm > 266.8) {
    pages.push(sourcesBlock(d.sources));
    pages.push(perceptionBlock(d.perception));
  } else {
    const parts = [];
    if (hasSources) parts.push(sourcesBlock(d.sources));
    if (hasPerception) parts.push(perceptionBlock(d.perception));
    if (parts.length) pages.push(parts.join('\n'));
  }
}

// Стр. — страницы-цитаты (8 строк на страницу, заметки после последней порции)
const confirmedCitationRows = (d.citations?.rows || []).filter((r) => r.check === 'confirmed' || r.check === 'own');
if (d.citations && confirmedCitationRows.length) {
  // Фрагменты со страниц делают строки выше — на странице помещается меньше строк.
  const perPage = confirmedCitationRows.some((r) => r.snippet) ? 5 : 8;
  const parts = chunk(confirmedCitationRows, perPage);
  parts.forEach((rows, i) => {
    const head =
      i === 0
        ? `<div class="eyebrow">${esc(d.citations.eyebrow || 'ДРАЙВЕРЫ')}</div>
           <h2>${md(d.citations.title)}</h2>
           <p class="sublead">${md(d.citations.lead || '')}</p>
           ${verificationStrip(d.citations.verification)}`
        : '';
    const notes = i === parts.length - 1 ? `<div class="notes">${notesList(d.citations.notes, 'small')}</div>` : '';
    pages.push(`${head}${citationsTable(rows, d.citations.col_label)}${notes}`);
  });
}

// Стр. — репутация (опционально, только при наличии негатива; до 3 страниц)
if (analysis) pages.push(analysis.negative);
if (d.reputation) pages.push(...reputationPage(d.reputation));

// Финальная — краткие выводы (+ врезка внешних факторов) + футер.
// Грубая оценка высоты в мм: если выводы и врезка вместе не помещаются
// на страницу (~255 мм полезной высоты), врезка уходит на отдельную страницу.
const estLines = (txt, charsPerLine) => Math.max(1, Math.ceil(String(txt || '').length / charsPerLine));
const conclItems = (d.conclusions && d.conclusions.items) || [];
const conclMm =
  40 + conclItems.reduce((mm, t) => mm + estLines(t, 80) * 6.3 + 6.5, 0);
const ctxMm = d.context
  ? 22 +
    (d.context.items || []).reduce((mm, i) => mm + 6 + estLines(i.text, 95) * 5.5 + 3, 0) +
    (d.context.note ? estLines(d.context.note, 95) * 5.3 + 4 : 0)
  : 0;
if (d.context && conclMm + ctxMm > 255) pages.push(contextCallout(d.context));

// Выводов может быть больше, чем влезает на одну A4 — раскладываем их по страницам
// (жадно, с запасом под футер), иначе хвост молча срежется по overflow:hidden.
const conclTitle = md((d.conclusions && d.conclusions.title) || 'Краткие выводы');
const itemMm = (t) => estLines(t, 80) * 6.3 + 6.5;
const pack = (cap) => {
  const out = [];
  let bucket = [];
  let mm = 40; // заголовок + линия
  for (const it of conclItems) {
    if (bucket.length && mm + itemMm(it) > cap) {
      out.push(bucket);
      bucket = [];
      mm = 14; // страница-продолжение: без заголовка
    }
    bucket.push(it);
    mm += itemMm(it);
  }
  if (bucket.length) out.push(bucket);
  return out;
};
const CAP = 266.8 - 24; // запас под футер
// Первый проход даёт число страниц, второй раскладывает выводы равномерно,
// иначе последняя страница остаётся почти пустой.
const nPages = pack(CAP).length;
const conclPages =
  nPages > 1
    ? pack(Math.max(CAP / nPages, 40 + conclItems.reduce((mm, t) => mm + itemMm(t), 0) / nPages))
    : pack(CAP);

conclPages.forEach((items, i) => {
  const isLast = i === conclPages.length - 1;
  const head = i === 0 ? `<h2 class="concl-title">${conclTitle}</h2><div class="hairline"></div>` : '';
  pages.push(`
  ${head}
  <div class="notes concl">${notesList(items)}</div>
  ${isLast && !(d.context && conclMm + ctxMm > 255) ? contextCallout(d.context) : ''}
  ${isLast ? footer() : ''}
`);
});

// Приложение после выводов: все исходные промпты, без отбора по результатам.
if (!analysis && d.prompt_details && (d.prompt_details.rows || []).length) pages.push(...promptDetailPages(d.prompt_details));

/* ---------- HTML ---------- */

if (analysis) pages.push(...analysis.appendix);

const css = `
  * { margin:0; padding:0; box-sizing:border-box; }
  :root {
    --text:#101314; --muted:#8a9096; --muted2:#b0b5ba;
    --line:#e7e9ec; --card:#f3f4f6;
    --violet:#7a5af8;
    --pos:#0e9f5a; --pos-bg:#dcf3e7; --pos-wash:#f0f9f4;
    --neg:#d64545; --neg-bg:#fbe1e1; --neg-wash:#fdf2f2;
    --gray-wash:#f5f6f8;
  }
  html { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  body { font-family:'Golos Text', Inter, -apple-system, sans-serif; color:var(--text); background:#fff; }
  @page { size:A4; margin:0; }
  .page { width:210mm; height:296.8mm; padding:16mm 17mm 14mm; page-break-after:always;
          display:flex; flex-direction:column; overflow:hidden; position:relative; }
  .page:last-child { page-break-after:auto; }

  .hdr { display:flex; justify-content:space-between; align-items:center; margin-bottom:12mm; }
  .logo { display:flex; align-items:center; gap:3mm; font-size:12.5pt; font-weight:800; letter-spacing:-0.01em; }
  .logo-img { width:8.5mm; height:8.5mm; border-radius:50%; object-fit:contain; }
  .logo-dot { width:8.5mm; height:8.5mm; border-radius:50%; background:var(--violet); color:#fff;
              display:inline-flex; align-items:center; justify-content:center; font-size:10.5pt; font-weight:800; }
  .hdr-date { font-size:9.5pt; color:var(--muted); }

  .eyebrow { font-size:8.5pt; font-weight:800; letter-spacing:0.2em; color:var(--violet);
             text-transform:uppercase; margin-bottom:5mm; }
  h1 { font-size:33pt; font-weight:800; letter-spacing:-0.025em; line-height:1.06; margin-bottom:7mm; max-width:150mm; }
  h2 { font-size:19pt; font-weight:800; letter-spacing:-0.02em; margin-bottom:3.5mm; }
  .lead { font-size:11.5pt; line-height:1.55; color:#43494e; max-width:155mm; margin-bottom:6mm; }
  .sublead { font-size:10pt; line-height:1.55; color:var(--muted); max-width:145mm; margin-bottom:7mm; }

  .pos { color:var(--pos) !important; }
  .neg { color:var(--neg) !important; }
  .mut { color:var(--muted) !important; }
  .before { color:var(--muted2); font-weight:600; }
  .arr-g { color:var(--muted2); font-weight:600; }

  .strip { background:var(--card); border-radius:5mm; padding:9mm 8mm; display:grid; gap:6mm; margin-bottom:12mm; }
  .kpi-v { font-size:20pt; font-weight:800; letter-spacing:-0.02em; }
  .kpi-v-sm { font-size:13.5pt; line-height:1.2; min-height:9.5mm; display:flex; align-items:flex-end; }
  .val-long { white-space:normal; font-size:11pt; line-height:1.25; display:inline-block; }
  .cap { font-size:7pt; font-weight:700; letter-spacing:0.12em; color:var(--muted); text-transform:uppercase; margin-top:2.5mm; }
  .kpi-n { font-size:8pt; font-weight:700; margin-top:2.5mm; }
  .tiles { padding:8mm 8mm; margin-bottom:0; }
  .tile-ba { font-size:12.5pt; font-weight:800; letter-spacing:-0.01em; white-space:nowrap; }
  .tile-n { font-size:7.5pt; font-weight:700; margin-top:3mm; line-height:1.4; }

  table { width:100%; border-collapse:collapse; }
  th { font-size:7pt; font-weight:700; letter-spacing:0.1em; color:var(--muted); text-transform:uppercase;
       text-align:left; padding:0 3mm 3mm; border-bottom:1px solid var(--line); }
  th.num { text-align:right; }
  td { padding:6mm 3mm; border-bottom:1px solid var(--line); vertical-align:middle; }
  td.num { text-align:right; font-size:11pt; white-space:nowrap; }
  td.delta { font-size:9.5pt; font-weight:800; }
  .row-name { font-size:11pt; font-weight:700; letter-spacing:-0.01em; }
  .row-sub { font-size:8pt; color:var(--muted); margin-top:1.2mm; }
  .prompt-row .name-cell { padding-left:7mm; }
  .prompt-row .row-name { font-size:9pt; font-weight:500; line-height:1.35; }
  .prompt-row .row-sub { font-size:7.5pt; }
  .metric-fall b, .metric-fall .metric-delta { color:var(--neg); }
  .metric-rise b, .metric-rise .metric-delta { color:var(--pos); }
  .metric-delta { font-size:7pt; font-weight:800; margin-top:1mm; }
  .wash-pos { background:var(--pos-wash); }
  .wash-neg { background:var(--neg-wash); }
  .wash-gray { background:var(--gray-wash); }
  .wash-brand, .brand-row td { background:#f2effd; }
  .brand-row td.coverage-metric.wash-pos { background:var(--pos-wash); }
  .brand-row td.coverage-metric.wash-neg { background:var(--neg-wash); }
  .brand-row td.coverage-metric.wash-gray { background:var(--gray-wash); }
  .brand-row .row-name { color:var(--violet); }
  .cite-table .row-name { font-size:10pt; }
  .cite-table td { padding:4.5mm 3mm; }
  .cite-table + .notes, .notes { margin-top:8mm; }

  .card { background:var(--card); border-radius:5mm; padding:8mm 9mm; margin-bottom:6mm; }
  .card-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:4mm; }
  .card-title { font-size:13pt; font-weight:800; letter-spacing:-0.01em; }
  .badge { font-size:7.5pt; font-weight:800; letter-spacing:0.08em; padding:1.8mm 3.5mm; border-radius:99px; }
  .badge.pos { background:var(--pos-bg); color:#0c7a45; }
  .badge.neg { background:var(--neg-bg); color:#b93c3c; }
  .badge.mut { background:#e8eaed; color:var(--muted); }
  .card-text { font-size:10pt; line-height:1.6; color:#33393e; }
  .stats { display:flex; gap:9mm; margin-top:5mm; font-size:9pt; }
  .stat-l { color:var(--muted); font-weight:600; }
  .competitor-card-quality { margin-top:4mm; padding-top:3mm; border-top:1px solid var(--line); }
  .competitor-card-quality-head, .presence-row-head, .presence-competitor-head {
    display:flex; justify-content:space-between; align-items:baseline; gap:3mm; }
  .competitor-card-quality-head { font-size:8pt; color:#666e74; }
  .competitor-card-quality-head b { font-size:7pt; letter-spacing:0.1em; color:var(--muted); }
  .presence-segments { display:flex; height:2.8mm; border-radius:2mm; overflow:hidden;
    background:#eaf3f1; margin-top:2mm; }
  .presence-segments span { display:block; height:100%; }
  .presence-breakdown { font-size:7.5pt; color:var(--muted); margin-top:1.4mm; }
  .presence-card { background:var(--card); border-radius:5mm; padding:6mm 7mm; margin-top:7mm; }
  .presence-card > b { display:block; font-size:10.5pt; margin-bottom:2mm; }
  .presence-card p { font-size:8.7pt; line-height:1.4; color:#43494e; }
  .presence-definitions { margin-top:4mm; }
  .presence-definitions p { margin-top:1.5mm; }
  .competitor-quality-explainer { margin-top:8mm; }
  .presence-strong { background:var(--card); border-radius:5mm; padding:6mm 7mm;
    display:flex; justify-content:space-between; align-items:center; gap:5mm; margin:1mm 0 9mm; }
  .presence-strong-label { font-size:8pt; color:#565d63; }
  .presence-strong small { display:block; font-size:7.5pt; color:var(--muted); margin-top:1mm; }
  .presence-strong > b { font-size:15pt; white-space:nowrap; }
  .presence-row { margin-bottom:7mm; }
  .presence-row-head { font-size:11pt; }
  .presence-row-head > span { white-space:nowrap; }
  .presence-row-head strong { font-size:11pt; }
  .presence-row-head small { font-size:8pt; color:var(--muted); margin-left:2mm; }
  .presence-delta { font-size:8pt; color:var(--pos); margin-right:3mm; }
  .presence-meaning { font-size:8.3pt; color:var(--muted); margin:1mm 0 2mm; }
  .presence-track { height:2.5mm; background:#eaf3f1; border-radius:2mm; overflow:hidden; }
  .presence-fill { height:100%; border-radius:2mm; }
  .presence-note { font-size:8pt; color:var(--muted); line-height:1.45; margin-top:4mm; }

  .mv { border-radius:5mm; padding:6mm 8mm 4mm; margin-bottom:6mm; }
  .mv.mv-pos { background:var(--pos-wash); }
  .mv.mv-neg { background:var(--neg-wash); }
  .mv-head { font-size:8pt; font-weight:800; letter-spacing:0.12em; text-transform:uppercase; margin-bottom:2mm; }
  .mv-item { padding:3mm 0; border-top:1px solid rgba(16,19,20,0.06); }
  .mv-item:first-of-type { border-top:none; }
  .mv-text { font-size:10pt; font-weight:600; line-height:1.45; }
  .mv-sub { font-size:8pt; color:var(--muted); margin-top:1mm; }
  .mv-quote { border-left:2px solid #eab8b8; padding:0.5mm 0 0.5mm 3.5mm; margin-top:2.5mm;
              font-size:8.5pt; line-height:1.45; color:#6d7378; }
  .section-gap { height:10mm; }

  .profile-p { font-size:10.5pt; line-height:1.65; color:#33393e; margin-bottom:4mm; }
  .profile-p:last-of-type { margin-bottom:0; }
  .chips { display:flex; flex-wrap:wrap; gap:2.5mm; margin-top:5mm; }
  .chip { font-size:8pt; font-weight:700; padding:1.8mm 3.5mm; border-radius:99px; background:#e8eaed; color:#43494e; }
  .chip.pos { background:var(--pos-bg); color:#0c7a45; }
  .chip.neg { background:var(--neg-bg); color:#b93c3c; }
  .chip.mut { background:#e8eaed; color:var(--muted); }
  .chip.chk { font-size:7.5pt; white-space:nowrap; }
  .chk-cell { width:34mm; text-align:left; }
  .row-snip { font-size:8pt; line-height:1.45; color:#43494e; margin-top:1.8mm; font-style:italic; max-width:115mm; }
  .vf { background:var(--gray-wash); border-radius:4mm; padding:4mm 6mm; margin:-2mm 0 6mm; }
  .vf-label { font-size:7pt; font-weight:700; letter-spacing:0.12em; color:var(--muted); text-transform:uppercase; margin-bottom:2mm; }
  .vf-row { display:flex; gap:9mm; }
  .vf-v { font-size:14pt; font-weight:800; }
  .vf-l { font-size:7.5pt; color:var(--muted); margin-top:0.5mm; }
  .quote { background:var(--gray-wash); border-radius:4mm; padding:5mm 7mm; margin-top:5mm; }
  .quote-t { font-size:9.5pt; line-height:1.6; color:#33393e; }
  .quote-src { font-size:7pt; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:var(--muted); margin-top:2.5mm; }
  .quote-source { font-size:8pt; line-height:1.4; color:var(--muted); margin-top:2.5mm; }
  .quote-source a { color:var(--violet); text-decoration:underline; }
  .examples-head { font-size:7pt; font-weight:700; letter-spacing:0.12em; color:var(--violet); margin-top:8mm; }

  .note { display:flex; gap:3.5mm; margin-bottom:5mm; }
  .note-arr { color:var(--pos); font-weight:800; font-size:11pt; line-height:1.5; }
  .note p { font-size:10.5pt; line-height:1.6; color:#33393e; max-width:160mm; }
  .note.small p { font-size:9.5pt; }
  .notes.concl .note { margin-bottom:7mm; }
  .notes.concl .note p { font-size:11pt; }

  .rep-table { margin-bottom:6mm; }
  .rep-table td { padding:3.2mm 3mm; }
  .matrix-table td { padding:4mm 3mm; }
  table.dense td { padding:3.6mm 3mm; }
  .matrix-table.dense td { padding:2.3mm 3mm; }
  .cell-sub { font-size:7.5pt; color:var(--muted); margin-top:1mm; font-weight:400; }
  .prompt-detail { padding:5mm 7mm; margin-bottom:4mm; flex-shrink:0; }
  .prompt-full { font-size:10pt; font-weight:700; line-height:1.45; white-space:pre-wrap; overflow-wrap:anywhere; }
  .prompt-sub { font-size:8pt; line-height:1.4; color:var(--muted); margin-top:2mm; overflow-wrap:anywhere; }
  .prompt-metrics { display:grid; grid-template-columns:repeat(4,1fr); gap:3mm; margin-top:3mm; font-size:9pt; line-height:1.5; }
  .prompt-metrics .cap { font-size:6.5pt; margin:0 0 1mm; letter-spacing:0.07em; }
  .pattern-card { padding:6mm 8mm; margin-bottom:5mm; }
  .pattern-card .card-text { font-size:9.5pt; margin-top:1mm; }
  .pattern-count { font-size:8.5pt; font-weight:700; color:var(--muted); white-space:nowrap; }
  .pattern-quote { font-size:9pt; line-height:1.5; border-left:0.6mm solid var(--line); padding-left:3mm; margin-top:3mm; }
  .pattern-quote .row-sub { margin-top:1mm; }
  .source-url { overflow-wrap:anywhere; word-break:break-word; margin-top:2mm; }
  .source-url a { color:inherit; text-decoration:none; }
  .callout { background:#f2effd; border-radius:5mm; padding:7mm 8mm; margin-top:4mm; }
  .callout-label { font-size:8pt; font-weight:800; letter-spacing:0.16em; color:var(--violet); text-transform:uppercase; margin-bottom:2mm; }
  .callout-item { margin-top:3.5mm; }
  .callout-t { font-size:10pt; font-weight:700; }
  .callout-x { font-size:9.5pt; line-height:1.55; color:#43494e; margin-top:1mm; }
  .callout-note { font-size:9pt; line-height:1.5; color:var(--muted); margin-top:4mm; }

  .concl-title { font-size:24pt; margin-bottom:6mm; }
  .hairline { border-top:1px solid var(--line); margin-bottom:9mm; }
  .ftr { margin-top:auto; padding-top:5mm; border-top:1px solid var(--line);
         text-align:center; font-size:7.5pt; color:var(--muted2); }
`;

const html = `<!DOCTYPE html>
<html lang="${d.lang === 'en' ? 'en' : 'ru'}">
<head>
<meta charset="utf-8">
<title>${esc((d.brand && d.brand.name) || '')} — Динамика видимости в ИИ</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Golos+Text:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
<style>${css}${analysis ? monitoring.css : ''}</style>
</head>
<body>
${pages.map((p, i) => `<section class="page" data-page="${i + 1}">${p}</section>`).join('\n')}
<script>
${analysis ? "window.addEventListener('load', () => document.fonts.ready.then(" + monitoring.paginate.toString() + "));" : ""}
// Диагностика переполнения: .page имеет overflow:hidden, поэтому лишний контент
// молча обрезается в PDF. Скрипт помечает такие страницы data-overflow="<px>".
// Читается через: chrome --headless --dump-dom | grep data-overflow
document.querySelectorAll('.page').forEach((p) => {
  const over = p.scrollHeight - p.clientHeight;
  if (over > 1) p.setAttribute('data-overflow', String(over));
});
</script>
</body>
</html>`;

// Подписи, зашитые в рендерер (шапки таблиц, дефолтные надзаголовки секций).
// Контент приходит из JSON уже на нужном языке — здесь переводится только «рама».
// Ключи применяются от длинных к коротким, чтобы «ПЛАТФОРМЫ × ТЕМЫ» не распалось
// на «ПЛАТФОРМА» + хвост.
const UI_EN = {
  'ДИНАМИКА ВИДИМОСТИ В ИИ': 'AI VISIBILITY DYNAMICS',
  'ЦИТИРУЕТСЯ В НЕГАТИВ. ОТВЕТАХ': 'CITED IN NEGATIVE ANSWERS',
  'ДОЛЯ НЕГАТИВА В ТЕМЕ': 'NEGATIVE SHARE IN TOPIC',
  'РАЗБОР ПО ДРАЙВЕРАМ': 'DRIVER BREAKDOWN',
  'ПРОФИЛИ КОНКУРЕНТОВ': 'COMPETITOR PROFILES',
  'ПРОФИЛЬ БРЕНДА И КОНКУРЕНТОВ': 'BRAND AND COMPETITOR PROFILES',
  'На чём строится негатив': 'What the criticism rests on',
  'ИСТОЧНИКИ НЕГАТИВА': 'SOURCES OF NEGATIVITY',
  'Чем снижать негатив': 'How to reduce negativity',
  'НЕГАТИВ. ОТВЕТОВ': 'NEGATIVE ANSWERS',
  'ПЛАТФОРМЫ × ТЕМЫ': 'PLATFORMS × TOPICS',
  'УПОМИНАНИЙ ТЕМЫ': 'TOPIC MENTIONS',
  'КЛАСС ИСТОЧНИКА': 'SOURCE CLASS',
  'ЗА ЧТО КРИТИКУЮТ': 'WHAT DRAWS CRITICISM',
  'ДОЛЯ НЕГАТИВА': 'NEGATIVE SHARE',
  'Краткие выводы': 'Key takeaways',
  'ВНЕШНИЙ ФАКТОР': 'EXTERNAL FACTOR',
  'ЛИНИЯ КРИТИКИ': 'LINE OF CRITICISM',
  'ОХВАТ ОТВЕТОВ': 'ANSWER COVERAGE',
  'ПО ПЛАТФОРМАМ': 'BY PLATFORM',
  'ПРОФИЛЬ БРЕНДА': 'BRAND PROFILE',
  'ПО КЛАСТЕРАМ': 'BY CLUSTER',
  'ДОЛЯ ЦИТАТ': 'CITATION SHARE',
  'ПРОДОЛЖЕНИЕ': 'CONTINUED',
  'УПОМИНАНИЯ': 'MENTIONS',
  'КОНКУРЕНТЫ': 'COMPETITORS',
  'ВОСПРИЯТИЕ': 'PERCEPTION',
  'ПЛАТФОРМА': 'PLATFORM',
  'КОНКУРЕНТ': 'COMPETITOR',
  'РЕПУТАЦИЯ': 'REPUTATION',
  'ЧТО ДЕЛАТЬ': 'WHAT TO DO',
  'ИСТОЧНИКИ': 'SOURCES',
  'ДРАЙВЕРЫ': 'DRIVERS',
  'Площадки:': 'Outlets:',
  'ИСТОЧНИК': 'SOURCE',
  'СТРАНИЦА': 'PAGE',
  'ЗАПРОСЫ': 'QUERIES',
  'КЛАСТЕР': 'CLUSTER',
  'СВОДКА': 'SUMMARY',
  'ПРОМПТОВ': 'PROMPTS',
  'СДВИГ': 'SHIFT',
  'ЦИТАТ': 'CITATIONS',
  'ТИП': 'TYPE',
};

const localized =
  d.lang === 'en'
    ? Object.entries(UI_EN)
        .sort((a, b) => b[0].length - a[0].length)
        .reduce((acc, [ru, en]) => acc.split(ru).join(en), html)
    : html;

fs.writeFileSync(outPath, localized, { flag: 'wx' });
console.log(`OK: ${outPath} (${pages.length} стр.)`);
