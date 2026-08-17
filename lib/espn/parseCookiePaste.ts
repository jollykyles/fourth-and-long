// Accepts whatever a user pastes in from ESPN's cookies — the full raw
// `Cookie:` request header from DevTools' Network tab (works regardless of
// HttpOnly, unlike document.cookie), a document.cookie dump, or just the
// two values with labels — and pulls out espn_s2/SWID from it. One paste
// instead of finding and copying two separate values.
export function parseEspnCookiePaste(raw: string): { espnS2: string | null; swid: string | null } {
  const s2Match = raw.match(/espn_s2["'\s:=]+([^;\r\n"']+)/i);
  const swidMatch = raw.match(/swid["'\s:=]+(\{[^}]+\}|[^;\r\n"']+)/i);

  const espnS2 = s2Match ? s2Match[1].trim() : null;
  let swid = swidMatch ? swidMatch[1].trim() : null;
  if (swid && !swid.startsWith("{")) swid = `{${swid.replace(/[{}]/g, "")}}`;

  return { espnS2, swid };
}
