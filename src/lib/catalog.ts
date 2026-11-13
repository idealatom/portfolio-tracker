const currencyRegions: Record<string, string> = {
  AED: 'AE', AFN: 'AF', ALL: 'AL', AMD: 'AM', AOA: 'AO', ARS: 'AR', AUD: 'AU', AWG: 'AW', AZN: 'AZ',
  BAM: 'BA', BBD: 'BB', BDT: 'BD', BGN: 'BG', BHD: 'BH', BIF: 'BI', BMD: 'BM', BND: 'BN', BOB: 'BO', BRL: 'BR', BSD: 'BS', BTN: 'BT', BWP: 'BW', BYN: 'BY', BZD: 'BZ',
  CAD: 'CA', CDF: 'CD', CHF: 'CH', CLP: 'CL', CNY: 'CN', COP: 'CO', CRC: 'CR', CUP: 'CU', CVE: 'CV', CZK: 'CZ',
  DJF: 'DJ', DKK: 'DK', DOP: 'DO', DZD: 'DZ', EGP: 'EG', ERN: 'ER', ETB: 'ET', EUR: 'EU', FJD: 'FJ', FKP: 'FK',
  GBP: 'GB', GEL: 'GE', GHS: 'GH', GIP: 'GI', GMD: 'GM', GNF: 'GN', GTQ: 'GT', GYD: 'GY', HKD: 'HK', HNL: 'HN', HTG: 'HT', HUF: 'HU',
  IDR: 'ID', ILS: 'IL', INR: 'IN', IQD: 'IQ', IRR: 'IR', ISK: 'IS', JMD: 'JM', JOD: 'JO', JPY: 'JP', KES: 'KE', KGS: 'KG', KHR: 'KH', KMF: 'KM', KPW: 'KP', KRW: 'KR', KWD: 'KW', KYD: 'KY', KZT: 'KZ',
  LAK: 'LA', LBP: 'LB', LKR: 'LK', LRD: 'LR', LSL: 'LS', LYD: 'LY', MAD: 'MA', MDL: 'MD', MGA: 'MG', MKD: 'MK', MMK: 'MM', MNT: 'MN', MOP: 'MO', MRU: 'MR', MUR: 'MU', MVR: 'MV', MWK: 'MW', MXN: 'MX', MYR: 'MY', MZN: 'MZ',
  NAD: 'NA', NGN: 'NG', NIO: 'NI', NOK: 'NO', NPR: 'NP', NZD: 'NZ', OMR: 'OM', PAB: 'PA', PEN: 'PE', PGK: 'PG', PHP: 'PH', PKR: 'PK', PLN: 'PL', PYG: 'PY', QAR: 'QA', RON: 'RO', RSD: 'RS', RUB: 'RU', RWF: 'RW',
  SAR: 'SA', SBD: 'SB', SCR: 'SC', SDG: 'SD', SEK: 'SE', SGD: 'SG', SHP: 'SH', SLE: 'SL', SLL: 'SL', SOS: 'SO', SRD: 'SR', SSP: 'SS', STN: 'ST', SVC: 'SV', SYP: 'SY', SZL: 'SZ',
  THB: 'TH', TJS: 'TJ', TMT: 'TM', TND: 'TN', TOP: 'TO', TRY: 'TR', TTD: 'TT', TWD: 'TW', TZS: 'TZ', UAH: 'UA', UGX: 'UG', USD: 'US', UYU: 'UY', UZS: 'UZ', VED: 'VE', VES: 'VE', VND: 'VN', VUV: 'VU', WST: 'WS', YER: 'YE', ZAR: 'ZA', ZMW: 'ZM', ZWG: 'ZW', ZWL: 'ZW'
};

export function currencyRegionsFor(code: string): string[] {
  const shared: Record<string, string> = { ANG: 'CW·SX', XCG: 'CW·SX', XAF: 'CM·CF·TD·CG·GQ·GA', XOF: 'BJ·BF·CI·GW·ML·NE·SN·TG', XCD: 'AG·AI·DM·GD·MS·KN·LC·VC', XPF: 'PF·NC·WF' };
  return shared[code]?.split('·') ?? (currencyRegions[code] ? [currencyRegions[code]] : []);
}

