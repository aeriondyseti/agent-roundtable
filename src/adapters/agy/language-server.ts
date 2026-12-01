// One agy session's local language server (008.01): Connect HTTP+JSON on localhost, authorised by that session's
// scoped CSRF token. Read-only here (GetConversation). The token is sent only to a loopback address, over a direct
// connection: no proxy, no redirect. It never appears in a result, an error or a log (invariant 6).
import http from 'node:http';

export interface AgyEndpoint {
  /** `localhost:<port>` (ANTIGRAVITY_LS_ADDRESS): a random port per agy process. */
  address: string;
  /** The scoped CSRF token (ANTIGRAVITY_CSRF_TOKEN). Secret. */
  token: string;
}

export type AgyConversationResult =
  | { status: 'ok'; runState: string | null }
  | { status: 'unauthenticated'; detail: string }
  | { status: 'unreachable'; detail: string }
  | { status: 'not_found'; detail: string }
  | { status: 'error'; detail: string };

export interface AgyLanguageServer {
  getConversation(endpoint: AgyEndpoint, conversationId: string): Promise<AgyConversationResult>;
}

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]):([0-9]{1,5})$/;

/** Only this machine's loopback: the scoped token is never sent anywhere else. */
export function isLocalAgyAddress(address: string): boolean {
  const m = LOCAL.exec(address);
  if (!m) return false;
  const port = Number(m[2]);
  return port > 0 && port < 65536;
}

export interface LoopbackResponse {
  status: number;
  body: string;
}
/** One POST to a loopback address. Injectable so tests need no network. */
export type LoopbackPost = (address: string, path: string, headers: Record<string, string>, body: string, timeoutMs: number) => Promise<LoopbackResponse>;

const MAX_RESPONSE_BYTES = 1 << 20;

/**
 * A direct connection (`agent: false`): Node's environment proxy (NODE_USE_ENV_PROXY with HTTP_PROXY) routes even
 * loopback requests through the proxy, which would carry the token off this machine. node:http never follows a
 * redirect, so a 3xx can't carry it elsewhere either.
 */
export const loopbackPost: LoopbackPost = (address, path, headers, body, timeoutMs) =>
  new Promise((resolve, reject) => {
    const m = LOCAL.exec(address);
    if (!m) return reject(Object.assign(new Error('not a local address'), { code: 'ENOTLOCAL' }));
    const fail = (code: string) => Object.assign(new Error(code), { code });
    const req = http.request(
      { host: m[1] === '[::1]' ? '::1' : m[1], port: Number(m[2]), path, method: 'POST', agent: false, timeout: timeoutMs,
        headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) } },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          // Stop reading as soon as the answer is too large, instead of draining it.
          if (size > MAX_RESPONSE_BYTES) return void req.destroy(fail('ERESPONSETOOLARGE'));
          chunks.push(chunk);
        });
        res.on('end', () => {
          clearTimeout(deadline);
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', reject);
      },
    );
    // One deadline for the whole exchange: the socket timeout alone resets on every byte, so a server that trickles
    // its answer could hold the join (and, since requests run one at a time, the room) indefinitely.
    const deadline = setTimeout(() => req.destroy(fail('ETIMEDOUT')), timeoutMs);
    deadline.unref();
    req.on('timeout', () => req.destroy(fail('ETIMEDOUT')));
    req.on('error', (err) => {
      clearTimeout(deadline);
      reject(err);
    });
    req.end(body);
  });

/** Only an error code, never a message: header errors can echo the header value, which is the token. */
function errorCode(err: unknown): string {
  const own = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  const nested = typeof cause === 'object' && cause !== null ? (cause as { code?: unknown }).code : undefined;
  for (const code of [own, nested]) if (typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code)) return code;
  return err instanceof Error && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'request failed';
}

export function loopbackAgyLanguageServer(timeoutMs: number, post: LoopbackPost = loopbackPost): AgyLanguageServer {
  return {
    async getConversation(endpoint, conversationId) {
      if (!isLocalAgyAddress(endpoint.address)) return { status: 'error', detail: 'not a local address' };
      let res: LoopbackResponse;
      try {
        res = await post(
          endpoint.address,
          '/product.v1.ConversationService/GetConversation',
          { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': endpoint.token },
          JSON.stringify({ conversationId }),
          timeoutMs,
        );
      } catch (err) {
        return { status: 'unreachable', detail: errorCode(err) };
      }
      if (res.status >= 300 && res.status < 400) return { status: 'error', detail: 'unexpected redirect' };
      if (res.status === 401 || res.status === 403) return { status: 'unauthenticated', detail: `HTTP ${res.status}` };
      if (res.status === 404) return { status: 'not_found', detail: 'HTTP 404' };
      if (res.status < 200 || res.status >= 300) return { status: 'error', detail: `HTTP ${res.status}` };
      let body: unknown;
      try {
        body = JSON.parse(res.body);
      } catch {
        return { status: 'error', detail: 'unreadable response' };
      }
      const rec = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
      const conv = (typeof rec.conversation === 'object' && rec.conversation !== null ? rec.conversation : rec) as Record<string, unknown>;
      if (typeof conv.id !== 'string' || conv.id.toLowerCase() !== conversationId.toLowerCase()) {
        return { status: 'not_found', detail: 'the server answered for another conversation' };
      }
      const state = typeof conv.state === 'object' && conv.state !== null ? (conv.state as Record<string, unknown>).runState : undefined;
      return { status: 'ok', runState: typeof state === 'string' ? state : null };
    },
  };
}
