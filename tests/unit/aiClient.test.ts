import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer, WebSocket as NodeWebSocket } from 'ws';
import { AiClient, type AiStateView } from '../../src/runtime/aiClient';
import pkg from '../../package.json';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(15);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('AiClient connects with the shared token, sanitizes state frames, disconnects while paused and reconnects', async () => {
  // Node 20 does not expose a browser-style global WebSocket; provide the ws
  // client only for this unit-test process (the wallpaper uses the browser API).
  const previous = (globalThis as { WebSocket?: unknown }).WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = NodeWebSocket;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const token = 'unit-ai-client-token-0123456789';
  const requested: string[] = [];
  const received: unknown[] = [];
  let sockets = 0;
  let lastSocket: NodeWebSocket | null = null;
  const currentSocket = (): NodeWebSocket | null => lastSocket;

  server.on('connection', (socket, req) => {
    sockets += 1;
    lastSocket = socket;
    requested.push(String(req.url));
    socket.on('message', (raw) => {
      try { received.push(JSON.parse(String(raw))); } catch { /* ignore malformed test input */ }
    });
    socket.send(JSON.stringify({
      protocol: 'clt-ai', v: 1, type: 'hello', ts: 1,
      data: { server: 'clt-ai-bridge', version: pkg.version, capabilities: ['chat', 'models', 'voice-browser'] },
    }));
    socket.send(JSON.stringify({
      protocol: 'clt-ai', v: 1, type: 'state', ts: 2,
      data: {
        assistantAvailable: true,
        assistantActive: true,
        phase: 'thinking', provider: 'openai', model: 'test-model',
        userText: 'question', assistantText: '', error: '',
      },
    }));
  });

  const connectionEvents: boolean[] = [];
  const states: AiStateView[] = [];
  const client = new AiClient({
    onConnection: (connected) => connectionEvents.push(connected),
    onState: (state) => states.push(state),
  });
  try {
    client.configure({ enabled: true, port, token }, 0);
    await waitFor(() => client.isConnected() && states.length >= 1, 'AI client handshake');
    assert.equal(connectionEvents[0], true);
    assert.equal(requested[0], `/ws?token=${token}`);
    assert.equal(states[0].phase, 'thinking');
    assert.equal(states[0].provider, 'openai');
    assert.equal(states[0].assistantAvailable, true);
    assert.equal(states[0].assistantActive, true);

    assert.equal(client.sendAssistantToggle(), true);
    await waitFor(() => received.length === 1, 'assistant toggle command reaches the bridge');
    assert.deepEqual(received[0], { protocol: 'clt-ai', v: 1, type: 'assistant-command', action: 'toggle' });

    currentSocket()?.send(JSON.stringify({
      protocol: 'clt-ai', v: 1, type: 'state', ts: 3,
      data: {
        phase: 'speaking', provider: 'openai', model: 'm'.repeat(300),
        userText: 'u'.repeat(2000), assistantText: 'a'.repeat(7000), error: 'e'.repeat(500),
      },
    }));
    currentSocket()?.send('not-json');
    currentSocket()?.send(JSON.stringify({ protocol: 'clt-hud', v: 1, type: 'state', data: { phase: 'error' } }));
    await waitFor(() => states.some((state) => state.phase === 'speaking'), 'sanitized speaking state');
    const clipped = states.find((state) => state.phase === 'speaking');
    assert.ok(clipped);
    assert.equal(clipped.model.length, 200);
    assert.equal(clipped.userText.length, 1600);
    assert.equal(clipped.assistantText.length, 6000);
    assert.equal(clipped.error.length, 360);
    assert.equal(states.some((state) => state.phase === 'error'), false, 'foreign protocol frames are ignored');

    const socketsBeforePause = sockets;
    client.setPaused(true, 1000);
    assert.equal(client.isConnected(), false);
    assert.equal(client.sendAssistantToggle(), false, 'a paused HUD never sends assistant commands');
    assert.equal(connectionEvents.at(-1), false);
    await waitFor(() => lastSocket?.readyState === NodeWebSocket.CLOSED, 'socket close while paused');
    client.tick(2000);
    assert.equal(sockets, socketsBeforePause, 'a paused client does not reconnect');

    client.setPaused(false, 3000);
    await waitFor(() => client.isConnected() && sockets > socketsBeforePause, 'reconnect after resume');
    assert.equal(connectionEvents.at(-1), true);
    assert.equal(requested.at(-1), `/ws?token=${token}`);

    client.configure({ enabled: false, port, token }, 4000);
    assert.equal(client.isConnected(), false);
    assert.equal(client.isEnabled(), false);
    client.tick(5000);
    assert.equal(connectionEvents.at(-1), false);
  } finally {
    client.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previous === undefined) delete (globalThis as { WebSocket?: unknown }).WebSocket;
    else (globalThis as { WebSocket?: unknown }).WebSocket = previous;
  }
});
