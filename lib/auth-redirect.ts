const DEFAULT_AUTH_REDIRECT = "/dashboard";
const INTERNAL_ORIGIN = "https://sika.local";

function hasUnsafePathChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || value[i] === "\\") {
      return true;
    }
  }
  return false;
}

/**
 * Ensures post-login redirects stay on this origin and never bounce back onto
 * an auth route, protocol-relative URL, or control-character-obfuscated host.
 */
export function sanitizeCallbackUrl(callbackUrl?: string | null): string {
  if (!callbackUrl) return DEFAULT_AUTH_REDIRECT;
  const trimmed = callbackUrl.trim();
  if (!trimmed.startsWith("/") || hasUnsafePathChar(trimmed)) {
    return DEFAULT_AUTH_REDIRECT;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, INTERNAL_ORIGIN);
  } catch {
    return DEFAULT_AUTH_REDIRECT;
  }

  if (
    parsed.origin !== INTERNAL_ORIGIN ||
    !parsed.pathname.startsWith("/") ||
    parsed.pathname.startsWith("//")
  ) {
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

/** Carries a sanitized post-login destination between auth pages. */
export function withCallbackUrl(path: string, callbackUrl: string): string {
  if (callbackUrl === DEFAULT_AUTH_REDIRECT) return path;
  return `${path}?${new URLSearchParams({ callbackUrl })}`;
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

let intentionalSignOut = false;

export function markIntentionalSignOut(): void {
  intentionalSignOut = true;
}

export function consumeIntentionalSignOut(): boolean {
  if (!intentionalSignOut) return false;
  intentionalSignOut = false;
  return true;
}
