export const DEFAULT_PUBLIC_URL = "http://localhost:3000";

export function getPublicUrl() {
  return process.env.PUBLIC_URL?.trim() || process.env.NEXT_PUBLIC_SITE_URL?.trim() || undefined;
}
