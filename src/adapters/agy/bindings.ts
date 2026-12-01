// agy delivery handoffs (ADR-0023), held in the room service's memory only (invariant 6): a service restart or an
// agy relaunch loses them, and the participant shows `rebind_needed` until its agent runs `roundtable join` again.
import { inspect } from 'node:util';
import type { AgyEndpoint } from './language-server.js';

/** One agy session's handoff. The token is private; serialising or inspecting this never shows it. */
export class AgyBinding {
  readonly #token: string;
  constructor(
    readonly address: string,
    token: string,
    readonly version: string,
  ) {
    this.#token = token;
  }
  /** The endpoint to call. Never log or return it: it carries the token. */
  get endpoint(): AgyEndpoint {
    return { address: this.address, token: this.#token };
  }
  toJSON(): unknown {
    return { address: this.address, version: this.version, token: '[in memory only]' };
  }
  [inspect.custom](): string {
    return `AgyBinding(${this.address}, ${this.version}, token in memory only)`;
  }
}

/** Handoffs by conversation id (the delivery target), not by participant name, so a rename keeps them. */
export class AgyBindings {
  readonly #byConversation = new Map<string, AgyBinding>();
  get(conversationId: string): AgyBinding | undefined {
    return this.#byConversation.get(conversationId.toLowerCase());
  }
  set(conversationId: string, binding: AgyBinding): void {
    this.#byConversation.set(conversationId.toLowerCase(), binding);
  }
  delete(conversationId: string): void {
    this.#byConversation.delete(conversationId.toLowerCase());
  }
  toJSON(): unknown {
    return '[agy handoffs: in memory only]';
  }
  [inspect.custom](): string {
    return `AgyBindings(${this.#byConversation.size} in memory)`;
  }
}
