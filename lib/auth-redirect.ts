const DEFAULT_AUTH_REDIRECT = "/dashboard";
const INTERNAL_ORIGIN = "https://sika.local";

/**
 * Ensures post-login redirects stay on this origin and never bounce back onto
 * an auth route, protocol-relative URL, or control-character-obfuscated host.
 */
export function sanitizeCallbackUrl(callbackUrl?: string | null): string {
  if (!callbackUrl) return DEFAULT_AUTH_REDIRECT;
  const trimmed = callbackUrl.trim();
  if (!trimmed.startsWith("/") || /[\u0000-\u001f\u007f\\]/.test(trimmed)) {
    return DEFAULT_AUTH_REDIRECT;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, INTERNAL_ORIGIN);
  } catch {
    return DEFAULT_AUTH_REDIRECT;
  }

  if (parsed.origin !== INTERNAL_ORIGIN || !parsed.pathname.startsWith("/")) {
    return DEFAULT_AUTH_REDIRECT;
  }

  if (
    parsed.pathname === "/" ||
    parsed.pathname === "/auth/login" ||
    parsed.pathname.startsWith("/auth/login/")
  ) {
    return DEFAULT_AUTH_REDIRECT;
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/**
 * Sends unauthenticated visitors to `/` (the primary sign-in screen), keeping
 * deep-linked dashboard destinations in `callbackUrl` so bookmarks and
 * notification links land back where the user expected after sign-in.
 */
export function buildLoginHref(pathname?: string | null, search?: string | null): string {
  if (!pathname || pathname === "/" || pathname === DEFAULT_AUTH_REDIRECT) {
    return "/";
  }
  const normalizedSearch = search && search !== "?" ? (search.startsWith("?") ? search : `?${search}`) : "";
  const target = sanitizeCallbackUrl(`${pathname}${normalizedSearch}`);
  if (target === DEFAULT_AUTH_REDIRECT) {
    return "/";
  }
  return `/?callbackUrl=${encodeURIComponent(target)}`;
}
