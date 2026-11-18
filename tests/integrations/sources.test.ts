import { describe, expect, it, vi } from 'vitest';
import { fetchDeBank, parseDeBank } from '../../src/lib/server/debank.ts';
import { fetchFx } from '../../src/lib/server/prices.ts';
import { readBoundedText } from '../../src/lib/server/http.ts';
import { cloudflareRenderer } from '../../src/lib/server/renderer.ts';

const address = '0x5853ed4f26a3fcea565b3fbc698bb19cdf6deb85';
const fetchedAt = '2026-10-09T10:00:00.000Z';
const token = '0x1111111111111111111111111111111111111111';

// Reduced markup from two captures on 2026-10-09; addresses, balances and assets below are synthetic.
function page(total = '$100.00', content = '', extra = '') {
  return `<main><div class="HeaderInfo_address__test"><span>${address}</span></div>
    <div class="HeaderInfo_totalAssetInner__test">${total}<div>+1.00%</div></div>
    <div class="ChainPopover_chainLable__test ChainPopover_isSelected__test"><div class="ChainPopover_chainLableText__test">All Chain</div></div>
    <p>Data updated 2 mins ago</p><div class="TokenWallet_container__test">
    <div id="Wallet" class="ProjectTitle_projectTitle__test"><div class="ProjectTitle_name__test">Wallet</div></div>
    <div class="db-table-header"><div class="db-table-headerItem">Token</div><div class="db-table-headerItem">Price</div><div class="db-table-headerItem">Amount</div><div class="db-table-headerItem">USD Value</div></div>
    ${content}</div>${extra}</main>`;
}

function row(value = '$80.00', chain = 'eth', contract = token) {
  return `<div class="db-table-row"><div class="db-table-cell"><a href="/token/${chain}/${contract}">USDC</a></div><div class="db-table-cell">$1.00</div><div class="db-table-cell">80</div><div class="db-table-cell">${value}</div></div>`;
}

function protocolTable(id = 'yieldbasis', values = ['$80.00'], total = '$80.00') {
  return `<div class="Project_project__test"><div id="${id}" class="ProjectTitle_projectTitle__test"><img src="https://static.debank.com/protocol.png"><div class="ProjectTitle_name__test">Yield protocol</div><div class="projectTitle-number">${total}</div></div><div class="Panel_container__test"><div class="table_header__test"><div></div><div>Pool</div><div>Balance</div><div>USD Value</div></div><div class="table_content__test">${values.map((value, i) => `<div class="table_contentRow__test"><div>Vault ${i}</div><div><img src="https://static.debank.com/token.png"><a href="/token/eth/${token}">WBTC</a></div><div><div>1,234.5678 <a href="/token/eth/${token}">WBTC</a></div><button>Withdraw</button></div><div>${value}</div></div>`).join('')}</div></div></div>`;
}

describe('protocol token holdings', () => {
  it('extracts token identity, amount and separate logos instead of the protocol header', () => {
    const result = parseDeBank(page('$100.00', row('$20.00'), protocolTable()), address, fetchedAt);
    expect(result.positions.filter(position => position.protocol)).toEqual([expect.objectContaining({
      source_id: 'protocol:yieldbasis', name: 'WBTC', symbol: 'WBTC', chain_id: '1', contract_address: token,
      quantity: '1234.5678', value_usd: '80', icon_url: 'https://static.debank.com/token.png', protocol_icon_url: 'https://static.debank.com/protocol.png'
    })]);
    expect(result.reconciliation_delta).toBe('0');
  });

  it('counts multiple supported rows once and retains an aggregate if details are incomplete or ambiguous', () => {
    const complete = parseDeBank(page('$100.00', row('$20.00'), protocolTable('yieldbasis', ['$30.00', '$50.00'])), address, fetchedAt);
    expect(complete.positions.filter(position => position.protocol).map(position => position.value_usd)).toEqual(['80']);
    expect(complete.positions.find(position => position.protocol)?.quantity).toBe('2469.1356');
    for (const html of [protocolTable('yieldbasis', ['$30.00']), protocolTable().replace('1,234.5678', '1.23K'), protocolTable().replace('>WBTC</a></div><button>', `>WBTC</a><a href="/token/eth/0x${'2'.repeat(40)}">OTHER</a></div><button>`)]) {
      const result = parseDeBank(page('$100.00', row('$20.00'), html), address, fetchedAt);
      expect(result.positions.filter(position => position.protocol)).toHaveLength(1);
      expect(result.positions.find(position => position.protocol)).toMatchObject({ source_id: 'protocol:yieldbasis', quantity: null, contract_address: null, value_usd: '80' });
      expect(result.positions.find(position => position.protocol)?.chain_id).toBe('1');
    }
    for (const chain of ['base', 'unknown']) {
      const result = parseDeBank(page('$100.00', row('$20.00'), protocolTable().replace('/token/eth/', `/token/${chain}/`)), address, fetchedAt);
      expect(result.positions.find(position => position.protocol)?.chain_id).toBeNull();
    }
  });
});

