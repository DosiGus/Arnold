/**
 * Logins deleted together with their account. The provider ends the session,
 * but an access token already issued stays valid until it expires, and the
 * next call with it would create a new, empty account. Such tokens are
 * refused like any invalid one.
 *
 * In memory, as hashes, for as long as a token can live at most
 * (`DEFAULT_MAX_LIFETIME_SEC`). A restart forgets them; then the worst case
 * is an empty account without any content.
 */
import { deriveActorId } from "./identity.js";
import {
  DEFAULT_CLOCK_TOLERANCE_SEC,
  DEFAULT_MAX_LIFETIME_SEC,
} from "./token-verifier.js";

const KEEP_MS = (DEFAULT_MAX_LIFETIME_SEC + DEFAULT_CLOCK_TOLERANCE_SEC) * 1000;

export class DeletedLogins {
  private readonly until = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) {}

  add(issuer: string, subject: string): void {
    for (const [key, end] of this.until)
      if (end <= this.now()) this.until.delete(key);
    this.until.set(deriveActorId(issuer, subject), this.now() + KEEP_MS);
  }

  /** The deletion did not go through after all. */
  restore(issuer: string, subject: string): void {
    this.until.delete(deriveActorId(issuer, subject));
  }

  has(issuer: string, subject: string): boolean {
    if (this.until.size === 0) return false;
    const end = this.until.get(deriveActorId(issuer, subject));
    return end !== undefined && end > this.now();
  }
}
