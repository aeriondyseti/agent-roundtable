// Tunables (AGENTS.md: "Tunables in config, not literals"). Every value can be overridden via ROUNDTABLE_* env.

export interface RoomConfig {
  workspaceReadBytes: number;
  workspaceScanEntries: number;
  workspaceTimeoutMs: number;
  workspaceGitMaxBytes: number;
  workspaceGitCacheMs: number;
  /** Conservative CreateProcess budget including executable, quoting and NUL. */
  codexStatusTimeoutMs: number;
  codexStatusMaxBytes: number;
  codexCommandLineBudget: number;
  /** Queue CLI output limit; exceeding it makes acceptance uncertain. */
  codexMaxOutputBytes: number;
  /** Retry reachability checks for queued recipients without model polling. */
  dispatchPollMs: number;
  /** Poll interval for detached service readiness. */
  servicePollMs: number;
  /** Bounded SQLite lock-contention wait. */
  sqliteBusyTimeoutMs: number;
  /** Max envelope characters for `codex queue --message` (Windows command-line budget; pre-build proposal "Message envelope"). */
  codexMaxEnvelopeChars: number;
  /** Max envelope characters for the Claude messaging pipe. */
  claudeMaxEnvelopeChars: number;
  /** Timeout for one call to an agy session's local language server (GetConversation). */
  agyRpcTimeoutMs: number;
  /** Max envelope characters for `agy agentapi send-message` (Windows command line, worst-case quoting). */
  agyMaxEnvelopeChars: number;
  /** The native agy executable (null: `agy.exe` / `agy` on PATH). */
  agyExecutable: string | null;
  /** Windows command-line budget for `agy agentapi send-message` (the envelope is halved for worst-case quoting). */
  agyCommandLineBudget: number;
  /** Most stdout and stderr bytes read from one `agy agentapi` run. */
  agyMaxOutputBytes: number;
  /** Preview length used by the oversized-message reference fallback. */
  oversizePreviewChars: number;
  /** M7: cap the reason repeated in urgent native envelopes. */
  urgentReasonMaxChars: number;
  /** How long a client waits for an auto-started service to become ready. */
  serviceStartTimeoutMs: number;
  /** Timeout for one IPC request. */
  ipcRequestTimeoutMs: number;
  /** Timeout for one adapter submission. */
  adapterTimeoutMs: number;
  /** Default page size for `read`. */
  readPageSize: number;
  inboxPageBytes: number;
  inboxPartBytes: number;
  /** Display name for the human in the TUI and envelopes. */
  humanDisplayName: string;
  /** Explicit room root override (else resolved from git). */
  roomRoot: string | null;
  /** Explicit Codex executable (else resolved from PATH). */
  codexExecutable: string | null;
  /** Max wait to acquire the session.toml registry lock before failing with an actionable error. */
  registryLockTimeoutMs: number;
  /** Poll interval while waiting for the registry lock. */
  registryLockPollMs: number;
  /** Claude config dir holding `sessions/` and `projects/` (else CLAUDE_CONFIG_DIR, else ~/.claude). */
  claudeConfigDir: string | null;
  /**
   * After writing a message to a Claude pipe, how long to watch for the receiver closing the connection before
   * reporting `submitted`. A close inside this window is reported `uncertain` (the protocol has no auth ack, so a
   * rejected token is indistinguishable from a close after delivery — plan/debt/claude-auth-rejection-uncertain.md).
   */
  claudeSubmitSettleMs: number;
  /** Timeout for the process start-time query used to detect pid reuse. */
  claudeProcStartTimeoutMs: number;
  /** How long a Claude process start time is cached (pid-reuse check); a stale value can only cause a clean connect failure. */
  claudeProcStartCacheMs: number;
  /** How often the service refreshes participant liveness, activity and usage. */
  participantRefreshMs: number;
  /** M8: how long an agent kick proposal remains open for unanimous online votes. */
  kickProposalTtlMs: number;
  /** Codex home holding `sessions/` rollouts (else CODEX_HOME, else ~/.codex). */
  codexHome: string | null;
  /** A usage reading older than this is labelled `stale` (values still shown). */
  usageStaleMs: number;
  /**
   * Known context-window sizes by model id, for transcripts that don't record the limit (Claude). A model not
   * listed keeps `limitTokens: null` (no percentage). Override with ROUNDTABLE_CONTEXT_LIMITS="model=tokens,model=tokens".
   */
  contextLimits: Readonly<Record<string, number>>;
  /**
   * Context sizes at which a model compacts, by model id; they win over the sizes the room learns from transcripts.
   * Set with ROUNDTABLE_COMPACTION_SIZES="model=tokens,model=tokens".
   */
  compactionSizes: Readonly<Record<string, number>>;
  /**
   * 013.03: an automatic compaction this long after the last context reading is one the harness made because the agent
   * sat idle (Claude Code does after about 54 minutes), below its usual size, so the room doesn't learn from it.
   */
  compactionIdleMs: number;
  /** 013.01: a reported compaction whose end nobody observes is settled after this long (the longest measured took 161 s). */
  compactionLimitMs: number;
  /** How long an end waits to learn what each agent is doing; one that can't be read in time counts as unknown (011.04).
   * Longer than every adapter's own time limit, so that the adapter can still say what it knows. */
  endCheckMs: number;
  /** How long the end of a room waits for the farewell notices. An attempt that is under way is always waited for (011.02). */
  endFarewellMs: number;
  /** A service of a closed room stops after no client has been connected for this long (011.02). */
  closedRoomIdleMs: number;
  /** 013.01: `roundtable compaction-hook` gives up after this long, because the harness waits for it. */
  compactionHookTimeoutMs: number;
  /** TUI: default layout, 'top' (top bar) or 'left' (side panel); a choice saved with /layout wins over it. */
  tuiLayout: string;
  /** TUI: left panel width in columns. */
  tuiPanelWidth: number;
  /** TUI: the left panel shows only when the terminal is at least this wide (else the top bar, with a notice). */
  tuiPanelBreakpoint: number;
  /** TUI: the most rows the composer grows to before it scrolls (always bounded by the terminal's free rows). */
  tuiComposerMaxRows: number;
  /** TUI: the longest wait at startup for the terminal to say whether it has the Kitty keyboard protocol. */
  tuiKeyboardQueryMs: number;
  /** TUI: 'on' to copy text by highlighting it and scroll with the wheel; 'off' leaves the mouse to the terminal. */
  tuiMouse: string;
  /** TUI: rows one step of the mouse wheel scrolls. */
  tuiWheelRows: number;
  /** The most edits between a mistyped command and the command the TUI suggests for it. */
  tuiCommandHintDistance: number;
  /** TUI: messages loaded on first connect. */
  tuiHistoryLimit: number;
  /** TUI: max pages read when catching up after a reconnect (beyond it, a notice says history may be missing). */
  tuiCatchUpMaxPages: number;
  /** TUI: first reconnect delay; doubles per failure up to tuiReconnectMaxMs. */
  tuiReconnectMinMs: number;
  tuiReconnectMaxMs: number;
  /** TUI: consecutive connection failures before the header says "disconnected" (it keeps retrying). */
  tuiFailuresBeforeDisconnected: number;
  /** Activity view (6.1): cap on one item's detail text, in bytes (longer is cut and labelled "truncated"). */
  activityDetailBytes: number;
  /** Activity items retained per stream (older ones are evicted and reported as unavailable, never empty). */
  activityWindowItems: number;
  /** When a transcript is first observed, start this many bytes before its end (older history isn't loaded). */
  activityStartBytes: number;
  /** A single transcript line longer than this is skipped (counted as oversized; never parsed from its middle). */
  activityMaxLineBytes: number;
  /** Upper bound read from one transcript per poll (the rest is read later; the view shows "catching up"). */
  activityReadBytes: number;
  /** How often the service polls participants' transcripts for new activity. */
  activityPollMs: number;
  /** How often each subscription-usage source is sampled (bounded: per source, never per participant or render). */
  accountsPollMs: number;
  /** On shutdown, how long to wait for an in-flight observation pass before abandoning it (it then writes nothing). */
  monitorStopGraceMs: number;
  /** A usage reading older than this is shown as stale (values kept, labelled). */
  accountsStaleMs: number;
  /** Requalify: how long one check may run before it is recorded as failed. */
  requalifyCheckTimeoutMs: number;
  /** Requalify: how long the fixtures may take to start before the run is given up. */
  requalifyLaunchTimeoutMs: number;
  /** Requalify: how long one cleanup step may take before its result is recorded as unknown. */
  requalifyCleanupTimeoutMs: number;
  /** How often a requalify run says what it is still waiting on. */
  requalifyProgressIntervalMs: number;
}

