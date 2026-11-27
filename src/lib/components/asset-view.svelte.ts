import { isJurisdiction, UNSPECIFIED } from '#lib/domain/jurisdictions.ts';
import { availabilityLabels, classLabels, savedTrendPeriod, saveTrendPeriod, type TrendPeriod } from './display';

/** Columns after Asset, in table order. Asset and Value always show; the others can be hidden in the table settings. */
const columnLabels = { account: 'Account', quantity: 'Amount', price: 'Price', change: 'Change', valueUsd: 'Value', share: 'Share' };
export type Column = keyof typeof columnLabels;
export const allColumns = Object.keys(columnLabels) as Column[];
/** Every column sorts, and so does the asset name: names A to Z first, figures largest first. */
export const sortLabels = { name: 'Asset', ...columnLabels };
/** The currency a column's figures are in, named after its heading. */
export const sortUnits: Partial<Record<SortColumn, string>> = { price: 'USD', valueUsd: 'USD' };
export type SortColumn = keyof typeof sortLabels;
export type NumberSort = Exclude<SortColumn, 'name' | 'account'>;
export const textSorts: SortColumn[] = ['name', 'account'];
const qualityValues = ['current', 'stale', 'missing'];
const groupings = ['none', 'account', 'type', 'jurisdiction', 'instrument', 'protocol'];

const HIDDEN_COLUMNS_KEY = 'portfolio-asset-hidden-columns';
const HIDE_SMALL_KEY = 'portfolio-hide-small';
const FILTERS_OPEN_KEY = 'portfolio-filters-open';

/** Storage can be unavailable (private windows, blocked site data); the list then simply does not remember. */
function remember(write: () => void) {
  try { write(); } catch {}
}

function savedHiddenColumns(): Column[] {
  try {
    const saved = JSON.parse(localStorage.getItem(HIDDEN_COLUMNS_KEY) ?? '[]');
    return Array.isArray(saved) ? allColumns.filter(column => column !== 'valueUsd' && saved.includes(column)) : [];
  } catch { return []; }
}

/**
 * How the asset list is shown: search, filters, grouping, sorting and collapsed groups, which the full list keeps for the
 * browser session and mirrors in the address bar, and the preferences this browser keeps (hidden columns, small values,
 * whether the filter panel is open, and the change period).
 */
export class AssetView {
  search = $state('');
  /** Selected asset classes (the "Asset class" filter). */
  types = $state<string[]>([]);
  accounts = $state<string[]>([]);
  jurisdictions = $state<string[]>([]);
  selectedNetworks = $state<string[]>([]);
  selectedProtocols = $state<string[]>([]);
  qualities = $state<string[]>([]);
  availabilities = $state<string[]>([]);
  grouping = $state('none');
  sortColumn = $state<SortColumn>('valueUsd');
  descending = $state(true);
  showClosed = $state(false);
  collapsed = $state<string[]>([]);
  /** The filter panel starts open; this browser remembers the last choice everywhere the list appears. */
  filtersOpen = $state(true);
  hideSmall = $state(true);
  /** Columns this browser hid; one choice serves the overview, the Assets page and account dialogs. */
  hiddenColumns = $state<Column[]>(savedHiddenColumns());
  period = $state<TrendPeriod>('7D');
  filterCount = $derived(this.types.length + this.accounts.length + this.jurisdictions.length + this.selectedNetworks.length + this.selectedProtocols.length + this.qualities.length + this.availabilities.length);
  hasFilters = $derived(!!this.search.trim() || this.filterCount > 0);
  /** What the panel changes besides search: filter selections, grouping and closed positions; the toggle shows it. */
  activeCount = $derived(this.filterCount + (this.grouping !== 'none' ? 1 : 0) + (this.showClosed ? 1 : 0));
  /** Whether "Clear" has anything to reset. Sorting is left alone: the column headings set it. */
  clearable = $derived(!!this.search.trim() || this.activeCount > 0);

  /** Reads this browser's preferences; storage is read only once the list is in the page. */
  loadPreferences() {
    remember(() => {
      this.hideSmall = localStorage.getItem(HIDE_SMALL_KEY) !== 'false';
      this.filtersOpen = localStorage.getItem(FILTERS_OPEN_KEY) !== 'false';
    });
    this.period = savedTrendPeriod();
  }

  /** The part of the view a browser session keeps. */
  private session() {
    const { search, types, accounts, jurisdictions, selectedNetworks, selectedProtocols, qualities, availabilities, grouping, sortColumn, descending, showClosed, collapsed } = this;
    return { search, types, accounts, jurisdictions, selectedNetworks, selectedProtocols, qualities, availabilities, grouping, sortColumn, descending, showClosed, collapsed };
  }

