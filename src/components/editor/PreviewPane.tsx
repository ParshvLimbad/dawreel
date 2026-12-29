import { CanvasStage } from './CanvasStage';
import styles from './PreviewPane.module.css';

export function PreviewPane() {
  return (
    <section className={styles.preview}>
      <CanvasStage />
    </section>
  );
}
