export type AssetStyle = 'greybox' | 'painterly';

/** The web view's style: painterly replaces the greybox, with no switch. */
export const DEFAULT_STYLE: AssetStyle = 'painterly';

/** The web view has no style switch: `?style=` is ignored. The greybox builds only when asked for in code. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- callers still hand over the URL
export function parseStyle(_search: string): AssetStyle {
  return DEFAULT_STYLE;
}
