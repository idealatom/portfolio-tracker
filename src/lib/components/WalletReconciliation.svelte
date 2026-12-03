<script lang="ts">
  import type { Account, PortfolioData, PortfolioValuation, Position } from '#lib/domain/types.ts';
  import { evmHistoryNetwork } from '#lib/domain/holding-history.ts';
  import { dateTime, formatMoney, formatQuantity } from './display';
  let { data, valuation, accountId, positionId, onselect, onaccount }: {
    data: PortfolioData; valuation: PortfolioValuation; accountId?: string; positionId?: string;
    onselect?: (position: Position) => void; onaccount?: (account: Account) => void;
  } = $props();
  let positions = $derived(new Map(data.positions.map(p => [p.id,p])));
  let values = $derived(new Map(valuation.items.map(item => [item.positionId,item])));
  let observations = $derived(new Map(data.observations.map(row => [row.id, row])));
  let confirmed = $derived(data.positions.flatMap(position => {
    if (position.closed || (accountId && position.accountId !== accountId) || (positionId && position.id !== positionId)) return [];
    const observed = position.observationId && observations.get(position.observationId);
    return observed && observed.onchainBalance ? [{ position, observed, proof: observed.onchainBalance }] : [];
  }).sort((a,b) => Date.parse(b.observed.observedAt) - Date.parse(a.observed.observedAt)));
  let balanceLimit = $state(3);
  let pending = $derived(data.accounts.filter(a => !!a.unverifiedZeroAt && !a.archived && (!accountId || a.id === accountId)).map(account => ({
    account,
    remaining: !positionId ? valuation.items.find(item => item.accountId === account.id && item.includedInTotal && item.positionId === null && item.valueUsd !== null && Number(item.valueUsd) !== 0) : undefined,
    positions: data.positions.filter(p => p.accountId === account.id && !p.closed && p.source === 'debank' && !observations.get(p.observationId ?? '')?.onchainBalance && (!positionId || p.id === positionId))
  })).filter(group => group.positions.length || group.remaining));
  let exits = $derived(data.observations.filter(o => o.onchainZero && (!accountId || accountId === o.accountId) && (!positionId || positionId === o.positionId))
    .sort((a,b) => Date.parse(b.observedAt) - Date.parse(a.observedAt)));
  let claims = $derived(positionId ? [] : data.observations.filter(o => o.bridgeSettlement && (!accountId || accountId === o.accountId))
    .sort((a,b) => Date.parse(b.observedAt) - Date.parse(a.observedAt)));
  let limit = $state(3);
  let claimLimit = $state(3);