export const DEFAULT_CONFIG: Readonly<RoomConfig> = Object.freeze({
  workspaceReadBytes: 2 * 1024 * 1024,
  workspaceScanEntries: 10000,
  workspaceTimeoutMs: 3000,
  workspaceGitMaxBytes: 2 * 1024 * 1024,
  workspaceGitCacheMs: 15000,
  codexStatusTimeoutMs: 3000,
  codexStatusMaxBytes: 4 * 1024 * 1024,
  codexCommandLineBudget: 30000,
  codexMaxOutputBytes: 65536,
  dispatchPollMs: 1000,
  servicePollMs: 50,
  sqliteBusyTimeoutMs: 5000,
  codexMaxEnvelopeChars: 24_000,
  claudeMaxEnvelopeChars: 900_000,
  agyRpcTimeoutMs: 3000,
  agyMaxEnvelopeChars: 15_000,
  agyExecutable: null,
  agyCommandLineBudget: 30000,
  agyMaxOutputBytes: 65536,
  oversizePreviewChars: 2_000,
  urgentReasonMaxChars: 500,
  serviceStartTimeoutMs: 10_000,
  ipcRequestTimeoutMs: 30_000,
  adapterTimeoutMs: 30_000,
  readPageSize: 50,
  inboxPageBytes: 65536,
  inboxPartBytes: 4096,
  humanDisplayName: 'Kevin',
  roomRoot: null,
  codexExecutable: null,
  registryLockTimeoutMs: 5_000,
  registryLockPollMs: 50,
  claudeConfigDir: null,
  claudeSubmitSettleMs: 300,
  claudeProcStartTimeoutMs: 5_000,
  claudeProcStartCacheMs: 30_000,
  participantRefreshMs: 5_000,
  kickProposalTtlMs: 10 * 60_000,
  codexHome: null,
  usageStaleMs: 15 * 60_000,
  // Source: Kevin, 2026-09-28 ("your context limit is 1M tokens") for this deployment's Claude model.
  contextLimits: Object.freeze({ 'claude-opus-5-5': 1_000_000 }),
  compactionSizes: Object.freeze({}),
  compactionIdleMs: 30 * 60_000,
  compactionLimitMs: 3 * 60_000,
  endCheckMs: 8_000,
  endFarewellMs: 5_000,
  closedRoomIdleMs: 5_000,
  compactionHookTimeoutMs: 5_000,
  tuiLayout: 'top',
  tuiPanelWidth: 34,
  tuiPanelBreakpoint: 90,
  tuiComposerMaxRows: 12,
  tuiKeyboardQueryMs: 500,
  tuiMouse: 'on',
  tuiWheelRows: 3,
  tuiCommandHintDistance: 2,
  tuiHistoryLimit: 500,
  tuiCatchUpMaxPages: 50,
  tuiReconnectMinMs: 250,
  tuiReconnectMaxMs: 5_000,
  tuiFailuresBeforeDisconnected: 3,
  activityDetailBytes: 4_096,
  activityWindowItems: 500,
  activityStartBytes: 512 * 1024,
  activityMaxLineBytes: 1024 * 1024,
  activityReadBytes: 4 * 1024 * 1024,
  activityPollMs: 2_000,
  accountsPollMs: 120_000,
  monitorStopGraceMs: 500,
  accountsStaleMs: 15 * 60_000,
  requalifyCheckTimeoutMs: 180_000,
  requalifyLaunchTimeoutMs: 300_000,
  requalifyCleanupTimeoutMs: 60_000,
  requalifyProgressIntervalMs: 15_000,
});

