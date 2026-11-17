<script lang="ts">
  import { onMount } from 'svelte';
  import { Popover, Tooltip } from 'bits-ui';
  import { page } from '$app/state';
  import { replaceState } from '$app/navigation';
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  import { aggregatePrecision, assetClassOfType, Decimal, evaluatePosition, formatMoney, formatQuantity, instrumentIdentity, itemAssetClass } from '#lib/domain/index.ts';
  import { clock } from '#lib/client/clock.ts';
  import type { Account, PortfolioData, PortfolioValuation, Position, ValuedItem } from '#lib/domain/types.ts';
  import { chainById } from '#lib/catalog.ts';
  import AssetIcon from './AssetIcon.svelte';
  import EntityIcon from './EntityIcon.svelte';
  import SearchSelect from './SearchSelect.svelte';
  import AccountName from './AccountName.svelte';
  import PositionAvailability from './PositionAvailability.svelte';
  import Sparkline from './Sparkline.svelte';
  import TypeIcon from './TypeIcon.svelte';
  import { assetCategory, attentionReason, availabilityLabels, classLabels, dateTime, estimateMoney, positionAvailability, positionName, positionPriceSeries, positionTrends, savedTrendPeriod, saveTrendPeriod, shortPrice, shortQuantity, signedMoney, staleLabel, staleSubject, trendHistoryDays, trendPeriods, type PositionHistory, type TrendPeriod, type ValueChange } from './display';

  let { data, valuation, onselect, onadd, onaccount, accountId, limit }: {
    data: PortfolioData; valuation: PortfolioValuation; onselect: (position: Position) => void; onadd: () => void;
    /** Opens an account from its name in a row. */
    onaccount?: (account: Account) => void;
    accountId?: string;
    /** Compact overview list: top holdings by value, without filters. */
    limit?: number;
  } = $props();
  let mayAdd = $derived(!accountId || data.accounts.find(account => account.id === accountId)?.source === 'manual');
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
  /** Columns after Asset, in table order. Asset and Value always show; the others can be hidden in the table settings. */
  const columnLabels = { account: 'Account', quantity: 'Amount', price: 'Price (USD)', change: 'Change', valueUsd: 'Value (USD)', share: 'Share' };
  type Column = keyof typeof columnLabels;
  const allColumns = Object.keys(columnLabels) as Column[];
  const settingLabels: Record<Column, string> = { account: 'Account', quantity: 'Amount', price: 'Price', change: 'Change', valueUsd: 'Value', share: 'Share' };
  const HIDDEN_COLUMNS_KEY = 'portfolio-asset-hidden-columns';
  /** Every column sorts, and so does the asset name: names A to Z first, figures largest first. */
  const sortLabels = { name: 'Asset', ...columnLabels };
  const textSorts = ['name', 'account'];
  const periodNames: Record<TrendPeriod, string> = { '1D': 'a day', '7D': 'a week', '30D': '30 days' };
  type SortColumn = keyof typeof sortLabels;
  type NumberSort = Exclude<SortColumn, 'name' | 'account'>;
  let sortColumn = $state<SortColumn>('valueUsd');
  let descending = $state(true);
  let hideSmall = $state(true);
  let showClosed = $state(false);
  let collapsed = $state<string[]>([]);
  /** Columns this browser hid; one choice serves the overview, the Assets page and account dialogs. */
  let hiddenColumns = $state<Column[]>(savedHiddenColumns());
  /** Filters are always shown on wide screens; on phones they fold behind a toggle that remembers its state. */
  let filtersOpen = $state(false);
  let history = $state<PositionHistory | null>(null);
  let historyLoading = $state(false);
  let loadedDays = 0;
  let period = $state<TrendPeriod>('7D');
  let viewKey = $state('');
  const captureView = () => ({ search, types, accounts, selectedNetworks, selectedProtocols, qualities, availabilities, grouping, sortColumn, descending, showClosed, collapsed, filtersOpen });
  let filterCount = $derived(types.length + accounts.length + selectedNetworks.length + selectedProtocols.length + qualities.length + availabilities.length);
  let hasFilters = $derived(!!search.trim() || filterCount > 0);
  onMount(() => {
    try {
      hideSmall = localStorage.getItem('portfolio-hide-small') !== 'false';
      filtersOpen = localStorage.getItem('portfolio-filters-open') === 'true';
    } catch {}
    period = savedTrendPeriod();
    // The full list restores its filters, sorting and grouping within the browser session; the compact overview list does not.
    if (compact) { loadHistory(trendHistoryDays[period]); return; }
    const key = `portfolio-asset-view:${portfolio.profile?.id}:${page.url.pathname}:${accountId ?? 'all'}`;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? '{}');
      const defaults = captureView();
      const fields = Object.fromEntries(Object.entries(saved).filter(([key, value]) => {
        const expected = defaults[key as keyof typeof defaults];
        return Array.isArray(expected) ? Array.isArray(value) && value.every(item => typeof item === 'string') : expected !== undefined && typeof value === typeof expected;
      }));
      ({ search, types, accounts, selectedNetworks, selectedProtocols, qualities, availabilities, grouping, sortColumn, descending, showClosed, collapsed, filtersOpen } = { ...defaults, ...fields });
      if (!(sortColumn in sortLabels)) sortColumn = 'valueUsd';
      // Views saved before the class filter may hold asset types such as "deposits".
      types = types.filter(type => type in classLabels);
    } catch {}
    // A link with filters in the address (the overview's charts, a copied URL) wins over the filters remembered for
    // this session; collapsed groups and the phone filter toggle, which the address does not carry, stay as remembered.
    const linked = syncsUrl ? new URLSearchParams(window.location.search) : null;
    if (linked && [...linked.keys()].length) {
      applyUrl(linked);
      filtersOpen ||= filterCount > 0;
    }
    viewKey = key;
    loadHistory(trendHistoryDays[period]);
  });
  $effect(() => {
    const view = captureView();
    if (viewKey) { try { sessionStorage.setItem(viewKey, JSON.stringify(view)); } catch {} }
  });
  $effect(() => {
    const query = urlParams().toString();
    if (!viewKey || !syncsUrl) return;
    const next = `${window.location.pathname}${query ? `?${query}` : ''}`;
    if (next !== `${window.location.pathname}${window.location.search}`) replaceState(next, page.state);
  });

  /** Only the Assets page mirrors its view in the address bar; the overview list and an account's dialog do not. */
  let syncsUrl = $derived(!compact && !accountId);
  const qualityValues = ['current', 'stale', 'missing'];
  const groupings = ['none', 'account', 'type', 'instrument', 'protocol'];

  /** The address-bar form of the view: filters, grouping, closed positions and a non-default sort. */
  function urlParams() {
    const params = new URLSearchParams();
    if (search.trim()) params.set('q', search.trim());
    const lists: [string, string[]][] = [['class', types], ['account', accounts], ['availability', availabilities], ['status', qualities], ['network', selectedNetworks], ['protocol', selectedProtocols]];
    for (const [name, values] of lists) for (const value of values) params.append(name, value);
    if (grouping !== 'none') params.set('group', grouping);
    if (showClosed) params.set('closed', '1');
    if (sortColumn !== 'valueUsd') params.set('sort', sortColumn);
    if (!descending) params.set('order', 'asc');
    return params;
  }

  function applyUrl(params: URLSearchParams) {
    const list = (name: string, allowed?: (value: string) => boolean) => [...new Set(params.getAll(name).filter(value => value && (!allowed || allowed(value))))];
    search = params.get('q') ?? '';
    types = list('class', value => value in classLabels);
    accounts = list('account');
    availabilities = list('availability', value => value in availabilityLabels);
    qualities = list('status', value => qualityValues.includes(value));
    selectedNetworks = list('network');
    selectedProtocols = list('protocol');
    const group = params.get('group');
    grouping = group && groupings.includes(group) ? group : 'none';
    showClosed = params.get('closed') === '1';
    const sort = params.get('sort');
    sortColumn = sort && sort in sortLabels ? sort as SortColumn : 'valueUsd';
    descending = params.get('order') !== 'asc';
  }

  /**
   * Loads history once for the longest period chosen so far; shorter periods reuse it. The store shares one request
   * with every other view and usually started it while the portfolio itself was loading.
   */
  function loadHistory(days: number) {
    if (days <= loadedDays) return;
    loadedDays = days;
    historyLoading = true;
    portfolio.loadPositionHistory(days)
      .then(result => { if (days === loadedDays) history = result; })
      .catch(() => { history ??= { snapshots: [], prices: {} }; })
      .finally(() => { if (days === loadedDays) historyLoading = false; });
  }

  function setPeriod(next: TrendPeriod) {
    period = next;
    saveTrendPeriod(next);
    loadHistory(trendHistoryDays[next]);
  }

  let priceSeries = $derived(history ? positionPriceSeries(data.positions, data.instruments, history.prices, data.quotes) : null);
  let trends = $derived(history ? positionTrends(history.snapshots, valuation.items, trendPeriods[period], Date.parse(clock.now), priceSeries ?? undefined) : null);
  /** The change column appears while history loads and stays only when some position has saved history. */
  let showTrends = $derived(trends === null || historyLoading || [...trends.values()].some(trend => trend.points.length > 1 || trend.change));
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
    const account = data.accounts.find((item) => item.id === position.accountId);
    const trend = position.closed ? undefined : trends?.get(position.id);
    const assetClass = classOf(position);
    const valueUsd = position.closed ? '0' : value?.valueUsd;
    // An outdated price or synced amount is marked beside that figure; a hand-entered value awaiting confirmation keeps its text.
    const staleAbout = !position.closed && value?.valueUsd != null && value.stale ? staleSubject(value, position) : null;
    return {
      position, instrument, value, valueUsd, share: shareOf(valueUsd, position.direction === 'liability')?.toFixed() ?? null,
      quantity: position.closed ? '0' : position.quantity, price, name, category, assetClass, account, trend,
      change: trend?.change?.percent ?? null,
      investment: position.entryPrice !== undefined && !position.closed ? evaluatePosition(position, data.instruments, data.quotes).investment : undefined,
      availability: positionAvailability(position, account, clock.now),
      subtitle: [symbol.trim().toLowerCase() === name.trim().toLowerCase() ? '' : symbol, position.kind === 'defi' ? position.pool : '', category === 'deposits' ? 'Deposit' : classLabels[assetClass]].filter(Boolean).join(' · '),
      status: position.closed ? 'Closed' : value?.valueUsd == null ? 'Unvalued' : staleAbout === 'value' ? staleLabel(value, position) : '',
      stale: value && (staleAbout === 'price' || staleAbout === 'amount') ? { on: staleAbout === 'price' ? 'price' as const : 'quantity' as const, label: staleLabel(value, position), reason: attentionReason(value, position) } : null,
      group: grouping === 'none' || compact ? null : groupFor(position),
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
      && (!availabilities.length || !position.closed && !row.account?.archived && availabilities.includes(row.availability))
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
  let columns = $derived(allColumns.filter(column => !hiddenColumns.includes(column) && (column !== 'account' || !accountId) && (column !== 'change' || showTrends)));
  let sortableColumns = $derived<SortColumn[]>(['name', ...columns]);
  /** A hidden column no longer orders the list; it falls back to the largest value first. */
  let sortKey = $derived<SortColumn>(sortColumn === 'name' || columns.includes(sortColumn) ? sortColumn : 'valueUsd');
  let sortDescending = $derived(sortKey === sortColumn ? descending : true);
  const sortText = (row: typeof allRows[number], column: 'name' | 'account') => column === 'name' ? row.name : row.account?.name ?? '';
  let sortedRows = $derived([...filteredRows].sort((a, b) => {
    if (a.group && b.group && a.group.key !== b.group.key) {
      const left = groups.get(a.group.key)!, right = groups.get(b.group.key)!;
      return compareValue(left.known ? left.value.toFixed() : null, right.known ? right.value.toFixed() : null, sortKey === 'valueUsd' ? sortDescending : true) || left.label.localeCompare(right.label, 'en') || a.group.key.localeCompare(b.group.key);
    }
    const key = sortKey;
    return (key === 'name' || key === 'account'
      ? sortText(a, key).localeCompare(sortText(b, key), 'en', { sensitivity: 'base', numeric: true }) * (sortDescending ? -1 : 1)
        // Within one account, the largest holding comes first.
        || (key === 'account' ? compareValue(a.valueUsd, b.valueUsd, true) : 0)
      : compareValue(a[key as NumberSort], b[key as NumberSort], sortDescending))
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
  /** Wallet totals can exceed the holdings listed under them; that remainder has unknown availability too. */

  function setHideSmall(value: boolean) {
    hideSmall = value;
    try { localStorage.setItem('portfolio-hide-small', String(value)); } catch {}
  }

  function savedHiddenColumns(): Column[] {
    try {
      const saved = JSON.parse(localStorage.getItem(HIDDEN_COLUMNS_KEY) ?? '[]');
      return Array.isArray(saved) ? allColumns.filter(column => column !== 'valueUsd' && saved.includes(column)) : [];
    } catch { return []; }
  }

  function setColumnShown(column: Column, shown: boolean) {
    hiddenColumns = shown ? hiddenColumns.filter(item => item !== column) : [...hiddenColumns.filter(item => item !== column), column];
    try {
      if (hiddenColumns.length) localStorage.setItem(HIDDEN_COLUMNS_KEY, JSON.stringify(hiddenColumns));
      else localStorage.removeItem(HIDDEN_COLUMNS_KEY);
    } catch {}
  }

  function sortBy(column: SortColumn) {
    descending = sortKey === column ? !sortDescending : !textSorts.includes(column);
    sortColumn = column;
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

  function toggleFilters() {
    filtersOpen = !filtersOpen;
    try { localStorage.setItem('portfolio-filters-open', String(filtersOpen)); } catch {}
  }

  function clearFilters() {
    search = ''; types = []; accounts = []; selectedNetworks = []; selectedProtocols = []; qualities = []; availabilities = [];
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
    if (grouping === 'protocol') return { key: position.protocol ?? '', label: position.protocol ?? 'Not in DeFi' };
    if (grouping === 'account') return { key: position.accountId, label: data.accounts.find((item) => item.id === position.accountId)?.name ?? 'Account' };
    if (grouping === 'type') { const assetClass = classOf(position); return { key: assetClass, label: classLabels[assetClass] }; }
    const instrument = position.privateInstrument ?? data.instruments.find((item) => item.id === position.instrumentId);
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
      ? `${period} price change: ${shortPrice(change.from)} → ${shortPrice(change.to)} per unit since ${since}. Deposits and withdrawals do not count.`
      : `${period} value change: ${signedMoney(new Decimal(change.to).minus(change.from).toFixed())} since ${since}. This holding has no unit amount, so its total value is compared.`;
  }
</script>

{#snippet location(chainId: string | null, position: Position)}
  {#if chainId}<span class="asset-location"><EntityIcon {chainId} label={chainById(chainId)?.name ?? chainId} />{chainById(chainId)?.name ?? `Chain ${chainId}`}</span>{/if}
  {#if position.protocol}<span class="asset-location" title="DeFi protocol"><EntityIcon url={position.protocolIconUrl ?? (!position.privateInstrument && !position.instrumentId ? position.iconUrl : null)} label={position.protocol} />{position.protocol}</span>{/if}
{/snippet}

{#snippet accountCell(account: Account | undefined)}
  {#if account && onaccount && !accountId}<button class="account-link" aria-label={`Open account ${account.name}`} title={`Open ${account.name}`} onclick={() => onaccount(account)}><AccountName {account} /></button>
  {:else}<span class="table-label"><AccountName {account} /></span>{/if}
{/snippet}

{#snippet groupName(key: string)}
  {#if grouping === 'account'}<AccountName account={data.accounts.find(account => account.id === key)} />{:else}<span class="select-option-label">{#if grouping === 'protocol' && key}<EntityIcon url={protocols.find(protocol => protocol.value === key)?.iconUrl} label={key} />{:else if grouping === 'type'}<TypeIcon type={key} />{/if}{groups.get(key)!.label}</span>{/if}
{/snippet}

{#snippet groupValue(key: string)}
  {@const group = groups.get(key)!}
  {estimateMoney(group.known ? group.value.toFixed() : null, aggregatePrecision(group.items))}{#if group.missing}<small>{' · '}{group.missing} unvalued</small>{/if}
{/snippet}

{#snippet columnHeading(column: SortColumn)}
  {#if compact}{sortLabels[column]}{:else}{@render sortHeading(column)}{/if}
{/snippet}

{#snippet sortHeading(column: SortColumn)}
  <button class="table-sort" aria-pressed={sortKey === column} title={sortKey === column ? `Sorted ${sortDescending ? 'descending' : 'ascending'}. Activate to reverse order.` : textSorts.includes(column) ? 'Sort A to Z.' : 'Sort descending.'} onclick={() => sortBy(column)}>{sortLabels[column]}{#if sortKey === column} <span aria-hidden="true">{sortDescending ? '↓' : '↑'}</span>{/if}</button>
{/snippet}

<!-- A clock beside an outdated price or synced amount; the tooltip says what is outdated and since when. -->
{#snippet staleMark(row: typeof allRows[number], column: Column, card = false)}
  {#if row.stale && markerColumn(row, card) === column}
    <Tooltip.Root><Tooltip.Trigger class="stale-mark" aria-label={`${row.stale.label}. ${row.stale.reason}`}><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></svg></Tooltip.Trigger>
      <Tooltip.Portal><Tooltip.Content class="stale-tooltip" sideOffset={6}><strong>{row.stale.label}</strong><span>{row.stale.reason}</span></Tooltip.Content></Tooltip.Portal>
    </Tooltip.Root>
  {/if}
{/snippet}

<!-- The gear opens the table settings: which columns show. The choice stays in this browser. -->
{#snippet tableSettings()}
  <Popover.Root>
    <Popover.Trigger class="icon-button table-settings" aria-label="Table settings" title="Table settings"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></svg></Popover.Trigger>
    <Popover.Portal><Popover.Content class="table-settings-menu" align="end" sideOffset={6}>
      <fieldset><legend>Columns</legend>
        <label class="check-label"><input type="checkbox" checked disabled />Asset</label>
        {#each allColumns as column}{#if column !== 'account' || !accountId}<label class="check-label"><input type="checkbox" checked={!hiddenColumns.includes(column)} disabled={column === 'valueUsd'} onchange={(event) => setColumnShown(column, event.currentTarget.checked)} />{settingLabels[column]}</label>{/if}{/each}
      </fieldset>
      {#if hiddenColumns.length}<button class="button text small" onclick={() => { for (const column of hiddenColumns) setColumnShown(column, true); }}>Show all columns</button>{/if}
    </Popover.Content></Popover.Portal>
  </Popover.Root>
{/snippet}

{#snippet cell(row: typeof allRows[number], column: Column, index: number)}
  {#if column === 'account'}<td>{@render accountCell(row.account)}<div class="asset-locations">{@render location(row.chainId, row.position)}</div></td>
  {:else if column === 'quantity'}<td class="number" title={row.quantity ? formatQuantity(row.quantity) : undefined}><span class="figure">{shortQuantity(row.quantity)}{@render staleMark(row, 'quantity')}</span>{#if row.position.direction === 'liability'}<small>Liability</small>{/if}</td>
  {:else if column === 'price'}<td class="number"><span class="figure"><span class="asset-price" title={row.price ? `$${formatQuantity(row.price)}` : undefined}>{shortPrice(row.price)}</span>{@render staleMark(row, 'price')}</span></td>
  {:else if column === 'change'}<td class="number trend-cell"><span class="trend">{#if historyLoading && !row.position.closed}{@render trendSkeleton(index)}{:else}{#if row.trend}<Sparkline points={row.trend.points} />{/if}{@render change(row.trend?.change)}{/if}</span></td>
  {:else if column === 'valueUsd'}<td class="number">{@render valueCell(row)}</td>
  {:else}<td class="number share-cell">{@render share(row.valueUsd ?? null, row.position.direction === 'liability')}</td>{/if}
{/snippet}

{#snippet change(value: ValueChange | null | undefined)}
  {#if value}
    {@const delta = new Decimal(value.to).minus(value.from)}
    <!-- Moves under 0.1% (a stablecoin's quote noise) read as flat. -->
    {@const shown = value.percent === null ? delta.toDecimalPlaces(2) : new Decimal(value.percent).abs().lt('0.1') ? new Decimal(0) : new Decimal(value.percent)}
    <span class="value-change" class:positive={shown.gt(0)} class:negative={shown.lt(0)} title={changeTitle(value)}>{value.percent === null ? signedMoney(delta.toFixed()) : percentLabel(value.percent)}</span>
  {:else}<span class="muted" title={`No saved price from ${periodNames[period]} ago yet.`}>—</span>{/if}
{/snippet}

<!-- While history loads, each row shows a pulsing line and figure; rows start a little apart, so the pulse runs down the table. -->
{#snippet trendSkeleton(index: number, line = true)}
  <span class="trend-skeleton" style:animation-delay={`${(index % 10) * 90}ms`} title="Loading history…" aria-hidden="true">{#if line}<svg viewBox="0 0 64 22" width="64" height="22"><path d="M2 15 C9 15 11 8 18 9 S29 16 37 12 S50 5 62 7" /></svg>{/if}<span class="skeleton-figure"></span></span>
{/snippet}

{#snippet periodSwitch()}
  <span class="period-switch" role="group" aria-label="Change period">{#each Object.keys(trendPeriods) as TrendPeriod[] as option}<button aria-pressed={period === option} title={`Show the change over ${periodNames[option]}`} onclick={() => setPeriod(option)}>{option}</button>{/each}</span>
{/snippet}

{#snippet share(value: string | null, liability = false)}
  {@const percent = shareOf(value, liability)}
  {#if percent === null}<span class="muted">—</span>{:else}<span class="share"><span class="share-bar" aria-hidden="true"><span style:width={`${Math.max(2, Math.min(100, percent.toNumber() / largestShare * 100))}%`}></span></span>{percent.lt(0.1) && percent.gt(0) ? '<0.1' : percent.toFixed(1)}%</span>{/if}
{/snippet}

{#snippet positionReturn(position: Position, investment: typeof allRows[number]['investment'])}
  {#if investment}
    {@const roi = investment.roiPercent == null ? null : new Decimal(investment.roiPercent).toDecimalPlaces(1)}
    <span class="position-roi" class:positive={roi !== null && roi.gt(0)} class:negative={roi !== null && roi.lt(0)} title={roi === null ? `ROI unavailable: a positive invested amount and a current value in ${position.currency} are required.` : `Net profit ${investment.profit !== null && new Decimal(investment.profit).gt(0) ? '+' : ''}${formatMoney(investment.profit, position.currency)} on ${formatMoney(investment.invested, position.currency)} invested, after exit commissions. Excludes payouts and realized gains.`}>ROI {roi === null ? '—' : `${roi.gt(0) ? '+' : ''}${formatQuantity(roi.toFixed())}%`}</span>
  {/if}
{/snippet}

{#snippet valueCell(row: typeof allRows[number], card = false)}
  <span class="figure"><strong class:negative={row.position.direction === 'liability'}>{estimateMoney(row.valueUsd ?? null, row.value)}</strong>{@render staleMark(row, 'valueUsd', card)}</span>{@render positionReturn(row.position, row.investment)}{#if row.status}<small class:warning={row.value?.stale} title={row.value?.stale ? attentionReason(row.value, row.position) : undefined}>{row.status}</small>{/if}
{/snippet}

<Tooltip.Provider delayDuration={150}>
<section class="asset-section" class:compact>
  {#if compact}
    <div class="section-heading"><h2>Top holdings</h2><div class="heading-actions">{@render tableSettings()}<a class="button secondary small" href="/assets">View all assets <span aria-hidden="true">→</span></a></div></div>
  {:else}
  {#if accountId}<div class="section-heading"><h2>Account positions</h2>{#if mayAdd}<button class="button primary" onclick={onadd}>+ Add asset</button>{/if}</div>{/if}
  <div class="asset-toolbar" class:expanded={filtersOpen}>
    <label class="search-label"><span class="sr-only">Search assets</span><input type="search" bind:value={search} placeholder="Search name, symbol or protocol…" /></label>
    <button class="button secondary filter-toggle" aria-expanded={filtersOpen} onclick={toggleFilters}>Filters{filterCount ? ` · ${filterCount}` : ''}</button>
    <div class="asset-view-options">
      <div class="group-by"><SearchSelect label="Group by" bind:value={grouping} sort={false} options={[{ value: 'none', label: 'No grouping' }, { value: 'account', label: 'Account' }, { value: 'type', label: 'Asset class' }, { value: 'instrument', label: 'Instrument' }, { value: 'protocol', label: 'DeFi protocol' }]} /></div>
      <label class="check-label"><input type="checkbox" checked={hideSmall} onchange={(event) => setHideSmall(event.currentTarget.checked)} />Hide values below $1</label>
      <label class="check-label"><input type="checkbox" bind:checked={showClosed} />Include closed positions</label>
      {#if hasFilters && rows.length}<button class="button text clear-filters" onclick={clearFilters}>Clear filters</button>{/if}
      {@render tableSettings()}
    </div>
    <div class="asset-filter-fields">
      <SearchSelect label="Asset class" hideLabel bind:value={types} placeholder="All classes" options={typeOptions} />
      {#if !accountId}<SearchSelect label="Account" hideLabel bind:value={accounts} placeholder="All accounts" options={data.accounts.map((item) => ({ value: item.id, label: item.name, website: item.websiteUrl ?? null }))} />{/if}
      <SearchSelect label="Availability" hideLabel bind:value={availabilities} sort={false} placeholder="Any availability" options={[{ value: 'available', label: 'Available' }, { value: 'locked', label: 'Locked' }, { value: 'unknown', label: 'Unknown' }]} />
      <SearchSelect label="Valuation quality" hideLabel bind:value={qualities} sort={false} placeholder="Any valuation status" options={[{ value: 'current', label: 'Current' }, { value: 'stale', label: 'Stale' }, { value: 'missing', label: 'Unvalued' }]} />
      {#if networks.length}<SearchSelect label="Networks" hideLabel bind:value={selectedNetworks} options={networks} placeholder="All networks" />{/if}
      {#if protocols.length}<SearchSelect label="DeFi protocols" hideLabel bind:value={selectedProtocols} options={protocols} placeholder="All DeFi protocols" />{/if}
    </div>
  </div>
  {/if}
  {#if !rows.length}<div class="empty-state compact"><h3>{hasPositions ? 'No matching assets' : accountId ? 'No positions in this account' : 'No active assets yet'}</h3>{#if hasPositions && hasFilters}<button class="button secondary" onclick={clearFilters}>Clear filters</button>{:else if hasPositions && hideSmall}<button class="button secondary" onclick={() => setHideSmall(false)}>Show values below $1</button>{:else if !hasPositions && mayAdd}<button class="button secondary" onclick={onadd}>Add your first asset</button>{/if}</div>
  {:else}
    <!-- One table for the overview and the Assets page: the overview shows the top rows by value, without filters or sorting. -->
    <div class="table-scroll asset-table"><table aria-busy={historyLoading}><thead><tr><th aria-sort={ariaSort('name')}>{@render columnHeading('name')}</th>{#each columns as column}<th class:number={column !== 'account'} class:trend-heading={column === 'change'} class:share-heading={column === 'share'} aria-sort={ariaSort(column)}>{#if column === 'change'}<span class="trend-head">{@render periodSwitch()}{@render columnHeading(column)}</span>{:else}{@render columnHeading(column)}{/if}</th>{/each}</tr></thead><tbody>
    {#each rows as row, index (row.position.id)}
      {#if row.group && (index === 0 || row.group.key !== rows[index - 1].group?.key)}<tr class="asset-group"><th scope="rowgroup" colspan={1 + columns.indexOf('valueUsd')}><button class="group-toggle" aria-expanded={!collapsed.includes(`${grouping}:${row.group.key}`)} onclick={() => toggleGroup(row.group!.key)}><span aria-hidden="true">{collapsed.includes(`${grouping}:${row.group.key}`) ? '▸' : '▾'}</span>{@render groupName(row.group.key)}</button></th><td class="number"><button class="group-toggle group-total" aria-label={`Toggle ${groups.get(row.group.key)!.label} group`} aria-expanded={!collapsed.includes(`${grouping}:${row.group.key}`)} onclick={() => toggleGroup(row.group!.key)}>{@render groupValue(row.group.key)}</button></td>{#if columns.includes('share')}<td class="share-cell">{@render share(groups.get(row.group.key)!.known ? groups.get(row.group.key)!.value.toFixed() : null)}</td>{/if}</tr>{/if}
      {#if !row.group || !collapsed.includes(`${grouping}:${row.group.key}`)}
      <tr class="asset-row" class:closed-row={row.position.closed} onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) onselect(row.position); }}>
        <td><button class="asset-name-button" onclick={() => onselect(row.position)}><AssetIcon position={row.position} instrument={row.instrument} /><span><strong>{row.name}</strong><small>{row.subtitle}</small><PositionAvailability position={row.position} settings={data.settings} compact />{#if !columns.includes('account')}<span class="asset-locations">{@render location(row.chainId, row.position)}</span>{/if}</span></button></td>
        {#each columns as column (column)}{@render cell(row, column, index)}{/each}
      </tr>
      {/if}
    {/each}</tbody></table></div>
    <div class="mobile-assets">{#if !compact || columns.includes('change')}<div class="mobile-asset-heading" aria-label={compact ? 'Change period' : 'Sort assets'}>{#if !compact}{#each sortableColumns as column}{@render sortHeading(column)}{/each}{/if}{#if columns.includes('change')}{@render periodSwitch()}{/if}</div>{/if}{#each rows as row, index (row.position.id)}
      {#if row.group && (index === 0 || row.group.key !== rows[index - 1].group?.key)}<button class="mobile-asset-group asset-group-heading" aria-label={groups.get(row.group.key)!.label} aria-expanded={!collapsed.includes(`${grouping}:${row.group.key}`)} onclick={() => toggleGroup(row.group!.key)}><span class="select-option-label"><span aria-hidden="true">{collapsed.includes(`${grouping}:${row.group.key}`) ? '▸' : '▾'}</span>{@render groupName(row.group.key)}</span><span class="number">{@render groupValue(row.group.key)}</span></button>{/if}
      {#if !row.group || !collapsed.includes(`${grouping}:${row.group.key}`)}
      <div class="mobile-asset"><AssetIcon position={row.position} instrument={row.instrument} /><span class="mobile-asset-name"><button class="mobile-asset-title" onclick={() => onselect(row.position)}><strong>{row.name}</strong></button><small>{row.subtitle}</small><PositionAvailability position={row.position} settings={data.settings} compact />{#if columns.includes('account')}<small>{@render accountCell(row.account)}</small>{/if}<span class="asset-locations">{@render location(row.chainId, row.position)}</span></span><span class="number">{@render valueCell(row, true)}{#if columns.includes('change') && historyLoading && !row.position.closed}<small>{period} {@render trendSkeleton(index, false)}</small>{:else if columns.includes('change') && row.trend?.change}<small>{period} {@render change(row.trend.change)}</small>{/if}{#if row.quantity !== null && (columns.includes('quantity') || columns.includes('price') && row.price !== null)}<small>{#if columns.includes('quantity')}<span class="figure"><span>{shortQuantity(row.quantity)}</span>{@render staleMark(row, 'quantity', true)}</span>{/if}{#if columns.includes('price') && row.price !== null}{#if columns.includes('quantity')}{' × '}{/if}<span class="figure"><span class="asset-price">{shortPrice(row.price)}</span>{@render staleMark(row, 'price', true)}</span>{/if}</small>{/if}{#if columns.includes('share')}<small>{@render share(row.valueUsd ?? null, row.position.direction === 'liability')}</small>{/if}</span></div>
      {/if}
    {/each}</div>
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
