const DEFAULT_DESKTOP_SUBCOPY = 'Click to browse or press Ctrl+V to paste';
const MAC_DESKTOP_SUBCOPY = 'Click to browse or press Cmd+V to paste';
const TOUCH_SUBCOPY = 'Tap to choose a file';

/**
 * Returns platform-appropriate dropzone helper copy based on pointer capability
 * and platform strings, falling back to Ctrl+V when browser APIs are unavailable.
 */
export function getDropzoneSubcopy(env) {
  const win = env && 'matchMedia' in env
    ? env
    : typeof window !== 'undefined'
      ? window
      : undefined;
  const nav = env && 'navigator' in env
    ? env.navigator
    : typeof navigator !== 'undefined'
      ? navigator
      : undefined;

  if (win && typeof win.matchMedia === 'function') {
    try {
      if (win.matchMedia('(hover: none) and (pointer: coarse)').matches) {
        return TOUCH_SUBCOPY;
      }
    } catch {
      // Ignore matchMedia errors and fall through to platform detection.
    }
  }

  const platform =
    nav?.userAgentData?.platform ||
    nav?.platform ||
    nav?.userAgent ||
    '';

  if (
    typeof platform === 'string' &&
    /mac/i.test(platform) &&
    !/iphone|ipad|ipod/i.test(platform)
  ) {
    return MAC_DESKTOP_SUBCOPY;
  }

  return DEFAULT_DESKTOP_SUBCOPY;
}
