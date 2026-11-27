import type { Account, Position } from './types.ts';

/** ISO 3166-1 alpha-2 countries and territories; flag-icons has a flag for each. */
const codes = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
/** Held outside any country's custody, such as a self-custody wallet. */
export const DECENTRALIZED = 'decentralized';
/** The list key of holdings that have no jurisdiction; it is never stored. */
export const UNSPECIFIED = 'unspecified';

const names = new Intl.DisplayNames(['en'], { type: 'region' });
/** Every value a jurisdiction can hold: "Decentralized", then the countries by name. */
export const jurisdictionOptions = [
  { value: DECENTRALIZED, label: 'Decentralized' },
  ...codes.map(value => ({ value, label: names.of(value) ?? value })).sort((a, b) => a.label.localeCompare(b.label, 'en'))
];
const labels = new Map([[UNSPECIFIED, 'Unspecified'], ...jurisdictionOptions.map(option => [option.value, option.label] as const)]);

export const isJurisdiction = (value: unknown): value is string => typeof value === 'string' && value !== UNSPECIFIED && labels.has(value);
export const jurisdictionName = (key: string) => labels.get(key) ?? key;
/** Takes a code in any letter case, as an agent or a CSV file may write it. */
export function normalizeJurisdiction(value: string) {
  const text = value.trim();
  return text.toLowerCase() === DECENTRALIZED ? DECENTRALIZED : text.toUpperCase();
}

/** Where an account's holdings sit when nobody said: self-custody wallets are decentralized, anything else is unspecified. */
export function defaultJurisdiction(account?: Pick<Account, 'kind'>) {
  return account?.kind === 'evm' || account?.kind === 'bitcoin' ? DECENTRALIZED : UNSPECIFIED;
}

/** A position's own jurisdiction, else its account's, else the account's default; without a position, the account's. */
export function jurisdictionKey(position: Pick<Position, 'jurisdiction'> | undefined, account: Pick<Account, 'jurisdiction' | 'kind'> | undefined) {
  return position?.jurisdiction ?? account?.jurisdiction ?? defaultJurisdiction(account);
}
