export function isVastUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && /(?:^|\/)vast(?:[./_-]|$)|\.xml$/i.test(url.pathname);
  } catch {
    return false;
  }
}
