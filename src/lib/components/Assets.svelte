<script lang="ts">
  import { hint } from './hint';
  import { onMount, tick } from 'svelte';
  import { DropdownMenu, Popover, Tooltip } from 'bits-ui';
  import { page } from '$app/state';
  import { afterNavigate, replaceState } from '$app/navigation';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { aggregatePrecision, assetClassOfType, centsDecimal, Decimal, evaluatePosition, heldAtCost, instrumentIdentity, itemAssetClass, quoteIndex } from '#lib/domain/index.ts';
  import { clock } from '#lib/client/clock.ts';
  import type { Account, PortfolioData, PortfolioValuation, Position, ValuedItem } from '#lib/domain/types.ts';
  import { jurisdictionKey, jurisdictionName, jurisdictionOptions, UNSPECIFIED } from '#lib/domain/jurisdictions.ts';
  import JurisdictionIcon from './JurisdictionIcon.svelte';
  import { chainById } from '#lib/catalog.ts';
  import ActionIcon from './ActionIcon.svelte';
  import AssetIcon from './AssetIcon.svelte';
  import EntityIcon from './EntityIcon.svelte';
  import SearchSelect from './SearchSelect.svelte';
  import AccountName from './AccountName.svelte';
  import PositionAvailability from './PositionAvailability.svelte';
  import Sparkline from './Sparkline.svelte';
  import TypeIcon from './TypeIcon.svelte';
  import RollingNumber from './RollingNumber.svelte';
  import ExactNumber from './ExactNumber.svelte';
  import { allColumns, AssetView, sortLabels, sortUnits, textSorts, type Column, type NumberSort, type SortColumn } from './asset-view.svelte.ts';
  import { assetCategory, attentionReason, compareAmounts, compareNames, availabilityLabels, classLabels, dateTime, detailQuantity, formatDigits, formatMoney, formatQuantity, listMoney, positionAvailability, positionName, positionPriceSeries, positionTrends,  shortPrice, shortQuantity, signedMoney, staleLabel, staleSubject, trendHistoryDays, unitPriceUsd, trendPeriods, type PositionHistory, type TrendPeriod, type ValueChange } from './display';

  let { data, valuation, onselect, onadd, onaccount, accountId, onconfirmall, onclasschange, limit }: {
    data: PortfolioData; valuation: PortfolioValuation; onselect: (position: Position) => void; onadd: () => void;
    /** Opens an account from its name in a row. */
    onaccount?: (account: Account) => void;
    accountId?: string;
    onconfirmall?: () => void;
    onclasschange?: (type: string | undefined) => void;
    /** Compact overview list: top holdings by value, without filters. */
    limit?: number;
  } = $props();
  let mayAdd = $derived(!accountId || data.accounts.find(account => account.id === accountId)?.source === 'manual');
  let compact = $derived(limit !== undefined);
  const view = new AssetView();
  const periodNames: Record<TrendPeriod, string> = { '1D': 'a day', '7D': 'a week', '30D': '30 days' };
  let history = $state<PositionHistory | null>(null);
  let historyLoading = $state(false);
  let requestedHistory: Promise<PositionHistory> | null = null;
  let viewKey = $state('');
  /** Only the Assets page mirrors its view in the address bar; the overview list and an account's dialog do not. */
  let syncsUrl = $derived(!compact && !accountId);
  onMount(() => {
    view.loadPreferences();
    // The full list restores its filters, sorting and grouping within the browser session; the compact overview list does not.
    if (!compact) {
      const key = `portfolio-asset-view:${portfolio.profile?.id}:${page.url.pathname}:${accountId ?? 'all'}`;
      view.restore(key);
      // A link with filters in the address (the overview's charts, a copied URL) wins over the filters remembered for
      // this session; collapsed groups and the phone filter toggle, which the address does not carry, stay as remembered.
      const linked = syncsUrl ? new URLSearchParams(window.location.search) : null;
      if (linked && [...linked.keys()].length) view.applyParams(linked);
      viewKey = key;
    }
    const visible = () => { if (!document.hidden) loadHistory(trendHistoryDays[view.period]); };
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  });
  afterNavigate(({ from, to, type }) => {
    if (!viewKey || !syncsUrl || !to || from?.url.pathname !== to.url.pathname) return;
    if (to.url.search || type === 'popstate') view.applyParams(to.url.searchParams);
    else syncAddress(view.params().toString());
  });
  $effect(() => { onclasschange?.(view.types.length === 1 ? view.types[0] : undefined); });
  $effect(() => {
    if (viewKey) view.save(viewKey);
  });
  $effect(() => {
    const query = view.params().toString();
    if (!viewKey || !syncsUrl) return;
    syncAddress(query);
  });

  function syncAddress(query: string) {
    const next = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) replaceState(next, page.state);
  }

  // The shared store owns the expiry time. Ask it again on each clock tick or portfolio change.
  $effect(() => {
    clock.now;
    data;
    if (!document.hidden) loadHistory(trendHistoryDays[view.period]);
  });

  function loadHistory(days: number) {
    const request = portfolio.loadPositionHistory(days);
    if (request === requestedHistory) return;
    requestedHistory = request;
    historyLoading = true;
    request.then(result => { if (request === requestedHistory) history = result; })
      .catch(() => { if (request === requestedHistory) history = null; })
      .finally(() => { if (request === requestedHistory) historyLoading = false; });
  }

  function setPeriod(next: TrendPeriod) {
    view.setPeriod(next);
  }

  let priceSeries = $derived(history ? positionPriceSeries(data.positions, data.instruments, history.prices, data.quotes) : null);
  let trends = $derived(history ? positionTrends(history.snapshots, valuation.items, trendPeriods[view.period], Date.parse(clock.now), priceSeries ?? undefined) : null);
  /** The change column appears while history loads and stays only when some position has saved history. */
  let showTrends = $derived(trends === null || historyLoading || [...trends.values()].some(trend => trend.points.length > 1 || trend.change));
  /** Lookups by ID, built once per change instead of searched for every row. */
  let itemsByPosition = $derived(valuation.items.reduce((items, item) => item.positionId && !items.has(item.positionId) ? items.set(item.positionId, item) : items, new Map<string, ValuedItem>()));
  let instrumentsById = $derived(new Map(data.instruments.map(instrument => [instrument.id, instrument])));
  let accountsById = $derived(new Map(data.accounts.map(account => [account.id, account])));
  let quotes = $derived(quoteIndex(data.quotes));
  const instrumentOf = (position: Position) => position.privateInstrument ?? (position.instrumentId === null ? undefined : instrumentsById.get(position.instrumentId));
  let allRows = $derived(data.positions.map((position) => {
    const instrument = instrumentOf(position);
    const value = itemsByPosition.get(position.id);
    const atCost = heldAtCost(position);
    const price = value && !atCost ? unitPriceUsd(value)?.toFixed() ?? null : null;
    const name = positionName(position, instrument);
    const symbol = instrument?.symbol ?? (position.kind === 'defi' ? '' : position.currency);
    const category = assetCategory(position.kind === 'bank_deposit' ? 'deposits' : position.assetType);
    const account = accountsById.get(position.accountId);
    const trend = position.closed || atCost ? undefined : trends?.get(position.id);
    const assetClass = classOf(position);
    const valueUsd = position.closed ? '0' : value?.valueUsd;
    // An outdated price or synced amount is marked beside that figure; a hand-entered value awaiting confirmation keeps its text.
    const staleAbout = !position.closed && value?.valueUsd != null && value.stale ? staleSubject(value, position) : null;
    return {
      position, instrument, value, valueUsd, share: shareOf(valueUsd, position.direction === 'liability')?.toFixed() ?? null,
      jurisdiction: jurisdictionKey(position, account),
      quantity: position.closed ? '0' : position.quantity, price, name, category, assetClass, account, trend,
      change: trend?.change?.percent ?? null,
      investment: position.entryPrice !== undefined && !position.closed ? evaluatePosition(position, data.instruments, quotes).investment : undefined,
      availability: positionAvailability(position, account, clock.now),
      subtitle: [symbol.trim().toLowerCase() === name.trim().toLowerCase() ? '' : symbol, position.kind === 'defi' || position.source === 'binance' ? position.pool : '', category === 'deposits' ? 'Deposit' : classLabels[assetClass]].filter(Boolean).join(' · '),
      status: position.closed ? 'Closed' : value?.valueUsd == null ? 'Unvalued' : staleAbout === 'value' ? staleLabel(value, position) : '',
      stale: value && staleAbout && staleAbout !== 'value' ? { on: staleAbout === 'amount' ? 'quantity' as const : 'price' as const, label: staleLabel(value, position), reason: attentionReason(value, position) } : null,
      group: view.grouping === 'none' || compact ? null : groupFor(position),
      chainId: position.chainId ?? instrument?.chainId ?? null
    };
  }));
  let hasPositions = $derived(allRows.some(row => (!accountId || row.position.accountId === accountId) && (view.showClosed || !row.position.closed && !row.account?.archived)));
  /** Rows the search and filters select. "Hide values below $1" only hides rows from this set, so group totals keep them. */
  let matchingRows = $derived(allRows.filter((row) => {
    const { position, instrument, value } = row;
    const matchesQuality = !view.qualities.length || view.qualities.some(quality => quality === 'missing' ? !position.closed && value?.valueUsd == null : quality === 'stale' ? value?.stale : value?.valueUsd != null && !value.stale);
    if (compact) return !position.closed && !row.account?.archived && (!accountId || position.accountId === accountId);
    return (view.showClosed || !position.closed && !row.account?.archived)
      && (!accountId || position.accountId === accountId)
      && (!view.accounts.length || view.accounts.includes(position.accountId))
      && (!view.jurisdictions.length || view.jurisdictions.includes(row.jurisdiction))
      && (!view.types.length || view.types.includes(row.assetClass))
      && (!view.availabilities.length || !position.closed && !row.account?.archived && view.availabilities.includes(row.availability))
      && (!view.selectedNetworks.length || row.chainId !== null && view.selectedNetworks.includes(row.chainId))
      && (!view.selectedProtocols.length || position.protocol !== null && view.selectedProtocols.includes(position.protocol))
      && matchesQuality && `${row.name} ${instrument?.symbol ?? ''} ${position.protocol ?? ''}`.toLowerCase().includes(view.search.toLowerCase().trim());
  }));
  let filteredRows = $derived(compact || !view.hideSmall ? matchingRows : matchingRows.filter(row => row.valueUsd == null || new Decimal(row.valueUsd).abs().gte(1)));
  /** A sum of holdings' values in USD; unvalued holdings add nothing. */
  type Sum = { value: InstanceType<typeof Decimal>; known: boolean; items: ValuedItem[] };
  const emptySum = (): Sum => ({ value: new Decimal(0), known: false, items: [] });
  function addTo(sum: Sum, row: typeof allRows[number]) {
    if (row.valueUsd != null) { sum.value = sum.value.plus(row.valueUsd); sum.known = true; }
    if (!row.position.closed && row.value) sum.items.push(row.value);
  }
  let groups = $derived.by(() => {
    const result = new Map<string, Sum & { label: string }>();
    for (const row of matchingRows) {
      if (!row.group) continue;
      const group = result.get(row.group.key) ?? { label: row.group.label, ...emptySum() };
      addTo(group, row);
      result.set(row.group.key, group);
    }
    return result;
  });
  /** The list's total row: every holding the search and filters select, like the group totals. */
  let total = $derived.by(() => {
    const sum = emptySum();
    for (const row of matchingRows) addTo(sum, row);
    return sum;
  });
  let columns = $derived(allColumns.filter(column => !view.hiddenColumns.includes(column) && (column !== 'account' || !accountId) && (column !== 'change' || showTrends)));
  let sortableColumns = $derived<SortColumn[]>(['name', ...columns]);
  /** A hidden column no longer orders the list; it falls back to the largest value first. */
  let sortKey = $derived<SortColumn>(view.sortColumn === 'name' || columns.includes(view.sortColumn) ? view.sortColumn : 'valueUsd');
  let sortDescending = $derived(sortKey === view.sortColumn ? view.descending : true);
  const sortText = (row: typeof allRows[number], column: 'name' | 'account') => column === 'name' ? row.name : row.account?.name ?? '';
  let sortedRows = $derived([...filteredRows].sort((a, b) => {
    if (a.group && b.group && a.group.key !== b.group.key) {
      const left = groups.get(a.group.key)!, right = groups.get(b.group.key)!;
      return compareAmounts(left.known ? left.value.toFixed() : null, right.known ? right.value.toFixed() : null, sortKey === 'valueUsd' ? sortDescending : true) || left.label.localeCompare(right.label, 'en') || a.group.key.localeCompare(b.group.key);
    }
    const key = sortKey;
    return (key === 'name' || key === 'account'
      ? compareNames(sortText(a, key), sortText(b, key)) * (sortDescending ? -1 : 1)
        // Within one account, the largest holding comes first.
        || (key === 'account' ? compareAmounts(a.valueUsd, b.valueUsd, true) : 0)
      : compareAmounts(a[key as NumberSort], b[key as NumberSort], sortDescending))
      || a.position.name.localeCompare(b.position.name, 'en');
  }));
  let rows = $derived(compact ? sortedRows.slice(0, limit) : sortedRows);
  let largestShare = $derived(Math.max(1e-9, ...rows.map(row => row.valueUsd != null && row.position.direction === 'asset' && Number(valuation.assetsUsd) > 0 ? Number(row.valueUsd) / Number(valuation.assetsUsd) * 100 : 0)));
  let scopedRows = $derived(allRows.filter(row => !accountId || row.position.accountId === accountId));
  let networks = $derived([...new Set(scopedRows.map((row) => row.chainId).filter((id): id is string => !!id))]
    .map((id) => ({ value: id, label: chainById(id)?.name ?? `Chain ${id}`, chainId: id })));
  let protocols = $derived([...new Set(scopedRows.map(row => row.position.protocol).filter((value): value is string => !!value))].map(name => ({ value: name, label: name, iconUrl: data.positions.find(position => position.protocol === name && position.protocolIconUrl)?.protocolIconUrl ?? data.positions.find(position => position.protocol === name && !position.privateInstrument && !position.instrumentId)?.iconUrl ?? null })));
  /** Asset class choices; class keys are also asset type keys, so each keeps its type icon. */
  const typeOptions = Object.entries(classLabels).map(([value, label]) => ({ value, label, type: value }));
  /** Jurisdictions held here, plus any still selected; the filter only shows once there are two to choose between. */
  let jurisdictionChoices = $derived.by(() => {
    const present = new Set(scopedRows.map(row => row.jurisdiction));
    return [{ value: UNSPECIFIED, label: jurisdictionName(UNSPECIFIED) }, ...jurisdictionOptions]
      .filter(option => present.has(option.value) || view.jurisdictions.includes(option.value))
      .map(option => ({ ...option, jurisdiction: option.value }));
  });
  /** Wallet totals can exceed the holdings listed under them; that remainder has unknown availability too. */




  const groupOptions = [{ value: 'none', label: 'No grouping' }, { value: 'account', label: 'Account' }, { value: 'type', label: 'Asset class' }, { value: 'jurisdiction', label: 'Jurisdiction' }, { value: 'instrument', label: 'Instrument' }, { value: 'protocol', label: 'DeFi protocol' }];

  const availabilityOptions = [{ value: 'available', label: 'Available' }, { value: 'locked', label: 'Locked' }, { value: 'unknown', label: 'Unknown' }];

  const qualityOptions = [{ value: 'current', label: 'Current' }, { value: 'stale', label: 'Stale' }, { value: 'missing', label: 'Unvalued' }];

  let accountOptions = $derived(data.accounts.map((item) => ({ value: item.id, label: item.name, website: item.websiteUrl ?? null })));

  type Filter = 'types' | 'accounts' | 'jurisdictions' | 'availabilities' | 'qualities' | 'selectedNetworks' | 'selectedProtocols';
  function selections(key: Filter, name: string, options: { value: string; label: string }[]) {
    return view[key].map(value => ({
      id: `${key}:${value}`,
      label: `${name} · ${options.find(option => option.value === value)?.label ?? value}`,
      remove: () => { view[key] = view[key].filter(selected => selected !== value); }
    }));
  }
  /** What the folded panel shows as removable chips: every filter value, grouping and closed positions. */
  let chips = $derived([
    ...selections('types', 'Class', typeOptions),
    ...selections('accounts', 'Account', accountOptions),
    ...selections('jurisdictions', 'Jurisdiction', jurisdictionChoices),
    ...selections('availabilities', 'Availability', availabilityOptions),
    ...selections('qualities', 'Status', qualityOptions),
    ...selections('selectedNetworks', 'Network', networks),
    ...selections('selectedProtocols', 'Protocol', protocols),
    ...view.grouping === 'none' ? [] : [{ id: 'grouping', label: `Group · ${groupOptions.find(option => option.value === view.grouping)?.label ?? view.grouping}`, remove: () => { view.grouping = 'none'; } }],
    ...view.showClosed ? [{ id: 'closed', label: 'Closed positions', remove: () => { view.showClosed = false; } }] : []
  ]);
  /** An empty list with filters offers its own "Clear filters", so the toolbar does not repeat it. */
  let emptyOffersClear = $derived(!rows.length && hasPositions && view.hasFilters);
  let section = $state<HTMLElement>();
  /**
   * Where the table settings menu and outdated-price tooltips open: an account's dialog sits in the browser's top layer,
   * above anything in the page body, so inside one they open in the dialog itself.
   */
  let layer = $derived<Element | string>(section?.closest('dialog') ?? 'body');
  let filterToggle = $state<HTMLButtonElement>();
  let chipRow = $state<HTMLElement>();
  /** Keyboard focus moves to the chip that took the removed one's place, or back to the toggle. */
  async function removeChip(remove: () => void, index: number) {
    remove();
    await tick();
    const rest = chipRow?.querySelectorAll<HTMLButtonElement>('.filter-chip') ?? [];
    (rest[Math.min(index, rest.length - 1)] ?? filterToggle)?.focus();
  }
  function clear() {
    view.clear();
    filterToggle?.focus();
  }

  function sortBy(column: SortColumn) {
    view.descending = sortKey === column ? !sortDescending : !textSorts.includes(column);
    view.sortColumn = column;
  }

  const ariaSort = (column: SortColumn) => compact ? undefined : sortKey === column ? sortDescending ? 'descending' : 'ascending' : 'none';

  /** A holding's percent of all assets; debts and negative values have none. */
  function shareOf(value: string | null | undefined, liability = false) {
    const total = new Decimal(valuation.assetsUsd);
    return value != null && !liability && new Decimal(value).gte(0) && total.gt(0) ? new Decimal(value).div(total).times(100) : null;
  }

  /** Where a row's outdated marker sits: beside the stale figure when it shows, otherwise beside the value. Phone cards show the price only with an amount. */
  function markerColumn(row: typeof allRows[number], card = false): Column | null {
    if (!row.stale) return null;
    const column = row.stale.on;
    return columns.includes(column) && row[column] !== null && (!card || row.quantity !== null) ? column : 'valueUsd';
  }




  /** Allocation class: stablecoins count as cash; closed or archived positions fall back to their type. */
  function classOf(position: Position) {
    const item = itemsByPosition.get(position.id);
    return item ? itemAssetClass(item) : assetClassOfType(position.assetType);
  }

  function groupFor(position: Position) {
    if (view.grouping === 'protocol') return { key: position.protocol ?? '', label: position.protocol ?? 'Not in DeFi' };
    if (view.grouping === 'account') return { key: position.accountId, label: accountsById.get(position.accountId)?.name ?? 'Account' };
    if (view.grouping === 'type') { const assetClass = classOf(position); return { key: assetClass, label: classLabels[assetClass] }; }
    if (view.grouping === 'jurisdiction') { const key = jurisdictionKey(position, accountsById.get(position.accountId)); return { key, label: jurisdictionName(key) }; }
    const instrument = instrumentOf(position);
    return instrument ? { key: instrumentIdentity(instrument), label: `${instrument.symbol} · ${instrument.exchange ?? chainById(instrument.chainId)?.name ?? instrument.name}` } : { key: position.id, label: positionName(position) };
  }

  /** Two decimals below 10%, one above; a change that rounds to zero reads as flat. */
  function roundPercent(percent: string) {
    const value = new Decimal(percent);
    return value.abs().lt(10) ? value.toDecimalPlaces(2) : value.toDecimalPlaces(1);
  }

  function percentLabel(percent: string) {
    const rounded = roundPercent(percent);
    return `${rounded.gt(0) ? '+' : ''}${formatQuantity(rounded.toFixed())}%`;
  }

  function changeTitle(change: ValueChange) {
    const since = dateTime(change.since, data.settings);
    return change.kind === 'price'
      ? `${view.period} price change: ${shortPrice(change.from)} → ${shortPrice(change.to)} per unit since ${since}. Deposits and withdrawals do not count.`
      : `${view.period} value change: ${signedMoney(new Decimal(change.to).minus(change.from).toFixed())} since ${since}. This holding has no unit amount, so its total value is compared.`;
  }
