import { bitcoinAccountKey } from '../domain/bitcoin.ts';
import { BITCOIN_WALLET_LIMIT, canSyncWallet, CURRENCY_FORMATS, isUuid, NUMBER_FORMATS, MANUAL_POSITION_LIMIT, newObservation, parsePositionCsv, pricedByHand, quoteIndex, switchBalanceSource, validatePortfolio, type QuoteIndex } from '../domain/index.ts';
import type { Account, Observation, PortfolioData, PortfolioSettings, Position, Snapshot } from '../domain/types.ts';

export class RequestError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

/** How wallets sync with DeBank on this server: `walletLimit` is how many may, or null when the browser that reads DeBank is not metered. */
interface DeBankSync { walletLimit: number | null }
const walletLimitMessage = (limit: number) => `Up to ${limit} wallets can sync with DeBank. Switch another wallet to Manual to free a slot. Manual and archived wallets do not count.`;

export function applyMutation(data: PortfolioData, action: string, payload: Record<string, unknown>, ownerId: string, now = new Date().toISOString(), debank: DeBankSync | null = null): { state: PortfolioData; reason: Snapshot['reason']; observations: Observation[] } {
  const state = structuredClone(data);
  const observations: Observation[] = [];
  let reason: Snapshot['reason'] = 'manual';
  const versioned = <T extends Account | Position>(incoming: T, rows: T[]): T => {
    if (!incoming || typeof incoming !== 'object' || !isUuid(incoming.id)) throw new RequestError('INVALID_REQUEST', 'A valid record ID is required.');
    if (incoming.ownerId && incoming.ownerId !== ownerId) throw new RequestError('FORBIDDEN', 'This record is not part of your portfolio.', 403);
    const previous = rows.find((row) => row.id === incoming.id);
    if (previous && incoming.version !== previous.version) throw new RequestError('VERSION_CONFLICT', 'This record changed on another device. Reload and try again.', 409);
    return { ...incoming, ownerId, version: previous ? previous.version + 1 : 1 };
  };
  /** Records a hand-confirmed account total as an observation of its own. */
  const recordTotal = (accountId: string, observedAt: string, totalValueUsd: string | null) => {
    const observation = newObservation({ id: crypto.randomUUID(), ownerId, accountId, source: 'manual', observedAt, fetchedAt: now, parserVersion: 'manual-v1', totalValueUsd });
    observations.push(observation);
    state.observations.push(observation);
    return observation;
  };
  const checkPositionLimit = () => {
    if (state.positions.filter((row) => !row.closed && row.source === 'manual').length > MANUAL_POSITION_LIMIT) throw new RequestError('PORTFOLIO_LIMIT', `A portfolio supports up to ${MANUAL_POSITION_LIMIT} current manual positions.`, 422);
  };
  const existing = <T extends Account | Position>(rows: T[]): T => {
    const record = rows.find((row) => row.id === payload.id && row.ownerId === ownerId);
    if (!record) throw new RequestError('NOT_FOUND', 'Record not found.', 404);
    if (record.version !== payload.version) throw new RequestError('VERSION_CONFLICT', 'This record changed on another device. Reload and try again.', 409);
    record.version += 1;
    return record;
  };
  const confirmBalance = (position: Position, quotes: QuoteIndex) => {
    position.observedAt = now;
    // A hand-entered price or total is the value being confirmed; market and FX dates stay with their quotes.
    if (pricedByHand(position, quotes)) position.priceObservedAt = now;
    position.stale = false;
  };

  switch (action) {
    case 'import_csv': {
      if (typeof payload.csv !== 'string' || !Array.isArray(payload.selectedRows) || !payload.selectedRows.length || !payload.selectedRows.every((id) => typeof id === 'string')) throw new RequestError('INVALID_REQUEST', 'Select CSV rows to import.');
      if (payload.timezone !== undefined && typeof payload.timezone !== 'string') throw new RequestError('INVALID_REQUEST', 'Invalid time zone.');
      const preview = parsePositionCsv(payload.csv, data, payload.timezone as string | undefined);
      if (preview.issues.length) throw new RequestError('INVALID_DATA', preview.issues[0].message, 422);
      const selected = new Set(payload.selectedRows as string[]);
      const positions = preview.positions.filter((position) => selected.has(position.id));
      if (positions.length !== selected.size) throw new RequestError('INVALID_REQUEST', 'The selected rows are not in this CSV file.');
      state.positions.push(...positions.map((position) => ({ ...position, id: crypto.randomUUID(), ownerId, version: 1 })));
      checkPositionLimit();
      reason = 'import';
      break;
    }
    case 'save_account': {
      const account = versioned(payload.account as Account, state.accounts);
      if (account.address) {
        if (typeof account.address !== 'string') throw new RequestError('INVALID_DATA', 'Invalid EVM address.', 422);
        account.address = account.address.toLowerCase();
      }
      const index = state.accounts.findIndex((row) => row.id === account.id);
      const previous = index < 0 ? undefined : state.accounts[index];
      if (previous && (previous.kind !== account.kind || previous.address !== account.address)) throw new RequestError('INVALID_REQUEST', 'Create a new account to change its type or address.');
      // A synced account turning manual keeps its positions by hand; a sync turning on takes them over.
      if (previous) switchBalanceSource(state, previous, account, now);
      if (account.source === 'binance') {
        const connected = previous?.source === 'binance' ? previous : undefined;
        Object.assign(account, { binanceUid: connected?.binanceUid, totalValueUsd: null, totalObservedAt: connected?.totalObservedAt ?? null,
          observationId: connected?.observationId ?? null, detailComplete: connected?.detailComplete ?? false, stale: connected?.stale ?? true });
      }
      if (account.source === 'romanson') {
        const connected = previous?.source === 'romanson' ? previous : undefined;
        Object.assign(account, { romansonLogin: connected?.romansonLogin, valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: connected?.totalObservedAt ?? null,
          observationId: connected?.observationId ?? null, detailComplete: connected?.detailComplete ?? false, stale: connected?.stale ?? true });
      }
      const gainsSync = canSyncWallet(account) && !(previous && canSyncWallet(previous));
      if (gainsSync && !debank) throw new RequestError('SOURCE_UNVERIFIED', 'Automatic DeBank sync is not configured. Save with sync paused or use manual confirmation.', 409);
      if (account.kind === 'bitcoin') {
        let key;
        try { key = bitcoinAccountKey(account.bitcoinXpub); }
        catch (error) { throw new RequestError('INVALID_DATA', (error as Error).message, 422); }
        const mode = key.format ?? account.bitcoinScanMode ?? 'auto';
        if (previous && (previous.bitcoinXpub !== key.xpub || previous.bitcoinScanMode !== mode)) {
          throw new RequestError('INVALID_REQUEST', 'Create a new account to change its Bitcoin public key or scan mode.');
        }
        Object.assign(account, { bitcoinXpub: key.xpub, bitcoinScanMode: mode });
        // A scan owns the wallet's balance and when it was last seen; a wallet kept by hand records its own totals below.
        if (account.source === 'bitcoin') {
          const scanned = previous?.source === 'bitcoin' ? previous : undefined;
          Object.assign(account, {
            valuationMode: 'detailed', totalValueUsd: null, totalObservedAt: scanned?.totalObservedAt ?? null,
            detailComplete: scanned?.detailComplete ?? false, observationId: scanned?.observationId ?? null, stale: scanned?.stale ?? true
          });
        }
      }
      if (account.source === 'debank') {
        if (previous?.source === 'debank' && (account.totalValueUsd !== previous.totalValueUsd || account.totalObservedAt !== previous.totalObservedAt)) throw new RequestError('INVALID_REQUEST', 'Switch to manual mode before editing a source value.');
        const connected = previous?.source === 'debank' ? previous : undefined;
        Object.assign(account, { totalValueUsd: connected?.totalValueUsd ?? null, totalObservedAt: connected?.totalObservedAt ?? null,
          observationId: connected?.observationId ?? null, detailComplete: connected?.detailComplete ?? false, stale: connected?.stale ?? true });
      }
      if (account.source === 'manual' && account.totalValueUsd !== null && (account.totalValueUsd !== previous?.totalValueUsd || account.totalObservedAt !== previous?.totalObservedAt || !previous?.observationId)) {
        if (!account.totalObservedAt || Date.parse(account.totalObservedAt) > Date.parse(now)) throw new RequestError('INVALID_DATA', 'A valid observation date in the past is required.', 422);
        account.observationId = recordTotal(account.id, account.totalObservedAt, account.totalValueUsd).id;
      // The same source keeps the account's last observation; a new source starts from its own.
      } else if (previous && account.source === previous.source && account.source !== 'binance') account.observationId = previous.observationId;
      if (index >= 0) {
        if (previous!.valuationMode !== account.valuationMode || previous!.source !== account.source) reason = 'mode_change';
        state.accounts[index] = account;
      } else state.accounts.push(account);
      if (state.accounts.filter(row => row.kind === 'bitcoin' && !row.archived).length > BITCOIN_WALLET_LIMIT) {
        throw new RequestError('PORTFOLIO_LIMIT', `A portfolio supports up to ${BITCOIN_WALLET_LIMIT} active Bitcoin wallets.`, 422);
      }
      const walletLimit = debank?.walletLimit ?? null;
      if (gainsSync && walletLimit !== null && state.accounts.filter(canSyncWallet).length > walletLimit) throw new RequestError('PORTFOLIO_LIMIT', walletLimitMessage(walletLimit), 422);
      break;
    }
    case 'save_position': {
      const position = versioned(payload.position as Position, state.positions);
      const account = state.accounts.find((row) => row.id === position.accountId && !row.archived);
      if (!account) throw new RequestError('INVALID_ACCOUNT', 'Choose an active account in your portfolio.', 422);
      if (account.source !== 'manual') throw new RequestError('INVALID_REQUEST', 'Switch the account to manual mode before editing its positions.');
      if (position.source !== 'manual') throw new RequestError('FORBIDDEN', 'Source observations cannot be edited as manual positions.', 403);
      position.observationId = account.valuationMode === 'account_total' ? account.observationId : null;
      const index = state.positions.findIndex((row) => row.id === position.id);
      if (index >= 0) state.positions[index] = position;
      else state.positions.push(position);
      checkPositionLimit();
      break;
    }
    case 'archive_account':
      existing(state.accounts).archived = true;
      reason = 'archive';
      break;
    case 'delete_account': {
      // The account leaves with its positions and their observations; saved snapshots keep the values they recorded.
      const account = existing(state.accounts);
      const positions = new Set(state.positions.filter((row) => row.accountId === account.id).map((row) => row.id));
      state.accounts = state.accounts.filter((row) => row.id !== account.id);
      state.positions = state.positions.filter((row) => !positions.has(row.id));
      state.observations = state.observations.filter((row) => row.accountId !== account.id && !(row.positionId && positions.has(row.positionId)));
      reason = 'archive';
      break;
    }
    case 'close_position': {
      const position = existing(state.positions);
      if (!state.accounts.some((row) => row.id === position.accountId && row.source === 'manual')) throw new RequestError('INVALID_REQUEST', 'Switch the account to manual mode before closing its positions.');
      Object.assign(position, { closed: true, source: 'manual', observedAt: now, quantity: position.quantity === null ? null : '0', manualTotalValue: position.manualTotalValue === null ? null : '0' });
      reason = 'archive';
      break;
    }
    case 'confirm_position': {
      const position = existing(state.positions);
      if (position.source !== 'manual' || position.closed) throw new RequestError('INVALID_REQUEST', 'Only current manual balances can be confirmed.');
      confirmBalance(position, quoteIndex(state.quotes));
      break;
    }
    case 'confirm_positions': {
      const ids = payload.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 50 || !ids.every(isUuid)) throw new RequestError('INVALID_REQUEST', 'Choose 1 to 50 positions.');
      const selected = new Set(ids);
      const positions = state.positions.filter(row => selected.has(row.id) && row.ownerId === ownerId && row.source === 'manual' && !row.closed);
      if (positions.length !== selected.size) throw new RequestError('INVALID_REQUEST', 'Only current manual balances can be confirmed.');
      const quotes = quoteIndex(state.quotes);
      for (const position of positions) {
        confirmBalance(position, quotes);
        position.version++;
      }
      break;
    }
    case 'confirm_account_positions': {
      const account = state.accounts.find(row => row.id === payload.accountId && row.ownerId === ownerId);
      if (!account) throw new RequestError('NOT_FOUND', 'Account not found.', 404);
      if (account.archived || account.source !== 'manual') throw new RequestError('INVALID_REQUEST', 'Choose an active manual account.');
      const positions = state.positions.filter(row => row.accountId === account.id && row.ownerId === ownerId && row.source === 'manual' && !row.closed);
      if (!positions.length) throw new RequestError('INVALID_REQUEST', 'This account has no open manual positions to confirm.');
      const quotes = quoteIndex(state.quotes);
      for (const position of positions) {
        confirmBalance(position, quotes);
        position.version += 1;
      }
      break;
    }
    case 'save_observation': {
      const input = payload.observation as Observation;
      if (!input || !state.accounts.some((row) => row.id === input.accountId && !row.archived)) throw new RequestError('INVALID_ACCOUNT', 'Choose an active account in your portfolio.', 422);
      if (!Number.isFinite(Date.parse(input.observedAt))) throw new RequestError('INVALID_REQUEST', 'A valid observation date is required.');
      if (Date.parse(input.observedAt) > Date.parse(now)) throw new RequestError('INVALID_REQUEST', 'An observation cannot be in the future.');
      if (input.positionId !== null && input.positionId !== undefined) throw new RequestError('INVALID_REQUEST', 'Use the position form to update a position.');
      const account = state.accounts.find((row) => row.id === input.accountId)!;
      if (account.source !== 'manual') throw new RequestError('INVALID_REQUEST', 'Switch this account to manual mode before confirming a value.');
      const observation = recordTotal(account.id, input.observedAt, input.totalValueUsd);
      Object.assign(account, { totalValueUsd: observation.totalValueUsd, totalObservedAt: observation.observedAt, observationId: observation.id, stale: false, version: account.version + 1 });
      break;
    }
    case 'save_settings': {
      const settings = payload.settings as Partial<Pick<PortfolioSettings, 'timezone' | 'timeFormat' | 'numberFormat' | 'currencyFormat'>>;
      try { if (typeof settings?.timezone !== 'string') throw new Error(); new Intl.DateTimeFormat('en-US', { timeZone: settings.timezone }); }
      catch { throw new RequestError('INVALID_REQUEST', 'Choose a valid IANA time zone.'); }
      if (settings.timeFormat !== undefined && !['12h', '24h'].includes(settings.timeFormat)) throw new RequestError('INVALID_REQUEST', 'Choose a valid time format.');
      if (settings.numberFormat !== undefined && !NUMBER_FORMATS.includes(settings.numberFormat)) throw new RequestError('INVALID_REQUEST', 'Choose a valid number format.');
      if (settings.currencyFormat !== undefined && !CURRENCY_FORMATS.includes(settings.currencyFormat)) throw new RequestError('INVALID_REQUEST', 'Choose a valid currency format.');
      state.settings.timezone = settings.timezone!;
      if (settings.timeFormat !== undefined) state.settings.timeFormat = settings.timeFormat;
      if (settings.numberFormat !== undefined) state.settings.numberFormat = settings.numberFormat;
      if (settings.currencyFormat !== undefined) state.settings.currencyFormat = settings.currencyFormat;
      break;
    }
    default: throw new RequestError('INVALID_REQUEST', 'Unknown operation.');
  }
  let issues;
  try { issues = validatePortfolio(state); }
  catch { throw new RequestError('INVALID_DATA', 'The submitted record has invalid fields.', 422); }
  if (issues.length) throw new RequestError('INVALID_DATA', issues[0].message, 422);
  return { state, reason, observations };
}
