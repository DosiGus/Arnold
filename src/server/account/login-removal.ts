/**
 * Deletes the login itself (WorkOS user with the e-mail address) when an
 * account is deleted. Arnold's own rows go by cascade; this is the part that
 * lives with the login provider.
 *
 * Optional on purpose: without a key the server runs, /health says
 * `login_deletion: off`, and the deletion card tells the user that the login
 * stays. A malformed key stops the start.
 */
import { createHash } from "node:crypto";

export interface LoginRemoval {
  /**
   * Resolves only when the login is gone for certain; throws
   * {@link LoginRemovalError} otherwise.
   */
  remove(subject: string): Promise<void>;
}

/** Why the provider did not confirm the deletion. For the log, no user data. */
export type LoginRemovalFailure =
  | "subject_unsupported"
  | "not_found"
  | "unauthorized"
  | "rate_limited"
  | "rejected"
  | "unreachable";

export class LoginRemovalError extends Error {
  readonly code = "LOGIN_REMOVAL_FAILED" as const;
  /** Label for the structured log (`describeErrorForLog`). */
  readonly type: string;
  constructor(readonly reason: LoginRemovalFailure) {
    super(
      "Dein Login ließ sich gerade nicht löschen. Deshalb wurde nichts gelöscht. Bitte versuch es später noch einmal.",
    );
    this.name = "LoginRemovalError";
    this.type = `login_removal_${reason}`;
  }
}

const WORKOS_USERS = "https://api.workos.com/user_management/users/";
const ATTEMPTS = 2;

export class WorkosLoginRemoval implements LoginRemoval {
  /**
   * Logins a deletion was sent for without a clear answer, or whose account
   * rows could not be deleted afterwards. Only for these does "not found"
   * mean "already deleted". Hashed, in memory.
   */
  private readonly attempted = new Set<string>();

  constructor(
    private readonly options: {
      apiKey: string;
      fetch?: typeof fetch;
      timeoutMs?: number;
    },
  ) {}

  async remove(subject: string): Promise<void> {
    // The id becomes part of the address: nothing but a WorkOS user id.
    if (!/^user_[A-Za-z0-9]{1,64}$/.test(subject))
      throw new LoginRemovalError("subject_unsupported");
    const mark = createHash("sha256").update(subject).digest("base64url");
    let failure: LoginRemovalFailure = "unreachable";
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const status = await this.send(subject);
      if (status !== null && status >= 200 && status < 300) {
        this.attempted.add(mark);
        return;
      }
      if (status === 404) {
        if (this.attempted.has(mark)) return;
        // The caller just proved this login with a valid token. A provider
        // that does not know it is most likely a key of another environment
        // (staging, production): never report that as deleted.
        throw new LoginRemovalError("not_found");
      }
      if (status === 401 || status === 403)
        throw new LoginRemovalError("unauthorized");
      if (status === 429) throw new LoginRemovalError("rate_limited");
      if (status !== null && status < 500)
        throw new LoginRemovalError("rejected");
      // Timeout or 5xx: it may have been deleted all the same.
      this.attempted.add(mark);
      failure = "unreachable";
    }
    throw new LoginRemovalError(failure);
  }

  /** The HTTP status, or null when no answer came. Reads no body. */
  private async send(subject: string): Promise<number | null> {
    try {
      const response = await (this.options.fetch ?? fetch)(
        `${WORKOS_USERS}${subject}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${this.options.apiKey}` },
          redirect: "error",
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 5_000),
        },
      );
      await response.body?.cancel().catch(() => {});
      return response.status;
    } catch {
      return null;
    }
  }
}

/** From WORKOS_API_KEY; undefined without it, a malformed key stops the start. */
export function loginRemovalFrom(
  env: NodeJS.ProcessEnv,
): LoginRemoval | undefined {
  const key = env.WORKOS_API_KEY;
  if (key === undefined || key === "") return undefined;
  if (!/^sk_[A-Za-z0-9_]{8,256}$/.test(key))
    throw new Error(
      "WORKOS_API_KEY muss der geheime Schlüssel aus dem WorkOS-Dashboard sein (beginnt mit sk_), ohne Leerzeichen oder Zeilenumbruch.",
    );
  return new WorkosLoginRemoval({ apiKey: key });
}