</script>

{#snippet location(chainId: string | null, position: Position)}
  <!-- Only a jurisdiction someone set: a wallet's default would repeat "Decentralized" on every token row. -->
  {@const jurisdiction = position.jurisdiction ?? accountsById.get(position.accountId)?.jurisdiction}
  {#if jurisdiction}<span class="asset-location"><JurisdictionIcon {jurisdiction} />{jurisdictionName(jurisdiction)}</span>{/if}
  {#if chainId}<span class="asset-location"><EntityIcon {chainId} label={chainById(chainId)?.name ?? chainId} />{chainById(chainId)?.name ?? `Chain ${chainId}`}</span>{/if}
  {#if position.protocol}<span class="asset-location" {@attach hint('DeFi protocol')}><EntityIcon url={position.protocolIconUrl ?? (!position.privateInstrument && !position.instrumentId ? position.iconUrl : null)} label={position.protocol} />{position.protocol}</span>{/if}
{/snippet}

{#snippet accountCell(account: Account | undefined)}
  {#if account && onaccount && !accountId}<button class="account-link" aria-label={`Open account ${account.name}`} {@attach hint(`Open ${account.name}`)} onclick={() => onaccount(account)}><AccountName {account} /></button>
  {:else}<span class="table-label"><AccountName {account} /></span>{/if}
{/snippet}

{#snippet groupName(key: string)}
  {#if view.grouping === 'account'}<AccountName account={data.accounts.find(account => account.id === key)} />{:else}<span class="select-option-label">{#if view.grouping === 'protocol' && key}<EntityIcon url={protocols.find(protocol => protocol.value === key)?.iconUrl} label={key} />{:else if view.grouping === 'type'}<TypeIcon type={key} />{:else if view.grouping === 'jurisdiction'}<JurisdictionIcon jurisdiction={key} />{/if}{groups.get(key)!.label}</span>{/if}
{/snippet}

<!-- Value figures are whole dollars, like the accounts list; one that dropped cents shows the exact amount on hover. -->
{#snippet sumValue(sum: Sum)}<ExactNumber text={listMoney(sum.known ? sum.value.toFixed() : null, aggregatePrecision(sum.items))} exact={sum.known ? centsDecimal(sum.value.toFixed()) : null} />{/snippet}

{#snippet groupValue(key: string)}{@render sumValue(groups.get(key)!)}{/snippet}

{#snippet columnHeading(column: SortColumn)}
  {#if compact}{@render sortLabel(column)}{:else}{@render sortHeading(column)}{/if}
{/snippet}

{#snippet mobileSort()}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger class="mobile-sort" aria-label={`Sort by ${sortLabels[sortKey]}, ${sortDescending ? 'descending' : 'ascending'}`}>Sort by <strong>{sortLabels[sortKey]} <span aria-hidden="true">{sortDescending ? '↓' : '↑'}</span></strong><span class="select-chevron" aria-hidden="true"></span></DropdownMenu.Trigger>
    <!-- No portal: the list also shows in a modal dialog, which makes the rest of the page inert. -->
    <DropdownMenu.Content class="row-menu" align="start" sideOffset={4}>
      {#each sortableColumns as column}<DropdownMenu.Item class="row-menu-item" onSelect={() => sortBy(column)}>{@render sortLabel(column)}{#if sortKey === column}<span class="sort-direction" aria-hidden="true">{sortDescending ? '↓' : '↑'}</span>{/if}</DropdownMenu.Item>{/each}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/snippet}

{#snippet sortLabel(column: SortColumn)}{sortLabels[column]}{#if sortUnits[column]}<span class="sort-unit">{` (${sortUnits[column]})`}</span>{/if}{/snippet}

{#snippet sortHeading(column: SortColumn)}
  <button class="table-sort" aria-pressed={sortKey === column} {@attach hint(sortKey === column ? `Sorted ${sortDescending ? 'descending' : 'ascending'}. Activate to reverse order.` : textSorts.includes(column) ? 'Sort A to Z.' : 'Sort highest to lowest.')} onclick={() => sortBy(column)}>{@render sortLabel(column)}{#if sortKey === column} <span aria-hidden="true">{sortDescending ? '↓' : '↑'}</span>{/if}</button>
{/snippet}

<!-- A clock beside an outdated price or synced amount; the tooltip says what is outdated and since when. -->
{#snippet staleMark(row: typeof allRows[number], column: Column, card = false)}
  {#if row.stale && markerColumn(row, card) === column}
    <Tooltip.Root><Tooltip.Trigger class="stale-mark" aria-label={`${row.stale.label}. ${row.stale.reason}`}><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></svg></Tooltip.Trigger>
      <Tooltip.Portal to={layer}><Tooltip.Content class="stale-tooltip" sideOffset={6}><strong>{row.stale.label}</strong><span>{row.stale.reason}</span></Tooltip.Content></Tooltip.Portal>
    </Tooltip.Root>
  {/if}
{/snippet}

<!-- The gear opens the table settings: which columns show. The choice stays in this browser. -->
{#snippet tableSettings()}
  <Popover.Root>
    <Popover.Trigger class="icon-button table-settings" aria-label="Table settings" {@attach hint('Table settings')}><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></svg></Popover.Trigger>
    <Popover.Portal to={layer}><Popover.Content class="table-settings-menu" align="end" sideOffset={6}>
      <fieldset><legend>Columns</legend>
        <label class="check-label"><input type="checkbox" checked disabled />Asset</label>
        {#each allColumns as column}{#if column !== 'account' || !accountId}<label class="check-label"><input type="checkbox" checked={!view.hiddenColumns.includes(column)} disabled={column === 'valueUsd'} onchange={(event) => view.setColumnShown(column, event.currentTarget.checked)} />{sortLabels[column]}</label>{/if}{/each}
      </fieldset>
      {#if view.hiddenColumns.length}<button class="button text small" onclick={() => { for (const column of view.hiddenColumns) view.setColumnShown(column, true); }}>Show all columns</button>{/if}
    </Popover.Content></Popover.Portal>
  </Popover.Root>
{/snippet}

{#snippet cell(row: typeof allRows[number], column: Column, index: number)}
  {#if column === 'account'}<td>{@render accountCell(row.account)}<div class="asset-locations">{@render location(row.chainId, row.position)}</div></td>
  {:else if column === 'quantity'}<td class="number" {@attach hint(row.quantity ? detailQuantity(row.quantity) : undefined)}><span class="figure">{shortQuantity(row.quantity)}{@render staleMark(row, 'quantity')}</span>{#if row.position.direction === 'liability'}<small>Liability</small>{/if}</td>
  {:else if column === 'price'}<td class="number"><span class="figure"><span class="asset-price"><RollingNumber text={shortPrice(row.price)} value={row.price} /></span>{@render staleMark(row, 'price')}</span></td>
  {:else if column === 'change'}<td class="number trend-cell"><span class="trend">{#if historyLoading && !row.position.closed}{@render trendSkeleton(index)}{:else}{#if row.trend}<Sparkline points={row.trend.points} />{/if}{@render change(row.trend?.change)}{/if}</span></td>
  {:else if column === 'valueUsd'}<td class="number">{@render valueCell(row)}</td>
  {:else}<td class="number share-cell">{@render share(row.valueUsd ?? null, row.position.direction === 'liability')}</td>{/if}
{/snippet}

{#snippet change(value: ValueChange | null | undefined)}
  {#if value}
    {@const delta = new Decimal(value.to).minus(value.from)}
    <!-- Moves under 0.1% (a stablecoin's quote noise) read as flat. -->
    {@const shown = value.percent === null ? delta.toDecimalPlaces(2) : new Decimal(value.percent).abs().lt('0.1') ? new Decimal(0) : new Decimal(value.percent)}
    <span class="value-change" class:positive={shown.gt(0)} class:negative={shown.lt(0)} {@attach hint(changeTitle(value))}>{value.percent === null ? signedMoney(delta.toFixed()) : percentLabel(value.percent)}</span>
  {:else}<span class="muted" {@attach hint(`No saved price from ${periodNames[view.period]} ago yet.`)}>—</span>{/if}
{/snippet}

<!-- While history loads, each row shows a pulsing line and figure; rows start a little apart, so the pulse runs down the table. -->
{#snippet trendSkeleton(index: number, line = true)}
  <span class="trend-skeleton" style:animation-delay={`${(index % 10) * 90}ms`} {@attach hint('Loading history…')} aria-hidden="true">{#if line}<svg viewBox="0 0 64 22" width="64" height="22"><path d="M2 15 C9 15 11 8 18 9 S29 16 37 12 S50 5 62 7" /></svg>{/if}<span class="skeleton-figure"></span></span>
{/snippet}

{#snippet periodSwitch()}
  <span class="period-switch" role="group" aria-label="Change period">{#each Object.keys(trendPeriods) as TrendPeriod[] as option}<button aria-pressed={view.period === option} {@attach hint(`Show the change over ${periodNames[option]}`)} onclick={() => setPeriod(option)}>{option}</button>{/each}</span>
{/snippet}

{#snippet share(value: string | null, liability = false)}
  {@const percent = shareOf(value, liability)}
  {#if percent === null}<span class="muted">—</span>{:else}<span class="share"><span class="share-bar" aria-hidden="true"><span style:width={`${Math.max(2, Math.min(100, percent.toNumber() / largestShare * 100))}%`}></span></span>{percent.lt(0.1) && percent.gt(0) ? `<${formatDigits('0.1')}` : formatDigits(percent.toFixed(1))}%</span>{/if}
{/snippet}

{#snippet positionReturn(position: Position, investment: typeof allRows[number]['investment'])}
  {#if investment}
    {@const roi = investment.roiPercent == null ? null : new Decimal(investment.roiPercent).toDecimalPlaces(1)}
    <span class="position-roi" class:positive={roi !== null && roi.gt(0)} class:negative={roi !== null && roi.lt(0)} {@attach hint(roi === null ? `ROI unavailable: a positive invested amount and a current value in ${position.currency} are required.` : `Net profit ${investment.profit !== null && new Decimal(investment.profit).gt(0) ? '+' : ''}${formatMoney(investment.profit, position.currency)} on ${formatMoney(investment.invested, position.currency)} invested`)}>ROI {roi === null ? '—' : `${roi.gt(0) ? '+' : ''}${formatQuantity(roi.toFixed())}%`}</span>
  {/if}
{/snippet}

{#snippet valueCell(row: typeof allRows[number], card = false)}
  <span class="figure"><strong class:negative={row.position.direction === 'liability'}><ExactNumber text={listMoney(row.valueUsd ?? null, row.value)} exact={row.valueUsd && centsDecimal(row.valueUsd)} /></strong>{@render staleMark(row, 'valueUsd', card)}</span>{@render positionReturn(row.position, row.investment)}{#if row.status}<small class:warning={row.value?.stale} {@attach hint(row.value?.stale ? attentionReason(row.value, row.position) : undefined)}>{row.status}</small>{/if}
{/snippet}

<Tooltip.Provider delayDuration={150}>
<section class="asset-section" class:compact bind:this={section}>
  {#if compact}
    <div class="section-heading"><h2>Top holdings</h2><div class="heading-actions">{@render tableSettings()}<a class="button secondary small" href="/assets">View all assets <span aria-hidden="true">→</span></a></div></div>
  {:else}
  {#if accountId}
    <div class="section-heading">
      <h2>Account positions</h2>
      {#if mayAdd}
        <div class="heading-actions">
          {#if onconfirmall}
            <button class="button secondary" disabled={portfolio.busy || !portfolio.online} onclick={onconfirmall}><ActionIcon name="confirm" />Confirm all unchanged</button>
          {/if}
          <button class="button primary" onclick={onadd}><ActionIcon name="add" />Add asset</button>
        </div>
      {/if}
    </div>
  {/if}
  <!-- Search, the filter panel and its chips stay at the top while the list scrolls. Sorting is set from the column headings. -->
  <div class="asset-toolbar">
    <div class="asset-toolbar-row">
      <label class="search-label"><span class="sr-only">Search assets</span><input type="search" bind:value={view.search} placeholder="Search assets…" /></label>
      <button bind:this={filterToggle} class="button secondary filter-toggle" aria-expanded={view.filtersOpen} onclick={() => view.toggleFilters()}><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 5h16l-6 7.5V18l-4 2v-7.5z" /></svg><span class="filter-label">Filters</span>{#if view.activeCount}<span class="filter-count"><span class="sr-only"> · </span>{view.activeCount}</span>{/if}</button>
      {@render tableSettings()}
    </div>
    {#if view.filtersOpen}
      <div class="asset-filter-fields">
        <SearchSelect label="Asset class" hideLabel bind:value={view.types} placeholder="All classes" options={typeOptions} />
        {#if !accountId}<SearchSelect label="Account" hideLabel bind:value={view.accounts} placeholder="All accounts" options={accountOptions} />{/if}
        {#if jurisdictionChoices.length > 1 || view.jurisdictions.length}<SearchSelect label="Jurisdiction" hideLabel bind:value={view.jurisdictions} sort={false} placeholder="All jurisdictions" options={jurisdictionChoices} />{/if}
        <SearchSelect label="Availability" hideLabel bind:value={view.availabilities} sort={false} placeholder="Any availability" options={availabilityOptions} />
        <SearchSelect label="Valuation quality" hideLabel bind:value={view.qualities} sort={false} placeholder="Any status" options={qualityOptions} />
        {#if networks.length}<SearchSelect label="Networks" hideLabel bind:value={view.selectedNetworks} options={networks} placeholder="All networks" />{/if}
        {#if protocols.length}<SearchSelect label="DeFi protocols" hideLabel bind:value={view.selectedProtocols} options={protocols} placeholder="All protocols" />{/if}
      </div>
      <div class="asset-view-options">
        <div class="group-by"><SearchSelect label="Group by" bind:value={view.grouping} sort={false} options={groupOptions} /></div>
        <label class="check-label"><input type="checkbox" checked={view.hideSmall} onchange={(event) => view.setHideSmall(event.currentTarget.checked)} />Hide values below {formatMoney('1', 'USD', 0)}</label>
        <label class="check-label"><input type="checkbox" bind:checked={view.showClosed} />Include closed positions</label>
        {#if view.clearable && !emptyOffersClear}<button class="clear-filters" onclick={clear}><ActionIcon name="close" size={14} />Clear</button>{/if}
      </div>
    {:else if view.clearable}
      <div class="active-asset-filters" role="group" aria-label="Active filters" bind:this={chipRow}>
        {#each chips as chip, index (chip.id)}
          <button class="filter-chip" aria-label={`Remove ${chip.label}`} onclick={() => removeChip(chip.remove, index)}>{chip.label}<span aria-hidden="true">×</span></button>
        {/each}
        {#if !emptyOffersClear}<button class="clear-filters" onclick={clear}><ActionIcon name="close" size={14} />Clear</button>{/if}
      </div>
    {/if}
  </div>
  {/if}
  {#if !rows.length}<div class="empty-state compact"><h3>{hasPositions ? 'No matching assets' : accountId ? 'No positions in this account' : 'No active assets yet'}</h3>{#if hasPositions && view.hasFilters}<button class="button secondary" onclick={clear}>Clear filters</button>{:else if hasPositions && view.hideSmall}<button class="button secondary" onclick={() => view.setHideSmall(false)}>Show values below {formatMoney('1', 'USD', 0)}</button>{:else if !hasPositions && mayAdd}<button class="button secondary" onclick={onadd}>Add your first asset</button>{/if}</div>
  {:else}
    <!-- One table for the overview and the Assets page: the overview shows the top rows by value, without filters or sorting. -->
    <div class="table-scroll asset-table"><table aria-busy={historyLoading}><thead><tr><th aria-sort={ariaSort('name')}>{@render columnHeading('name')}</th>{#each columns as column}<th class:number={column !== 'account'} class:trend-heading={column === 'change'} class:share-heading={column === 'share'} aria-sort={ariaSort(column)}>{#if column === 'change'}<span class="trend-head">{@render periodSwitch()}{@render columnHeading(column)}</span>{:else}{@render columnHeading(column)}{/if}</th>{/each}</tr></thead><tbody>
    {#each rows as row, index (row.position.id)}
      {#if row.group && (index === 0 || row.group.key !== rows[index - 1].group?.key)}<tr class="asset-group"><th scope="rowgroup" colspan={1 + columns.indexOf('valueUsd')}><button class="group-toggle" aria-expanded={!view.isCollapsed(row.group.key)} onclick={() => view.toggleGroup(row.group!.key)}><span aria-hidden="true">{view.isCollapsed(row.group.key) ? '▸' : '▾'}</span>{@render groupName(row.group.key)}</button></th><td class="number"><button class="group-toggle group-total" aria-label={`Toggle ${groups.get(row.group.key)!.label} group`} aria-expanded={!view.isCollapsed(row.group.key)} onclick={() => view.toggleGroup(row.group!.key)}>{@render groupValue(row.group.key)}</button></td>{#if columns.includes('share')}<td class="share-cell">{@render share(groups.get(row.group.key)!.known ? groups.get(row.group.key)!.value.toFixed() : null)}</td>{/if}</tr>{/if}
      {#if !row.group || !view.isCollapsed(row.group.key)}
      <tr class="asset-row" class:closed-row={row.position.closed} onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) onselect(row.position); }}>
        <td><button class="asset-name-button" onclick={() => onselect(row.position)}><AssetIcon position={row.position} instrument={row.instrument} /><span><strong>{row.name}</strong><small>{row.subtitle}</small><PositionAvailability position={row.position} settings={data.settings} compact />{#if !columns.includes('account')}<span class="asset-locations">{@render location(row.chainId, row.position)}</span>{/if}</span></button></td>
        {#each columns as column (column)}{@render cell(row, column, index)}{/each}
      </tr>
      {/if}
    {/each}</tbody>{#if !compact}<tfoot><tr class="asset-total"><th scope="row" colspan={1 + columns.indexOf('valueUsd')}>Total</th><td class="number">{@render sumValue(total)}</td>{#if columns.includes('share')}<td class="share-cell">{@render share(total.known ? total.value.toFixed() : null)}</td>{/if}</tr></tfoot>{/if}</table></div>
    <div class="mobile-assets">{#if !compact || columns.includes('change')}<div class="mobile-list-heading" role="group" aria-label={compact ? 'Change period' : 'Sort assets'}>{#if !compact}{@render mobileSort()}{/if}{#if columns.includes('change')}{@render periodSwitch()}{/if}</div>{/if}{#each rows as row, index (row.position.id)}
      {#if row.group && (index === 0 || row.group.key !== rows[index - 1].group?.key)}<button class="mobile-asset-group asset-group-heading" aria-label={groups.get(row.group.key)!.label} aria-expanded={!view.isCollapsed(row.group.key)} onclick={() => view.toggleGroup(row.group!.key)}><span class="select-option-label"><span aria-hidden="true">{view.isCollapsed(row.group.key) ? '▸' : '▾'}</span>{@render groupName(row.group.key)}</span><span class="number">{@render groupValue(row.group.key)}</span></button>{/if}
      {#if !row.group || !view.isCollapsed(row.group.key)}
      <!-- The name is the row's button for keyboards and screen readers; the row only widens what a finger can tap, as a table row does. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="mobile-asset" onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) onselect(row.position); }}><AssetIcon position={row.position} instrument={row.instrument} /><span class="mobile-asset-name"><button class="mobile-asset-title" onclick={() => onselect(row.position)}><strong>{row.name}</strong></button><small>{row.subtitle}</small>{#if row.quantity !== null && (columns.includes('quantity') || columns.includes('price') && row.price !== null)}<small class="mobile-asset-holding">{#if columns.includes('quantity')}<span class="figure"><span>{shortQuantity(row.quantity)}</span>{@render staleMark(row, 'quantity', true)}</span>{/if}{#if columns.includes('price') && row.price !== null}{#if columns.includes('quantity')}{' × '}{/if}<span class="figure"><span class="asset-price"><RollingNumber text={shortPrice(row.price)} value={row.price} /></span>{@render staleMark(row, 'price', true)}</span>{/if}</small>{/if}<PositionAvailability position={row.position} settings={data.settings} compact />{#if columns.includes('account')}<small>{@render accountCell(row.account)}</small>{/if}<span class="asset-locations">{@render location(row.chainId, row.position)}</span></span><span class="number">{@render valueCell(row, true)}{#if columns.includes('change') && historyLoading && !row.position.closed}<small>{view.period} {@render trendSkeleton(index, false)}</small>{:else if columns.includes('change') && row.trend?.change}<small>{view.period} {@render change(row.trend.change)}</small>{/if}{#if columns.includes('share')}<small>{@render share(row.valueUsd ?? null, row.position.direction === 'liability')}</small>{/if}</span></div>
      {/if}
    {/each}{#if !compact}<div class="mobile-asset-total"><span>Total</span><span class="number">{@render sumValue(total)}</span></div>{/if}</div>
  {/if}
</section>
</Tooltip.Provider>

<style>
  .position-roi { display: table; margin: 4px 0 0 auto; padding: 1px 7px; border-radius: 999px; background: var(--fill); color: var(--muted); font-size: 11px; font-weight: 600; white-space: nowrap; }
  .position-roi.positive { background: var(--accent-soft); color: var(--accent-dark); }
  .position-roi.negative { background: var(--red-soft); color: var(--red); }
  .value-change { font-weight: 550; white-space: nowrap; color: var(--muted); }
  .value-change.positive { color: var(--accent-dark); }
  .value-change.negative { color: var(--red); }
  .trend { display: inline-flex; align-items: center; justify-content: flex-end; gap: 10px; }
  .trend-cell { min-width: 140px; }
  .trend-skeleton { display: inline-flex; align-items: center; gap: 10px; vertical-align: middle; animation: skeleton-pulse 1.1s ease-in-out infinite alternate; }
  .trend-skeleton svg { display: block; overflow: visible; }
  .trend-skeleton path { fill: none; stroke: var(--fill-strong); stroke-width: 2; stroke-linecap: round; }
  .skeleton-figure { display: inline-block; width: 42px; height: 12px; border-radius: 999px; background: var(--fill-strong); }
  .trend-head { display: inline-flex; align-items: center; gap: 10px; }
  .period-switch { display: inline-flex; padding: 2px; border-radius: 7px; background: var(--fill); gap: 1px; }
  .period-switch button { border: 0; border-radius: 5px; background: transparent; color: var(--muted); font: inherit; font-size: 10px; font-weight: 650; letter-spacing: .3px; padding: 3px 7px; min-height: 24px; }
  .period-switch button:hover { color: var(--ink); }
  .period-switch button[aria-pressed="true"] { background: var(--control-active); color: var(--accent-dark); box-shadow: var(--shadow-raised); }
  .account-link { display: inline-flex; border: 0; padding: 2px 0; background: transparent; color: var(--ink); font-weight: 450; text-align: left; border-radius: 4px; max-width: 100%; }
  .account-link:hover { color: var(--accent-dark); text-decoration: underline; text-underline-offset: 3px; }
  .asset-row { cursor: pointer; }
  .share { display: inline-flex; align-items: center; gap: 8px; justify-content: flex-end; font-size: 12px; color: var(--muted); }
  .share-bar { display: inline-block; width: 56px; height: 4px; border-radius: 999px; background: var(--fill); overflow: hidden; }
  .share-bar > span { display: block; height: 100%; background: var(--accent); border-radius: inherit; }
  .share-heading, .share-cell { width: 130px; text-align: right; }
  .compact .asset-table td { padding-block: 10px; }
  .heading-actions { display: flex; align-items: center; gap: 6px; }
  .figure { display: inline-flex; align-items: center; justify-content: flex-end; gap: 5px; }
  @media (max-width: 680px) { .share-bar { width: 36px; } }
</style>