</script>
{#if pending.length || exits.length || claims.length || confirmed.length}
  <section aria-label="Wallet balance checks" class="checks">
    <h3>Wallet balance checks</h3>
    {#each pending as { account, positions: unresolved, remaining }}
      <div class="group pending">
        <div class="heading"><strong>Awaiting verification</strong>{#if onaccount}<button class="text-link" onclick={() => onaccount?.(account)}>{account.name} · Sync details</button>{/if}</div>
        <p>DeBank returned a zero total on {dateTime(account.unverifiedZeroAt!,data.settings)}. The last known balances below are still tracked.</p>
        {#each unresolved as position}
          {@const item = values.get(position.id)}
          <div class="row"><span>{#if onselect}<button class="text-link" onclick={() => onselect?.(position)}>{position.name}</button>{:else}{position.name}{/if}
            {#if position.protocol}<small>{position.protocol}{position.pool ? ' · ' + position.pool : ''}</small>{/if}</span>
            <strong>{item?.valueUsd != null ? formatMoney(item.valueUsd) : 'Unvalued'}{#if item?.includedInTotal}<small>In total</small>{/if}</strong></div>
        {/each}
        {#if remaining}<div class="row"><span>{remaining.kind === 'account_total' ? 'Last DeBank account total' : 'Not itemized'}</span><strong>{formatMoney(remaining.valueUsd)}<small>In total</small></strong></div>{/if}
        {#if unresolved.some(p => p.protocol || p.pool || p.kind === 'defi')}<p>Check the position in the protocol and compare its deposit, claim or withdrawal. A zero wallet balance cannot verify a protocol position.</p>{/if}
        {#if account.address}<a class="text-link" href={'https://debank.com/profile/' + encodeURIComponent(account.address)} target="_blank" rel="noopener noreferrer">View wallet and protocols on DeBank ↗</a>{/if}
      </div>
    {/each}
    {#if confirmed.length}
      <div class="group"><strong>Verified wallet balances</strong>
        {#each confirmed.slice(0,balanceLimit) as { position, observed, proof }}
          {@const network = evmHistoryNetwork(proof.chainId)}
          <div class="row"><div>
            {#if onselect}<button class="text-link" onclick={() => onselect?.(position)}>{position.name}</button>{:else}{position.name}{/if}
            <small>{network?.name} · {dateTime(observed.observedAt, data.settings)}</small>
            {#if network}<a class="text-link" href={new URL('/block/' + proof.blockHash,network.explorer).href} target="_blank" rel="noopener noreferrer">Finalized block {proof.blockNumber} ↗</a>{/if}
          </div><strong>{formatQuantity(proof.quantity)}<small>{proof.previousQuantity !== null && proof.previousQuantity !== proof.quantity ? 'Previously ' + formatQuantity(proof.previousQuantity) : 'Confirmed amount'}</small></strong></div>
        {/each}
        {#if confirmed.length > balanceLimit}<button class="text-link" onclick={() => balanceLimit += 20}>Show more balances</button>{/if}
      </div>
    {/if}
    {#if exits.length}
      <div class="group"><strong>Confirmed zero balances</strong>
        {#each exits.slice(0,limit) as observation (observation.id)}
          {@const proof = observation.onchainZero!}
          {@const network = evmHistoryNetwork(proof.chainId)}
          {@const position = positions.get(observation.positionId!)}
          <div class="row"><div>
            {#if position && onselect}<button class="text-link" onclick={() => onselect?.(position)}>{position.name}</button>{:else}{position?.name ?? 'Wallet holding'}{/if}
            <small>{dateTime(observation.observedAt,data.settings)} · {network?.name} RPC</small>
            {#if network}<a class="text-link" href={new URL('/block/' + proof.blockHash,network.explorer).href} target="_blank" rel="noopener noreferrer">Finalized block {proof.blockNumber} ↗</a>{/if}
          </div><strong>{proof.previousQuantity !== null ? formatQuantity(proof.previousQuantity) + ' → ' : ''}0<small>Previously {formatMoney(proof.previousValueUsd)}</small></strong></div>
        {/each}
        {#if exits.length > limit}<button class="text-link" onclick={() => limit += 20}>Show earlier checks ({exits.length - limit})</button>{/if}
      </div>
    {/if}
    {#if claims.length}
      <div class="group"><strong>Settled bridge claims</strong>
        {#each claims.slice(0,claimLimit) as observation (observation.id)}
          {@const proof = observation.bridgeSettlement!}
          {@const position = positions.get(observation.positionId!)}
          {@const symbol = position?.privateInstrument?.symbol ?? data.instruments.find(i => i.id === position?.instrumentId)?.symbol}
          <div class="row"><div>
            {#if position && onselect}<button class="text-link" onclick={() => onselect?.(position)}>{position.name}</button>{:else}{position?.name ?? 'Unichain Bridge claim'}{/if}
            <small>{dateTime(observation.observedAt, data.settings)} · Unichain Bridge{proof.initiationTransactionHash ? ' · Auto-verified' : ''}</small>
            {#if proof.initiationTransactionHash}<a class="text-link" href={'https://unichain.blockscout.com/tx/' + proof.initiationTransactionHash} target="_blank" rel="noopener noreferrer">Unichain withdrawal ↗</a> · {/if}
            <a class="text-link" href={'https://etherscan.io/tx/' + proof.transactionHash} target="_blank" rel="noopener noreferrer">Ethereum payout receipt ↗</a>
          </div><strong>{formatQuantity(proof.paidQuantity)} {symbol ?? ''}<small>Paid · previously {formatMoney(proof.previousValueUsd)}</small></strong></div>
        {/each}
        {#if claims.length > claimLimit}<button class="text-link" onclick={() => claimLimit += 20}>Show earlier payouts ({claims.length - claimLimit})</button>{/if}
      </div>
    {/if}
  </section>
{/if}
<style>
  .checks { border: 1px solid var(--line); border-radius: var(--radius); padding: 12px 14px; display: grid; gap: 8px; margin: 10px 0 14px; font-size: 12px; }
  h3 { font-size: 14px; font-weight: 650; }
  .group { display: grid; gap: 5px; }
  .group + .group { border-top: 1px solid var(--line); padding-top: 8px; }
  .pending .heading strong { color: var(--warning-ink); }
  p,small { font-size: 12px; color: var(--muted); line-height: 1.5; }
  small { display: block; font-size: 11px; font-weight: 450; }
  .heading,.row { display: flex; align-items: baseline; justify-content: space-between; gap: 4px 10px; flex-wrap: wrap; }
  .row { padding: 5px 0; border-top: 1px solid var(--line); }
  .row > strong { text-align: right; }
</style>
