/**
 * What each refresh problem means, in words a person or an agent can act on. A refresh keeps every value it could not
 * update, so most problems only delay fresh data.
 */

export type RefreshProblem = { source: string; code: string; symbol?: string; accountId?: string; retryAfter?: string | null };

const debank: Record<string, string> = {
  frequency: 'Automatic sync follows its schedule. Manual sync has no fixed cooldown; source retry times still apply.',
  daily_budget: 'The daily sync allowance has been used. Try again after it resets.',
  wallet_limit: 'This wallet is outside the Cloudflare sync slots. Switch a wallet that has a slot to Manual to free it for this one.',
  executor_busy: 'Another wallet sync is using the browser. Try again after the indicated time.',
  quota_deferred: 'The wallet sync was postponed to stay within the daily allowance. It runs again later.',
  source_stale: 'DeBank returned data older than 5 minutes. Previous values and the last successful sync have been kept.',
  source_age_unknown: 'DeBank did not confirm how fresh its data is. Previous values and the last successful sync have been kept.',
  details_incomplete: 'The total was updated, but the positions DeBank listed do not add up to it.',
  price_mismatch: 'A token’s market price differs from DeBank’s value by more than 20%, so it keeps DeBank’s value until the next sync.',
  source_unverified: 'Automatic DeBank sync is not configured.',
  manual_confirmation_required: 'This wallet is valued by hand: confirm or edit its value instead of syncing it.',
  older_source_observation: 'DeBank returned data older than the last sync, so the newer values were kept.',
  account_changed: 'The wallet was edited while it synced, so this sync was discarded. Sync it again.',
  source_blocked: 'DeBank refused the automatic read, for example with a captcha. Previous values were kept; try again later.',
  source_not_ready: 'DeBank was still loading the wallet. Previous values were kept; try again in a few minutes.',
  coverage_unverified: 'DeBank showed linked or proxy wallets, so its total could not be attributed to this address. Previous values were kept.',
  address_mismatch: 'DeBank showed a different address than this wallet. Previous values were kept.',
  invalid_address: 'DeBank does not accept this wallet address.',
  invalid_dom: 'DeBank returned a page that could not be read. Previous values were kept; try again later.',
  ambiguous_total: 'DeBank’s page did not show one clear wallet total. Previous values were kept; try again later.',
  invalid_total: 'DeBank showed a wallet total that could not be read. Previous values were kept; try again later.',
  total_below_display_precision: 'DeBank shows this wallet as worth less than its smallest displayed amount, so no exact total was saved.',
  zero_unverified: 'DeBank showed a zero total without confirming the wallet is empty. Previous values were kept; try again later.',
  wallet_layout_changed: 'DeBank changed its page layout, so the wallet could not be read. Previous values were kept until the app is updated.',
  contradictory_empty_state: 'DeBank showed the wallet as empty and holding tokens at once. Previous values were kept; try again later.',
  provider_not_configured: 'The browser used for DeBank sync is not configured. Confirm the wallet value by hand meanwhile.',
  provider_rate_limited: 'The browser used for DeBank sync is busy. Previous values were kept; the sync is retried later.',
  provider_unavailable: 'The browser used for DeBank sync did not respond. Previous values were kept; try again later.',
  provider_timeout: 'The browser used for DeBank sync timed out. Previous values were kept; try again later.',
  provider_invalid_response: 'The browser used for DeBank sync sent an unreadable reply. Previous values were kept; try again later.',
  source_redirect: 'DeBank redirected the wallet page elsewhere, so it was not read. Previous values were kept; try again later.'
};

const etherfi: Record<string, string> = {
  etherfi_unavailable: 'The Optimism node could not read ether.fi Cash debt. The previous wallet value was kept.',
  etherfi_rate_limited: 'The Optimism node limited requests. The previous wallet value was kept.',
  etherfi_invalid_response: 'The Optimism node returned an unreadable Cash debt reply. The previous wallet value was kept.',
  etherfi_wrong_chain: 'The configured RPC must be on OP Mainnet. The previous wallet value was kept.',
  etherfi_not_a_safe: 'ether.fi did not recognise the configured address as a Cash vault. The previous wallet value was kept.',
  etherfi_overlap: 'The DeBank valuation might already include this Cash debt or omit its collateral. The previous wallet value was kept.',
  etherfi_missing_config: 'Restore the Cash vault configuration to update the previously recorded debt.'
};

const bitcoin: Record<string, string> = {
  bitcoin_unavailable: 'Bitcoin address lookup failed. The last confirmed balance was kept.',
  bitcoin_rate_limited: 'The Bitcoin explorer limited requests. The last confirmed balance was kept.',
  bitcoin_invalid_response: 'The Bitcoin explorer returned invalid address data. The last confirmed balance was kept.',
  bitcoin_scan_limit: 'The scan reached 200 addresses in one branch before finding a full unused gap. The last confirmed balance was kept.'
};

