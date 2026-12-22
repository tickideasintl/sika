const DEFAULT_AUTH_REDIRECT = "/dashboard";

/**
 * Ensures post-login redirects stay on this origin and never bounce back onto
 * an auth route or protocol-relative URL.
 */
export function sanitizeCallbackUrl(callbackUrl?: string | null): string {
  if (!callbackUrl) return DEFAULT_AUTH_REDIRECT;
  const trimmed = callbackUrl.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return DEFAULT_AUTH_REDIRECT;
  }
  if (trimmed === "/" || trimmed.startsWith("/auth/login")) {
    return DEFAULT_AUTH_REDIRECT;
  }
  return trimmed;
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