const ENV_KEYS: Record<keyof RoomConfig, string> = {
  workspaceReadBytes: 'ROUNDTABLE_WORKSPACE_READ_BYTES',
  workspaceScanEntries: 'ROUNDTABLE_WORKSPACE_SCAN_ENTRIES',
  workspaceTimeoutMs: 'ROUNDTABLE_WORKSPACE_TIMEOUT_MS',
  workspaceGitMaxBytes: 'ROUNDTABLE_WORKSPACE_GIT_MAX_BYTES',
  workspaceGitCacheMs: 'ROUNDTABLE_WORKSPACE_GIT_CACHE_MS',
  codexStatusTimeoutMs: 'ROUNDTABLE_CODEX_STATUS_TIMEOUT_MS',
  codexStatusMaxBytes: 'ROUNDTABLE_CODEX_STATUS_MAX_BYTES',
  codexCommandLineBudget: 'ROUNDTABLE_CODEX_COMMAND_LINE_BUDGET',
  codexMaxOutputBytes: 'ROUNDTABLE_CODEX_MAX_OUTPUT_BYTES',
  dispatchPollMs: 'ROUNDTABLE_DISPATCH_POLL_MS',
  servicePollMs: 'ROUNDTABLE_SERVICE_POLL_MS',
  sqliteBusyTimeoutMs: 'ROUNDTABLE_SQLITE_BUSY_TIMEOUT_MS',
  codexMaxEnvelopeChars: 'ROUNDTABLE_CODEX_MAX_ENVELOPE_CHARS',
  claudeMaxEnvelopeChars: 'ROUNDTABLE_CLAUDE_MAX_ENVELOPE_CHARS',
  agyRpcTimeoutMs: 'ROUNDTABLE_AGY_RPC_TIMEOUT_MS',
  agyMaxEnvelopeChars: 'ROUNDTABLE_AGY_MAX_ENVELOPE_CHARS',
  agyExecutable: 'ROUNDTABLE_AGY_EXECUTABLE',
  agyCommandLineBudget: 'ROUNDTABLE_AGY_COMMAND_LINE_BUDGET',
  agyMaxOutputBytes: 'ROUNDTABLE_AGY_MAX_OUTPUT_BYTES',
  oversizePreviewChars: 'ROUNDTABLE_OVERSIZE_PREVIEW_CHARS',
  urgentReasonMaxChars: 'ROUNDTABLE_URGENT_REASON_MAX_CHARS',
  serviceStartTimeoutMs: 'ROUNDTABLE_SERVICE_START_TIMEOUT_MS',
  ipcRequestTimeoutMs: 'ROUNDTABLE_IPC_REQUEST_TIMEOUT_MS',
  adapterTimeoutMs: 'ROUNDTABLE_ADAPTER_TIMEOUT_MS',
  readPageSize: 'ROUNDTABLE_READ_PAGE_SIZE',
  inboxPageBytes: 'ROUNDTABLE_INBOX_PAGE_BYTES',
  inboxPartBytes: 'ROUNDTABLE_INBOX_PART_BYTES',
  humanDisplayName: 'ROUNDTABLE_HUMAN_NAME',
  roomRoot: 'ROUNDTABLE_ROOT',
  codexExecutable: 'ROUNDTABLE_CODEX_EXECUTABLE',
  registryLockTimeoutMs: 'ROUNDTABLE_REGISTRY_LOCK_TIMEOUT_MS',
  registryLockPollMs: 'ROUNDTABLE_REGISTRY_LOCK_POLL_MS',
  claudeConfigDir: 'ROUNDTABLE_CLAUDE_CONFIG_DIR',
  claudeSubmitSettleMs: 'ROUNDTABLE_CLAUDE_SUBMIT_SETTLE_MS',
  claudeProcStartTimeoutMs: 'ROUNDTABLE_CLAUDE_PROC_START_TIMEOUT_MS',
  claudeProcStartCacheMs: 'ROUNDTABLE_CLAUDE_PROC_START_CACHE_MS',
  participantRefreshMs: 'ROUNDTABLE_PARTICIPANT_REFRESH_MS',
  kickProposalTtlMs: 'ROUNDTABLE_KICK_PROPOSAL_TTL_MS',
  codexHome: 'ROUNDTABLE_CODEX_HOME',
  usageStaleMs: 'ROUNDTABLE_USAGE_STALE_MS',
  contextLimits: 'ROUNDTABLE_CONTEXT_LIMITS',
  compactionSizes: 'ROUNDTABLE_COMPACTION_SIZES',
  compactionIdleMs: 'ROUNDTABLE_COMPACTION_IDLE_MS',
  compactionLimitMs: 'ROUNDTABLE_COMPACTION_LIMIT_MS',
  endCheckMs: 'ROUNDTABLE_END_CHECK_MS',
  endFarewellMs: 'ROUNDTABLE_END_FAREWELL_MS',
  closedRoomIdleMs: 'ROUNDTABLE_CLOSED_ROOM_IDLE_MS',
  compactionHookTimeoutMs: 'ROUNDTABLE_COMPACTION_HOOK_TIMEOUT_MS',
  tuiLayout: 'ROUNDTABLE_TUI_LAYOUT',
  tuiPanelWidth: 'ROUNDTABLE_TUI_PANEL_WIDTH',
  tuiPanelBreakpoint: 'ROUNDTABLE_TUI_PANEL_BREAKPOINT',
  tuiComposerMaxRows: 'ROUNDTABLE_TUI_COMPOSER_MAX_ROWS',
  tuiKeyboardQueryMs: 'ROUNDTABLE_TUI_KEYBOARD_QUERY_MS',
  tuiMouse: 'ROUNDTABLE_TUI_MOUSE',
  tuiWheelRows: 'ROUNDTABLE_TUI_WHEEL_ROWS',
  tuiCommandHintDistance: 'ROUNDTABLE_TUI_COMMAND_HINT_DISTANCE',
  tuiHistoryLimit: 'ROUNDTABLE_TUI_HISTORY_LIMIT',
  tuiCatchUpMaxPages: 'ROUNDTABLE_TUI_CATCH_UP_MAX_PAGES',
  tuiReconnectMinMs: 'ROUNDTABLE_TUI_RECONNECT_MIN_MS',
  tuiReconnectMaxMs: 'ROUNDTABLE_TUI_RECONNECT_MAX_MS',
  tuiFailuresBeforeDisconnected: 'ROUNDTABLE_TUI_FAILURES_BEFORE_DISCONNECTED',
  activityDetailBytes: 'ROUNDTABLE_ACTIVITY_DETAIL_BYTES',
  activityWindowItems: 'ROUNDTABLE_ACTIVITY_WINDOW_ITEMS',
  activityStartBytes: 'ROUNDTABLE_ACTIVITY_START_BYTES',
  activityMaxLineBytes: 'ROUNDTABLE_ACTIVITY_MAX_LINE_BYTES',
  activityReadBytes: 'ROUNDTABLE_ACTIVITY_READ_BYTES',
  activityPollMs: 'ROUNDTABLE_ACTIVITY_POLL_MS',
  accountsPollMs: 'ROUNDTABLE_ACCOUNTS_POLL_MS',
  monitorStopGraceMs: 'ROUNDTABLE_MONITOR_STOP_GRACE_MS',
  accountsStaleMs: 'ROUNDTABLE_ACCOUNTS_STALE_MS',
  requalifyCheckTimeoutMs: 'ROUNDTABLE_REQUALIFY_CHECK_TIMEOUT_MS',
  requalifyLaunchTimeoutMs: 'ROUNDTABLE_REQUALIFY_LAUNCH_TIMEOUT_MS',
  requalifyCleanupTimeoutMs: 'ROUNDTABLE_REQUALIFY_CLEANUP_TIMEOUT_MS',
  requalifyProgressIntervalMs: 'ROUNDTABLE_REQUALIFY_PROGRESS_INTERVAL_MS',
};