describe('lending protocol components', () => {
  const wbtc = `0x${'2'.repeat(40)}`;
  const usdc = `0x${'3'.repeat(40)}`;
  // Reduced from the Aave V3 lending markup captured on 2026-11-13; balances and addresses are synthetic.
  const lendingRow = (contract: string, symbol: string, balance: string, value: string) => `<div class="table_contentRow__test"><div><span><div class="tokenIcons"><div><img src="https://static.debank.com/image/eth_token/logo_url/${contract}/logo.png"></div></div><div><a href="/token/eth/${contract}">${symbol}</a></div></span></div><div><span><div>${balance} <a href="/token/eth/${contract}">${symbol}</a> </div></span></div><div><span>${value}</span></div></div>`;
  const lendingTable = (side: string, rows: string) => `<div><div class="table_header__test"><div><span>${side}</span></div><div><span>Balance</span></div><div><span>USD Value</span></div></div><div class="table_content__test">${rows}</div></div>`;
  const aave = (total: string, tables: string) => `<div class="Project_project__test"><div id="aave3" class="ProjectTitle_projectTitle__test"><img src="https://static.debank.com/image/project/logo_url/aave3/logo.png"><div class="ProjectTitle_name__test"><span>Aave V3</span></div><div class="projectTitle-number">${total}</div></div><div class="Panel_container__test"><div class="Panel_panelHead__test"><div class="BookMark_bookmark__test">Lending</div></div><div class="Panel_card__test">${tables}</div></div></div>`;

  it('splits supplied and borrowed tokens into an asset and a liability that add up to the protocol total', () => {
    const html = aave('$40', lendingTable('Supplied', lendingRow(wbtc, 'WBTC', '0.5', '$50.00')) + lendingTable('Borrowed', lendingRow(usdc, 'USDC', '10.0036', '$10.00')));
    const result = parseDeBank(page('$40.00', '', html), address, fetchedAt);
    expect(result.positions).toEqual([
      expect.objectContaining({ source_id: `protocol:aave3:supply:eth:${wbtc}`, name: 'WBTC', symbol: 'WBTC', chain_id: '1', contract_address: wbtc, protocol: 'Aave V3', pool: 'Supplied', value_usd: '50', quantity: '0.5', icon_url: `https://static.debank.com/image/eth_token/logo_url/${wbtc}/logo.png`, protocol_icon_url: 'https://static.debank.com/image/project/logo_url/aave3/logo.png' }),
      expect.objectContaining({ source_id: `protocol:aave3:debt:eth:${usdc}`, name: 'USDC', contract_address: usdc, protocol: 'Aave V3', pool: 'Borrowed', value_usd: '-10', quantity: '10.0036' })
    ]);
    expect(result.reconciliation_delta).toBe('0');
  });

  it('keeps one net position named after the protocol when the components do not add up', () => {
    const html = aave('$45', lendingTable('Supplied', lendingRow(wbtc, 'WBTC', '0.5', '$50.00')) + lendingTable('Borrowed', lendingRow(usdc, 'USDC', '10', '$10.00')));
    const result = parseDeBank(page('$45.00', '', html), address, fetchedAt);
    expect(result.positions).toEqual([expect.objectContaining({ source_id: 'protocol:aave3', name: 'Aave V3', symbol: null, contract_address: null, pool: 'Lending', value_usd: '45', icon_url: null, chain_id: '1' })]);
  });
});

