export type AssetStyle = 'greybox' | 'painterly';

/** The style used when `?style=` is absent or unknown. Switching the default is a one-line change. */
export const DEFAULT_STYLE: AssetStyle = 'greybox';

/** `?style=greybox|painterly`; anything else gives the default. */
export function parseStyle(search: string): AssetStyle {
  const style = new URLSearchParams(search).get('style');
  return style === 'greybox' || style === 'painterly' ? style : DEFAULT_STYLE;
}
