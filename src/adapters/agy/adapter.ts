// agy delivery adapter (ADR-0023). The join handoff (checked, then held in memory only), sending through the
// recipient's own agy process with `agy agentapi send-message` (an argv array; the address and token only in the
// child's environment), and liveness from that session's language server (GetConversation run state).
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import type { DeliveryAdapter, LivenessProbe, SubmitRequest, SubmitResult } from '../../contracts/adapter.js';
import type { TargetSnapshot } from '../../contracts/domain.js';
import { RoomError } from '../../contracts/errors.js';
import type { RoomConfig } from '../../core/config.js';
import { resolveCodexExecutable, windowsCommandLineLength } from '../codex/adapter.js';
import { AgyBinding, AgyBindings } from './bindings.js';
import { loopbackAgyLanguageServer, isLocalAgyAddress, type AgyConversationResult, type AgyLanguageServer } from './language-server.js';
import { agyVersion, isQualifiedAgyVersion, qualifiedAgyVersions, versionInOutput } from './version.js';

export interface AgyOptions {
  bindings: AgyBindings;
  server: AgyLanguageServer;
  /** Comma-separated qualified builds (the `agyQualifiedVersions` tunable). */
  qualifiedVersions: string;
  /** Upper bound for envelopes; on Windows the command-line budget may lower it. */
  maxEnvelopeChars: number;
  /** The native agy executable (null: on PATH). */
  executable: string | null;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  commandLineBudget: number;
  maxOutputBytes: number;
  /** Test fixture prefix (a script run by the executable); production runs agy directly, with no shell. */
  prefixArgs?: string[];
}

