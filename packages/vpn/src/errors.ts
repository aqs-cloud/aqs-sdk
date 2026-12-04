/**
 * Typed errors. `code` is stable and documented; stream refusals carry the protocol's reset
 * code (PROTOCOL.md 12.2) in `resetCode` as well.
 */

export type VpnErrorCode =
  | 'link_refused' // no link allows this target (reset `denied`), or the relay says not permitted
  | 'blocked' // the address is in a range streams never reach
  | 'name_unknown' // the host is not a node of the map, or did not resolve on the target
  | 'target_unreachable' // the target node is offline, did not answer, or could not reach the service
  | 'connection_refused' // the target service refused the connection
  | 'timeout'
  | 'tls' // the TLS handshake from the target agent to the service failed
  | 'session_limit' // too many streams or SDK sessions
  | 'throttled' // the relay dropped traffic of an owner over the allowance
  | 'enroll_refused' // the hub refused the key (see `detail`: key_invalid, key_expired, …)
  | 'trust' // a certificate, map or signature did not verify
  | 'identity' // a stored identity is malformed
  | 'hub' // the hub answered with an error
  | 'carrier' // the relay WebSocket failed
  | 'protocol' // the other side broke the protocol
  | 'aborted' // an AbortSignal fired, or the stream was cancelled
  | 'closed' // the VPN client or the stream is closed
  | 'internal';

export class VpnError extends Error {
  readonly code: VpnErrorCode;
  /** The protocol's code behind it: a reset code, a refusal code, a hub error code. */
  readonly detail?: string;
  constructor(code: VpnErrorCode, message: string, detail?: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VpnError';
    this.code = code;
    this.detail = detail;
  }
}

const RESET_TO_CODE: Record<string, VpnErrorCode> = {
  denied: 'link_refused',
  resolve: 'name_unknown',
  blocked: 'blocked',
  refused: 'connection_refused',
  timeout: 'timeout',
  unreachable: 'target_unreachable',
  tls: 'tls',
  limit: 'session_limit',
  protocol: 'protocol',
  going_away: 'closed',
  cancelled: 'aborted',
  internal: 'internal',
};

/** A stream the other side reset, or an open it refused. */
export class StreamResetError extends VpnError {
  readonly resetCode: string;
  constructor(resetCode: string, message: string) {
    super(RESET_TO_CODE[resetCode] ?? 'protocol', message ? `${resetCode}: ${message}` : resetCode, resetCode);
    this.name = 'StreamResetError';
    this.resetCode = resetCode;
  }
}

export function abortError(signal?: AbortSignal): VpnError {
  const r = signal?.reason;
  return r instanceof VpnError ? r : new VpnError('aborted', r instanceof Error ? r.message : 'aborted', undefined, { cause: r });
}
