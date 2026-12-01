// One agy session's local language server (008.01): Connect HTTP+JSON on localhost, authorised by that session's
// scoped CSRF token. Read-only here (GetConversation). The token is sent only to a localhost address, and it never
// appears in a result, an error or a log (invariant 6).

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

function errorCode(err: unknown): string {
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  const code = typeof cause === 'object' && cause !== null ? (cause as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code)) return code;
  return err instanceof Error && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'request failed';
}

export function fetchAgyLanguageServer(timeoutMs: number, fetchImpl: typeof fetch = fetch): AgyLanguageServer {
  return {
    async getConversation(endpoint, conversationId) {
      if (!isLocalAgyAddress(endpoint.address)) return { status: 'error', detail: 'not a local address' };
      let res: Response;
      try {
        res = await fetchImpl(`http://${endpoint.address}/product.v1.ConversationService/GetConversation`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': endpoint.token },
          body: JSON.stringify({ conversationId }),
          signal: AbortSignal.timeout(timeoutMs),
          // Never follow a redirect: fetch keeps custom headers across origins, so the token would leave loopback.
          redirect: 'manual',
        });
      } catch (err) {
        // Only a code, never the error's message: header errors echo the header value, which is the token.
        return { status: 'unreachable', detail: errorCode(err) };
      }
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return { status: 'error', detail: 'unexpected redirect' };
      if (res.status === 401 || res.status === 403) return { status: 'unauthenticated', detail: `HTTP ${res.status}` };
      if (res.status === 404) return { status: 'not_found', detail: 'HTTP 404' };
      if (!res.ok) return { status: 'error', detail: `HTTP ${res.status}` };
      let body: unknown;
      try {
        body = await res.json();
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
