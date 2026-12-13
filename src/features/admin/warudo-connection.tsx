'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Download, Eye, EyeOff, KeyRound, Radio, RefreshCw, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { readJsonResult } from '@/shared/api/http';

type PluginStatus = { connected: boolean; allowPoints: boolean; expiresAt: string | null };
const endpoint = '/api/apikey/warudo';

export function WarudoConnection() {
  const [status, setStatus] = useState<PluginStatus | null>(null);
  const [key, setKey] = useState('');
  const [visible, setVisible] = useState(false);
  const [allowPoints, setAllowPoints] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  const refresh = useCallback(async (initial = false, signal?: AbortSignal) => {
    const request = ++revision.current;
    const response = await readJsonResult<PluginStatus>(endpoint, { signal }).catch(() => null);
    if (signal?.aborted || request !== revision.current || !response) return;
    setFailed(!response.ok);
    if (!response.ok) return;
    setStatus(response.data);
    if (initial) setAllowPoints(response.data.allowPoints);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(true, controller.signal);
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => {
    if (!status?.expiresAt || busy) return;
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
    return () => window.clearInterval(timer);
  }, [status?.expiresAt, busy, refresh]);

  const change = async (operation: 'issue' | 'revoke') => {
    if (status?.expiresAt && !window.confirm(operation === 'issue'
      ? '기존 Warudo 전용 키를 폐기하고 다시 발급할까요? 플러그인에 새 키를 입력해야 합니다.'
      : 'Warudo 전용 키를 폐기하고 연결을 끊을까요?')) return;
    revision.current++;
    setBusy(true);
    setVisible(false);
    setKey('');
    try {
      const result = await readJsonResult<PluginStatus & { apiKey?: string }>(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, allowPoints }),
      });
      if (!result.ok) {
        toast.error('Warudo 키 변경 결과를 확인하지 못했습니다.');
        await refresh();
        return;
      }
      const { apiKey, ...next } = result.data;
      setStatus(next);
      setFailed(false);
      setKey(apiKey || '');
      toast.success(apiKey ? 'Warudo 전용 키를 발급했습니다.' : 'Warudo 전용 키를 폐기했습니다.');
    } finally { setBusy(false); }
  };
  return (
    <section id="warudo" className="scroll-mt-24 rounded-[var(--radius-card)] border bg-card/85 p-5 shadow-subtle">
      <div className="flex flex-wrap items-center gap-3">
        <Radio className="size-5 text-primary" />
        <h2 className="text-lg font-semibold">Warudo</h2>
        <Badge tone={failed ? 'amber' : status?.connected ? 'mint' : 'neutral'}>
          {failed ? '상태 확인 실패' : !status ? '확인 중' : status.connected ? '연결됨' : '연결 안 됨'}
        </Badge>
        <Button size="icon" variant="ghost" title="연결 상태 확인" aria-label="연결 상태 확인" disabled={busy} onClick={() => void refresh()}>
          <RefreshCw className="size-4" />
        </Button>
        <Button asChild variant="outline" size="sm" className="ml-auto">
          <a href="/warudo/AruBot.cs" download="AruBot.cs"><Download className="size-4" />플러그인 다운로드</a>
        </Button>
      </div>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        기존 아루봇 플러그인을 백업해 옮긴 뒤 Warudo 데이터 폴더의 Playground에 AruBot.cs를 넣으세요.
        플러그인에 전용 키를 입력하고 연동을 켠 다음 ‘아루봇 명령어 수신’ 노드를 추가하세요.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-primary" checked={allowPoints} disabled={busy} onChange={e => setAllowPoints(e.target.checked)} />
          새 키에 포인트 조회·변경 허용
        </label>
        <Button size="sm" disabled={busy || !status || failed} onClick={() => void change('issue')}>
          <KeyRound className="size-4" />{status?.expiresAt ? '전용 키 재발급' : '전용 키 발급'}
        </Button>
        {status?.expiresAt && <Button variant="outline" size="sm" disabled={busy} onClick={() => void change('revoke')}>
          <Unplug className="size-4" />키 폐기
        </Button>}
      </div>
      {status?.expiresAt && <p className="mt-2 text-xs text-muted-foreground">
        현재 키: {status.allowPoints ? '트리거 수신 및 포인트 조회·변경' : '트리거 수신 전용'} · {new Date(status.expiresAt).toLocaleDateString('ko-KR')} 만료
      </p>}
      {key && <div className="mt-3 grid gap-2">
        <div className="flex items-center gap-2">
          <Input aria-label="Warudo 전용 키" className="min-w-0 font-mono" readOnly type={visible ? 'text' : 'password'} value={key} autoComplete="off" />
          <Button size="icon" variant="outline" title={visible ? '키 숨기기' : '키 보기'} aria-label={visible ? '키 숨기기' : '키 보기'} onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </Button>
          <Button size="icon" variant="outline" title="키 복사" aria-label="키 복사" onClick={async () => {
            try { await navigator.clipboard.writeText(key); toast.success('전용 키를 복사했습니다.'); }
            catch { toast.error('키를 직접 복사해 주세요.'); }
          }}><Copy className="size-4" /></Button>
        </div>
        <p className="text-xs text-muted-foreground">이 키는 발급 직후에만 확인할 수 있습니다. 방송 화면에 노출하지 마세요.</p>
      </div>}
    </section>
  );
}
