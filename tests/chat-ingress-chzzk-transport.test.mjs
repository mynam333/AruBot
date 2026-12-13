import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { createIngressProviders } from '../server/chat-ingress-providers.mjs';

test('CHZZK Socket.IO 2 transports chat through authenticated sessions and reconnects', { timeout: 10000 }, async t => {
  const events = [];
  const subscriptions = [];
  let session = 0;
  let socket;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.headers.authorization !== 'Bearer test-token') return res.writeHead(401).end();
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/open/v1/sessions/auth') {
      session++;
      return res.end(JSON.stringify({ content: { url: 'http://127.0.0.1:' + server.address().port + '?auth=' + session } }));
    }
    if (req.method === 'POST' && url.pathname.startsWith('/open/v1/sessions/events/subscribe/')
      && url.searchParams.get('sessionKey') === 'session-' + session) {
      subscriptions.push(url.pathname.split('/').pop());
      return res.end('{}');
    }
    res.writeHead(400).end();
  });
  const ws = new WebSocketServer({ server, path: '/socket.io/' });
  ws.on('connection', (client, request) => {
    const query = new URL(request.url, 'http://127.0.0.1').searchParams;
    assert.equal(query.get('EIO'), '3');
    assert.equal(query.get('transport'), 'websocket');
    assert.equal(query.get('auth'), String(session));
    socket = client;
    // Engine.IO open, Socket.IO namespace connect, then CHZZK's session event.
    client.send('0' + JSON.stringify({ sid: String(session), upgrades: [], pingInterval: 1000, pingTimeout: 5000 }));
    client.send('40');
    client.send('42' + JSON.stringify(['SYSTEM', JSON.stringify({ type: 'connected', data: { sessionKey: 'session-' + session } })]));
    client.on('message', data => { if (String(data) === '2') client.send('3'); });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const provider = createIngressProviders({
    env: { CHZZK_OPENAPI_BASE: 'http://127.0.0.1:' + server.address().port },
    db: {
      getTokens: async () => ({ accessToken: 'test-token', expiresAt: Date.now() + 3600000 }),
      listPlatformAccounts: async () => [{ provider: 'chzzk', channel_id: 'test-channel' }],
      claimRuntimeLease: async () => ({ acquired: true }),
      releaseRuntimeLease: async () => {},
    },
    onEvent: event => events.push(event),
    config: { retryBaseMs: 20, connectTimeoutMs: 3000 },
  });
  t.after(async () => {
    await provider.shutdown();
    for (const client of ws.clients) client.terminate();
    ws.close();
    server.close();
  });
  const owner = { provider: 'chzzk', ownerUserId: 'test-owner' };
  const first = await provider.ensure(owner);
  assert.equal(first.subscribed, true, first.lastError);
  for (const round of [1, 2]) {
    if (round === 2) {
      socket.terminate();
      for (let i = 0; i < 150 && subscriptions.length < 6; i++) await delay(20);
    }
    assert.equal(session, round);
    assert.deepEqual(subscriptions.slice((round - 1) * 3), ['chat', 'donation', 'subscription']);
    const chat = JSON.stringify({ messageId: round, content: '!인사' });
    socket.send('42' + JSON.stringify(['CHAT', chat]));
    for (let i = 0; i < 100 && events.length < round; i++) await delay(10);
    assert.equal(events.length, round);
    assert.equal(events.at(-1).payload, chat);
    assert.equal(events.at(-1).channelId, 'test-channel');
  }
  await provider.close(owner);
  assert.equal(provider.list().length, 0);
});
