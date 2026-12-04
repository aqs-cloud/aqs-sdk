import { expect, test } from 'bun:test';
import { StreamResetError, VpnError, abortError } from '../src/errors';
import { type Metric, Metrics } from '../src/metrics';

test('metrics count per target and feed the hook; a throwing hook is ignored', () => {
  const seen: Metric[] = [];
  const m = new Metrics((x) => {
    seen.push(x);
    throw new Error('hook bug');
  });
  m.session('n1', 12);
  m.streamOpen('n1', 3);
  m.sent('n1', 100);
  m.received('n1', 50);
  m.streamError('n1', 'denied');
  const s = m.snapshot();
  expect([s.sessions, s.streamsOpened, s.streamsOpen, s.bytesSent, s.bytesReceived, s.streamErrors]).toEqual([1, 1, 1, 100, 50, 1]);
  expect(s.targets.n1.handshakeMs).toBe(12);
  expect(seen.map((x) => x.name)).toEqual(['session', 'stream_open', 'bytes_sent', 'bytes_received', 'stream_error']);
});

test('reset codes map to error codes', () => {
  expect(new StreamResetError('denied', 'x').code).toBe('link_refused');
  expect(new StreamResetError('resolve', 'x').code).toBe('name_unknown');
  expect(new StreamResetError('limit', 'x').code).toBe('session_limit');
  expect(new StreamResetError('unreachable', 'x').code).toBe('target_unreachable');
  expect(new StreamResetError('weird', 'x').code).toBe('protocol');
  expect(abortError().code).toBe('aborted');
  expect(new VpnError('trust', 'm', 'd').detail).toBe('d');
});
