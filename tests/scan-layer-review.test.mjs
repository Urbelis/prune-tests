import assert from 'node:assert/strict'
import test from 'node:test'
import { parseSource } from '../scripts/scan-source.mjs'

function reviews(source) {
  return parseSource('case.spec.tsx', source).cases.flatMap((testCase) => testCase.layerReviews)
}

const browser = `import { test, expect } from '@playwright/test';
test('shows the empty list', async ({page: tab, catalog}) => {
  await tab.route('**/results', reply => reply.fulfill({ json: { matches: [] } }));
  await catalog.open('/results');
  await catalog.assertEmptyStateIsVisible();
});`

const integration = `import { render as mount, screen as queries, waitFor } from '@testing-library/react';
import { setupServer } from 'msw/node';
const server = setupServer(...handlers);
it('opens the topic search', async () => {
  mount(<Feed />);
  await waitFor(() => {
    const link = queries.getByRole('link', {name: '#café'});
    expect(link).toHaveAttribute('href', expect.stringContaining('term=%23caf%C3%A9'));
  });
});`

test('synthetic error and empty responses nominate integration review with browser observations', () => {
  const [empty] = reviews(browser)
  assert.deepEqual([empty.fromLayer, empty.toLayer, empty.reviewOnly], ['e2e', 'integration', true])
  assert.equal(empty.lower, undefined)
  assert.equal(empty.evidence.response, 'empty payload')
  assert.equal(empty.evidence.observation, 'assertEmptyStateIsVisible')
  assert.equal(empty.evidence.assertionLine, 5)
  const direct = browser
    .replace('json: { matches: [] }', 'status: 503')
    .replace('catalog.assertEmptyStateIsVisible()', "expect(tab.getByText('Try later')).toBeVisible()")
  const [failure] = reviews(direct)
  assert.equal(failure.evidence.status, 503)
  assert.equal(failure.evidence.observation, 'getByText(Try later)')
  assert.ok(failure.preserve && failure.requirement)
})

test('healthy stubs, lazy assertions, unrelated handlers and live navigation are not state-mapping leads', () => {
  for (const fixture of [
    browser.replace('matches: []', "matches: ['one']"),
    browser.replace('reply.fulfill', 'other.fulfill'),
    browser.replace("await catalog.open('/results');", ''),
    browser.replace(
      'await catalog.assertEmptyStateIsVisible();',
      'if (enabled) await catalog.assertEmptyStateIsVisible();',
    ),
    browser.replace(
      'await catalog.assertEmptyStateIsVisible();',
      'const later = () => catalog.assertEmptyStateIsVisible();',
    ),
    browser.replace(
      'await catalog.assertEmptyStateIsVisible();',
      'await catalog.assertEmptyStateIsVisible(); await catalog.openNewWindow();',
    ),
    browser.replace(
      'await catalog.assertEmptyStateIsVisible();',
      'await catalog.assertEmptyStateIsVisible(); return;',
    ),
    browser.replace('async ({page: tab, catalog})', 'async ({fake: tab, catalog})'),
    browser
      .replace("'shows the empty list',", "'shows the empty list',")
      .replace('await tab.route', 'test.skip(); await tab.route'),
  ])
    assert.equal(reviews(fixture).length, 0, fixture)
})

test('a rendered, accessible link with an input-derived URL nominates a unit check and retains wiring', () => {
  const [link] = reviews(integration)
  assert.deepEqual([link.fromLayer, link.toLayer, link.reviewOnly], ['integration', 'unit', true])
  assert.equal(link.lower, undefined)
  assert.deepEqual(link.evidence, {
    pattern: 'rendered-link-url',
    setupLine: 3,
    renderLine: 5,
    assertionLine: 8,
    label: '#café',
    expected: 'term=%23caf%C3%A9',
  })
  assert.ok(link.preserve && link.requirement)
  assert.equal(
    reviews(integration.replace("expect.stringContaining('term=%23caf%C3%A9')", "'/find?term=%23caf%C3%A9'"))
      .length,
    1,
  )
})

test('a static route, unrelated query value, uncalled function or render without server setup is not a unit-migration lead', () => {
  for (const fixture of [
    integration.replace('term=%23caf%C3%A9', '/about'),
    integration.replace('term=%23caf%C3%A9', 'term=shoe'),
    integration.replace('mount(<Feed />);', ''),
    integration.replace('const server = setupServer(...handlers);', ''),
    integration.replace(
      'const server = setupServer(...handlers);',
      "describe('other suite', () => { const server = setupServer(...handlers) });",
    ),
    integration.replace('expect(link)', 'expect(otherElement)'),
    integration.replace('await waitFor(() => {', 'const neverCalled = (() => {'),
    integration.replace("{name: '#café'}", '{name: unknown}'),
    integration.replace("'link',", "'button',"),
    integration.replace("'href',", "'title',"),
  ])
    assert.equal(reviews(fixture).length, 0, fixture)
})

test('asynchronous setup, interactions, and assertions must be part of the test promise', () => {
  for (const fixture of [
    browser.replace('await tab.route', 'tab.route'),
    browser.replace('await catalog.open', 'catalog.open'),
    browser.replace('await catalog.assert', 'catalog.assert'),
    browser.replace(
      'reply => reply.fulfill({ json: { matches: [] } })',
      'reply => { reply.fulfill({ json: { matches: [] } }) }',
    ),
    integration.replace('await waitFor', 'waitFor'),
  ]) {
    assert.equal(reviews(fixture).length, 0)
  }
})

const arithmetic = `import { test } from '@playwright/test';
const LENGTH = 6;
test('packs sheets', async ({ packing }) => {
  await packing.form.clickAdd();
  await packing.preview.assertDimensions(LENGTH * 2, 8);
  await packing.form.clickAdd();
  await packing.preview.assertDimensions(LENGTH * 3, 10);
});`

test('two changed arithmetic expectations separated by a UI action nominate a rule review', () => {
  const [row] = reviews(arithmetic)
  assert.deepEqual([row.fromLayer, row.toLayer, row.reviewOnly], ['e2e', 'unit', true])
  assert.equal(row.evidence.pattern, 'repeated-numeric-rule')
  assert.deepEqual(
    row.evidence.examples.map((x) => [x.calculatedExpectation, x.otherExpectation]),
    [
      [12, 8],
      [18, 10],
    ],
  )
  assert.equal(row.lower, undefined)
})

test('a missing action, identical outcome, plain counts, timer, or unchecked request do not nominate a numeric rule', () => {
  for (const fixture of [
    arithmetic.replaceAll('clickAdd', 'waitForTimeout'),
    arithmetic.replaceAll('clickAdd', 'sendRequest'),
    arithmetic.replace('LENGTH * 3, 10', 'LENGTH * 3, 8'),
    arithmetic.replace('LENGTH * 3', 'LENGTH * 2'),
    arithmetic.replace('LENGTH * 3', 'unknown * 3'),
    arithmetic.replaceAll('assertDimensions', 'callEndpoint'),
    arithmetic.replaceAll(/LENGTH \* \d+, /g, ''),
    arithmetic.replace(
      'await packing.preview.assertDimensions(LENGTH * 3',
      'packing.preview.assertDimensions(LENGTH * 3',
    ),
  ])
    assert.equal(reviews(fixture).length, 0, fixture)
})