const binance: Record<string, string> = {
  binance_not_configured: 'Edit this exchange account and enter its Binance API key and secret to sync balances.',
  binance_auth: 'Binance declined this key. Check both values and the API key’s IP restrictions.',
  binance_read_only_required: 'Use a Binance HMAC key with reading enabled and all write permissions disabled.',
  binance_identity_changed: 'The key returned a different Binance account. The last recorded balances were kept.',
  binance_account_changed: 'The exchange account changed during refresh. Sync it again.',
  binance_cooldown: 'Binance sync was attempted less than a minute ago. Try again after the indicated time.',
  binance_rate_limited: 'Binance limited requests. Sync can resume after the indicated time.',
  binance_invalid_response: 'Binance returned incomplete or invalid balance data. The last recorded balances were kept.',
  binance_unavailable: 'Binance could not complete this balance check. The last recorded balances were kept.',
  binance_prices_unavailable: 'Binance prices could not be refreshed. Previously saved prices were kept.'
};

const romanson: Record<string, string> = {
  romanson_auth: 'Romanson could not sign in. Check the account login and password.',
  romanson_sign_in_refused: 'Romanson refused the sign-in request. Try again later.',
  romanson_positions_denied: 'Romanson refused access to positions after sign-in. Try connecting again.',
  romanson_not_configured: 'Edit this A2DAO account and enter its Romanson login and password to connect again.',
  romanson_identity_changed: 'Romanson returned a different login. The last recorded positions were kept.',
  romanson_account_changed: 'The A2DAO account changed during refresh. Sync it again.',
  romanson_cooldown: 'Romanson was checked less than a minute ago. Try again after the indicated time.',
  romanson_rate_limited: 'Romanson is limiting requests. Try again later.',
  romanson_invalid_response: 'Romanson returned incomplete position data. The last recorded positions were kept.',
  romanson_price_missing: 'Romanson has no current price for a listed position, so it is valued at its entry price.',
  romanson_unavailable: 'Romanson could not complete this check. The last recorded positions were kept.'
};

const prices: Record<string, string> = {
  fx_unavailable: 'Exchange rates could not be updated right now; the last rates are used.',
  fx_rate_limited: 'The exchange rate provider is busy; the last rates are used until the next refresh.',
  fx_invalid_response: 'The exchange rate provider sent an unreadable reply; the last rates are used.',
  crypto_unavailable: 'Crypto prices could not be updated right now; the last prices are used.',
  crypto_rate_limited: 'The crypto price provider is busy; the last prices are used until the next refresh.',
  crypto_invalid_response: 'The crypto price provider sent an unreadable reply; the last prices are used.',
  crypto_history_unavailable: 'Crypto price history could not be filled in; it is retried on the next refresh.',
  stock_history_unavailable: 'Stock price history could not be filled in; it is retried on the next refresh.',
  history_unavailable: 'Price history could not be filled in; it is retried on the next refresh.'
};

const stocks: Record<string, string> = {
  stock_unavailable: 'could not be updated right now; the last price is used.',
  stock_rate_limited: 'could not be updated because the price provider is busy; the last price is used.',
  stock_invalid_response: 'could not be updated: the price provider sent an unreadable reply. The last price is used.',
  stock_not_found: 'is no longer available from the price provider; the last price is used.',
  stock_invalid_symbol: 'has a ticker the price provider does not support; the last price is used.',
  stock_invalid_query: 'could not be looked up because its ticker is not valid; the last price is used.',
  stock_unsupported_currency: 'is quoted in a currency the app does not support; the last price is used.',
  stock_identity_changed: 'changed its listing details at the provider, so its saved instrument and price were kept.',
  stock_listing_mismatch: 'does not match the listing Romanson reports, so the position keeps Romanson’s price.'
};

export function refreshProblemMessage(problem: RefreshProblem): string {
  const known = [debank, etherfi, bitcoin, binance, romanson, prices].find(messages => problem.code in messages);
  if (known) return known[problem.code];
  if (problem.code in stocks) return `The price of ${problem.symbol || 'a stock'} ${stocks[problem.code]}`;
  if (problem.source === 'coordinator') return 'The refresh stopped before it finished. Values saved so far were kept; try again in a few minutes.';
  if (problem.source === 'debank') return `The DeBank sync did not complete (${problem.code.replaceAll('_', ' ')}). Previous values were kept; try again later.`;
  return `${problem.source} refresh did not complete (${problem.code.replaceAll('_', ' ')}). The last values are used.`;
}

/** Why a refresh did not start, for its lease status. */
export function refreshStatusMessage(status: string): string | undefined {
  if (status === 'running') return 'A refresh is already running. Its results appear when it finishes; try again after nextAvailableAt.';
  if (status === 'deferred') return 'Prices were refreshed less than a minute ago. Try again after nextAvailableAt.';
  if (status === 'partial') return 'Some values could not be updated; see errors. Everything else is current.';
  return undefined;
}