describe('Frankfurter adapter', () => {
  it('normalizes USD-per-unit rates, preserves data dates, filters unsupported and duplicate codes', async () => {
    const requests: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      requests.push(String(input));
      return Response.json([
        { date: '2026-10-08', base: 'USD', quote: 'EUR', rate: 0.8, providers: [{ key: 'ECB', date: '2026-10-08', rate: 0.8 }, { key: 'IMF', rate: 0.7, excluded: true }, { key: 'NBP', date: '2026-10-08', rate: 0.81 }, null, { key: '<invalid>' }] },
        { date: '2026-10-08', base: 'USD', quote: 'AED', rate: 3.6725 },
        { date: '2026-10-08', base: 'USD', quote: 'JPY', rate: 150 }
      ]);
    };
    const result = await fetchFx([' eur ', 'USD', 'EUR', 'AED', 'ZWG'], fetchImpl, new Date(fetchedAt));
    expect(result.map((r) => r.currency).sort()).toEqual(['AED', 'EUR', 'USD']);
    expect(result.find((r) => r.currency === 'EUR')).toMatchObject({ price: '1.25', dataDate: '2026-10-08', observedAt: '2026-10-08T00:00:00.000Z', fetchedAt, kind: 'fx' });
    expect(result.find((r) => r.currency === 'EUR')?.source).toBe('Frankfurter v2 (ECB, NBP)');
    expect(result.find((r) => r.currency === 'AED')?.source).toBe('Frankfurter v2 (reference)');
    expect(result.find((r) => r.currency === 'AED')?.price).not.toBe('1');
    expect(requests).toEqual(['https://api.frankfurter.dev/v2/rates?base=USD&expand=providers']);
  });

  it('values USD without requesting any network data', async () => {
    const fetchImpl = vi.fn(() => { throw new Error('network must not run'); });
    const result = await fetchFx(['usd', 'USD'], fetchImpl, new Date(fetchedAt));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ currency: 'USD', price: '1', source: 'USD identity' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects corrupt pairs without inventing zero quotes or poisoning valid rows', async () => {
    const fetchImpl: typeof fetch = async () => Response.json([
      { date: '2026-10-08', base: 'USD', quote: 'EUR', rate: 0.8 },
      { date: '2026-10-08', base: 'USD', quote: 'RUB', rate: 0 },
      { date: '2026-10-08', base: 'USD', quote: 'THB', rate: -1 },
      { date: '2026-13-40', base: 'USD', quote: 'CNY', rate: 1 },
      { date: '2027-01-01', base: 'USD', quote: 'HKD', rate: 1 },
      { date: '2026-10-08', base: 'EUR', quote: 'AED', rate: 1 }
    ]);
    expect((await fetchFx(['EUR', 'RUB', 'THB', 'CNY', 'HKD', 'AED'], fetchImpl, new Date(fetchedAt))).map((r) => r.currency)).toEqual(['EUR']);
  });

  it('fails safely on provider errors and redirects', async () => {
    await expect(fetchFx(['EUR'], async () => new Response('secret', { status: 503 }))).rejects.toThrow('fx_unavailable');
    await expect(fetchFx(['EUR'], async () => Response.json({ rates: [] }))).rejects.toThrow('fx_invalid_response');
  });

  it('recovers from transient network and HTTP errors with a bounded retry budget', async () => {
    let attempts = 0;
    const fetchImpl: typeof fetch = async () => {
      attempts++;
      if (attempts === 1) throw new TypeError('connection reset');
      if (attempts === 2) return new Response('', { status: 503 });
      return Response.json([{ date: '2026-10-08', base: 'USD', quote: 'EUR', rate: 0.8 }]);
    };
    expect((await fetchFx(['EUR'], fetchImpl, new Date(fetchedAt)))[0].price).toBe('1.25');
    expect(attempts).toBe(3);
  });

  it('does not retry access restrictions or rate limits and exposes only a safe Retry-After', async () => {
    for (const status of [401, 403, 429]) {
      let attempts = 0;
      const fetchImpl: typeof fetch = async () => {
        attempts++;
        return new Response('provider-secret', { status, headers: { 'retry-after': '120' } });
      };
      await expect(fetchFx(['EUR'], fetchImpl, new Date(fetchedAt))).rejects.toMatchObject({ code: status === 429 ? 'fx_rate_limited' : 'fx_unavailable', retryAfter: status === 429 ? '2026-10-09T10:02:00.000Z' : null });
      expect(attempts).toBe(1);
    }
  });

  it('retries an interrupted response body, but does not retry malformed JSON', async () => {
    let attempts = 0;
    const fetchImpl: typeof fetch = async () => {
      attempts++;
      if (attempts === 1) return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('connection reset')); } }));
      return Response.json([{ date: '2026-10-08', base: 'USD', quote: 'EUR', rate: 0.8 }]);
    };
    expect((await fetchFx(['EUR'], fetchImpl, new Date(fetchedAt)))[0].price).toBe('1.25');
    expect(attempts).toBe(2);
    let invalidAttempts = 0;
    await expect(fetchFx(['EUR'], async () => { invalidAttempts++; return new Response('{'); })).rejects.toThrow('fx_invalid_response');
    expect(invalidAttempts).toBe(1);
  });
});

