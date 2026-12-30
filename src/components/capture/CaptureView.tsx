import {
  Check,
  CircleDot,
  FolderOpen,
  History,
  Pause,
  Play,
  RotateCcw,
  Smartphone,
  Square,
} from 'lucide-react';
import { useEffect, useRef } from 'react';
import { captureController } from '../../engine/captureController';
import { clock } from '../../lib/format';
import { ipc, words } from '../../lib/ipc';
import { useCaptureStore } from '../../store/useCaptureStore';
import { useUiStore } from '../../store/useUiStore';
import { ButtonGroup } from '../ui/ButtonGroup';
import { Select } from '../ui/Select';
import { Tooltip } from '../ui/Tooltip';
import { RecordingsList } from './RecordingsList';
import styles from './CaptureView.module.css';

export function CaptureView() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const prefs = useUiStore((s) => s.prefs);
  const setPref = useUiStore((s) => s.setPref);
  const note = useUiStore((s) => s.note);
  const openPhoneShare = useUiStore((s) => s.openPhoneShare);

  const live = useCaptureStore((s) => s.live);
  const busy = useCaptureStore((s) => s.busy);
  const hearText = useCaptureStore((s) => s.hearText);
  const hearKind = useCaptureStore((s) => s.hearKind);
  const soundLevel = useCaptureStore((s) => s.soundLevel);
  const micLevel = useCaptureStore((s) => s.micLevel);
  const replayReady = useCaptureStore((s) => s.replayReady);
  const rec = useCaptureStore((s) => s.rec);
  const mics = useCaptureStore((s) => s.mics);
  const displays = useCaptureStore((s) => s.displays);

  useEffect(() => {
    captureController.attachLiveCanvas(canvasRef.current);
    captureController.startPolling();
    return () => {
      captureController.attachLiveCanvas(null);
      captureController.stopPolling();
    };
  }, []);

  const locked = rec.on || rec.count > 0;
  const full = prefs.full;
  const currentDisplay = String(displays.find((d) => d.current)?.id ?? displays[0]?.id ?? 0);

  const switchMode = async (nextFull: boolean) => {
    if (rec.on || busy || nextFull === full) return;
    setPref('full', nextFull);
    void ipc('overlay-show', !nextFull && prefs.showFrame);
    await captureController.reopen();
  };

  const recLabel =
    rec.joiningPct !== null
      ? `Joining parts ${rec.joiningPct}%`
      : rec.count > 0
        ? `Starting in ${rec.count}`
        : rec.on
          ? `${rec.paused ? (rec.full ? 'Finish' : 'Make the reel') : 'Stop'}  ${clock(rec.elapsed)}`
          : full
            ? 'Record the screen'
            : 'Record';

  const liveClass = [
    styles.live,
    rec.on && styles.liveRec,
    rec.paused && styles.livePaused,
    full && styles.liveFull,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <main className={styles.capture} data-motion="view" data-motion-list>
      <ButtonGroup className={styles.modeGroup}>
        <button
          type="button"
          className={!full ? 'on' : undefined}
          aria-pressed={!full}
          disabled={locked}
          onClick={() => void switchMode(false)}
        >
          {!full && <Check size={12} strokeWidth={2.5} aria-hidden="true" />}
          Reel
        </button>
        <button
          type="button"
          className={full ? 'on' : undefined}
          aria-pressed={full}
          disabled={locked}
          onClick={() => void switchMode(true)}
        >
          {full && <Check size={12} strokeWidth={2.5} aria-hidden="true" />}
          Whole screen
        </button>
      </ButtonGroup>

      <div className={styles.stage}>
        <canvas
          ref={canvasRef}
          className={liveClass}
          width={180}
          height={320}
          aria-label="Live capture preview"
        />
        <Tooltip label="System audio level">
          <div className={`${styles.meter} ${full ? styles.meterFull : ''}`} aria-label="System audio level">
            <i style={{ height: `${soundLevel}%` }} />
          </div>
        </Tooltip>
        {prefs.mic && (
          <Tooltip label="Microphone level">
            <div
              className={`${styles.meter} ${styles.meterMic} ${full ? styles.meterFull : ''}`}
              aria-label="Microphone level"
            >
              <i style={{ height: `${micLevel}%` }} />
            </div>
          </Tooltip>
        )}
      </div>

      <p
        className={[
          styles.hear,
          hearKind === 'ok' && styles.hearOk,
          hearKind === 'bad' && styles.hearBad,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {hearText}
      </p>

      <Tooltip label="Start or stop recording (Ctrl+Shift+F9)">
        <button
          type="button"
          className={['big', rec.on && 'rec-on', rec.paused && 'rec-paused'].filter(Boolean).join(' ')}
          disabled={(!live && !rec.on && hearKind !== 'bad') || (busy && !rec.on)}
          onClick={() => void captureController.toggleRecord()}
        >
          {rec.on && !rec.paused ? (
            <Square size={16} fill="currentColor" strokeWidth={2} aria-hidden="true" />
          ) : (
            <CircleDot size={16} strokeWidth={2.25} aria-hidden="true" />
          )}
          {recLabel}
        </button>
      </Tooltip>

      {rec.on && (
        <div className="row gap" data-motion="open">
          <Tooltip label="Pause or resume (Ctrl+Shift+F8)">
            <button
              type="button"
              className="grow"
              onClick={() => void captureController.togglePause()}
            >
              {rec.paused ? (
                <Play size={16} fill="currentColor" strokeWidth={2} aria-hidden="true" />
              ) : (
                <Pause size={16} fill="currentColor" strokeWidth={2} aria-hidden="true" />
              )}
              {rec.paused ? 'Record more' : 'Pause'}
            </button>
          </Tooltip>
          {rec.canUndo && !rec.full && (
            <Tooltip label="Discard the most recent paused part">
              <button
                type="button"
                className="grow"
                onClick={() => captureController.undoPart()}
              >
                <RotateCcw size={16} strokeWidth={2.25} aria-hidden="true" />
                Undo last part
              </button>
            </Tooltip>
          )}
        </div>
      )}

      {note && (
        <p className={styles.note} data-motion="open" role="status">
          <span>{note.text}</span>
          {note.showId && (
            <Tooltip label="Open in File Explorer">
              <button type="button" onClick={() => void ipc('reel-show', note.showId!)}>
                <FolderOpen size={14} strokeWidth={2} aria-hidden="true" />
                Show file
              </button>
            </Tooltip>
          )}
          {note.phoneId && (
            <Tooltip label="Share this video over local Wi-Fi">
              <button type="button" onClick={() => openPhoneShare(note.phoneId!)}>
                <Smartphone size={14} strokeWidth={2} aria-hidden="true" />
                Send to phone
              </button>
            </Tooltip>
          )}
        </p>
      )}

      {!full && prefs.replayOn && (
        <Tooltip label="Save the previous 30 seconds (Ctrl+Shift+F10)">
          <button
            type="button"
            className={`wide ${styles.replayBtn}`}
            data-motion="open"
            disabled={!replayReady || busy || rec.on}
            onClick={() => void captureController.saveReplay()}
          >
            <History size={16} strokeWidth={2.25} aria-hidden="true" />
            Save last 30 s
          </button>
        </Tooltip>
      )}

      <p className={`hint ${styles.modeHint}`}>
        {full
          ? words('Saves full screen to Videos\\DawReel (3 hr max).')
          : 'Pause to move the frame between parts (3 min max).'}
      </p>

      <div className={`${styles.capOpts} ${full ? styles.capOptsFull : ''}`}>
        {!full && (
          <>
            <Tooltip label="Keeps recording in the background so you can save the last 30 s (Ctrl+Shift+F10)">
              <label className="check">
                <input
                  type="checkbox"
                  checked={prefs.replayOn}
                  disabled={locked}
                  onChange={(e) => {
                    setPref('replayOn', e.target.checked);
                    void captureController.startReplay();
                  }}
                />
                Instant replay
              </label>
            </Tooltip>
            <Tooltip label="Display the capture frame over your DAW">
              <label className="check">
                <input
                  type="checkbox"
                  checked={prefs.showFrame}
                  onChange={(e) => {
                    setPref('showFrame', e.target.checked);
                    void ipc('overlay-show', e.target.checked);
                  }}
                />
                Show frame
              </label>
            </Tooltip>
            <Tooltip label="Capture full screen width so the playhead stays fixed">
              <label className="check">
                <input
                  type="checkbox"
                  checked={prefs.follow}
                  disabled={locked}
                  onChange={(e) => {
                    setPref('follow', e.target.checked);
                    void captureController.startReplay();
                  }}
                />
                Follow playhead
              </label>
            </Tooltip>
          </>
        )}
        <Select
          compact
          ariaLabel="Countdown"
          value={String(prefs.countdown)}
          onValueChange={(v) => setPref('countdown', Number(v))}
          options={[
            { value: '0', label: 'No countdown' },
            { value: '3', label: '3 s countdown' },
            { value: '5', label: '5 s countdown' },
          ]}
        />
      </div>

      <div className={styles.selects}>
        <Select
          className={styles.selectFill}
          ariaLabel="Microphone"
          value={prefs.mic}
          disabled={locked}
          onValueChange={async (v) => {
            setPref('mic', v);
            useUiStore.getState().setNote(null);
            await captureController.reopen();
          }}
          options={[
            { value: '', label: 'No microphone' },
            ...mics.map((m) => ({ value: m.id, label: m.name })),
          ]}
        />
        <Select
          className={styles.selectFill}
          ariaLabel="Screen to record"
          value={currentDisplay}
          disabled={locked}
          onValueChange={async (v) => {
            captureController.closeStream();
            await ipc('display-set', Number(v));
            await captureController.refreshDisplays();
            await ipc('start-capture');
          }}
          options={displays.map((d) => ({ value: String(d.id), label: `Screen ${d.label}` }))}
        />
      </div>

      <h2>Recordings</h2>
      <RecordingsList />
    </main>
  );
}
