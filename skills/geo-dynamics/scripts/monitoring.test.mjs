import test from 'node:test';
import { URL } from 'node:url';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import monitoring from './monitoring.cjs';

const fixture = () => JSON.parse(readFileSync(new URL('../references/example.json', import.meta.url), 'utf8')).monitoring;

test('all prompts, including no answers and opposite provider changes', () => {
  const { rows } = monitoring.analyze(fixture()).promptCoverage;
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[2].total.current, { responses: 3, mentions: 2 });
  assert.deepEqual(rows[2].total.current, rows[2].total.previous);
  assert.equal(rows[2].cells[0].previous.mentions, 0);
  assert.equal(rows[2].cells[0].current.mentions, 1);
  assert.equal(rows[2].cells[1].previous.mentions, 1);
  assert.equal(rows[2].cells[1].current.mentions, 0);
  assert.equal(rows[5].total.current, undefined);
});

test('one-sided cells remain visible but do not influence changes', () => {
  const input = fixture();
  input.previous = input.previous.filter(r => r.provider_slug !== 'gemini');
  input.current[0].response_text = '   ';
  let row = monitoring.analyze(input).promptCoverage.rows[0];
  assert.deepEqual(row.total.current, { responses: 1, mentions: 1 });
  assert.equal(row.cells[2].current.responses, 1);
  input.current = input.current.filter(r => r.provider_slug === 'gemini');
  row = monitoring.analyze(input).promptCoverage.rows[0];
  assert.equal(row.total.unmatched, true);
  assert.equal(monitoring.analyze(input).details.negativeTopics.comparison, null);
});

test('baseline separates verified objections from negative sentiment and deduplicates topics', () => {
  const input = fixture();
  input.mode = 'baseline';
  delete input.previous;
  input.current[13].claims.push(input.current[13].claims[0]);
  const { objections, negativeTopics } = monitoring.analyze(input).details;
  assert.equal(objections.answers, 3);
  assert.equal(objections.negative, 2);
  assert.equal(objections.comparison, null);
  assert.equal(negativeTopics.mentions, 9);
  assert.equal(negativeTopics.classified, 2);
  assert.equal(negativeTopics.topics[0].answers, 2);
  assert.equal(negativeTopics.examples.length, 2);
  input.current[13].claims[0].quote = 'Invented claim';
  assert.throws(() => monitoring.analyze(input), /unverified/);
});

test('exclude first-party and rival hosts, deduplicate pages and answers, require every verdict', () => {
  const input = fixture();
  const sources = input.current[0].citations;
  sources.push({ ...sources[0], url: sources[0].url + '?utm_source=social#intro' });
  const result = monitoring.analyze(input).details.domainsAndPages;
  assert.deepEqual([result.domains, result.pages, result.missing, result.unknown, result.missedDomains], [3,5,3,1,1]);
  assert.equal(result.hosts[0].answers, 3);
  sources.push({url:'https://crm-guide.example/other'});
  assert.equal(monitoring.analyze(input).details.domainsAndPages.missedDomains, 0);
});

test('distinguish incomplete evidence from absence, reject duplicate IDs', () => {
  const input = fixture();
  delete input.current[0].citations;
  delete input.current[0].claims;
  delete input.current[0].sentiment;
  const details = monitoring.analyze(input).details;
  assert.equal(details.domainsAndPages, null);
  assert.equal(details.objections, null);
  assert.equal(details.negativeTopics, null);
  input.current.push(input.current[0]);
  assert.throws(() => monitoring.analyze(input), /repeated/);
});
