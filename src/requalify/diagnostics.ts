import { redactText } from '../observer/activity-text.js';

/** Discard the whole diagnostic when it looks like a credential assignment or raw daemon frame.
 * Values may contain quotes, whitespace and nested objects. Don't try to locate the end of a secret.
 */
export function safeText(value: string): string {
  if (/(?:token|password|passwd|secret|api[_-]?key|authorization|cookie|credential|(?:private|session)[_-]?key)["']?(?:\s*[:=]|\s+)|["'](?:jsonrpc|params|result|method|error|data|code|message)["']\s*:/i.test(value.replace(/\\/g, '')))
    return '[redacted]';
  if (/:\/\/[^\s/]*@/.test(value)) return '[redacted]';
  return redactText(value).replace(/\b[0-9a-f]{32}\b/gi, '[redacted]');
}