describe('DeBank conservative parser', () => {
  it('preserves token and protocol logos, including lazy images, without accepting untrusted URLs', () => {
    const tokenIcon = 'https://static.debank.com/image/token/logo/test.png';
    const protocolIcon = 'https://static.debank.com/image/project/logo/aave.png';
    const tokenRow = row().replace('>USDC</a>', `><img aria-hidden="true" src="data:image/gif;base64,placeholder" data-src="${tokenIcon}" />USDC</a>`);
    const protocol = `<div id="eth_aave3" class="ProjectTitle_projectTitle__test"><img src="${protocolIcon}" /><div class="ProjectTitle_name__test">Aave V3</div><div class="projectTitle-number">$20.00</div></div>`;
    const html = page('$100.00', tokenRow, protocol);
    expect(parseDeBank(html, address, fetchedAt).positions.map((item) => item.icon_url)).toEqual([tokenIcon, null]);
    expect(parseDeBank(html, address, fetchedAt).positions[1].protocol_icon_url).toBe(protocolIcon);
    expect(parseDeBank(html.replaceAll('https://static.debank.com', 'https://untrusted.example'), address, fetchedAt).positions.map((item) => item.icon_url)).toEqual([null, null]);
  });

  it('keeps a credible rounded total and source age without inventing a source timestamp', () => {
    const result = parseDeBank(page('$1.2M'), address.toUpperCase().replace('0X', '0x'), fetchedAt);
    expect(result).toMatchObject({ address, status: 'partial', total_usd: '1200000', precision: 'rounded', total_rounding_error_usd: '50000', source_age: '2 mins ago', source_updated_at: null, detail_complete: false, reconciliation_delta: '1200000' });
  });

  it.each(['5 mins ago', '1 hr ago', '2 days ago', '', 'yesterday'])('rejects unconfirmed freshness (%s) before exposing totals or positions', (age) => {
    const result = parseDeBank(page('$100', row()).replace('2 mins ago', age), address, fetchedAt);
    expect(result).toMatchObject({ status: 'partial', total_usd: null, positions: [], error_code: age.includes('ago') ? 'source_stale' : 'source_age_unknown' });
  });

  it.each(['just now', '299 secs ago', '4 mins ago'])('accepts a confirmed source age under five minutes (%s)', (age) => {
    expect(parseDeBank(page('$100', row()).replace('2 mins ago', age), address, fetchedAt)).toMatchObject({ total_usd: '100', source_age: age });
  });

  it('extracts wallet tokens by chain and contract and retains the unallocated residual', () => {
    const result = parseDeBank(page('$100.00', row()), address, fetchedAt);
    expect(result.positions).toHaveLength(1);
    expect(result.positions[0]).toMatchObject({ source_id: `token:eth:${token}`, contract_address: token, provider_chain_id: 'eth', symbol: 'USDC', value_usd: '80', quantity: '80', precision: 'rounded' });
    expect(result.reconciliation_delta).toBe('20');
    expect(result.detail_complete).toBe(false);
    expect(result.reconciliation_warning).toBe(true);
  });

  it('uses a stable protocol net aggregate without counting supply, debt, rewards, or receipt tokens twice', () => {
    const protocol = `<section><div id="eth_aave3" class="ProjectTitle_projectTitle__test"><div class="ProjectTitle_name__test">Aave V3</div>
      <div class="projectTitle-number">-$40.00</div></div>
      <div>Supply $100.00</div><div>Borrowed $145.00</div><div>Rewards $5.00</div>
      <table>${row('$100.00')}</table></section>`;
    const result = parseDeBank(page('$50', row('$80.00'), protocol), address, fetchedAt);
    expect(result.positions).toHaveLength(2);
    expect(result.positions.find((position) => position.protocol !== null)).toMatchObject({ source_id: 'protocol:eth_aave3', protocol: 'Aave V3', value_usd: '-40', contract_address: null, chain_id: '1' });
    expect(result.reconciliation_delta).toBe('10');
  });

  it.each(['Updating data', 'Loading portfolio', 'Failed to load portfolio', 'CAPTCHA', 'Access denied', 'Sign in to view this portfolio'])(
    'does not replace any total while the page says %s', (warning) => {
      const result = parseDeBank(page('$100.00', row(), `<p>${warning}</p>`), address, fetchedAt);
      expect(result.total_usd).toBeNull();
      expect(result.positions).toEqual([]);
      expect(result.status).not.toBe('ok');
    }
  );

  it('never treats an empty shell, wrong address, or unknown chain coverage as zero', () => {
    for (const html of ['', '<html><div>Wallet</div></html>', page('$0').replaceAll(address, `0x${'2'.repeat(40)}`), page('$0').replace('ChainPopover_isSelected__test', 'ChainPopover_inactive__test')]) {
      expect(parseDeBank(html, address, fetchedAt).total_usd).toBeNull();
    }
  });

  it('accepts zero only when an explicitly loaded empty portfolio is visible', () => {
    expect(parseDeBank(page('$0'), address, fetchedAt).total_usd).toBeNull();
    expect(parseDeBank(page('$0', '', '<p>No assets found</p>'), address, fetchedAt)).toMatchObject({ status: 'ok', total_usd: '0', detail_complete: true, reconciliation_delta: '0' });
  });

  it('does not infer completeness from matching rows or hide a negative discrepancy', () => {
    const result = parseDeBank(page('$50', row('$80'), '<p>Tokens with small balances are not displayed</p>'), address, fetchedAt);
    expect(result).toMatchObject({ status: 'partial', total_usd: '50', detail_complete: false, reconciliation_delta: '-30', reconciliation_warning: true });
  });

  it('does not turn a less-than amount into a precise zero', () => {
    const result = parseDeBank(page('&lt;$0.01'), address, fetchedAt);
    expect(result).toMatchObject({ status: 'partial', total_usd: null, precision: 'less_than', total_upper_bound_usd: '0.01', detail_complete: false });
  });

  it('preserves Unicode minus and rejects trailing words instead of parsing a billion suffix', () => {
    expect(parseDeBank(page('−$40.00'), address, fetchedAt).total_usd).toBe('-40');
    expect(parseDeBank(page('$100.00 Balance'), address, fetchedAt).total_usd).toBeNull();
  });

  it.each(['$1.2e3', '$1.23.45', '$1 200.00', '($40.00)', '$12oops'])('rejects an unsupported monetary token %s instead of saving its numeric prefix', (amount) => {
    expect(parseDeBank(page(amount), address, fetchedAt).total_usd).toBeNull();
  });

  it('parses subscript small-number notation without discarding zero digits', () => {
    const result = parseDeBank(page('$100', row().replace('>80</div>', '>0.0₉123</div>')), address, fetchedAt);
    expect(result.positions[0].quantity).toBe('0.000000000123');
  });

  it('ignores scripts and hidden totals and never executes source HTML', () => {
    const html = page('$100', row(), '<script>throw new Error("execute"); Updating data</script><div class="HeaderInfo_totalAssetInner__hidden" hidden>$9999</div>');
    expect(parseDeBank(html, address, fetchedAt).total_usd).toBe('100');
  });

  it('rejects ambiguous totals and profile/proxy coverage', () => {
    const ambiguous = page('$100', '', '<div class="HeaderInfo_totalAssetInner__other">$9999</div>');
    expect(parseDeBank(ambiguous, address, fetchedAt).total_usd).toBeNull();
    const proxy = page('$100', row(), '<p>Includes proxy wallet</p>');
    expect(parseDeBank(proxy, address, fetchedAt)).toMatchObject({ total_usd: null, error_code: 'coverage_unverified' });
  });

  it('does not use an attacker token host or duplicate receipt rows as canonical independent assets', () => {
    const evil = row().replace('href="/token/', 'href="https://evil.example/token/');
    const duplicate = row() + row();
    expect(parseDeBank(page('$100', evil), address, fetchedAt).positions).toEqual([]);
    expect(parseDeBank(page('$100', duplicate), address, fetchedAt).positions).toEqual([]);
  });
});

