import styles from './EditorSkeleton.module.css';

export function EditorSkeleton() {
  return (
    <main className={styles.editor} data-motion="view" aria-label="Loading editor" aria-busy="true">
      <div className={styles.workspace}>
        <section className={styles.preview}>
          <div className={`${styles.bone} ${styles.canvasBone}`} />
        </section>

        <section className={styles.controls}>
          <div className={styles.group}>
            <div className={`${styles.bone} ${styles.heading}`} />
            <div className={styles.row}>
              <div className={`${styles.bone} ${styles.chip}`} style={{ width: 110 }} />
              <div className={`${styles.bone} ${styles.chip}`} style={{ width: 70 }} />
              <div className={`${styles.bone} ${styles.chip}`} style={{ width: 100 }} />
              <div className={`${styles.bone} ${styles.chip}`} style={{ width: 76 }} />
            </div>
            <div className={styles.grid2} style={{ marginTop: 4 }}>
              <div className={`${styles.bone} ${styles.slider}`} />
              <div className={`${styles.bone} ${styles.slider}`} />
              <div className={`${styles.bone} ${styles.slider}`} />
              <div className={`${styles.bone} ${styles.slider}`} />
            </div>
          </div>

          <div className={styles.group}>
            <div className={`${styles.bone} ${styles.heading}`} />
            <div className={styles.row}>
              <div className={`${styles.bone} ${styles.chip}`} />
              <div className={`${styles.bone} ${styles.chip}`} />
              <div className={`${styles.bone} ${styles.chip}`} style={{ width: 112 }} />
            </div>
            <div className={`${styles.bone} ${styles.slider}`} style={{ width: '75%', marginTop: 4 }} />
          </div>

          <div className={styles.group}>
            <div className={`${styles.bone} ${styles.heading}`} style={{ width: 64 }} />
            <div className={`${styles.bone} ${styles.card}`} />
            <div className={`${styles.bone} ${styles.chip}`} style={{ width: '100%', height: 34 }} />
          </div>
        </section>
      </div>

      <section className={styles.dock}>
        <div className={styles.dockBar}>
          <div className={`${styles.bone} ${styles.tbBtn}`} style={{ width: 140 }} />
          <div className={`${styles.bone} ${styles.tbBtn}`} style={{ width: 92 }} />
          <div className={`${styles.bone} ${styles.tbBtn}`} style={{ width: 64 }} />
          <span className="grow" />
          <div className={`${styles.bone} ${styles.tbBtn}`} style={{ width: 116 }} />
        </div>
        <div className={styles.dockBody}>
          <div className={`${styles.bone} ${styles.railLabel}`} />
          <div className={`${styles.bone} ${styles.clipTrack}`} />
        </div>
      </section>
    </main>
  );
}