// SIX ISO 4217 Lists One (2026-09-17) and Three (2026-01-01), checked 2026-10-09.
// https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml
// https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-three.xml
// Ordinary fiat only: no funds, settlement units, precious metals or test codes.
const currencyEntries: [code: string, name: string, withdrawnAt?: string][] = [
  ["ADP","Andorran Peseta","2003-07"], ["AED","UAE Dirham"], ["AFA","Afghani","2003-01"],
  ["AFN","Afghani"], ["ALK","Old Lek","1989-12"], ["ALL","Lek"],
  ["AMD","Armenian Dram"], ["ANG","Netherlands Antillean Guilder","2025-03"], ["AOA","Kwanza"],
  ["AOK","Kwanza","1991-03"], ["AON","New Kwanza","2000-02"], ["AOR","Kwanza Reajustado","2000-02"],
  ["ARA","Austral","1992-01"], ["ARP","Peso Argentino","1985-07"], ["ARS","Argentine Peso"],
  ["ARY","Peso","1989 to 1990"], ["ATS","Schilling","2002-03"], ["AUD","Australian Dollar"],
  ["AWG","Aruban Florin"], ["AYM","Azerbaijan Manat","2005-10"], ["AZM","Azerbaijanian Manat","2005-12"],
  ["AZN","Azerbaijan Manat"], ["BAD","Dinar","1998-07"], ["BAM","Convertible Mark"],
  ["BBD","Barbados Dollar"], ["BDT","Taka"], ["BEF","Belgian Franc","2002-03"],
  ["BGJ","Lev A/52","1989 to 1990"], ["BGK","Lev A/62","1989 to 1990"], ["BGL","Lev","2003-11"],
  ["BGN","Bulgarian Lev","2026-01"], ["BHD","Bahraini Dinar"], ["BIF","Burundi Franc"],
  ["BMD","Bermudian Dollar"], ["BND","Brunei Dollar"], ["BOB","Boliviano"],
  ["BOP","Peso boliviano","1987-02"], ["BRB","Cruzeiro","1986-03"], ["BRC","Cruzado","1989-02"],
  ["BRE","Cruzeiro","1993-03"], ["BRL","Brazilian Real"], ["BRN","New Cruzado","1990-03"],
  ["BRR","Cruzeiro Real","1994-07"], ["BSD","Bahamian Dollar"], ["BTN","Ngultrum"],
  ["BUK","Kyat","1990-02"], ["BWP","Pula"], ["BYB","Belarusian Ruble","2001-01"],
  ["BYN","Belarusian Ruble"], ["BYR","Belarusian Ruble","2017-01"], ["BZD","Belize Dollar"],
  ["CAD","Canadian Dollar"], ["CDF","Congolese Franc"], ["CHF","Swiss Franc"],
  ["CLP","Chilean Peso"], ["CNY","Yuan Renminbi"], ["COP","Colombian Peso"],
  ["CRC","Costa Rican Colon"], ["CSD","Serbian Dinar","2006-10"], ["CSJ","Krona A/53","1989 to 1990"],
  ["CSK","Koruna","1993-03"], ["CUC","Peso Convertible","2021-06"], ["CUP","Cuban Peso"],
  ["CVE","Cabo Verde Escudo"], ["CYP","Cyprus Pound","2008-01"], ["CZK","Czech Koruna"],
  ["DDM","Mark der DDR","1990-07 to 1990-09"], ["DEM","Deutsche Mark","2002-03"], ["DJF","Djibouti Franc"],
  ["DKK","Danish Krone"], ["DOP","Dominican Peso"], ["DZD","Algerian Dinar"],
  ["ECS","Sucre","2000-09"], ["EEK","Kroon","2011-01"], ["EGP","Egyptian Pound"],
  ["ERN","Nakfa"], ["ESP","Spanish Peseta","2002-03"], ["ETB","Ethiopian Birr"],
  ["EUR","Euro"], ["FIM","Markka","2002-03"], ["FJD","Fiji Dollar"],
  ["FKP","Falkland Islands Pound"], ["FRF","French Franc","2002-03"], ["GBP","Pound Sterling"],
  ["GEK","Georgian Coupon","1995-10"], ["GEL","Lari"], ["GHC","Cedi","2008-01"],
  ["GHP","Ghana Cedi","2007-06"], ["GHS","Ghana Cedi"], ["GIP","Gibraltar Pound"],
  ["GMD","Dalasi"], ["GNE","Syli","1989-12"], ["GNF","Guinean Franc"],
  ["GNS","Syli","1986-02"], ["GQE","Ekwele","1986-06"], ["GRD","Drachma","2002-03"],
  ["GTQ","Quetzal"], ["GWE","Guinea Escudo","1978 to 1981"], ["GWP","Guinea-Bissau Peso","1997-05"],
  ["GYD","Guyana Dollar"], ["HKD","Hong Kong Dollar"], ["HNL","Lempira"],
  ["HRD","Croatian Dinar","1995-01"], ["HRK","Kuna","2023-01"], ["HTG","Gourde"],
  ["HUF","Forint"], ["IDR","Rupiah"], ["IEP","Irish Pound","2002-03"],
  ["ILP","Pound","1978 to 1981"], ["ILR","Old Shekel","1989 to 1990"], ["ILS","New Israeli Sheqel"],
  ["INR","Indian Rupee"], ["IQD","Iraqi Dinar"], ["IRR","Iranian Rial"],
  ["ISJ","Old Krona","1989 to 1990"], ["ISK","Iceland Krona"], ["ITL","Italian Lira","2002-03"],
  ["JMD","Jamaican Dollar"], ["JOD","Jordanian Dinar"], ["JPY","Yen"],
  ["KES","Kenyan Shilling"], ["KGS","Som"], ["KHR","Riel"],
  ["KMF","Comorian Franc"], ["KPW","North Korean Won"], ["KRW","Won"],
  ["KWD","Kuwaiti Dinar"], ["KYD","Cayman Islands Dollar"], ["KZT","Tenge"],
  ["LAJ","Pathet Lao Kip","1979-12"], ["LAK","Lao Kip"], ["LBP","Lebanese Pound"],
  ["LKR","Sri Lanka Rupee"], ["LRD","Liberian Dollar"], ["LSL","Loti"],
  ["LSM","Loti","1985-05"], ["LTL","Lithuanian Litas","2014-12"], ["LTT","Talonas","1993-07"],
  ["LUF","Luxembourg Franc","2002-03"], ["LVL","Latvian Lats","2014-01"], ["LVR","Latvian Ruble","1994-12"],
  ["LYD","Libyan Dinar"], ["MAD","Moroccan Dirham"], ["MDL","Moldovan Leu"],
  ["MGA","Malagasy Ariary"], ["MGF","Malagasy Franc","2004-12"], ["MKD","Denar"],
  ["MLF","Mali Franc","1984-11"], ["MMK","Kyat"], ["MNT","Tugrik"],
  ["MOP","Pataca"], ["MRO","Ouguiya","2017-12"], ["MRU","Ouguiya"],
  ["MTL","Maltese Lira","2008-01"], ["MTP","Maltese Pound","1983-06"], ["MUR","Mauritius Rupee"],
  ["MVQ","Maldive Rupee","1989-12"], ["MVR","Rufiyaa"], ["MWK","Malawi Kwacha"],
  ["MXN","Mexican Peso"], ["MXP","Mexican Peso","1993-01"], ["MYR","Malaysian Ringgit"],
  ["MZE","Mozambique Escudo","1978 to 1981"], ["MZM","Mozambique Metical","2006-06"], ["MZN","Mozambique Metical"],
  ["NAD","Namibia Dollar"], ["NGN","Naira"], ["NIC","Cordoba","1990-10"],
  ["NIO","Cordoba Oro"], ["NLG","Netherlands Guilder","2002-03"], ["NOK","Norwegian Krone"],
  ["NPR","Nepalese Rupee"], ["NZD","New Zealand Dollar"], ["OMR","Rial Omani"],
  ["PAB","Balboa"], ["PEH","Sol","1989 to 1990"], ["PEI","Inti","1991-07"],
  ["PEN","Sol"], ["PES","Sol","1986-02"], ["PGK","Kina"],
  ["PHP","Philippine Peso"], ["PKR","Pakistan Rupee"], ["PLN","Zloty"],
  ["PLZ","Zloty","1997-01"], ["PTE","Portuguese Escudo","2002-03"], ["PYG","Guarani"],
  ["QAR","Qatari Rial"], ["RHD","Rhodesian Dollar","1978 to 1981"], ["ROK","Leu A/52","1989 to 1990"],
  ["ROL","Old Leu","2005-06"], ["RON","Romanian Leu"], ["RSD","Serbian Dinar"],
  ["RUB","Russian Ruble"], ["RUR","Russian Ruble","2004-01"], ["RWF","Rwanda Franc"],
  ["SAR","Saudi Riyal"], ["SBD","Solomon Islands Dollar"], ["SCR","Seychelles Rupee"],
  ["SDD","Sudanese Dinar","2007-07"], ["SDG","Sudanese Pound"], ["SDP","Sudanese Pound","1998-06"],
  ["SEK","Swedish Krona"], ["SGD","Singapore Dollar"], ["SHP","Saint Helena Pound"],
  ["SIT","Tolar","2007-01"], ["SKK","Slovak Koruna","2009-01"], ["SLE","Leone"],
  ["SLL","Leone","2023-12"], ["SOS","Somali Shilling"], ["SRD","Surinam Dollar"],
  ["SRG","Surinam Guilder","2003-12"], ["SSP","South Sudanese Pound"], ["STD","Dobra","2017-12"],
  ["STN","Dobra"], ["SUR","Rouble","1990-12"], ["SVC","El Salvador Colon"],
  ["SYP","Syrian Pound"], ["SZL","Lilangeni"], ["THB","Baht"],
  ["TJR","Tajik Ruble","2001-04"], ["TJS","Somoni"], ["TMM","Turkmenistan Manat","2009-01"],
  ["TMT","Turkmenistan New Manat"], ["TND","Tunisian Dinar"], ["TOP","Pa’anga"],
  ["TPE","Timor Escudo","2002-11"], ["TRL","Old Turkish Lira","2005-12"], ["TRY","Turkish Lira"],
  ["TTD","Trinidad and Tobago Dollar"], ["TWD","New Taiwan Dollar"], ["TZS","Tanzanian Shilling"],
  ["UAH","Hryvnia"], ["UAK","Karbovanet","1996-09"], ["UGS","Uganda Shilling","1987-05"],
  ["UGW","Old Shilling","1989 to 1990"], ["UGX","Uganda Shilling"], ["USD","US Dollar"],
  ["UYN","Old Uruguay Peso","1989-12"], ["UYP","Uruguayan Peso","1993-03"], ["UYU","Peso Uruguayo"],
  ["UZS","Uzbekistan Sum"], ["VEB","Bolivar","2008-01"], ["VED","Bolívar Soberano"],
  ["VEF","Bolívar","2018-08"], ["VES","Bolívar Soberano"], ["VNC","Old Dong","1989-1990"],
  ["VND","Dong"], ["VUV","Vatu"], ["WST","Tala"],
  ["XAF","CFA Franc BEAC"], ["XCD","East Caribbean Dollar"], ["XCG","Caribbean Guilder"],
  ["XOF","CFA Franc BCEAO"], ["XPF","CFP Franc"], ["YDD","Yemeni Dinar","1991-09"],
  ["YER","Yemeni Rial"], ["YUD","New Yugoslavian Dinar","1990-01"], ["YUM","New Dinar","2003-07"],
  ["YUN","Yugoslavian Dinar","1995-11"], ["ZAR","Rand"], ["ZMK","Zambian Kwacha","2012-12"],
  ["ZMW","Zambian Kwacha"], ["ZRN","New Zaire","1999-06"], ["ZRZ","Zaire","1994-02"],
  ["ZWC","Rhodesian Dollar","1989-12"], ["ZWD","Zimbabwe Dollar","2008-08"], ["ZWG","Zimbabwe Gold"],
  ["ZWL","Zimbabwe Dollar","2024-09"], ["ZWN","Zimbabwe Dollar (new)","2006-09"], ["ZWR","Zimbabwe Dollar","2009-06"],
];

