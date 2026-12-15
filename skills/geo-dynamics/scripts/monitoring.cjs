/* global module, URL, document */
'use strict';

function check(ok, field) {
  if (!ok) throw new Error('monitoring: ' + field);
}
const isText = s => typeof s === 'string' && s.trim().length > 0;
const normalize = s => s.replace(/\s+/gu, ' ').trim().toLowerCase();
function catalog(rows, key, label) {
  check(Array.isArray(rows) && rows.length, 'missing ' + key + ' catalog');
  const map = new Map();
  for (const row of rows) {
    check(isText(row?.[key]) && isText(row[label]) && !map.has(row[key]), 'invalid or duplicate ' + key);
    map.set(row[key], row[label]);
  }
  return map;
}

function externalPages(rows, excluded) {
  const pages = new Map(), domains = new Map();
  for (const row of rows) {
    if (!Array.isArray(row.citations)) return null;
    for (const source of row.citations) {
      if (!source?.url || source.used === false || source.own || source.competitor) continue;
      if (!URL.canParse(source.url)) continue;
      const link = new URL(source.url);
      if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password) continue;
      const domain = link.hostname.replace(/^www\./, '').replace(/\.$/, '');
      if (excluded.some(host => domain === host || domain.endsWith('.' + host))) continue;
      link.hash = '';
      for (const param of [...link.searchParams.keys()]) {
        if (/^(utm_.*|gclid|yclid|fbclid)$/i.test(param)) link.searchParams.delete(param);
      }
      const url = link.href;
      const item = pages.get(url) || { url, title: source.title || domain, domain, ids: new Set(), providers: new Set(), statuses: new Set() };
      item.ids.add(row.id);
      item.providers.add(row.provider_slug);
      item.statuses.add(source.brand_page_verification?.status ?? null);
      pages.set(url, item);
    }
  }
  const urls = [];
  let unknown = 0;
  for (const item of pages.values()) {
    const { domain, url, title, ids, providers, statuses } = item;
    const host = domains.get(domain) || { domain, missing: 0, present: 0, unknown: 0, ids: new Set() };
    domains.set(domain, host);
    if (statuses.has('confirmed')) host.present++;
    else if (statuses.size === 1 && statuses.has('not_found')) {
      host.missing++;
      for (const id of ids) host.ids.add(id);
      urls.push({ title, url, answers: ids.size, providers: providers.size });
    } else { host.unknown++; unknown++; }
  }
  const missed = h => !h.present && !h.unknown;
  const hosts = [...domains.values()].filter(h => h.missing).sort((a,b) =>
    Number(missed(b)) - Number(missed(a)) || b.ids.size - a.ids.size || a.domain.localeCompare(b.domain));
  return { domains: domains.size, pages: pages.size, unknown, missing: urls.length,
    missedDomains: hosts.filter(missed).length,
    hosts: hosts.slice(0,4).map(({ids, ...host}) => ({...host, answers: ids.size})),
    urls: urls.sort((a,b) => b.answers - a.answers || a.url.localeCompare(b.url)).slice(0,4) };
}

