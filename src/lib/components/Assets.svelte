<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { aggregatePrecision, assetClassOfType, Decimal, evaluatePosition, formatQuantity, instrumentIdentity, isPositionLocked, itemAssetClass } from '#lib/domain/index.ts';
  import { clock } from '#lib/client/clock.ts';
  import type { PortfolioData, PortfolioValuation, Position, ValuedItem } from '#lib/domain/types.ts';
  import { chainById } from '#lib/catalog.ts';
  import AssetIcon from './AssetIcon.svelte';
  import EntityIcon from './EntityIcon.svelte';
  import SearchSelect from './SearchSelect.svelte';
  import AccountName from './AccountName.svelte';
  import PositionAvailability from './PositionAvailability.svelte';
  import { assetCategory, attentionReason, availabilityLabels, classLabels, estimateMoney, positionName, staleLabel } from './display';

  let { data, valuation, onselect, onadd, accountId, limit }: { data: PortfolioData; valuation: PortfolioValuation; onselect: (position: Position) => void; onadd: () => void; accountId?: string; /** Compact overview list: top holdings by value, without filters. */ limit?: number } = $props();
  let compact = $derived(limit !== undefined);
  let search = $state('');
  /** Selected asset classes (the "Asset class" filter). */
  let types = $state<string[]>([]);
  let accounts = $state<string[]>([]);
  let selectedNetworks = $state<string[]>([]);
  let selectedProtocols = $state<string[]>([]);
  let qualities = $state<string[]>([]);
  let availabilities = $state<string[]>([]);
  let grouping = $state('none');
  const sortColumns = { quantity: 'Amount', price: 'Price (USD)', valueUsd: 'Value (USD)' };
  type SortColumn = keyof typeof sortColumns;
  let sortColumn = $state<SortColumn>('valueUsd');
  let descending = $state(true);
  let hideSmall = $state(true);
  let showClosed = $state(false);
  let collapsed = $state<string[]>([]);
  let filtersOpen = $state(false);
  let viewKey = $state('');
  const captureView = () => ({ search, types, accounts, selectedNetworks, selectedProtocols, qualities, availabilities, grouping, sortColumn, descending, showClosed, collapsed, filtersOpen });
  let filterCount = $derived(types.length + accounts.length + selectedNetworks.length + selectedProtocols.length + qualities.length + availabilities.length + Number(hideSmall) + Number(showClosed));
  let hasFilters = $derived(!!search.trim() || types.length > 0 || accounts.length > 0 || selectedNetworks.length > 0 || selectedProtocols.length > 0 || qualities.length > 0 || availabilities.length > 0 || hideSmall);
  onMount(() => {
    try { hideSmall = localStorage.getItem('portfolio-hide-small') !== 'false'; } catch {}
    // The full list restores its filters, sorting and grouping within the browser session; the compact overview list does not.
    if (compact) return;
    const key = `portfolio-asset-view:${portfolio.profile?.id}:${page.url.pathname}:${accountId ?? 'all'}`;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? '{}');
      const defaults = captureView();
      const fields = Object.fromEntries(Object.entries(saved).filter(([key, value]) => {
        const expected = defaults[key as keyof typeof defaults];
        return Array.isArray(expected) ? Array.isArray(value) && value.every(item => typeof item === 'string') : expected !== undefined && typeof value === typeof expected;
      }));
      ({ search, types, accounts, selectedNetworks, selectedProtocols, qualities, availabilities, grouping, sortColumn, descending, showClosed, collapsed, filtersOpen } = { ...defaults, ...fields });
      // Views saved before the class filter may hold asset types such as "deposits".
      types = types.filter(type => type in classLabels);
    } catch {}
    viewKey = key;
  });
  $effect(() => {
    const view = captureView();
    if (viewKey) { try { sessionStorage.setItem(viewKey, JSON.stringify(view)); } catch {} }
  });
  let allRows = $derived(data.positions.map((position) => {
    const instrument = position.privateInstrument ?? data.instruments.find((item) => item.id === position.instrumentId);
    const value = valuation.items.find((item) => item.positionId === position.id);
    const price = value?.unitPrice != null && value.fxRate != null
      ? new Decimal(value.unitPrice).times(value.quoteUnitFactor ?? '1').times(value.fxRate).toFixed()
      : value?.valueUsd != null && position.quantity !== null && new Decimal(position.quantity).gt(0)
        ? new Decimal(value.valueUsd).abs().div(position.quantity).toFixed() : null;
    const name = positionName(position, instrument);
    const symbol = instrument?.symbol ?? (position.kind === 'defi' ? '' : position.currency);
    const category = assetCategory(position.kind === 'bank_deposit' ? 'deposits' : position.assetType);
    const assetClass = classOf(position);
    return {
      position, instrument, value, valueUsd: position.closed ? '0' : value?.valueUsd,
      quantity: position.closed ? '0' : position.quantity, price, name, category, assetClass,
      roiPercent: position.entryPrice !== undefined && !position.closed ? evaluatePosition(position, data.instruments, data.quotes).investment?.roiPercent : null,
      subtitle: [symbol.trim().toLowerCase() === name.trim().toLowerCase() ? '' : symbol, position.kind === 'defi' ? position.pool : '', category === 'deposits' ? 'Deposit' : classLabels[assetClass]].filter(Boolean).join(' · '),
      status: position.closed ? 'Closed' : value?.valueUsd == null ? 'Unvalued' : value.stale ? staleLabel(value, position) : '',
      group: grouping === 'none' || compact ? null : groupFor(position),
      account: data.accounts.find((item) => item.id === position.accountId),
      chainId: position.chainId ?? instrument?.chainId ?? null
    };
  }));
  let hasPositions = $derived(allRows.some(row => (!accountId || row.position.accountId === accountId) && (showClosed || !row.position.closed && !row.account?.archived)));
  let filteredRows = $derived(allRows.filter((row) => {
    const { position, instrument, value } = row;
    const matchesQuality = !qualities.length || qualities.some(quality => quality === 'missing' ? !position.closed && value?.valueUsd == null : quality === 'stale' ? value?.stale : value?.valueUsd != null && !value.stale);
    const amount = position.closed ? '0' : value?.valueUsd;
    if (compact) return !position.closed && !row.account?.archived && (!accountId || position.accountId === accountId);
    return (showClosed || !position.closed && !row.account?.archived)
      && (!accountId || position.accountId === accountId)
      && (!accounts.length || accounts.includes(position.accountId))
      && (!types.length || types.includes(row.assetClass))
      && (!availabilities.length || !position.closed && !row.account?.archived && availabilities.includes(isPositionLocked(position, clock.now) ? 'locked' : 'available'))
      && (!selectedNetworks.length || row.chainId !== null && selectedNetworks.includes(row.chainId))
      && (!selectedProtocols.length || position.protocol !== null && selectedProtocols.includes(position.protocol))
      && (!hideSmall || amount == null || new Decimal(amount).abs().gte(1))
      && matchesQuality && `${row.name} ${instrument?.symbol ?? ''} ${position.protocol ?? ''}`.toLowerCase().includes(search.toLowerCase().trim());
  }));
  let groups = $derived.by(() => {
    const result = new Map<string, { label: string; value: InstanceType<typeof Decimal>; known: boolean; missing: number; items: ValuedItem[] }>();
    for (const row of filteredRows) {
      if (!row.group) continue;
      const group = result.get(row.group.key) ?? { label: row.group.label, value: new Decimal(0), known: false, missing: 0, items: [] as ValuedItem[] };
      if (row.valueUsd == null) group.missing++;
      else { group.value = group.value.plus(row.valueUsd); group.known = true; }
      if (!row.position.closed && row.value) group.items.push(row.value);
      result.set(row.group.key, group);
    }
    return result;
  });
  const compareValue = (a: string | null | undefined, b: string | null | undefined, desc = descending) => a == null ? b == null ? 0 : 1 : b == null ? -1 : new Decimal(a).cmp(b) * (desc ? -1 : 1);
  let sortedRows = $derived([...filteredRows].sort((a, b) => {
    if (a.group && b.group && a.group.key !== b.group.key) {
      const left = groups.get(a.group.key)!, right = groups.get(b.group.key)!;
      return compareValue(left.known ? left.value.toFixed() : null, right.known ? right.value.toFixed() : null, sortColumn === 'valueUsd' ? descending : true) || left.label.localeCompare(right.label, 'en') || a.group.key.localeCompare(b.group.key);
    }
    return compareValue(a[sortColumn], b[sortColumn])
      || a.position.name.localeCompare(b.position.name, 'en');
  }));
  let rows = $derived(compact ? sortedRows.slice(0, limit) : sortedRows);
  let largestShare = $derived(Math.max(1e-9, ...rows.map(row => row.valueUsd != null && row.position.direction === 'asset' && Number(valuation.assetsUsd) > 0 ? Number(row.valueUsd) / Number(valuation.assetsUsd) * 100 : 0)));
  let networks = $derived([...new Set(allRows.filter((row) => !accountId || row.position.accountId === accountId).map((row) => row.chainId).filter((id): id is string => !!id))]
    .map((id) => ({ value: id, label: chainById(id)?.name ?? `Chain ${id}`, chainId: id })));
  let protocols = $derived([...new Set(allRows.filter(row => !accountId || row.position.accountId === accountId).map(row => row.position.protocol).filter((value): value is string => !!value))].map(name => ({ value: name, label: name, iconUrl: data.positions.find(position => position.protocol === name && position.protocolIconUrl)?.protocolIconUrl ?? data.positions.find(position => position.protocol === name && !position.privateInstrument && !position.instrumentId)?.iconUrl ?? null })));

  function setHideSmall(value: boolean) {
    hideSmall = value;
    try { localStorage.setItem('portfolio-hide-small', String(value)); } catch {}
  }

  function clearFilters() {
    search = ''; types = []; accounts = []; selectedNetworks = []; selectedProtocols = []; qualities = []; availabilities = [];
    setHideSmall(false);
  }

  function toggleGroup(key: string) {
    const id = `${grouping}:${key}`;
    collapsed = collapsed.includes(id) ? collapsed.filter(item => item !== id) : [...collapsed, id];
  }

  /** Allocation class: stablecoins count as cash; closed or archived positions fall back to their type. */
  function classOf(position: Position) {
    const item = valuation.items.find((item) => item.positionId === position.id);
    return item ? itemAssetClass(item) : assetClassOfType(position.assetType);
  }

  function groupFor(position: Position) {
    if (grouping === 'protocol') return { key: position.protocol ?? '', label: position.protocol ?? 'No protocol' };
    if (grouping === 'account') return { key: position.accountId, label: data.accounts.find((item) => item.id === position.accountId)?.name ?? 'Account' };
    if (grouping === 'type') { const assetClass = classOf(position); return { key: assetClass, label: classLabels[assetClass] }; }
    const instrument = position.privateInstrument ?? data.instruments.find((item) => item.id === position.instrumentId);
    return instrument ? { key: instrumentIdentity(instrument), label: `${instrument.symbol} · ${instrument.exchange ?? chainById(instrument.chainId)?.name ?? instrument.name}` } : { key: position.id, label: positionName(position) };
  }
