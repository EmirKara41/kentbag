import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

const TRIGGER = 72; // px the finger must pull (after damping) to refresh
const MAX = 110;

/**
 * Pull down at the top of the page to refresh. Listens on the window so the screen markup stays as it is;
 * a plate-blue disc follows the finger and spins while the refresh runs.
 */
export function PullToRefresh({ onRefresh }: { onRefresh: () => Promise<unknown> | void }) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const start = useRef<number | null>(null);
  const distance = useRef(0);
  const running = useRef(false);
  const latest = useRef(onRefresh);
  latest.current = onRefresh;

  useEffect(() => {
    const down = (e: TouchEvent) => {
      // Only from the very top, with one finger, and not while a sheet or the map is being dragged.
      const target = e.target as HTMLElement | null;
      if (running.current || window.scrollY > 0 || e.touches.length !== 1 || target?.closest(".leaflet-container, textarea, [data-no-pull]")) {
        start.current = null;
        return;
      }
      start.current = e.touches[0].clientY;
      distance.current = 0;
    };
    const move = (e: TouchEvent) => {
      if (start.current == null) return;
      const dy = e.touches[0].clientY - start.current;
      if (dy <= 0 || window.scrollY > 0) {
        distance.current = 0;
        setPull(0);
        return;
      }
      distance.current = Math.min(MAX, dy * 0.5);
      setPull(distance.current);
      if (e.cancelable) e.preventDefault(); // keep the browser's own overscroll from fighting ours
    };
    const up = async () => {
      if (start.current == null) return;
      start.current = null;
      if (distance.current < TRIGGER) {
        setPull(0);
        return;
      }
      running.current = true;
      setBusy(true);
      setPull(TRIGGER);
      try {
        await latest.current();
      } finally {
        running.current = false;
        setBusy(false);
        setPull(0);
      }
    };
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", move, { passive: false });
    window.addEventListener("touchend", up);
    window.addEventListener("touchcancel", up);
    return () => {
      window.removeEventListener("touchstart", down);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", up);
      window.removeEventListener("touchcancel", up);
    };
  }, []);

  const ready = pull >= TRIGGER;
  return (
    <div
      className={`pull-refresh ${busy ? "busy" : ""} ${pull > 0 ? "shown" : ""}`}
      style={{ transform: `translate(-50%, ${pull - 52}px)` }}
      role="status"
      aria-live="polite"
    >
      <span className="pull-disc" style={{ transform: busy ? undefined : `rotate(${pull * 3}deg)` }}>
        <RefreshCw size={22} strokeWidth={2.6} aria-hidden="true" />
      </span>
      <span className="sr-only">{busy ? "Yenileniyor" : ready ? "Bırakınca yenilenecek" : ""}</span>
    </div>
  );
}