function analyze(input) {
  const dynamics = input.mode === 'dynamics';
  check(dynamics || input.mode === 'baseline', 'mode must be baseline or dynamics');
  const prompts = catalog(input.prompts, 'id', 'text');
  const providers = catalog(input.providers, 'slug', 'name');
  check(providers.size <= 12, 'at most 12 platforms');
  const excluded = ['own_domains','competitor_domains'].flatMap(key => {
    check(Array.isArray(input[key]), 'missing ' + key);
    return input[key].map(host => {
      check(isText(host) && !/[\s/@:?#]/.test(host), 'expected a hostname in ' + key);
      return new URL('https://' + host).hostname.replace(/^www\./,'').replace(/\.$/,'');
    });
  });
  const matrix = new Map([...prompts.keys()].map(id => [id, new Map([...providers.keys()].map(slug => [slug, {}]))]));
  const seen = new Set();
  function read(period) {
    const rows = input[period];
    check(Array.isArray(rows), 'missing ' + period + ' responses');
    const result = [];
    for (const row of rows) {
      check(isText(row?.id) && !seen.has(row.id), 'invalid or repeated response ID');
      seen.add(row.id);
      const cell = matrix.get(row.prompt_id)?.get(row.provider_slug);
      check(cell, 'response outside prompt or platform selection');
      check(typeof row.response_text === 'string', 'full response_text required');
      if (!row.response_text.trim()) continue;
      check(typeof row.brand_mentioned === 'boolean', 'missing mention flag');
      const count = cell[period] ??= { responses: 0, mentions: 0 };
      count.responses++;
      if (row.brand_mentioned) count.mentions++;
      const claims = new Map();
      if (row.brand_mentioned && row.claims != null) {
        check(Array.isArray(row.claims), 'claims must be an array');
        const text = normalize(row.response_text);
        for (const claim of row.claims) {
          check(isText(claim?.label) && isText(claim.quote) && text.includes(normalize(claim.quote)), 'unverified objection excerpt for ' + row.id);
          claims.set(normalize(claim.label), claim);
        }
      }
      result.push({ ...row, verified: claims, cell });
    }
    return result;
  }
  const current = read('current');
  check(dynamics || !input.previous?.length, 'baseline cannot have previous responses');
  const previous = dynamics ? read('previous') : [];
  const paired = row => row.cell.current && row.cell.previous;
  const before = previous.filter(paired), after = current.filter(paired);
  const rows = [...prompts].map(([id, text]) => {
    const cells = [...matrix.get(id).values()];
    const shared = cells.filter(c => c.current && c.previous);
    const total = {};
    for (const cell of dynamics && shared.length ? shared : cells) {
      for (const period of ['previous','current']) {
        if (!cell[period]) continue;
        const sum = total[period] ??= { responses: 0, mentions: 0 };
        sum.responses += cell[period].responses;
        sum.mentions += cell[period].mentions;
      }
    }
    total.unmatched = dynamics && !shared.length;
    return { text, total, cells, unmatched: total.unmatched };
  });
  const mentioned = r => r.brand_mentioned;
  const negative = r => r.sentiment === 'negative';
  const verified = r => r.verified.size > 0;
  function stats(list) {
    const mentions = list.filter(mentioned);
    return { mentions: mentions.length, answers: mentions.filter(verified).length, negative: mentions.filter(negative).length };
  }
  function topics(list) {
    const buckets = new Map();
    for (const row of list) for (const [key, {label}] of row.verified) {
      const bucket = buckets.get(key) || { label, answers: 0, negative: 0 };
      bucket.answers++;
      if (negative(row)) bucket.negative++;
      buckets.set(key, bucket);
    }
    return [...buckets.values()].sort((a,b) => b.answers - a.answers || a.label.localeCompare(b.label)).slice(0,5);
  }
  function examples(list) {
    const used = new Set(), examples = [];
    for (const row of list) {
      const quote = row.verified.values().next().value?.quote;
      if (!quote || used.has(normalize(quote))) continue;
      used.add(normalize(quote));
      examples.push({ quote, prompt: prompts.get(row.prompt_id), provider: providers.get(row.provider_slug),
        date: row.created_at, sentiment: row.sentiment });
      if (examples.length === 2) break;
    }
    return examples;
  }
  const mentions = current.filter(mentioned), criticisms = mentions.filter(negative);
  const objections = mentions.filter(verified).sort((a,b) => Number(negative(a)) - Number(negative(b)));
  const base = stats(current), a = stats(before), b = stats(after);
  const comparison = a.mentions && b.mentions ? { before: a, after: b } : null;
  const hasTone = r => ['positive','negative','neutral'].includes(r.sentiment);
  const reviewed = r => Array.isArray(r.claims);
  const sharedMentions = [...before, ...after].filter(mentioned);
  const domainsAndPages = externalPages(current, excluded);
  if (domainsAndPages && before.length) {
    const prev = externalPages(before, excluded), next = externalPages(after, excluded);
    if (prev && next) domainsAndPages.comparison = { before: prev, after: next };
  }
  const details = {
    domainsAndPages,
    objections: mentions.every(reviewed) ? { ...base, negative: objections.every(hasTone) ? objections.filter(negative).length : '—',
      topics: topics(objections), examples: examples(objections),
      comparison: sharedMentions.every(reviewed) ? comparison : null } : null,
    negativeTopics: mentions.every(hasTone) ? { ...base, classified: criticisms.filter(verified).length,
      topics: topics(criticisms), examples: examples(criticisms),
      comparison: sharedMentions.every(hasTone) ? comparison : null } : null,
  };
  return { promptCoverage: { dynamics, providers: [...providers.values()], rows }, details };
}

// Rendering adapters use the host skill’s own typography and KPI strip.
const css = `
  h1 { text-wrap:balance; }
  .hero-note { font-size:8pt; line-height:1.5; color:var(--muted); margin-top:4mm; }
  .pc-index { --brand-wash:#f5f2ff; }
  .pc-grid .pc-mut { background:var(--gray-wash); }
  .detail-table { table-layout:fixed; }
  .detail-table th:first-child { width:43%; }
  .detail-table th { letter-spacing:.03em; overflow-wrap:anywhere; }
  .detail-table td { overflow-wrap:anywhere; }
  .detail-example .quote, .pc-row { flex-shrink:0; }
  .pc-heading { font-size:13pt; margin-bottom:5mm; letter-spacing:-.02em; }
  .pc-table { table-layout:fixed; font-variant-numeric:tabular-nums; }
  .pc-table th { letter-spacing:.03em; padding:0 2mm 3mm; }
  .pc-table th:first-child { width:32%; }
  .pc-table td { padding:2.6mm 2mm; font-size:9.5pt; overflow-wrap:anywhere; }
  .pc-table td.num { font-weight:600; }
  .pc-legend { max-width:none; font-size:9pt; margin-bottom:4mm; }
  .pc-row { border-top:1px solid var(--line); padding:3mm 0; overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
  .pc-meta { display:flex; align-items:baseline; gap:3mm; font-size:9pt; }
  .pc-meta span { margin-left:auto; font-weight:600; }
  .pc-text { margin-top:1.2mm; font-weight:600; font-size:10pt; line-height:1.32; }
  .pc-grid { display:grid; gap:1.3mm; margin-top:2mm; }
  .pc-cell { display:flex; flex-direction:column; gap:.6mm; border-radius:1.6mm; padding:1.5mm 2mm; font-size:8.5pt; line-height:1.25; background:var(--gray-wash); }
  .pc-cell span { font-size:7.8pt; color:#515961; }
  .pc-cell b { font-weight:600; }
  .pc-pos { background:var(--pos-wash); color:#087747; }
  .pc-neg { background:var(--neg-wash); color:#ae3232; }
  .pc-index { display:flex; flex-wrap:wrap; gap:1.5mm 2mm; margin-top:3mm; }
  .pc-index a { color:var(--violet); font-size:8pt; font-weight:600; background:var(--brand-wash); border-radius:2mm; padding:2mm 3mm; text-decoration:none; }

  .rep-table.detail-table td { padding:2.7mm 3mm; }
  .detail-intro { margin-top:7mm; }
  .detail-intro h3 { font-size:14pt; font-weight:800; letter-spacing:-0.02em; margin-bottom:2mm; }
  .detail-intro .sublead { max-width:100%; margin-bottom:4mm; font-size:9pt; }
  .domain-pages .hero-note { margin-top:0; }
  .detail-table .name-cell { overflow-wrap:anywhere; }
  .detail-table .row-name, .detail-example .row-name { font-size:10pt; overflow-wrap:anywhere; }
  .detail-table .source-url { margin-top:1mm; }
  .detail-table .source-url a { color:var(--violet); }
  .detail-example .quote-t { margin-top:2mm; overflow-wrap:anywhere; }
  .detail-example .examples-head { margin-top:2mm; }
`;

function render(d, {esc, chunk, kpiStrip}) {
  const {promptCoverage, details} = analyze(d.monitoring);
  const t = (ru, en) => d.lang === 'en' ? en : ru;
  function promptPages(data) {
    if (!data?.rows?.length) return { overview: '', appendix: [] };
    const en = d.lang === 'en', { dynamics, providers } = data;
    const t = (ru, english) => en ? english : ru;
    const labels = dynamics
      ? [t('Чаще', 'More often'), t('Реже', 'Less often'), t('Без изменений', 'Unchanged'), t('Без сравнения', 'Unmatched')]
      : [t('Во всех ответах', 'All answers'), t('В части ответов', 'Some answers'), t('Без упоминаний', 'No mentions'), t('Нет ответов', 'No answers')];
    const kind = ({ current: a, previous: b, unmatched }) => {
      if (unmatched) return 3;
      if (!a?.responses || (dynamics && !b?.responses)) return 3;
      if (!dynamics) return !a.mentions ? 2 : a.mentions === a.responses ? 0 : 1;
      const diff = a.mentions * b.responses - b.mentions * a.responses;
      return diff > 0 ? 0 : diff < 0 ? 1 : 2;
    };
    const rate = a => a?.responses ? 100 * a.mentions / a.responses : 0;
    const format = new Intl.NumberFormat(en ? 'en-US' : 'ru-RU', { maximumFractionDigits: 2 });
    const fraction = a => a?.responses ? a.mentions + '/' + a.responses : '—';
    const color = group => group === 0 ? 'pos' : group === (dynamics ? 1 : 2) ? 'neg' : 'mut';
    const rows = data.rows.map(row => {
      const { current, previous } = row.total, group = kind(row.total);
      const change = dynamics && group !== 3 ? rate(current) - rate(previous) : 0;
      return { ...row, group, change };
    }).sort((a, b) => a.group - b.group || (dynamics
      ? Math.abs(b.change) - Math.abs(a.change) : rate(b.total.current) - rate(a.total.current)));
    const counts = items => {
      const result = [0, 0, 0, 0];
      for (const item of items) result[kind(item)]++;
      return result;
    };
    const totals = counts(rows.map(r => r.total));
    const title = dynamics ? t('Как меняется охват по запросам', 'How prompt coverage changed')
      : t('Где ИИ упоминает бренд', 'Where AI mentions the brand');
    const lead = dynamics
      ? t('Сравниваем долю ответов с упоминанием бренда. Для каждого запроса учитываем только платформы, которые дали содержательные ответы в обоих периодах.',
          'We compare the share of answers mentioning the brand. Each prompt uses only platforms that returned substantive answers in both periods.')
      : t('Для каждого запроса считаем, в скольких содержательных ответах ИИ упомянул бренд. Запросы без ответов показаны отдельно.',
          'Each prompt is grouped by how often the brand appears in substantive answers. Prompts without answers are counted separately.');
    const overview = '<div class="eyebrow">' + t('Запросы', 'Prompts') + ' · ' + rows.length + '</div><h2>' + title + '</h2>' +
      '<p class="sublead">' + lead + '</p>' +
      kpiStrip(labels.map((label, i) => ({ label, value: totals[i], value_tone: color(i) }))) +
      (providers.length ? '<h3 class="pc-heading">' + t('Запросы по платформам', 'Prompts by platform') + '</h3>' +
        '<table class="pc-table"><thead><tr><th>' + t('Платформа', 'Platform') + '</th>' +
        labels.map(label => '<th class="num">' + label + '</th>').join('') + '</tr></thead><tbody>' +
        providers.map((name, i) => '<tr><td class="row-name">' + esc(name) + '</td>' +
          counts(rows.map(r => r.cells[i])).map((n, k) => '<td class="num wash-' +
            (n && color(k) !== 'mut' ? color(k) : 'gray') + '">' + n + '</td>').join('') + '</tr>').join('') +
        '</tbody></table>' : '') +
      '<p class="hero-note">' + t('Все запросы — в приложении после выводов. Выберите группу для перехода.',
        'See all prompts after the conclusions. Select a group to jump to it.') + '</p>' +
      '<div class="pc-index">' + labels.map((label, i) => {
        if (!totals[i]) return '';
        const first = totals.slice(0, i).reduce((a, b) => a + b, 1);
        const last = first + totals[i] - 1;
        return '<a href="#prompt-' + first + '">' + label + ' · ' + first + (first === last ? '' : '–' + last) + '</a>';
      }).join('') + '</div>';

    function rowHtml(row, number) {
      const { total, group, change, cells } = row;
      const label = group === 3 && !total.current?.responses && !total.previous?.responses ? t('Нет ответов', 'No answers')
        : dynamics && group === 2 && cells.some(pair => kind(pair) < 2) ? t('Без изменений в целом', 'Unchanged overall')
        : dynamics && group === 0 && !total.previous.mentions ? t('Появился', 'Appeared')
        : dynamics && group === 1 && !total.current.mentions ? t('Пропал', 'Disappeared') : labels[group];
      const delta = change ? (Math.abs(change) < 0.01 ? (change > 0 ? '↑ ' : '↓ ') + t('<0,01', '<0.01') :
        (change > 0 ? '+' : '−') + format.format(Math.abs(change))) + t(' п.п.', ' pp') : '';
      const cellsHtml = cells.map((pair, i) => {
        const k = kind(pair);
        const dir = dynamics && k < 2 ? (k === 0 ? '↑ ' : '↓ ') : '';
        const result = dynamics && (pair.previous || pair.current)
          ? fraction(pair.previous) + ' → ' + fraction(pair.current) : fraction(pair.current);
        return '<div class="pc-cell pc-' + color(k) + '"><span>' + esc(providers[i]) + '</span><b>' +
          dir + result + '</b></div>';
      }).join('');
      const overall = row.unmatched ? "—" : (dynamics && total.previous ? fraction(total.previous) + ' → ' : '') + fraction(total.current);
      const leaders = row.leaders?.length ? t('Лидеры', 'Leading brands') + ' — ' + esc(row.leaders.join(', ')) : '';
      return '<div class="pc-row"><div id="prompt-' + number + '" class="pc-meta"><b class="' + color(group) + '">' + number + ' · ' +
        label + '</b><span>' + overall + '</span>' +
        (delta ? '<b class="' + color(group) + '">' + esc(delta) + '</b>' : '') +
        '</div><div class="pc-text">' + esc(row.text) + '</div>' +
        (leaders ? '<div class="row-sub">' + leaders + '</div>' : '') +
        (cells.length ? '<div class="pc-grid" style="grid-template-columns:repeat(' + Math.min(4, cells.length) +
          ',minmax(0,1fr))">' + cellsHtml + '</div>' : '') + '</div>';
    }

    const appendix = [];
    const legend = dynamics
      ? t('Было → стало. Дробь — ответы с брендом из всех ответов. Изменение охвата рассчитано по общим платформам. Прочерк — нет данных.',
          'Previous → current. Fractions show answers mentioning the brand out of all answers. Changes use shared platforms. A dash means no data.')
      : t('В каждой дроби — число ответов с брендом из всех содержательных ответов. Прочерк — нет данных.',
          'Fractions show answers mentioning the brand out of all substantive answers. A dash means no data.');
    const head = index => '<div class="eyebrow">' + t('Приложение · Запросы', 'Appendix · Prompts') +
      ' · ' + index + '</div><h2>' + (dynamics ? t('Динамика по каждому запросу', 'Changes by prompt') :
        t('Охват по каждому запросу', 'Coverage by prompt')) + '</h2><p class="sublead pc-legend">' + legend + '</p>';
    // Pre-pack complete rows for the HTML preview. The PDF paginator measures
    // actual line wraps and can move a whole row onto a continuation page.
    let page = '', used = 0;
    const providerLines = chunk(providers, 4).reduce((sum, names) =>
      sum + 15 + 5 * (Math.max(...names.map(name => Math.ceil(name.length / 19))) - 1), 0);
    rows.forEach((row, i) => {
      const mm = 15 + Math.ceil(row.text.length / 51) * 5.3 + providerLines +
        (row.leaders?.length ? 5 * Math.ceil((row.leaders.join(', ').length + 14) / 80) : 0);
      check(mm <= 230, 'one complete prompt exceeds A4');
      if (page && used + mm > 203) {
        appendix.push(page);
        page = '';
        used = 0;
      }
      if (!page) page = head(appendix.length + 1);
      page += rowHtml(row, i + 1);
      used += mm;
    });
    appendix.push(page);
    return { overview, appendix };
  }

  function detailBlocks(details) {
    const en = d.lang === 'en';
    const t = (ru, english) => en ? english : ru;
    const pct = (n, total) => total ? (100 * n / total).toLocaleString(en ? 'en-US' : 'ru-RU', { maximumFractionDigits: 1 }) + '%' : '—';
    const short = (text, max) => {
      const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
      return esc(chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join(''));
    };
    const heading = (section, title, lead) => `<div class="eyebrow">${esc(section)}</div><h2>${esc(title)}</h2><p class="sublead">${esc(lead)}</p>`;
    const rows = (headers, items) => `<table class="rep-table detail-table">
      <thead><tr>${headers.map((h, i) => `<th class="${i ? 'num' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${items.map(([name, ...numbers]) => `<tr><td class="name-cell">${name}</td>${numbers.map(n => `<td class="num wash-gray">${esc(n)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const answers = t('Ответы', 'Answers');
    const output = { domains: '', objections: '', negativeTopics: '' };
    function subsection(title, lead) {
      return `<div class="detail-intro"><h3>${esc(title)}</h3><p class="sublead">${esc(lead)}</p></div>`;
    }
    function domains(s) {
      if (!s) return '';
      const title = t('Домены и страницы', 'Domains and pages');
      const comparison = s.comparison;
      const trend = comparison ? t(
        ` На общих парах «запрос × платформа» число внешних доменов — ${comparison.before.domains} → ${comparison.after.domains}, страниц — ${comparison.before.pages} → ${comparison.after.pages}.`,
        ` On matched prompt and platform pairs, external domains: ${comparison.before.domains} → ${comparison.after.domains}, pages: ${comparison.before.pages} → ${comparison.after.pages}.`
      ) : '';
      if (!s.pages) return subsection(title, t('За период ИИ не цитировал внешние площадки.', 'No external pages were cited this period.') + trend);
      const summary = t(
        `В текущем периоде внешних доменов — ${s.domains}, страниц — ${s.pages}. Бренд не найден на ${s.missing} из ${s.pages} страниц. Без результата проверки — ${s.unknown}.`,
        `Current external domains: ${s.domains}. Pages with no brand mention: ${s.missing} of ${s.pages}. Pages without a verdict: ${s.unknown}.`
      );
      if (!s.missing) return subsection(title, (s.pages === s.unknown
        ? t(`Внешних страниц — ${s.pages}. Результатов проверки на упоминание бренда пока нет.`, `No verdicts yet for the ${s.pages} external pages.`)
        : summary) + trend);
      const hosts = s.hosts.map(h => [
        `<div class="row-name">${short(h.domain, 42)}</div>`, h.missing, h.present, h.unknown, h.answers,
      ]);
      const urls = s.urls.map(u => {
        const link = /^https?:\/\//i.test(u.url) ? `<a href="${esc(u.url)}" rel="noopener noreferrer">${short(u.url, 64)}</a>` : '';
        return [`<div class="row-name">${short(u.title, 50)}</div><div class="row-sub source-url">${link}</div>`, u.answers, u.providers];
      });
      const lead = summary + ' ' + t(
        `Упущенные домены — ${s.missedDomains} из ${s.domains}. На них проверены все цитируемые страницы и нигде не найден бренд.`,
        `Missed domains: ${s.missedDomains} of ${s.domains}. All cited pages on these domains were checked and none mentioned the brand.`
      );
      return `<div class="domain-summary">${subsection(title, lead + trend)}
        ${rows([t('Домен', 'Domain'), t('Без бренда', 'Absent'), t('С брендом', 'Present'), t('Неясно', 'Unknown'), answers], hosts)}</div>
        <div class="domain-pages">${rows([t('Страницы без бренда', 'Pages without the brand'), answers, t('Платформы', 'Platforms')], urls)}
        <p class="hero-note">${t('Показано до четырёх доменов и четырёх страниц. Ответы со ссылками на страницы без бренда считаются один раз в каждой строке.',
          'Up to four domains and four pages are shown. Answers citing pages without the brand are counted once per row.')}</p></div>`;
    }
    output.domains = domains(details?.domainsAndPages);
    for (const key of ['negativeTopics', 'objections']) {
      const r = details?.[key], negative = key === 'negativeTopics';
      if (!r) continue;
      const rate = a => `${pct(a.answers, a.mentions)} (${a.answers} / ${a.mentions})`;
      const trend = !negative && r.comparison ? t(
        ` Доля возражений на общих парах «запрос × платформа» — ${rate(r.comparison.before)} → ${rate(r.comparison.after)}.`,
        ` Objection share on matched prompt and platform pairs: ${rate(r.comparison.before)} → ${rate(r.comparison.after)}.`
      ) : '';
      if (!negative && !r.answers) {
        output.objections = subsection(t('Возражения', 'Objections'), (r.mentions
          ? t(`В ответах с упоминанием бренда (${r.mentions}) подтверждённых возражений не найдено.`, `No verified objections were found in the ${r.mentions} answers mentioning the brand.`)
          : t('Бренд не упоминался в ответах за период.', 'No answers mentioned the brand this period.')) + trend);
        continue;
      }
      let block = negative
        ? heading(t('Репутация', 'Reputation'), t('Негатив и темы', 'Negative answers and topics'),
          t('Учитываются ответы с негативной оценкой самого бренда. Темы основаны на проверенных фрагментах. В одном ответе может быть несколько тем.',
            'Only negative assessments of the brand itself are counted. A single answer can cover several topics supported by verified excerpts.')) +
          kpiStrip([
            { value: `${r.negative} / ${r.mentions}`, label: t('Негативные ответы среди упоминаний', 'Negative answers among mentions') },
            { value: pct(r.negative, r.mentions), label: t('Доля негатива', 'Negative share'), value_tone: r.negative ? 'neg' : 'mut' },
            { value: r.classified, label: t('С подтверждённой темой', 'With verified topics') },
          ])
        : subsection(t('Возражения', 'Objections'), t(
          `ИИ отмечает ограничения в ${r.answers} из ${r.mentions} ответов с упоминанием бренда (${pct(r.answers, r.mentions)}). Из них негативных — ${r.negative}. В одном ответе может быть несколько возражений.`,
          `AI mentions drawbacks in ${r.answers} of ${r.mentions} answers about the brand (${pct(r.answers, r.mentions)}). Of these, ${r.negative} are negative. An answer may contain multiple objections.`) + trend);
      if (negative && r.comparison) {
        const negativeRate = a => `${pct(a.negative, a.mentions)} (${a.negative} / ${a.mentions})`;
        block += `<div class="sublead">${t('Доля негатива на общих парах «запрос × платформа»', 'Negative share on matched prompt and platform pairs')}<br><b>${negativeRate(r.comparison.before)} → ${negativeRate(r.comparison.after)}</b></div>`;
      }
      if (negative && !r.mentions) {
        output[key] = block + '<p class="sublead">' + t('За период бренд не упоминался.', 'The brand was not mentioned this period.') + '</p>';
        continue;
      }
      if (negative && !r.negative) {
        output[key] = block + `<p class="sublead">${t('В текущем периоде негативных ответов о бренде не было.', 'There were no negative answers about the brand in this period.')}</p>`;
        continue;
      }
      block += r.topics.length ? rows([
        negative ? t('Темы критики', 'Criticism topics') : t('Ограничение', 'Drawback'), answers,
        negative ? t('Доля среди негативных', 'Share of negative answers') : t('Из них негативных', 'Of which negative'),
      ], r.topics.map(item => [`<div class="row-name">${short(item.label, 80)}</div>`, item.answers,
        negative ? pct(item.answers, r.negative) : r.negative === '—' ? '—' : item.negative]))
        : `<p class="sublead">${t('В этих ответах нет подтверждённых фрагментов для группировки по темам.', 'No verified excerpts are available for grouping these answers by topic.')}</p>`;
      if (!negative) block = `<div class="objection-summary">${block}</div>`;
      const tones = { negative: t('Негативная', 'Negative'), neutral: t('Нейтральная', 'Neutral'), positive: t('Положительная', 'Positive') };
      for (const [i, e] of r.examples.entries()) {
        const date = Date.parse(e.date);
        const meta = [e.provider, Number.isFinite(date) ? new Date(date).toLocaleDateString(en ? 'en-GB' : 'ru-RU', { timeZone: 'Europe/Moscow' }) : '', Object.hasOwn(tones, e.sentiment) ? tones[e.sentiment] : ''].filter(Boolean).join(' · ');
        block += `<div class="detail-example">${i ? '' : `<div class="examples-head">${negative ? t('Примеры негативных ответов', 'Negative answer examples') : t('Возражения в ответах', 'Objections in context')}</div>`}
          <div class="quote"><div class="row-name">${short(e.prompt, 112)}</div>
            ${e.quote ? `<p class="quote-t">«${short(e.quote, 210)}»</p>` : `<p class="row-sub">${t('Нет подтверждённой цитаты', 'No verified excerpt')}</p>`}
            <div class="quote-src">${esc(meta)}</div></div></div>`;
      }
      output[key] = block;
    }
    return output;
  }

  const blocks = detailBlocks(details);
  const missing = (ru,en) => '<p class="sublead">' + t(ru,en) + '</p>';
  const heading = (ru,en,merge) => '<div class="eyebrow"' + (merge ? ' data-merge-previous' : '') + '>' + t(ru,en) + '</div>';
  const prompts = promptPages(promptCoverage);
  return {
    ...prompts,
    domains: heading('Источники','Sources', d.sources?.rows?.length) + (blocks.domains ||
      '<h2>' + t('Домены и страницы','Domains and pages') + '</h2>' +
      missing('Не для всех ответов получены ссылки. Полноту доменов определить нельзя.', 'Citation data is incomplete. Domain coverage is unknown.')),
    objections: heading('Восприятие бренда','Brand perception', d.brand_profile) + (blocks.objections ||
      '<h2>' + t('Возражения','Objections') + '</h2>' +
      missing('Разбор ограничений доступен не для всех ответов.', 'Some answers have not been reviewed for drawbacks.')),
    negative: blocks.negativeTopics || heading('Репутация','Reputation') +
      '<h2>' + t('Негатив и темы','Negative answers and topics') + '</h2>' +
      missing('Часть упоминаний без оценки. Доля негатива неизвестна.', 'Some mentions have no sentiment assessment. The negative share is unknown.'),
  };
}

// Reflow complete examples and prompt rows only after web fonts settle.
function paginate() {
  const pageOf = el => el.closest('.page');
  const fits = page => {
    const bottom = page.getBoundingClientRect().bottom - 44;
    return Array.from(page.children).every(el => el.getBoundingClientRect().bottom <= bottom);
  };
  const continuation = page => {
    const next = page.cloneNode(false);
    next.append(page.firstElementChild.cloneNode(true));
    page.after(next);
    return next;
  };
  for (const marker of document.querySelectorAll('[data-merge-previous]')) {
    const page = pageOf(marker);
    const prev = page.previousElementSibling;
    if (!prev || !prev.matches('.page')) continue;
    const blocks = Array.from(page.children).slice(1);
    prev.append(...blocks);
    if (fits(prev)) page.remove();
    else page.append(...blocks);
  }
  for (const item of document.querySelectorAll('.detail-example, .domain-pages')) {
    const page = pageOf(item);
    if (fits(page)) continue;
    const next = continuation(page);
    const rest = Array.from(page.children).slice(Array.from(page.children).indexOf(item));
    next.append(...rest);
  }
  const appendix = Array.from(document.querySelectorAll('.pc-legend')).map(pageOf);
  for (let i = 0; i < appendix.length; i++) {
    const page = appendix[i];
    while (!fits(page) && page.querySelectorAll('.pc-row').length > 1) {
      let next = appendix[i+1];
      if (!next) {
        next = continuation(page);
        next.append(page.children[1].cloneNode(true), page.children[2].cloneNode(true));
        appendix.push(next);
      }
      next.children[2].after(page.lastElementChild);
    }
    const next = appendix[i+1];
    if (!next) continue;
    for (const row of Array.from(next.querySelectorAll('.pc-row'))) {
      page.append(row);
      if (!fits(page)) {
        next.children[2].after(row);
        break;
      }
    }
    if (!next.querySelector('.pc-row')) {
      next.remove();
      appendix.splice(i+1, 1);
      i--;
    }
  }
  appendix.forEach((page,i) => {
    const header = page.firstElementChild;
    header.textContent = header.textContent.replace(/\d+$/, String(i+1));
  });
  document.querySelectorAll('.page').forEach((page,i) => {
    page.dataset.page = String(i+1);
    page.removeAttribute('data-overflow');
  });
}

module.exports = { analyze, render, css, paginate };