export function agyOptionsFrom(config: RoomConfig, cwd: string): AgyOptions {
  return {
    bindings: new AgyBindings(),
    server: loopbackAgyLanguageServer(config.agyRpcTimeoutMs),
    qualifiedVersions: config.agyQualifiedVersions,
    maxEnvelopeChars: config.agyMaxEnvelopeChars,
    executable: config.agyExecutable,
    cwd,
    timeoutMs: config.adapterTimeoutMs,
    commandLineBudget: config.agyCommandLineBudget,
    maxOutputBytes: config.agyMaxOutputBytes,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REJOIN = 'no agy delivery handoff since the room service started: run `roundtable join --as <name>` from the agy shell';
const LAUNCH_ERRORS = ['ENOENT', 'EACCES', 'EPERM', 'ENOEXEC', 'EINVAL', 'E2BIG'];

function field(handoff: Record<string, unknown>, key: string): string | null {
  const value = handoff[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * The room service's environment without any ANTIGRAVITY_* variable: a service started from an agy shell inherits
 * that shell's, and agy would read them as the sender. Only the recipient's address and token are added back.
 */
function childEnv(base: NodeJS.ProcessEnv, endpoint: { address: string; token: string } | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) if (!/^ANTIGRAVITY_/i.test(key)) env[key] = value;
  return endpoint ? { ...env, ANTIGRAVITY_LS_ADDRESS: endpoint.address, ANTIGRAVITY_CSRF_TOKEN: endpoint.token } : env;
}

/** agy's `{ "error": "rpc error: code = X desc = …" }`: only the gRPC code is read, never echoed text. */
function rpcCode(stdout: string): string | null {
  try {
    const parsed = JSON.parse(stdout) as { error?: unknown };
    const m = typeof parsed.error === 'string' ? /code = ([A-Za-z]+)/.exec(parsed.error) : null;
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

/** The recipient agy echoes on success (`{ "response": { "sendMessage": { "recipientId": … } } }`), when present. */
function echoedRecipient(stdout: string): string | null {
  try {
    const parsed = JSON.parse(stdout) as { response?: { sendMessage?: { recipientId?: unknown } } };
    const id = parsed.response?.sendMessage?.recipientId;
    return typeof id === 'string' && UUID.test(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Liveness and activity from a GetConversation answer (milestone 008, answer 6). */
function probeFrom(result: AgyConversationResult): LivenessProbe {
  const status = result.status;
  switch (status) {
    case 'ok':
      switch (result.runState) {
        case 'RUN_STATE_IDLE':
          return { liveness: 'online', activity: 'idle' };
        case 'RUN_STATE_RUNNING':
        case 'RUN_STATE_CANCELLING':
          return { liveness: 'online', activity: 'busy' };
        default:
          return { liveness: 'unknown', activity: 'unknown', detail: 'agy reported a run state the room does not know' };
      }
    case 'unauthenticated':
      return { liveness: 'rebind_needed', activity: 'unknown', detail: 'agy no longer accepts this session\'s token (agy restarted?): run `roundtable join --as <name>` from the agy shell' };
    case 'not_found':
      return { liveness: 'rebind_needed', activity: 'unknown', detail: 'agy\'s language server no longer has this conversation: run `roundtable join --as <name>` from the agy shell' };
    case 'unreachable':
      return result.detail === 'ECONNREFUSED'
        ? { liveness: 'rebind_needed', activity: 'unknown', detail: 'agy\'s language server is gone (agy closed or relaunched): run `roundtable join --as <name>` from the agy shell' }
        : { liveness: 'unknown', activity: 'unknown', detail: `agy's language server did not answer (${result.detail})` };
    case 'error':
      return { liveness: 'unknown', activity: 'unknown', detail: `agy's language server answered unexpectedly (${result.detail})` };
    default: {
      const never: never = status;
      return { liveness: 'unknown', activity: 'unknown', detail: String(never) };
    }
  }
}

/** Runs `agy --version` with no ANTIGRAVITY_* variable in its environment (no token). */
function runVersion(executable: string, prefixArgs: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(executable, [...prefixArgs, '--version'], { cwd, env: childEnv(env, null), windowsHide: true, timeout: timeoutMs, maxBuffer: 4096 }, (error, stdout) =>
        resolve(error ? null : versionInOutput(stdout)),
      );
    } catch {
      resolve(null);
    }
  });
}

export class AgyAdapter implements DeliveryAdapter {
  readonly harness = 'agy' as const;
  readonly maxEnvelopeChars: number;
  readonly executable: string | null;
  private readonly env: NodeJS.ProcessEnv;
  /** The last `agy --version` answer, keyed by the executable's size and modification time. */
  private checkedBuild: { key: string; version: string | null } | null = null;

  constructor(private readonly options: AgyOptions) {
    this.env = { ...(options.env ?? process.env) };
    this.executable = resolveCodexExecutable(options.executable ?? (process.platform === 'win32' ? 'agy.exe' : 'agy'), options.cwd, this.env);
    const overhead = windowsCommandLineLength(this.executable ?? 'agy.exe', [...(options.prefixArgs ?? []), 'agentapi', 'send-message', '0'.repeat(36)]);
    // Every UTF-16 unit may need doubling when quoted (quotes and backslashes), as for Codex: halve the room left on
    // the command line, so the core's reference fallback covers any message text.
    this.maxEnvelopeChars =
      process.platform === 'win32'
        ? Math.max(0, Math.min(options.maxEnvelopeChars, Math.floor((Math.min(options.commandLineBudget, 32767) - overhead - 3) / 2)))
        : options.maxEnvelopeChars;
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

  /** The executable's build, asked again whenever the file changes (agy can update itself in place). */
  private async executableVersion(): Promise<string | null> {
    const info = await stat(this.executable!).catch(() => null);
    const key = info ? `${info.size}:${info.mtimeMs}:${(this.options.prefixArgs ?? []).join('|')}` : null;
    if (key && this.checkedBuild?.key === key) return this.checkedBuild.version;
    const version = await runVersion(this.executable!, this.options.prefixArgs ?? [], this.options.cwd, this.env, this.options.timeoutMs);
    if (key && version) this.checkedBuild = { key, version };
    return version;
  }

  async probe(target: TargetSnapshot): Promise<LivenessProbe> {
    const binding = this.options.bindings.get(target.sessionId);
    if (!binding) return { liveness: 'rebind_needed', activity: 'unknown', detail: REJOIN };
    return probeFrom(await this.options.server.getConversation(binding.endpoint, target.sessionId));
  }

  /**
   * Sends through the recipient's own agy process. Through that verified handoff an exit 0 is `submitted`
   * (ADR-0023: prevent, don't detect). A refused token or an unreachable server is `failed` (nothing was written);
   * any other failure once agy has started, including a timeout, is `uncertain` and never retried.
   */
  async submit(request: SubmitRequest): Promise<SubmitResult> {
    if (request.target.harness !== 'agy' || !UUID.test(request.target.sessionId)) {
      return { status: 'failed', error: { code: 'bad_request', message: 'agy delivery requires an exact conversation UUID.' } };
    }
    const binding = this.options.bindings.get(request.target.sessionId);
    if (!binding) return { status: 'unavailable', reason: 'rebind_needed', detail: REJOIN };
    if (!this.executable) {
      return {
        status: 'failed',
        error: { code: 'service_unavailable', message: 'The native agy executable was not found.', hint: 'Install agy on PATH, or set ROUNDTABLE_AGY_EXECUTABLE to the native executable.' },
      };
    }
    const build = await this.executableVersion();
    if (!build || !isQualifiedAgyVersion(build, this.options.qualifiedVersions)) {
      return {
        status: 'failed',
        error: {
          code: 'service_unavailable',
          message: build ? `The agy executable the room runs is ${build}, which is not qualified; nothing was sent.` : 'The agy executable did not report its version; nothing was sent.',
          hint: 'Requalify that build and add it to ROUNDTABLE_AGY_QUALIFIED_VERSIONS, or set ROUNDTABLE_AGY_EXECUTABLE to a qualified agy.',
        },
      };
    }
    if (request.envelope.includes('\0')) return { status: 'failed', error: { code: 'bad_request', message: 'Native command arguments cannot contain NUL characters.' } };
    const args = [...(this.options.prefixArgs ?? []), 'agentapi', 'send-message', request.target.sessionId, request.envelope];
    if (
      request.envelope.length > this.maxEnvelopeChars ||
      (process.platform === 'win32' && windowsCommandLineLength(this.executable, args) > Math.min(this.options.commandLineBudget, 32767))
    ) {
      return { status: 'failed', error: { code: 'message_too_large', message: 'Envelope exceeds the agy command-line budget.' } };
    }
    const { address, token } = binding.endpoint;
    return new Promise((resolve) => {
      try {
        execFile(
          this.executable!,
          args,
          { cwd: this.options.cwd, env: childEnv(this.env, { address, token }), windowsHide: true, timeout: this.options.timeoutMs, maxBuffer: this.options.maxOutputBytes },
          (error, stdout) => {
            if (!error) {
              const recipientId = echoedRecipient(stdout);
              if (recipientId && recipientId !== request.target.sessionId.toLowerCase()) {
                return resolve({
                  status: 'uncertain',
                  error: { code: 'service_unavailable', message: 'agy accepted the message for a different conversation than the one asked for.', hint: 'Check the recipient before sending it again.' },
                });
              }
              return resolve({ status: 'submitted', evidence: { kind: 'agy-agentapi', recipientId } });
            }
            const launch = typeof error.code === 'string' && LAUNCH_ERRORS.includes(error.code) ? error.code : null;
            if (launch) {
              return resolve({ status: 'failed', error: { code: 'service_unavailable', message: `agy could not be launched (${launch}).`, hint: 'Check that agy is on the room service\'s PATH, or set ROUNDTABLE_AGY_EXECUTABLE to the native agy executable.' } });
            }
            const rpc = error.killed ? null : rpcCode(stdout);
            if (rpc === 'Unauthenticated') {
              return resolve({
                status: 'failed',
                error: { code: 'service_unavailable', message: 'agy refused this session\'s token (Unauthenticated); nothing was sent.', hint: 'The agent should run `roundtable join --as <name>` from its agy shell.' },
              });
            }
            if (rpc === 'Unavailable') {
              return resolve({
                status: 'failed',
                error: { code: 'service_unavailable', message: 'agy\'s language server was unreachable (Unavailable); nothing was sent.', hint: 'The agent should run `roundtable join --as <name>` from its agy shell.' },
              });
            }
            resolve({
              status: 'uncertain',
              error: { code: 'service_unavailable', message: error.killed ? 'agy did not finish in time.' : 'agy send-message failed without a recognised error.', hint: 'The message may already be in the conversation; check before sending it again.' },
            });
          },
        );
      } catch {
        resolve({ status: 'failed', error: { code: 'bad_request', message: 'agy process arguments could not be started.' } });
      }
    });
  }
}