/** Withdrawn codes stay valid for existing positions, backups and history; forms offer only current ones. */
export const currencies = currencyEntries.map(([code, name, withdrawnAt]) => ({
  code, name: withdrawnAt ? `${name} (historical)` : name, withdrawnAt
}));
export function isCurrencyCode(code: string): boolean {
  return currencies.some(currency => currency.code === code);
}

/**
 * Supported EVM networks. `llamaChain` is the DefiLlama coins API chain key for token contracts and `nativeCoin` the
 * CoinGecko id DefiLlama prices the native coin under (checked 2026-11-14).
 */
export const chains = [
  { id: '1', debankId: 'eth', name: 'Ethereum', llamaChain: 'ethereum', nativeCoin: 'ethereum', tokenExplorer: 'https://etherscan.io/token/' },
  { id: '10', debankId: 'op', name: 'Optimism', llamaChain: 'optimism', nativeCoin: 'ethereum', tokenExplorer: 'https://optimistic.etherscan.io/token/' },
  { id: '25', debankId: 'cro', name: 'Cronos', llamaChain: 'cronos', nativeCoin: 'crypto-com-chain', tokenExplorer: 'https://explorer.cronos.com/token/' },
  { id: '56', debankId: 'bsc', name: 'BNB Chain', llamaChain: 'bsc', nativeCoin: 'binancecoin', tokenExplorer: 'https://bscscan.com/token/' },
  { id: '137', debankId: 'matic', name: 'Polygon', llamaChain: 'polygon', nativeCoin: 'polygon-ecosystem-token', tokenExplorer: 'https://polygonscan.com/token/' },
  { id: '8453', debankId: 'base', name: 'Base', llamaChain: 'base', nativeCoin: 'ethereum', tokenExplorer: 'https://basescan.org/token/' },
  { id: '42161', debankId: 'arb', name: 'Arbitrum', llamaChain: 'arbitrum', nativeCoin: 'ethereum', tokenExplorer: 'https://arbiscan.io/token/' },
  { id: '43114', debankId: 'avax', name: 'Avalanche', llamaChain: 'avax', nativeCoin: 'avalanche-2', tokenExplorer: 'https://snowtrace.io/token/' },
  { id: '100', debankId: 'xdai', name: 'Gnosis', llamaChain: 'xdai', nativeCoin: 'xdai', tokenExplorer: 'https://gnosisscan.io/token/' },
  { id: '250', debankId: 'ftm', name: 'Fantom', llamaChain: 'fantom', nativeCoin: 'fantom', tokenExplorer: 'https://explorer.fantom.network/assets/' },
  { id: '59144', debankId: 'linea', name: 'Linea', llamaChain: 'linea', nativeCoin: 'ethereum', tokenExplorer: 'https://lineascan.build/token/' },
  { id: '534352', debankId: 'scrl', name: 'Scroll', llamaChain: 'scroll', nativeCoin: 'ethereum', tokenExplorer: 'https://scrollscan.com/token/' },
  { id: '999', debankId: 'hyper', name: 'HyperEVM', llamaChain: 'hyperliquid', nativeCoin: 'hyperliquid', tokenExplorer: 'https://hyperevmscan.io/token/' }
];