  /** Restores what this session last showed under `key`, keeping only fields of the expected kind. */
  restore(key: string) {
    remember(() => {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? '{}');
      const defaults = this.session();
      const fields = Object.fromEntries(Object.entries(saved).filter(([field, value]) => {
        const expected = defaults[field as keyof typeof defaults];
        return Array.isArray(expected) ? Array.isArray(value) && value.every(item => typeof item === 'string') : expected !== undefined && typeof value === typeof expected;
      }));
      Object.assign(this, fields);
      if (!(this.sortColumn in sortLabels)) this.sortColumn = 'valueUsd';
      // Views saved before the class filter may hold asset types such as "deposits".
      this.types = this.types.filter(type => type in classLabels);
    });
  }

  save(key: string) {
    const session = JSON.stringify(this.session());
    remember(() => sessionStorage.setItem(key, session));
  }

  /** The address-bar form of the view: filters, grouping, closed positions and a non-default sort. */
  params() {
    const params = new URLSearchParams();
    if (this.search.trim()) params.set('q', this.search.trim());
    const lists: [string, string[]][] = [['class', this.types], ['account', this.accounts], ['jurisdiction', this.jurisdictions], ['availability', this.availabilities], ['status', this.qualities], ['network', this.selectedNetworks], ['protocol', this.selectedProtocols]];
    for (const [name, values] of lists) for (const value of values) params.append(name, value);
    if (this.grouping !== 'none') params.set('group', this.grouping);
    if (this.showClosed) params.set('closed', '1');
    if (this.sortColumn !== 'valueUsd') params.set('sort', this.sortColumn);
    if (!this.descending) params.set('order', 'asc');
    return params;
  }

  /** Takes filters, grouping and sorting from an address; collapsed groups and the filter panel stay as they are. */
  applyParams(params: URLSearchParams) {
    const list = (name: string, allowed?: (value: string) => boolean) => [...new Set(params.getAll(name).filter(value => value && (!allowed || allowed(value))))];
    this.search = params.get('q') ?? '';
    this.types = list('class', value => value in classLabels);
    this.accounts = list('account');
    this.jurisdictions = list('jurisdiction', value => value === UNSPECIFIED || isJurisdiction(value));
    this.availabilities = list('availability', value => value in availabilityLabels);
    this.qualities = list('status', value => qualityValues.includes(value));
    this.selectedNetworks = list('network');
    this.selectedProtocols = list('protocol');
    const group = params.get('group');
    this.grouping = group && groupings.includes(group) ? group : 'none';
    this.showClosed = params.get('closed') === '1';
    const sort = params.get('sort');
    this.sortColumn = sort && sort in sortLabels ? sort as SortColumn : 'valueUsd';
    this.descending = params.get('order') !== 'asc';
  }

  /** Clears search, filters, grouping and closed positions; sorting stays. */
  clear() {
    this.search = ''; this.types = []; this.accounts = []; this.jurisdictions = []; this.selectedNetworks = []; this.selectedProtocols = []; this.qualities = []; this.availabilities = [];
    this.grouping = 'none'; this.collapsed = []; this.showClosed = false;
  }

  setHideSmall(value: boolean) {
    this.hideSmall = value;
    remember(() => localStorage.setItem(HIDE_SMALL_KEY, String(value)));
  }

  toggleFilters() {
    this.filtersOpen = !this.filtersOpen;
    remember(() => localStorage.setItem(FILTERS_OPEN_KEY, String(this.filtersOpen)));
  }

  setColumnShown(column: Column, shown: boolean) {
    this.hiddenColumns = shown ? this.hiddenColumns.filter(item => item !== column) : [...this.hiddenColumns.filter(item => item !== column), column];
    remember(() => {
      if (this.hiddenColumns.length) localStorage.setItem(HIDDEN_COLUMNS_KEY, JSON.stringify(this.hiddenColumns));
      else localStorage.removeItem(HIDDEN_COLUMNS_KEY);
    });
  }

  setPeriod(period: TrendPeriod) {
    this.period = period;
    saveTrendPeriod(period);
  }

  isCollapsed(group: string) {
    return this.collapsed.includes(`${this.grouping}:${group}`);
  }

  toggleGroup(group: string) {
    const id = `${this.grouping}:${group}`;
    this.collapsed = this.collapsed.includes(id) ? this.collapsed.filter(item => item !== id) : [...this.collapsed, id];
  }
}
