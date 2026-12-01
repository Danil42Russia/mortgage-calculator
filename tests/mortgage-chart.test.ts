import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { SeriesChart } from '../src/chart.ts';
import { formatPaymentPeriod, formatPaymentYear } from '../src/format.ts';
import { calculateMortgage } from '../src/mortgage.ts';
import { setupMortgageChart } from '../src/mortgage-chart.ts';

class ChartElement extends EventTarget {
  hidden = false;
  textContent = '';
  checked = false;
  inputs: ChartElement[] = [];
  children = new Map<string, ChartElement>();
  attributes = new Map<string, string>();
  readonly value: string;

  constructor(value = '') {
    super();
    this.value = value;
  }
  querySelector(selector: string) { return this.children.get(selector); }
  querySelectorAll() { return this.inputs; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }

  select(value: string) {
    for (const input of this.inputs) input.checked = input.value === value;
    this.inputs.find(input => input.checked)!.dispatchEvent(new Event('change'));
  }
}

function chartFixture(t: TestContext) {
  const observer = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true, value: class { observe() {} },
  });
  t.after(() => {
    if (observer) Object.defineProperty(globalThis, 'ResizeObserver', observer);
    else Reflect.deleteProperty(globalThis, 'ResizeObserver');
  });

  let series: Parameters<SeriesChart['setSeries']>[0] = null;
  t.mock.method(SeriesChart.prototype, 'setSeries', (next: typeof series) => { series = next; });
  const card = new ChartElement();
  for (const selector of ['canvas', '.chart-tooltip', '[role=status]', '.debt-chart-mode', '.payment-chart-period',
    '.debt-chart-caption', '.balance-legend', '.payment-legend', '.debt-chart-note']) {
    card.children.set(selector, new ChartElement());
  }
  const modes = card.children.get('.debt-chart-mode')!;
  modes.inputs = ['balance', 'payments'].map(value => new ChartElement(value));
  const periods = card.children.get('.payment-chart-period')!;
  periods.inputs = ['year', 'month'].map(value => new ChartElement(value));
  card.children.get('.balance-legend')!.children.set('[data-baseline-label]', new ChartElement());
  let changes = 0;
  const chart = setupMortgageChart(card as unknown as HTMLElement, () => { changes += 1; });
  return { chart, modes, periods, get series() { return series; }, get changes() { return changes; } };
}

const start = { year: 2027, month: 12 };
const result = calculateMortgage({
  principal: 480_000, annualRate: 12, months: 24, paymentType: 'annuity',
  prepayment: { goal: 'term', monthly: { startMonth: 1, amount: 1000 },
    lump: { month: 2, amount: 30_000 }, payoffReserve: 20_000 },
});
const data = { result, start, baseline: null, baselineLabel: '' };
const cents = (value: number) => Math.round(value * 100);
const sum = (values: number[]) => values.reduce((total, value) => total + cents(value), 0);

test('payment composition switches between calendar years and months with the same principal, interest and early payments', t => {
  const view = chartFixture(t);
  view.chart.restore(new URLSearchParams('debtChart=payments'));
  view.chart.set(data);
  const annual = view.series;
  assert.ok(annual?.comparison);
  assert.equal(view.periods.hidden, false);
  assert.equal(annual.values.length, 3);
  assert.equal(annual.axisLabel(0), '2027');
  assert.equal(annual.pointLabel(0), formatPaymentPeriod(1, start));
  assert.equal(annual.pointLabel(2), formatPaymentYear(2, start, result.rows.length));
  assert.equal(cents(annual.values[0]), cents(result.rows[0].scheduledPrincipal) + cents(result.rows[0].prepayment));
  assert.equal(sum(annual.values), cents(result.principal));
  assert.equal(sum(annual.comparison.values), cents(result.totalInterest));

  view.periods.select('month');
  const monthly = view.series;
  assert.ok(monthly?.comparison);
  assert.equal(view.chart.paymentPeriod, 'month');
  assert.equal(monthly.values.length, result.rows.length);
  assert.equal(monthly.axisLabel(0), '12.2027');
  assert.equal(monthly.axisLabel(1), '01.2028');
  assert.equal(monthly.pointLabel(result.rows.length - 1), formatPaymentPeriod(result.rows.length, start));
  for (const [index, row] of result.rows.entries()) {
    assert.equal(cents(monthly.values[index]), cents(row.scheduledPrincipal) + cents(row.prepayment));
    assert.equal(cents(monthly.comparison.values[index]), cents(row.interest));
    assert.equal(cents(monthly.values[index]) + cents(monthly.comparison.values[index]), cents(row.scheduledPayment) + cents(row.prepayment));
  }
  assert.equal(sum(monthly.values), sum(annual.values));
  assert.equal(sum(monthly.comparison.values), sum(annual.comparison.values));
  assert.equal(monthly.totalLabel, 'Итого за месяц');

  view.chart.set(data);
  assert.equal(view.series?.values.length, result.rows.length);
  view.periods.select('year');
  assert.deepEqual(view.series?.values, annual.values);
  assert.equal(view.series?.totalLabel, 'Итого за год');
  assert.equal(view.changes, 2);
});

test('payment period restores from links, survives chart mode changes and resets to years', t => {
  const view = chartFixture(t);
  view.chart.restore(new URLSearchParams('debtChart=payments&paymentPeriod=month'));
  view.chart.set(data);
  assert.equal(view.periods.inputs.find(input => input.checked)?.value, 'month');
  assert.equal(view.series?.values.length, result.rows.length);

  view.modes.select('balance');
  assert.equal(view.periods.hidden, true);
  assert.equal(view.series?.values[0], result.principal);
  view.modes.select('payments');
  assert.equal(view.periods.hidden, false);
  assert.equal(view.chart.paymentPeriod, 'month');
  assert.equal(view.series?.values.length, result.rows.length);

  view.chart.set(null);
  assert.equal(view.periods.hidden, true);
  assert.equal(view.series, null);
  for (const params of ['', 'debtChart=payments', 'debtChart=payments&paymentPeriod=invalid']) {
    view.chart.restore(new URLSearchParams(params));
    view.chart.set(data);
    assert.equal(view.chart.paymentPeriod, 'year');
    assert.equal(view.periods.inputs.find(input => input.checked)?.value, 'year');
  }
});