describe('Cloudflare content adapter', () => {
  const accountId = 'a'.repeat(32);
  const config = { renderer: cloudflareRenderer({ accountId, apiToken: 'server-secret' }), now: () => new Date(fetchedAt) };

  it('uses the one fixed endpoint with bounded rendering and carries charged browser duration', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      requests.push({ url: String(input), init });
      return Response.json({ success: true, result: page('$100', row()), errors: [], messages: [] }, { headers: { 'x-browser-ms-used': '18500' } });
    };
    const result = await fetchDeBank(address, { ...config, fetchImpl });
    expect(result).toMatchObject({ total_usd: '100', browser_ms_used: 18500, quota_uncertain: false });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/browser-rendering/content?cacheTTL=0`);
    const body = JSON.parse(String(requests[0].init?.body));
    expect(body.url).toBe(`https://debank.com/profile/${address}`);
    expect(body.gotoOptions.timeout + body.actionTimeout).toBeLessThanOrEqual(45000);
    expect(body.waitForTimeout).toBeLessThanOrEqual(body.actionTimeout);
    expect(requests[0].init?.redirect).toBe('error');
  });

  it('rejects URL/address injection before contacting a provider', async () => {
    const fetchImpl = vi.fn();
    const result = await fetchDeBank('https://internal.example', { ...config, fetchImpl });
    expect(result).toMatchObject({ status: 'blocked', total_usd: null, error_code: 'invalid_address', browser_ms_used: 0, quota_uncertain: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('accounts for an uncertain timeout without retrying or leaking tokens', async () => {
    const fetchImpl = vi.fn(async () => { throw new DOMException('server-secret', 'TimeoutError'); });
    const result = await fetchDeBank(address, { ...config, fetchImpl });
    expect(result).toMatchObject({ status: 'timeout', total_usd: null, browser_ms_used: null, quota_uncertain: true, error_code: 'provider_timeout' });
    expect(JSON.stringify(result)).not.toContain('server-secret');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns a provider rate limit with Retry-After for the scheduler', async () => {
    const fetchImpl: typeof fetch = async () => new Response('private diagnostic', { status: 429, headers: { 'retry-after': '120' } });
    expect(await fetchDeBank(address, { ...config, fetchImpl })).toMatchObject({ status: 'quota_exceeded', retry_after: '2026-10-09T10:02:00.000Z', total_usd: null, quota_uncertain: true });
  });

  it('rejects redirected source pages even when their body looks like a portfolio', async () => {
    const fetchImpl: typeof fetch = async () => Response.json({ success: true, result: page(), meta: { finalUrl: 'https://evil.example/profile' } });
    expect(await fetchDeBank(address, { ...config, fetchImpl })).toMatchObject({ status: 'blocked', total_usd: null, error_code: 'source_redirect' });
  });

  it('does not trust an oversized or unsuccessful Cloudflare envelope', async () => {
    for (const response of [
      Response.json({ success: false, result: page(), errors: [{ message: 'server-secret' }] }),
      Response.json({ success: true, result: page() }, { headers: { 'content-length': '9000000' } })
    ]) {
      const result = await fetchDeBank(address, { ...config, fetchImpl: async () => response });
      expect(result.total_usd).toBeNull();
      expect(JSON.stringify(result)).not.toContain('server-secret');
    }
  });
});

describe('bounded external bodies', () => {
  it('limits actual streamed bytes when Content-Length is absent and preserves split UTF-8', async () => {
    const bytes = new TextEncoder().encode('€€');
    const stream = () => new ReadableStream({ start(controller) { controller.enqueue(bytes.slice(0, 2)); controller.enqueue(bytes.slice(2)); controller.close(); } });
    await expect(readBoundedText(new Response(stream()), 5)).rejects.toThrow('body_too_large');
    await expect(readBoundedText(new Response(stream()), 6)).resolves.toBe('€€');
  });
});
