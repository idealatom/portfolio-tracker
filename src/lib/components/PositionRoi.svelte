<script lang="ts">
  import { Decimal, type evaluatePosition } from '#lib/domain/index.ts';
  import { formatMoney, formatQuantity } from './display';
  import { hint } from './hint';

  let { investment, currency }: {
    investment: NonNullable<ReturnType<typeof evaluatePosition>['investment']>;
    currency: string;
  } = $props();

  let roi = $derived(investment.roiPercent === null ? null : new Decimal(investment.roiPercent).toDecimalPlaces(1));
  let profit = $derived(investment.profit === null ? null : new Decimal(investment.profit));
  let explanation = $derived(roi === null
    ? `ROI unavailable: a positive invested amount and a current value in ${currency} are required.`
    : `Net profit ${profit?.gt(0) ? '+' : ''}${formatMoney(investment.profit, currency)} on ${formatMoney(investment.invested, currency)} invested`);
</script>

<span class="position-roi" class:positive={roi?.gt(0)} class:negative={roi?.lt(0)} {@attach hint(explanation)}>
  ROI {roi === null ? '—' : `${roi.gt(0) ? '+' : ''}${formatQuantity(roi.toFixed())}%`}
</span>

<style>
  .position-roi { display: table; padding: 1px 7px; border-radius: 999px; background: var(--fill); color: var(--muted); font-size: 11px; font-weight: 600; white-space: nowrap; }
  .position-roi.positive { background: var(--accent-soft); color: var(--accent-dark); }
  .position-roi.negative { background: var(--red-soft); color: var(--red); }
</style>
