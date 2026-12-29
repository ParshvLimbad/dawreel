// Asks GitHub which version is the latest. Nothing about the user or their recordings is sent.
const LATEST = 'https://api.github.com/repos/ParshvLimbad/dawreel/releases/latest';

export function newer(latest, own) {
  const [a, b] = [latest, own].map((v) => (/^v?(\d+)\.(\d+)\.(\d+)$/.exec(v) || []).slice(1).map(Number));
  if (a.length < 3 || b.length < 3) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

// The newer version's number, or '' when there is none for this system or GitHub cannot be reached.
export async function findUpdate(own, mac) {
  try {
    const r = await fetch(LATEST, { headers: { Accept: 'application/vnd.github+json' }, referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000) });
    if (!r.ok) return '';
    const { tag_name: tag, assets } = await r.json();
    return newer(tag, own) && assets.some((f) => f.name.endsWith(mac ? '.dmg' : '.exe')) ? tag.replace(/^v/, '') : '';
  } catch { return ''; }
}