export const chainById = (id: string | null) => chains.find(chain => chain.id === id);

/** Frequently held coins. Selecting one records its exact CoinGecko identity; prices stay manual. */
export const popularCoins = [
  { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' }, { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  { id: 'tether', symbol: 'USDT', name: 'Tether' }, { id: 'usd-coin', symbol: 'USDC', name: 'USD Coin' },
  { id: 'solana', symbol: 'SOL', name: 'Solana' }, { id: 'binancecoin', symbol: 'BNB', name: 'BNB' },
  { id: 'ripple', symbol: 'XRP', name: 'XRP' }, { id: 'the-open-network', symbol: 'TON', name: 'Toncoin' },
  { id: 'tron', symbol: 'TRX', name: 'TRON' }, { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
  { id: 'cardano', symbol: 'ADA', name: 'Cardano' }, { id: 'chainlink', symbol: 'LINK', name: 'Chainlink' },
  { id: 'polkadot', symbol: 'DOT', name: 'Polkadot' }, { id: 'litecoin', symbol: 'LTC', name: 'Litecoin' },
  { id: 'sui', symbol: 'SUI', name: 'Sui' }, { id: 'near', symbol: 'NEAR', name: 'NEAR Protocol' },
  { id: 'cosmos', symbol: 'ATOM', name: 'Cosmos Hub' }, { id: 'bittensor', symbol: 'TAO', name: 'Bittensor' },
  { id: 'arbitrum', symbol: 'ARB', name: 'Arbitrum' }, { id: 'optimism', symbol: 'OP', name: 'Optimism' },
  { id: 'uniswap', symbol: 'UNI', name: 'Uniswap' }, { id: 'aave', symbol: 'AAVE', name: 'Aave' },
  { id: 'dai', symbol: 'DAI', name: 'Dai' }, { id: 'avalanche-2', symbol: 'AVAX', name: 'Avalanche' },
  { id: 'hyperliquid', symbol: 'HYPE', name: 'Hyperliquid' }
] as const;
