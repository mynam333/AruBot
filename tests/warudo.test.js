const { once, EventEmitter } = require('node:events');
const { WebSocket, WebSocketServer } = require('ws');
const load = require('./helpers/load-source.cjs');
const server = require('./helpers/load-server-functions.cjs');
const safety = load('shared/text-safety.js');
const warudo = load('server/warudo.js', { '../shared/text-safety.js': safety });
const { assertBotManagerEffects } = load('shared/bot-management-policy.js');
const owner = 'user:streamer';

function fixture() {
  const pidSockets = new Map(), warudoQueues = new Map();
  const api = server(['getQueue', 'enqueueWarudoEvent', 'emitWarudoEvent', 'executeResponseActions', 'executeAndStripActionVariableTokens'], {
    ...warudo, pidSockets, warudoQueues, redisEnabled: false,
    getPngtuberActionTokenCounts: () => new Map(), ownerUserIdFromSid: () => 'streamer',
  });
  return {
    ...api, pidSockets,
    run(text, context) {
      return api.executeAndStripActionVariableTokens(owner, text, {
        responseTemplate: text, user: { userId: 'viewer', username: '시청자 1' }, ...context,
      });
    },
  };
}

test('saved action reaches a real socket under the API owner, without desktop or duplicate poll delivery', async () => {
  const h = fixture();
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(wss, 'listening');
  const incoming = once(wss, 'connection');
  const client = new WebSocket('ws://127.0.0.1:' + wss.address().port);
  try {
    const [ws] = await incoming;
    h.pidSockets.set(owner, new Set([ws]));
    const received = once(client, 'message');
    const result = await h.run('완료 ${warudo::인사::왼쪽::3}');
    expect(result).toMatchObject({ text: '완료', used: true, jobs: [{ ok: true, sent: 1 }] });
    const message = JSON.parse((await received)[0].toString());
    expect(message.eventData).toEqual(message.event);
    expect(message.eventData).toMatchObject({
      command: '인사', cmd: '인사', args: ['왼쪽', '3'], userId: 'viewer', username: '시청자 1', explicit: true,
    });
    expect(h.getQueue(owner).items).toHaveLength(0);
  } finally {
    client.terminate();
    for (const ws of wss.clients) ws.terminate();
    await new Promise(resolve => wss.close(resolve));
  }
});

test('only saved tokens are allowed, once per occurrence, on the correct channel', async () => {
  const h = fixture(), send = jest.fn();
  h.pidSockets.set(owner, new Set([{ readyState: 1, send }]));
  const token = '${와루도::하트}';
  const result = await h.run(token + ' ${warudo::다른동작} ' + token, { responseTemplate: token, argsText: 'a b' });
  expect(result.text).toBe('');
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(send.mock.calls[0][0]).event.args).toEqual(['a', 'b']);
  expect(result.jobs.slice(1).map(job => job.error)).toEqual(['warudo_untrusted_token', 'warudo_untrusted_token']);
  expect(() => assertBotManagerEffects(token, { role: 'manager', scopes: ['commands:write'] })).toThrow();
});

test('simulation and offline effects never queue, connected tests are live', async () => {
  const h = fixture(), send = jest.fn();
  const token = '${warudo::인사}';
  expect((await h.run(token)).jobs[0].error).toBe('warudo_offline');
  expect(h.getQueue(owner).items).toHaveLength(0);
  h.pidSockets.set(owner, new Set([{ readyState: 1, send }]));
  expect((await h.run(token, { source: 'manual_test', testMode: 'simulation' })).jobs[0].dryRun).toBe(true);
  expect((await h.run('${warudo::}')).jobs[0].error).toBe('warudo_invalid_trigger');
  expect(send).not.toHaveBeenCalled();
  await h.run(token, { source: 'manual_test', testMode: 'connected' });
  expect(send).toHaveBeenCalledTimes(1);
});

test('expired and closed polls cannot swallow a later delivery; legacy payloads retain viewer fields', async () => {
  const q = { items: [], waiters: [] }, res = new EventEmitter();
  const pending = warudo.pollWarudoEvent(q, 1000, res);
  res.emit('close');
  expect(await pending).toBeNull();
  expect(await warudo.pollWarudoEvent(q, 1)).toBeNull();
  expect(q.waiters).toEqual([]);
  const next = warudo.pollWarudoEvent(q, 1000);
  warudo.deliverWarudoEvent(q, null, { cmd: '!test', from: { userId: 'u', username: 'n' } });
  expect(await next).toMatchObject({ command: '!test', userId: 'u', username: 'n' });
});

test('dedicated keys use the narrow point scope and do not fall back to an unrelated session', async () => {
  const getPartitionId = jest.fn(), getPartitionIdByApiKey = jest.fn(async () => null);
  const { getPointsNodeSid } = server(['getPointsNodeSid', 'apiKeyFromWebSocketHeaders'], { getPartitionId, getPartitionIdByApiKey });
  const req = { headers: { authorization: 'Bearer wp_example' } };
  expect(await getPointsNodeSid(req, {})).toBeNull();
  expect(getPartitionIdByApiKey).toHaveBeenCalledWith(req, 'warudo-points');
  expect(getPartitionId).not.toHaveBeenCalled();
});
