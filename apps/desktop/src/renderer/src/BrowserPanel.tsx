import { useCallback, useEffect, useRef, useState } from 'react';
import type { TabInfo } from '@cadora/protocol';

export function BrowserPanel({ wsId, notice, onError }: { wsId: string; notice?: string; onError: (message: string) => void }) {
  const api = window.cadora.browser;
  const [tabs, setTabs] = useState<{ shared: TabInfo[]; private: TabInfo[] }>({ shared: [], private: [] });
  const [selected, setSelected] = useState<string>();
  const [url, setUrl] = useState('https://');
  const area = useRef<HTMLDivElement>(null);
  const refresh = useCallback(async () => {
    if (!api) return;
    const result = await api.listTabs(wsId); setTabs(result);
    setSelected(current => [...result.shared, ...result.private].some(tab => tab.id === current) ? current : (result.shared[0] ?? result.private[0])?.id);
  }, [api, wsId]);
  useEffect(() => {
    if (api) void api.listTabs(wsId).then(result => { setTabs(result); setSelected((result.shared[0] ?? result.private[0])?.id); }).catch(() => onError('탭 목록을 불러오지 못했습니다.'));
  }, [api, wsId, onError]);
  useEffect(() => {
    return window.cadora.on?.('browser:tabsChanged', data => {
      if (data.wsId === wsId) void refresh().catch(() => onError('탭 목록을 불러오지 못했습니다.'));
    });
  }, [wsId, refresh, onError]);
  useEffect(() => {
    const element = area.current;
    if (!api || !element || !selected) return;
    const position = () => {
      const box = element.getBoundingClientRect();
      const x = Math.max(0, Math.round(box.x)); const y = Math.max(0, Math.round(box.y));
      const width = Math.max(0, Math.round(Math.min(box.right, window.innerWidth)) - x);
      const height = Math.max(0, Math.round(Math.min(box.bottom, window.innerHeight)) - y);
      void api.showView(wsId, selected, { x, y, width, height }).catch(() => onError('브라우저 화면을 표시하지 못했습니다.'));
    };
    const observer = new ResizeObserver(position); observer.observe(element); observer.observe(document.body);
    window.addEventListener('resize', position); window.addEventListener('focus', position); window.addEventListener('scroll', position, true); position();
    return () => { observer.disconnect(); window.removeEventListener('resize', position); window.removeEventListener('focus', position); window.removeEventListener('scroll', position, true); };
  }, [api, onError, selected, wsId]);
  return <section>
    <h2>브라우저</h2>
    <form onSubmit={event => { event.preventDefault(); if (!api) return; void api.openTab(wsId, url).then(async tab => { await refresh(); setSelected(tab.id); }).catch(() => onError('탭을 열지 못했습니다. 주소를 확인해 주세요.')); }}>
      <label>주소 <input value={url} onChange={event => setUrl(event.target.value)} /></label> <button disabled={!api}>탭 열기</button>
      <button type="button" disabled={!api} onClick={() => void api?.openDownloadFolder(wsId).catch(() => onError('다운로드 폴더를 열지 못했습니다.'))}>다운로드 폴더</button>
      <button type="button" disabled={!api} onClick={() => void api?.openExternal(wsId, url).catch(() => onError('외부 브라우저를 열지 못했습니다.'))}>외부 브라우저로 열기</button>
    </form>
    <div>{(['shared', 'private'] as const).flatMap(kind => tabs[kind].map(tab => <span key={tab.id}><button type="button" aria-pressed={selected === tab.id} onClick={() => setSelected(tab.id)}>{tab.title || tab.url || '새 탭'} ({kind === 'shared' ? '공유' : '개인'})</button><button type="button" aria-label="탭 닫기" onClick={() => { void api?.closeTab(wsId, tab.id).then(async () => { const remaining = await api.listTabs(wsId); setTabs(remaining); if (selected === tab.id) setSelected((remaining.shared[0] ?? remaining.private[0])?.id); }).catch(() => onError('탭을 닫지 못했습니다.')); }}>×</button></span>))}</div>
    {notice && <p role="status">다운로드 완료: {notice}</p>}
    <div ref={area} className="browser-area" />
  </section>;
}
