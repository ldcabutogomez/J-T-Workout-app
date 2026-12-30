import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

test('workflow IDs are unique and all executable suites have traceable evidence in the QA matrix', () => {
  const matrix = readFileSync(new URL('../docs/QA_COVERAGE.md', import.meta.url), 'utf8');
  const suites = readdirSync(new URL('.', import.meta.url))
    .filter(file => file.endsWith('.test.ts') || /^browser(?:-[\w-]+)?\.mjs$/.test(file));
  const ids = new Set<string>();
  const linked = new Set<string>();
  for (const line of matrix.split('\n').filter(text => /^\| [A-Z]\d\d \|/.test(text))) {
    const fields = line.split('|').slice(1, -1).map(field => field.trim());
    const [id, risk, check, node, browser] = fields;
    assert.ok(!ids.has(id), 'Duplicate workflow ' + id);
    ids.add(id);
    if (id.startsWith('D')) {
      assert.equal(fields.length, 3, id + ' needs three columns');
      assert.ok(risk && check, id + ' needs related workflows and a manual check');
      continue;
    }
    assert.equal(fields.length, 5, id + ' needs five columns');
    assert.match(risk, /^P[012]$/);
    assert.ok(check && (node !== '—' || browser !== '—'), id + ' needs an expectation and a test');
    for (const [column, suffix] of [[node, '.test.ts'], [browser, '.mjs']]) {
      if (column === '—') continue;
      const references = [...column.matchAll(/\[.+?\]\(\.\.\/tests\/([\w.-]+)\)/g)];
      assert.ok(references.length, id + ' has no test links in ' + column);
      for (const [, filename] of references) {
        assert.ok(filename.endsWith(suffix) && suites.includes(filename), id + ' has an invalid reference to ' + filename);
        linked.add(filename);
      }
    }
  }
  // A suite can cover several rows. Losing one of them must still fail this check.
  const required = { A: 14, P: 11, W: 16, H: 10, S: 15, Q: 1, D: 6 };
  for (const [group, last] of Object.entries(required)) {
    for (let n = 1; n <= last; n++) {
      const id = group + String(n).padStart(2, '0');
      assert.ok(ids.has(id), 'Missing workflow ' + id);
    }
  }
  assert.deepEqual(suites.filter(file => !linked.has(file)), [], 'Link each new suite from its workflow');
});