</script>

{#snippet location(chainId: string | null, position: Position)}
  {#if chainId}<span class="asset-location"><EntityIcon {chainId} label={chainById(chainId)?.name ?? chainId} />{chainById(chainId)?.name ?? `Chain ${chainId}`}</span>{/if}
  {#if position.protocol}<span class="asset-location"><EntityIcon url={position.protocolIconUrl ?? (!position.privateInstrument && !position.instrumentId ? position.iconUrl : null)} label={position.protocol} />{position.protocol}</span>{/if}
{/snippet}

{#snippet groupName(key: string)}
  {#if grouping === 'account'}<AccountName account={data.accounts.find(account => account.id === key)} />{:else}<span class="select-option-label">{#if grouping === 'protocol' && key}<EntityIcon url={protocols.find(protocol => protocol.value === key)?.iconUrl} label={key} />{/if}{groups.get(key)!.label}</span>{/if}
{/snippet}

{#snippet groupValue(key: string)}
  {@const group = groups.get(key)!}
  {estimateMoney(group.known ? group.value.toFixed() : null, aggregatePrecision(group.items))}{#if group.missing}<small>{' · '}{group.missing} unvalued</small>{/if}
{/snippet}

{#snippet sortHeading(column: SortColumn, label: string)}
  <button class="table-sort" aria-pressed={sortColumn === column} title={sortColumn === column ? `Sorted ${descending ? 'descending' : 'ascending'}. Activate to reverse order.` : 'Sort descending.'} onclick={() => { descending = sortColumn === column ? !descending : true; sortColumn = column; }}>{label}{#if sortColumn === column} <span aria-hidden="true">{descending ? '↓' : '↑'}</span>{/if}</button>
{/snippet}

{#snippet priceAmount(price: string | null)}
  <span class="asset-price">{price === null ? '—' : new Decimal(price).abs().gte(0.01) || new Decimal(price).isZero() ? estimateMoney(price) : `$${formatQuantity(new Decimal(price).toSignificantDigits(4).toFixed())}`}</span>
{/snippet}

{#snippet share(value: string | null, position: Position)}
  {@const total = new Decimal(valuation.assetsUsd)}
  {@const percent = value !== null && position.direction === 'asset' && total.gt(0) ? new Decimal(value).div(total).times(100) : null}
  {#if percent === null}<span class="muted">—</span>{:else}<span class="share"><span class="share-bar" aria-hidden="true"><span style:width={`${Math.max(2, Math.min(100, percent.toNumber() / largestShare * 100))}%`}></span></span>{percent.lt(0.1) && percent.gt(0) ? '<0.1' : percent.toFixed(1)}%</span>{/if}
{/snippet}

{#snippet positionReturn(position: Position, roiPercent: string | null | undefined)}
  {#if position.entryPrice !== undefined && !position.closed}
    {@const roi = roiPercent == null ? null : new Decimal(roiPercent).toDecimalPlaces(2)}
    <span class="position-roi" class:positive={roi !== null && roi.gt(0)} class:negative={roi !== null && roi.lt(0)} title={roi === null ? `ROI unavailable: a positive invested amount and a current value in ${position.currency} are required.` : `Current return on invested capital in ${position.currency}, after exit commissions. Excludes payouts and realized gains.`}>ROI {roi === null ? '—' : `${roi.gt(0) ? '+' : ''}${formatQuantity(roi.toFixed())}%`}</span>
  {/if}
{/snippet}

<section class="asset-section" class:compact>
  {#if compact}
    <div class="section-heading"><div><h2>Top holdings</h2><p class="muted">{rows.length} of {filteredRows.length} positions · by value</p></div><a class="button secondary small" href="/assets">View all assets <span aria-hidden="true">→</span></a></div>
  {:else}
  <div class="section-heading"><div><h2>{accountId ? 'Account positions' : 'Your assets'}</h2><p class="muted">{rows.length} visible {rows.length === 1 ? 'position' : 'positions'} · Filters never change net worth</p></div><button class="button primary" onclick={onadd}>+ Add asset</button></div>
  <div class="asset-filters">
    <label class="search-label"><span class="sr-only">Search assets</span><input type="search" bind:value={search} placeholder="Search name or symbol…" /></label>
    <button class="button secondary filter-toggle" aria-expanded={filtersOpen} onclick={() => filtersOpen = !filtersOpen}>Filters{filterCount ? ` · ${filterCount}` : ''}</button>
    {#if hasFilters && rows.length}<button class="button text" onclick={clearFilters}>Clear filters</button>{/if}
    <div class="asset-filter-fields" class:expanded={filtersOpen}>
    <SearchSelect label="Asset class" hideLabel bind:value={types} placeholder="All classes" options={Object.entries(classLabels).map(([value, label]) => ({ value, label }))} />
    {#if !accountId}<SearchSelect label="Account" hideLabel bind:value={accounts} placeholder="All accounts" options={data.accounts.map((item) => ({ value: item.id, label: item.name, website: item.websiteUrl ?? null }))} />{/if}
    <SearchSelect label="Valuation quality" hideLabel bind:value={qualities} placeholder="All statuses" options={[{ value: 'current', label: 'Current' }, { value: 'stale', label: 'Stale' }, { value: 'missing', label: 'Unvalued' }]} />
    <SearchSelect label="Availability" hideLabel bind:value={availabilities} placeholder="All availability" options={Object.entries(availabilityLabels).filter(([key]) => key !== 'unknown').map(([value, label]) => ({ value, label }))} />
    </div>
  </div>
  <div class="secondary-filters" class:expanded={filtersOpen}>
    <SearchSelect label="Group by" bind:value={grouping} options={[{ value: 'none', label: 'No grouping' }, { value: 'account', label: 'Account' }, { value: 'instrument', label: 'Instrument' }, { value: 'type', label: 'Asset class' }, { value: 'protocol', label: 'Protocol' }]} />
    {#if networks.length}<SearchSelect label="Networks" bind:value={selectedNetworks} options={networks} placeholder="All networks" />{/if}
    {#if protocols.length}<SearchSelect label="Protocols" bind:value={selectedProtocols} options={protocols} placeholder="All protocols" />{/if}
    <label class="check-label"><input type="checkbox" checked={hideSmall} onchange={(event) => setHideSmall(event.currentTarget.checked)} />Hide values below $1</label>
    <label class="check-label"><input type="checkbox" bind:checked={showClosed} />Include closed positions</label>
  </div>
  {/if}
  {#if !rows.length}<div class="empty-state compact"><h3>{hasPositions ? 'No matching assets' : accountId ? 'No positions in this account' : 'No active assets yet'}</h3><p>{hasPositions ? 'Try another search or clear your filters to show assets again.' : 'Add a balance or investment, or include closed positions to review past holdings.'}</p>{#if hasPositions && hasFilters}<button class="button secondary" onclick={clearFilters}>Clear filters</button>{:else if !hasPositions}<button class="button secondary" onclick={onadd}>Add your first asset</button>{/if}</div>
  {:else}
    <div class="table-scroll asset-table"><table><thead><tr><th>Asset</th><th>Account</th>{#if compact}<th class="number">Value (USD)</th><th class="number share-heading">Share</th>{:else}{#each Object.entries(sortColumns) as [column, label]}<th class="number" aria-sort={sortColumn === column ? descending ? 'descending' : 'ascending' : 'none'}>{@render sortHeading(column as SortColumn, label)}</th>{/each}{/if}</tr></thead><tbody>
    {#each rows as row, index (row.position.id)}
      {#if row.group && (index === 0 || row.group.key !== rows[index - 1].group?.key)}<tr class="asset-group"><th scope="rowgroup" colspan="4"><button class="group-toggle" aria-expanded={!collapsed.includes(`${grouping}:${row.group.key}`)} onclick={() => toggleGroup(row.group!.key)}><span aria-hidden="true">{collapsed.includes(`${grouping}:${row.group.key}`) ? '▸' : '▾'}</span>{@render groupName(row.group.key)}</button></th><td class="number"><button class="group-toggle group-total" aria-label={`Toggle ${groups.get(row.group.key)!.label} group`} aria-expanded={!collapsed.includes(`${grouping}:${row.group.key}`)} onclick={() => toggleGroup(row.group!.key)}>{@render groupValue(row.group.key)}</button></td></tr>{/if}
      {#if !row.group || !collapsed.includes(`${grouping}:${row.group.key}`)}
      <tr class="asset-row" class:closed-row={row.position.closed} onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) onselect(row.position); }}>
        <td><button class="asset-name-button" onclick={() => onselect(row.position)}><AssetIcon position={row.position} instrument={row.instrument} /><span><strong>{row.name}</strong><small>{row.subtitle}</small><PositionAvailability position={row.position} settings={data.settings} compact /></span></button></td>
        <td><span class="table-label"><AccountName account={row.account} /></span><div class="asset-locations">{@render location(row.chainId, row.position)}</div></td>
        {#if compact}
          <td class="number"><strong class:negative={row.position.direction === 'liability'}>{estimateMoney(row.valueUsd ?? null, row.value)}</strong>{@render positionReturn(row.position, row.roiPercent)}{#if row.status}<small class:warning={row.value?.stale} title={row.value?.stale ? attentionReason(row.value, row.position) : undefined}>{row.status}</small>{/if}</td>
          <td class="number share-cell">{@render share(row.valueUsd ?? null, row.position)}</td>
        {:else}
        <td class="number">{formatQuantity(row.quantity)}{#if row.position.direction === 'liability'}<small>Liability</small>{/if}</td>
        <td class="number">{@render priceAmount(row.price)}</td>
        <td class="number"><strong class:negative={row.position.direction === 'liability'}>{estimateMoney(row.valueUsd ?? null, row.value)}</strong>{@render positionReturn(row.position, row.roiPercent)}{#if row.status}<small class:warning={row.value?.stale} title={row.value?.stale ? attentionReason(row.value, row.position) : undefined}>{row.status}</small>{/if}</td>
        {/if}
      </tr>
      {/if}
    {/each}</tbody></table></div>
    <div class="mobile-assets">{#if !compact}<div class="mobile-asset-heading" aria-label="Sort assets">{#each Object.entries(sortColumns) as [column, label]}{@render sortHeading(column as SortColumn, label)}{/each}</div>{/if}{#each rows as row, index (row.position.id)}
      {#if row.group && (index === 0 || row.group.key !== rows[index - 1].group?.key)}<button class="mobile-asset-group asset-group-heading" aria-label={groups.get(row.group.key)!.label} aria-expanded={!collapsed.includes(`${grouping}:${row.group.key}`)} onclick={() => toggleGroup(row.group!.key)}><span class="select-option-label"><span aria-hidden="true">{collapsed.includes(`${grouping}:${row.group.key}`) ? '▸' : '▾'}</span>{@render groupName(row.group.key)}</span><span class="number">{@render groupValue(row.group.key)}</span></button>{/if}
      {#if !row.group || !collapsed.includes(`${grouping}:${row.group.key}`)}
      <div class="mobile-asset"><AssetIcon position={row.position} instrument={row.instrument} /><span class="mobile-asset-name"><button class="mobile-asset-title" onclick={() => onselect(row.position)}><strong>{row.name}</strong></button><small>{row.subtitle}</small><PositionAvailability position={row.position} settings={data.settings} compact /><small><AccountName account={row.account} /></small>{#if !compact}<span class="asset-locations">{@render location(row.chainId, row.position)}</span>{/if}</span><span class="number"><strong class:negative={row.position.direction === 'liability'}>{estimateMoney(row.valueUsd ?? null, row.value)}</strong>{@render positionReturn(row.position, row.roiPercent)}{#if compact}<small>{@render share(row.valueUsd ?? null, row.position)}</small>{:else}<small>{formatQuantity(row.quantity)}</small><small>Price {@render priceAmount(row.price)}</small>{/if}{#if row.status}<small class:warning={row.value?.stale} title={row.value?.stale ? attentionReason(row.value, row.position) : undefined}>{row.status}</small>{/if}</span></div>
      {/if}
    {/each}</div>
  {/if}
</section>

<style>
  .position-roi { display: block; margin-top: 4px; color: var(--muted); font-size: 11px; font-weight: 600; }
  .position-roi.positive { color: var(--accent-dark); }
  .position-roi.negative { color: var(--red); }
  .asset-row { cursor: pointer; }
  .share { display: inline-flex; align-items: center; gap: 8px; justify-content: flex-end; font-size: 12px; color: var(--muted); }
  .share-bar { display: inline-block; width: 56px; height: 4px; border-radius: 999px; background: #edf2f1; overflow: hidden; }
  .share-bar > span { display: block; height: 100%; background: var(--accent); border-radius: inherit; }
  .share-heading, .share-cell { width: 130px; }
  .compact .asset-table td { padding-block: 10px; }
  @media (max-width: 680px) { .share-bar { width: 36px; } }
</style>
