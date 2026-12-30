import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ipc } from '../../lib/ipc';
import { useUiStore } from '../../store/useUiStore';
import type { ShareNetwork } from '../../types/project';
import { Dialog } from '../ui/Dialog';
import { Select } from '../ui/Select';
import styles from './PhoneShareDialog.module.css';

const STATE_MESSAGES = [
  'Waiting for your phone',
  'Opened on your phone. Tap Save there.',
  'Saved to your phone.',
  'Sharing has ended. Close this and press Send to phone again.',
];

export function PhoneShareDialog() {
  const id = useUiStore((s) => s.phoneShareId);
  const closePhoneShare = useUiStore((s) => s.closePhoneShare);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState('');
  const [url, setUrl] = useState('');
  const [networks, setNetworks] = useState<ShareNetwork[]>([]);
  const [selectedIp, setSelectedIp] = useState('');
  const [hasQr, setHasQr] = useState(false);

  const startShare = useCallback(async (reelId: string, ip?: string) => {
    try {
      const res = await ipc('share-start', reelId, ip);
      if (!res) {
        setHasQr(false);
        setStatus('Sharing is available in the desktop app.');
        return;
      }
      setUrl(res.url);
      setNetworks(res.networks);
      setSelectedIp(res.ip);
      setHasQr(true);
      setStatus(STATE_MESSAGES[0]);
      requestAnimationFrame(() => {
        const c = canvasRef.current;
        const x = c?.getContext('2d');
        if (!c || !x) return;
        const quiet = 4;
        const k = 8;
        c.width = c.height = (res.qr.length + quiet * 2) * k;
        x.fillStyle = '#fff';
        x.fillRect(0, 0, c.width, c.height);
        x.fillStyle = '#000';
        res.qr.forEach((row, y) => {
          [...row].forEach((on, i) => {
            if (on === '1') x.fillRect((i + quiet) * k, (y + quiet) * k, k, k);
          });
        });
      });
    } catch (e) {
      setHasQr(false);
      setUrl('');
      setNetworks([]);
      setStatus(`${(e as Error).message ?? e}`);
    }
  }, []);

  useEffect(() => {
    if (!id) return;
    void startShare(id);
    const timer = window.setInterval(async () => {
      const s = await ipc('share-state').catch(() => 3);
      setStatus(STATE_MESSAGES[s] ?? STATE_MESSAGES[3]);
      if (s === 3) window.clearInterval(timer);
    }, 700);
    return () => {
      window.clearInterval(timer);
      void ipc('share-stop');
    };
  }, [id, startShare]);

  return (
    <Dialog
      open={Boolean(id)}
      onOpenChange={(open) => {
        if (!open) closePhoneShare();
      }}
      title="Send to phone"
      className={styles.dialog}
    >
      {hasQr && <canvas ref={canvasRef} className={styles.qr} aria-label="QR code for local transfer" />}
      <p role="status">{status}</p>
      {networks.length >= 2 && (
        <Select
          compact
          className={styles.netSelect}
          ariaLabel="Network"
          value={selectedIp}
          onValueChange={(v) => {
            if (id) void startShare(id, v);
          }}
          options={networks.map((n) => ({ value: n.ip, label: `${n.name} (${n.ip})` }))}
        />
      )}
      <p className="hint">
        Scan with your phone camera on the same Wi-Fi or network. Nothing is uploaded. Sharing ends when this dialog closes.
      </p>
      {url && <p className={`hint ${styles.url}`}>{url}</p>}
      <button type="button" className={styles.closeBtn} onClick={closePhoneShare}>
        <X size={16} strokeWidth={2.25} aria-hidden="true" />
        Close
      </button>
    </Dialog>
  );
}
