function normalizeAiEndpoint(endpoint: string): string {
  const address = URL.canParse(endpoint) ? new URL(endpoint).href : endpoint;
  return address.replace(/\/+$/, "");
}

/** Kept apart from ./ai-endpoint, which needs node modules, so the settings form can use it too. */
export function isSameAiEndpoint(a: string, b: string): boolean {
  return normalizeAiEndpoint(a) === normalizeAiEndpoint(b);
}
