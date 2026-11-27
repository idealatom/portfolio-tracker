import { DEFAULT_NUMBER_STYLE, type NumberStyle } from '#lib/domain/decimal.ts';
import type { PortfolioSettings } from '#lib/domain/types.ts';

/** How this instance shows numbers and money. The display formatters read it, so every figure follows a change at once. */
export const numberStyle = $state<NumberStyle>({ ...DEFAULT_NUMBER_STYLE });

/** Takes the style from the portfolio's settings; a preference left unset keeps the default. */
export function applyNumberStyle(settings: Partial<PortfolioSettings> | undefined) {
  numberStyle.numberFormat = settings?.numberFormat ?? DEFAULT_NUMBER_STYLE.numberFormat;
  numberStyle.currencyFormat = settings?.currencyFormat ?? DEFAULT_NUMBER_STYLE.currencyFormat;
}
