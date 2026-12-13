import { inspectTextPayload } from '../shared/text-safety.js';

const TOKEN = /\$\{\s*(?:warudo|와루도)(?=::|\s*\})[^{}]*\}/gi;

export function warudoTokens(template) {
  const counts = new Map();
  for (const [token] of String(template || '').matchAll(TOKEN)) {
    counts.set(token, (counts.get(token) || 0) + 1);
  }
  return counts;
}

export function validWarudoTrigger(name) {
  return typeof name === 'string' && !!name.trim() && name.length <= 80
    && !/[{}\x00-\x1f\x7f]|::/.test(name) && !inspectTextPayload(name);
}

export function warudoPayload(input) {
  const command = String(input.command ?? input.cmd ?? '').trim();
  const userId = String(input.userId ?? input.from?.userId ?? '');
  const username = String(input.username ?? input.from?.username ?? '');
  return {
    type: 'command', command, cmd: command, args: Array.isArray(input.args) ? input.args.map(String) : [],
    userId, username, from: { userId, username }, source: input.source || 'api',
    explicit: input.explicit === true, at: input.at || Date.now(),
  };
}

export function runWarudoTrigger(sid, { trigger, args }, context, send) {
  const command = String(trigger || '').trim();
  const user = context.user || {};
  const payload = warudoPayload({
    command, args, explicit: true, source: context.source || 'blueprint',
    userId: user.userId ?? user.id ?? context.userId, username: user.username ?? user.name ?? context.username,
  });
  if (!validWarudoTrigger(command) || payload.args.length > 16
      || payload.args.some(value => value.length > 256) || inspectTextPayload(payload)) {
    return { ok: false, sent: 0, error: 'warudo_invalid_trigger' };
  }
  if (context.dryRun || context.testMode === 'simulation' || (context.source === 'manual_test' && context.testMode !== 'connected')) {
    return { ok: true, dryRun: true, sent: 0, command, args: payload.args };
  }
  // Interactive effects are live only. Never play a stale test on the next stream.
  const sent = send(sid, payload, { liveOnly: true }) || 0;
  return { ok: sent > 0, sent, command, args: payload.args, ...(sent ? {} : { error: 'warudo_offline' }) };
}

export function runWarudoToken(sid, token, allowed, context, send) {
  const count = allowed.get(token) || 0;
  if (!count) return { kind: 'warudo', ok: false, error: 'warudo_untrusted_token' };
  allowed.set(token, count - 1);
  const [, trigger, ...params] = token.slice(2, -1).split('::').map(value => value.trim());
  const args = params.length ? params : String(context.argsText ?? '').trim().split(/\s+/).filter(Boolean);
  return { kind: 'warudo', ...runWarudoTrigger(sid, { trigger, args }, context, send) };
}

export function deliverWarudoEvent(queue, sockets, input, { liveOnly = false } = {}) {
  const payload = warudoPayload(input);
  if (!payload.command || inspectTextPayload(payload)) return 0;
  let sent = 0;
  if (sockets?.size) {
    const msg = JSON.stringify({ event: payload, eventData: payload });
    for (const ws of sockets) {
      if (ws.readyState !== 1 || ws.bufferedAmount > 512 * 1024) continue;
      try { ws.send(msg); sent++; } catch { /* Other subscribers may still be ready. */ }
    }
  }
  if (!sent && queue.waiters.length) {
    queue.waiters.shift().resolve(payload);
    sent++;
  }
  if (!sent && !liveOnly) {
    queue.items.push(payload);
    if (queue.items.length > 64) queue.items.splice(0, queue.items.length - 64);
  }
  return sent;
}

export function pollWarudoEvent(queue, timeoutMs, response, liveOnly = false) {
  while (!liveOnly && queue.items.length) {
    const item = queue.items.shift();
    if (item.at >= Date.now() - 30000) return Promise.resolve(warudoPayload(item));
  }
  return new Promise(resolve => {
    const close = () => finish(null);
    const finish = value => {
      clearTimeout(timer);
      response?.off('close', close);
      const i = queue.waiters.indexOf(waiter);
      if (i !== -1) queue.waiters.splice(i, 1);
      resolve(value);
    };
    const waiter = { resolve: finish };
    const timer = setTimeout(close, timeoutMs);
    queue.waiters.push(waiter);
    response?.once('close', close);
    if (response?.destroyed) close();
  });
}
