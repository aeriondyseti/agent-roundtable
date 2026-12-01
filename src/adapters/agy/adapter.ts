// agy delivery adapter (ADR-0023). 008.03: the join handoff (checked and held in memory) and the `rebind_needed`
// state without one. Sending (`agy agentapi send-message`) and the GetConversation liveness probe come with 008.04.
import type { DeliveryAdapter, LivenessProbe, SubmitRequest, SubmitResult } from '../../contracts/adapter.js';
import type { TargetSnapshot } from '../../contracts/domain.js';
import { RoomError } from '../../contracts/errors.js';
import type { RoomConfig } from '../../core/config.js';
import { AgyBinding, AgyBindings } from './bindings.js';
import { loopbackAgyLanguageServer, isLocalAgyAddress, type AgyLanguageServer } from './language-server.js';
import { agyVersion, isQualifiedAgyVersion, qualifiedAgyVersions } from './version.js';

export interface AgyOptions {
  bindings: AgyBindings;
  server: AgyLanguageServer;
  /** Comma-separated qualified builds (the `agyQualifiedVersions` tunable). */
  qualifiedVersions: string;
  maxEnvelopeChars: number;
}

export function agyOptionsFrom(config: RoomConfig): AgyOptions {
  return {
    bindings: new AgyBindings(),
    server: loopbackAgyLanguageServer(config.agyRpcTimeoutMs),
    qualifiedVersions: config.agyQualifiedVersions,
    maxEnvelopeChars: config.agyMaxEnvelopeChars,
  };
}

const REJOIN = 'no agy delivery handoff since the room service started: run `roundtable join --as <name>` from the agy shell';

function field(handoff: Record<string, unknown>, key: string): string | null {
  const value = handoff[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

export class AgyAdapter implements DeliveryAdapter {
  readonly harness = 'agy' as const;
  readonly maxEnvelopeChars: number;

  constructor(private readonly options: AgyOptions) {
    this.maxEnvelopeChars = options.maxEnvelopeChars;
  }

  /**
   * Checks an agy shell's handoff for `target` before the join is written: the build is qualified, the address is
   * this machine's loopback, and that session's language server confirms the conversation with that token. The
   * returned commit holds it in memory once the join has succeeded.
   */
  async acceptHandoff(target: TargetSnapshot, handoff: unknown): Promise<() => void> {
    if (target.harness !== 'agy') throw new RoomError('bad_request', 'An agy delivery handoff is only for an agy session.');
    const h = typeof handoff === 'object' && handoff !== null && !Array.isArray(handoff) ? (handoff as Record<string, unknown>) : null;
    const address = h && field(h, 'address');
    const token = h && field(h, 'token');
    const version = h && field(h, 'version');
    if (!address || !token || !version) {
      throw new RoomError('bad_request', 'An agy join needs ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN and ANTIGRAVITY_LS_VERSION from the agy shell.');
    }
    if (!isLocalAgyAddress(address)) throw new RoomError('bad_request', 'The agy language server address must be this machine (localhost:<port>).');
    if (!/^[\x21-\x7e]{1,256}$/.test(token)) throw new RoomError('bad_request', 'The agy token is not a plain token (ANTIGRAVITY_CSRF_TOKEN).');
    if (!isQualifiedAgyVersion(version, this.options.qualifiedVersions)) {
      throw new RoomError(
        'bad_request',
        `agy ${agyVersion(version)} is not qualified for the room yet (qualified: ${qualifiedAgyVersions(this.options.qualifiedVersions).join(', ') || 'none'}). ` +
          'Requalify it, then add it to ROUNDTABLE_AGY_QUALIFIED_VERSIONS.',
      );
    }
    const result = await this.options.server.getConversation({ address, token }, target.sessionId);
    if (result.status !== 'ok') {
      throw new RoomError('identity_unresolved', `agy's language server at ${address} did not confirm this conversation (${result.status}: ${result.detail}).`);
    }
    const binding = new AgyBinding(address, token, agyVersion(version));
    return () => this.options.bindings.set(target.sessionId, binding);
  }

  async probe(target: TargetSnapshot): Promise<LivenessProbe> {
    if (!this.options.bindings.get(target.sessionId)) return { liveness: 'rebind_needed', activity: 'unknown', detail: REJOIN };
    // Until sending is built (008.04): offline makes the dispatcher wait once, instead of trying a send each poll.
    return { liveness: 'offline', activity: 'unknown', detail: 'agy delivery is not built yet' };
  }

  async submit(request: SubmitRequest): Promise<SubmitResult> {
    if (!this.options.bindings.get(request.target.sessionId)) return { status: 'unavailable', reason: 'rebind_needed', detail: REJOIN };
    return { status: 'unavailable', reason: 'offline', detail: 'agy delivery is not built yet' };
  }
}
