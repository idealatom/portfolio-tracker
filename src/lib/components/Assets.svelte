<script lang="ts">
  import { aggregatePrecision, Decimal, formatQuantity, instrumentIdentity } from '#lib/domain/index.ts';
  import type { PortfolioData, PortfolioValuation, Position, ValuedItem } from '#lib/domain/types.ts';
  import { chainById } from '#lib/catalog.ts';
  import AssetIcon from './AssetIcon.svelte';
  import EntityIcon from './EntityIcon.svelte';
  import SearchSelect from './SearchSelect.svelte';
  import AccountName from './AccountName.svelte';
  import { accountIconUrl } from '#lib/shared/icon-origins.ts';
  import { assetLabels, dateTime, estimateMoney } from './display';

  let { data, valuation, onselect, onadd, accountId }: { data: PortfolioData; valuation: PortfolioValuation; onselect: (position: Position) => void; onadd: () => void; accountId?: string } = $props();
  let search = $state('');
  let type = $state('all');
  let account = $state('all');
  let selectedNetworks = $state<string[]>([]);
  let networksOpen = $state(false);
  let protocol = $state('all');
  let quality = $state('all');
  let grouping = $state('none');
  let descending = $state(true);
  let hideSmall = $state(false);
  let showClosed = $state(false);
  let allRows = $derived(data.positions.map((position) => {
    const instrument = position.privateInstrument ?? data.instruments.find((item) => item.id === position.instrumentId);
    const value = valuation.items.find((item) => item.positionId === position.id);
    return {
      position, instrument, value, amount: position.closed ? '0' : value?.valueUsd,
      name: position.name === position.protocol ? instrument?.name ?? 'DeFi position' : position.name,
      group: grouping === 'none' ? null : groupFor(position),
      account: data.accounts.find((item) => item.id === position.accountId),
      chainId: position.chainId ?? instrument?.chainId ?? null
    };
  }));
  let filteredRows = $derived(allRows.filter((row) => {
    const { position, instrument, value } = row;
    const matchesQuality = quality === 'all' || quality === 'missing' && !position.closed && value?.valueUsd == null || quality === 'stale' && value?.stale || quality === 'current' && value?.valueUsd != null && !value.stale;
    const amount = position.closed ? '0' : value?.valueUsd;
    return (showClosed || !position.closed && !row.account?.archived)
      && (!accountId || position.accountId === accountId)
      && (account === 'all' || position.accountId === account)
      && (type === 'all' || (type === 'deposits' ? position.kind === 'bank_deposit' : position.assetType === type && position.kind !== 'bank_deposit'))
      && (!selectedNetworks.length || row.chainId !== null && selectedNetworks.includes(row.chainId))
      && (protocol === 'all' || position.protocol === protocol)
      && (!hideSmall || amount == null || new Decimal(amount).abs().gte(1))
      && matchesQuality && `${row.name} ${instrument?.symbol ?? ''} ${position.protocol ?? ''}`.toLowerCase().includes(search.toLowerCase().trim());
  }));
  let groups = $derived.by(() => {
    const result = new Map<string, { label: string; value: InstanceType<typeof Decimal>; known: boolean; missing: number; items: ValuedItem[] }>();
    for (const row of filteredRows) {
      if (!row.group) continue;
      const group = result.get(row.group.key) ?? { label: row.group.label, value: new Decimal(0), known: false, missing: 0, items: [] as ValuedItem[] };
      if (row.amount == null) group.missing++;
      else { group.value = group.value.plus(row.amount); group.known = true; }
      if (!row.position.closed && row.value) group.items.push(row.value);
      result.set(row.group.key, group);
    }
    return result;
  });
  const compareValue = (a: string | null | undefined, b: string | null | undefined) => a == null ? b == null ? 0 : 1 : b == null ? -1 : new Decimal(a).cmp(b) * (descending ? -1 : 1);
  let rows = $derived([...filteredRows].sort((a, b) => {
    if (a.group && b.group && a.group.key !== b.group.key) {
      const left = groups.get(a.group.key)!, right = groups.get(b.group.key)!;
      return compareValue(left.known ? left.value.toFixed() : null, right.known ? right.value.toFixed() : null) || left.label.localeCompare(right.label, 'en') || a.group.key.localeCompare(b.group.key);
    }
    return compareValue(a.amount, b.amount)
      || a.position.name.localeCompare(b.position.name, 'en');
  }));
  let networks = $derived([...new Set(allRows.filter((row) => !accountId || row.position.accountId === accountId).map((row) => row.chainId).filter((id): id is string => !!id))]
    .map((id) => ({ id, name: chainById(id)?.name ?? `Chain ${id}` })).sort((a, b) => a.name.localeCompare(b.name, 'en')));
  let protocols = $derived([...new Set(data.positions.map((position) => position.protocol).filter((value): value is string => !!value))]);

  function groupFor(position: Position) {
    if (grouping === 'account') return { key: position.accountId, label: data.accounts.find((item) => item.id === position.accountId)?.name ?? 'Account' };
    const category = position.kind === 'bank_deposit' ? 'deposits' : position.assetType;
    if (grouping === 'type') return { key: category, label: assetLabels[category] };
    const instrument = position.privateInstrument ?? data.instruments.find((item) => item.id === position.instrumentId);
    return instrument ? { key: instrumentIdentity(instrument), label: `${instrument.symbol} · ${instrument.exchange ?? chainById(instrument.chainId)?.name ?? instrument.name}` } : { key: position.id, label: position.name === position.protocol ? 'DeFi position' : position.name };
  }