/** Doubling reconnect schedule from min to max (inclusive), e.g. 250, 500, 1000, 2000, 4000, 5000. */
export function backoffSchedule(minMs: number, maxMs: number): number[] {
  const out: number[] = [];
  for (let d = Math.max(1, minMs); d < maxMs; d *= 2) out.push(d);
  out.push(Math.max(minMs, maxMs));
  return out;
}

/** Build the effective config from defaults + environment. Invalid numeric overrides throw (never silently ignored). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): RoomConfig {
  const config: RoomConfig = { ...DEFAULT_CONFIG };
  for (const key of Object.keys(ENV_KEYS) as (keyof RoomConfig)[]) {
    const raw = env[ENV_KEYS[key]];
    if (raw === undefined || raw === '') continue;
    const current = DEFAULT_CONFIG[key];
    if (typeof current === 'number') {
      const n = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${ENV_KEYS[key]} must be a positive decimal integer, got "${raw}"`);
      (config as unknown as Record<string, unknown>)[key] = n;
    } else if (typeof current === 'object' && current !== null) {
      (config as unknown as Record<string, unknown>)[key] = { ...current, ...parseLimits(ENV_KEYS[key], raw) };
    } else {
      (config as unknown as Record<string, unknown>)[key] = raw;
    }
  }
  return config;
}

export const CONFIG_ENV_KEYS: Readonly<Record<keyof RoomConfig, string>> = ENV_KEYS;

/** Parse "model=tokens,model=tokens" (merged over the defaults); malformed entries throw. */
function parseLimits(envName: string, raw: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of raw.split(',').map((p) => p.trim()).filter(Boolean)) {
    const m = /^([A-Za-z0-9._:-]+)=([0-9]+)$/.exec(part);
    const n = m ? Number(m[2]) : Number.NaN;
    if (!m || !Number.isSafeInteger(n) || n <= 0) throw new Error(`${envName} entries must look like model=tokens, got "${part}"`);
    out[m[1]!] = n;
  }
  return out;
}
