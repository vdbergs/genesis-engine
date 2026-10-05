/**
 * The compact phone layout: portrait phones and short landscape phones. Desktop
 * and laptop windows never match, so their layout is untouched.
 */
export const PHONE_QUERY = '(max-width: 700px), (max-height: 500px) and (orientation: landscape)';

/** True when the phone layout applies; false where matchMedia is missing (tests). */
export function isPhoneLayout(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(PHONE_QUERY).matches
    : false;
}