</script>

{#snippet location(chainId: string | null, position: Position)}
  {#if chainId}<span class="asset-location"><EntityIcon {chainId} label={chainById(chainId)?.name ?? chainId} />{chainById(chainId)?.name ?? `Chain ${chainId}`}</span>{/if}
  {#if position.protocol}<span class="asset-location"><EntityIcon url={position.protocolIconUrl ?? (!position.privateInstrument && !position.instrumentId ? position.iconUrl : null)} label={position.protocol} />{position.protocol}</span>{/if}
{/snippet}

{#snippet groupHeading(key: string)}
  {@const group = groups.get(key)!}
  <span class="asset-group-heading"><span>{#if grouping === 'account'}<AccountName account={data.accounts.find(account => account.id === key)} />{:else}{group.label}{/if}</span><span class="number">{estimateMoney(group.known ? group.value.toFixed() : null, aggregatePrecision(group.items))}{#if group.missing}<small>{' · '}{group.missing} unvalued</small>{/if}</span></span>
{/snippet}

{#snippet valueHeading()}
  <button class="table-sort" onclick={() => descending = !descending}>Value (USD) <span aria-hidden="true">{descending ? '↓' : '↑'}</span></button>
{/snippet}

<section class="asset-section">
  <div class="section-heading"><div><h2>{accountId ? 'Account positions' : 'Your assets'}</h2><p class="muted">{rows.length} visible positions · Filters never change net worth</p></div><button class="button primary" onclick={onadd}>+ Add asset</button></div>
  <div class="asset-filters">
    <label class="search-label"><span class="sr-only">Search assets</span><input type="search" bind:value={search} placeholder="Search name or symbol…" /></label>
    <SearchSelect label="Asset type" hideLabel bind:value={type} options={[{ value: 'all', label: 'All types' }, ...Object.entries(assetLabels).filter(([key]) => key !== 'unallocated').map(([value, label]) => ({ value, label }))]} />
    {#if !accountId}<SearchSelect label="Account" hideLabel bind:value={account} options={[{ value: 'all', label: 'All accounts' }, ...data.accounts.map((item) => ({ value: item.id, label: item.name, iconUrl: accountIconUrl(item.websiteUrl) }))]} />{/if}
    <SearchSelect label="Valuation quality" hideLabel bind:value={quality} options={[{ value: 'all', label: 'All qualities' }, { value: 'current', label: 'Current' }, { value: 'stale', label: 'Stale' }, { value: 'missing', label: 'Unvalued' }]} />
  </div>
  <div class="secondary-filters">
    <SearchSelect label="Group by" bind:value={grouping} options={[{ value: 'none', label: 'No grouping' }, { value: 'account', label: 'Account' }, { value: 'instrument', label: 'Instrument' }, { value: 'type', label: 'Asset type' }]} />
    {#if networks.length}<button class="button secondary" aria-expanded={networksOpen} onclick={() => networksOpen = !networksOpen}>Networks · {selectedNetworks.length || 'All'} <span aria-hidden="true">⌄</span></button>{/if}
    {#if protocols.length}<SearchSelect label="Protocol" bind:value={protocol} options={[{ value: 'all', label: 'All protocols' }, ...protocols.map((name) => ({ value: name, label: name }))]} />{/if}
    <label class="check-label"><input type="checkbox" bind:checked={hideSmall} />Hide values below $1</label>
    <label class="check-label"><input type="checkbox" bind:checked={showClosed} />Include closed positions</label>
  </div>
  {#if networksOpen}<fieldset class="network-options"><legend>Networks</legend><button type="button" class="button text" onclick={() => selectedNetworks = []}>All networks</button><div>{#each networks as network}<label class="check-label"><input type="checkbox" bind:group={selectedNetworks} value={network.id} /><EntityIcon chainId={network.id} label={network.name} />{network.name}</label>{/each}</div></fieldset>{/if}
  {#if !rows.length}<div class="empty-state compact"><span class="empty-symbol">＋</span><h3>{data.positions.length ? 'No matching assets' : 'A clear view starts with one asset'}</h3><p>{data.positions.length ? 'Try another search or clear your filters.' : 'Add a balance, investment, or wallet to start tracking your portfolio.'}</p>{#if !data.positions.length}<button class="button secondary" onclick={onadd}>Add your first asset</button>{/if}</div>
  {:else}
    <div class="table-scroll asset-table"><table><thead><tr><th>Asset</th><th>Location</th><th class="number">Amount</th><th class="number" aria-sort={descending ? 'descending' : 'ascending'}>{@render valueHeading()}</th><th title="When the balance or token amount was last observed">Updated</th><th><span class="sr-only">Details</span></th></tr></thead><tbody>
    {#each rows as row, index (row.position.id)}
      {#if row.group && (index === 0 || row.group.key !== rows[index - 1].group?.key)}<tr class="asset-group"><th scope="rowgroup" colspan="6">{@render groupHeading(row.group.key)}</th></tr>{/if}
      <tr class:closed-row={row.position.closed}>
        <td><button class="asset-name-button" onclick={() => onselect(row.position)}><AssetIcon position={row.position} instrument={row.instrument} /><span><strong>{row.name}</strong><small>{row.instrument?.symbol ?? row.position.currency} · {row.position.kind === 'bank_deposit' ? 'Deposit' : assetLabels[row.position.assetType]}{row.position.closed ? ' · Closed' : ''}</small>{#if row.instrument?.contractAddress}<small class="monospace">{row.instrument.contractAddress.slice(0, 6)}…{row.instrument.contractAddress.slice(-4)}</small>{/if}</span></button></td>
        <td><strong class="table-label"><AccountName account={row.account} /></strong><div class="asset-locations">{@render location(row.chainId, row.position)}</div></td>
        <td class="number">{formatQuantity(row.position.closed ? '0' : row.position.quantity)}{row.position.quantity !== null ? ` ${row.instrument?.symbol ?? row.position.currency}` : ''}{#if row.position.direction === 'liability'}<small>Liability</small>{/if}</td>
        <td class="number"><strong class:negative={row.position.direction === 'liability'}>{estimateMoney(row.position.closed ? '0' : row.value?.valueUsd ?? null, row.value)}</strong></td>
        <td><time datetime={row.position.observedAt}>{dateTime(row.position.observedAt, data.settings.timezone)}</time>{#if row.position.closed || row.value?.valueUsd == null || row.value.stale}<small class:warning={row.value?.stale}>{row.position.closed ? 'Closed' : row.value?.valueUsd == null ? 'Unvalued' : 'Stale value'}</small>{/if}</td>
        <td><button class="icon-button" aria-label={`View ${row.name}`} onclick={() => onselect(row.position)}>↗</button></td>
      </tr>
    {/each}</tbody></table></div>
    <div class="mobile-assets"><div class="mobile-asset-heading"><span>Asset</span>{@render valueHeading()}</div>{#each rows as row, index (row.position.id)}
      {#if row.group && (index === 0 || row.group.key !== rows[index - 1].group?.key)}<div class="mobile-asset-group">{@render groupHeading(row.group.key)}</div>{/if}
      <button class="mobile-asset" onclick={() => onselect(row.position)}><AssetIcon position={row.position} instrument={row.instrument} /><span class="mobile-asset-name"><strong>{row.name}</strong><small><AccountName account={row.account} /></small><span class="asset-locations">{@render location(row.chainId, row.position)}</span><small>Updated {dateTime(row.position.observedAt, data.settings.timezone)}{row.position.closed ? ' · Closed' : row.value?.valueUsd == null ? ' · Unvalued' : row.value.stale ? ' · Stale value' : ''}</small></span><span class="number"><strong class:negative={row.position.direction === 'liability'}>{estimateMoney(row.position.closed ? '0' : row.value?.valueUsd ?? null, row.value)}</strong><small>{formatQuantity(row.position.closed ? '0' : row.position.quantity)}{row.position.quantity !== null ? ` ${row.instrument?.symbol ?? row.position.currency}` : ''}</small></span></button>
    {/each}</div>
  {/if}
</section>
