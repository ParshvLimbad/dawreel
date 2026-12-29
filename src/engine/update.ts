// Asks GitHub which version is the latest. Nothing about the user or their recordings is sent.
const LATEST = 'https://api.github.com/repos/ParshvLimbad/dawreel/releases/latest';

export function newer(latest: string, own: string): boolean {
  const parse = (v: string): number[] =>
    (/^v?(\d+)\.(\d+)\.(\d+)$/.exec(v) || []).slice(1).map(Number);
  const a = parse(latest);
  const b = parse(own);
  if (a.length < 3 || b.length < 3) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

export type UpdateCheckResult =
  | { status: 'available'; version: string }
  | { status: 'up-to-date' }
  | { status: 'error' };

export async function checkUpdate(own: string, mac = false): Promise<UpdateCheckResult> {
  try {
    const r = await fetch(LATEST, {
      headers: { Accept: 'application/vnd.github+json' },
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return { status: 'error' };
    const data = (await r.json()) as { tag_name: string; assets: Array<{ name: string }> };
    const ext = mac ? '.dmg' : '.exe';
    if (newer(data.tag_name, own) && data.assets.some((f) => f.name.endsWith(ext))) {
      return { status: 'available', version: data.tag_name.replace(/^v/, '') };
    }
    return { status: 'up-to-date' };
  } catch {
    return { status: 'error' };
  }
}

// The newer version's number, or '' when there is none for this system or GitHub cannot be reached.
export async function findUpdate(own: string, mac = false): Promise<string> {
  const res = await checkUpdate(own, mac);
  return res.status === 'available' ? res.version : '';
}
