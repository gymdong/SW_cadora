import { useEffect, useRef, useState } from 'react';
import { Terminal as Xterm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

/** The workspace owns the session; switching views only detaches this display. */
export function Terminal({ termId }: { termId: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const container = host.current;
    const api = window.cadora.terminal;
    const on = window.cadora.on;
    if (!container || !api || !on) return;
    const terminal = new Xterm({ cursorBlink: true });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container);
    const data = terminal.onData((value) => api.write(termId, value));
    const offData = on('terminal:data', (event) => { if (event.termId === termId) terminal.write(event.data); });
    const offError = on('terminal:error', (event) => { if (event.termId === termId) setError(event.message); });
    const resize = () => {
      if (container.clientWidth === 0 || container.clientHeight === 0) return;
      fit.fit();
      api.resize(termId, terminal.cols, terminal.rows);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    return () => { observer.disconnect(); offData(); offError(); data.dispose(); terminal.dispose(); };
  }, [termId]);
  return <section aria-label="터미널"><div ref={host} style={{ height: 360 }} />{error && <p role="alert">{error}</p>}</section>;
}
