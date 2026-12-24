function normalizeAiEndpoint(endpoint: string): string {
  let address = endpoint;
  try {
    address = new URL(endpoint).href;
  } catch {
    // Incomplete while being typed. URL.canParse is missing in Safari 16.
  }
  return address.replace(/\/+$/, "");
}

/** Kept apart from ./ai-endpoint, which needs node modules, so the settings form can use it too. */
export function isSameAiEndpoint(a: string, b: string): boolean {
  return normalizeAiEndpoint(a) === normalizeAiEndpoint(b);
}
