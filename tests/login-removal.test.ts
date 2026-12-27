/** Deleting the login at WorkOS: only a certain answer counts as deleted. */
import { describe, expect, it, vi } from "vitest";
import {
  LoginRemovalError,
  loginRemovalFrom,
  WorkosLoginRemoval,
} from "../src/server/account/login-removal";
import { DeletedLogins } from "../src/server/auth/deleted-logins";
import { describeErrorForLog } from "../src/server/tool-log";

const SUBJECT = "user_01TESTTESTTESTTESTTESTTEST";
const KEY = "sk_test_invented0000";

/** A WorkOS that answers with these statuses in turn; null = no answer. */
function workos(...answers: (number | null)[]) {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    const status = answers.shift();
    if (status === undefined) throw new Error("unexpected call");
    if (status === null) throw new TypeError("fetch failed");
    return new Response(status === 204 ? null : "{}", { status });
  });
  return {
    fetchMock,
    removal: new WorkosLoginRemoval({ apiKey: KEY, fetch: fetchMock }),
  };
}
const reasonOf = (work: Promise<void>) =>
  work.then(
    () => "deleted",
    (error: LoginRemovalError) => error.reason,
  );

describe("WorkOS login removal", () => {
  it("deletes exactly this user with the key in the header", async () => {
    const { removal, fetchMock } = workos(204);
    await removal.remove(SUBJECT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://api.workos.com/user_management/users/${SUBJECT}`);
    expect(init).toMatchObject({
      method: "DELETE",
      headers: { Authorization: `Bearer ${KEY}` },
      redirect: "error",
    });
  });

  it("does not take an unknown login for a deleted one (key of another environment)", async () => {
    const { removal } = workos(404);
    expect(await reasonOf(removal.remove(SUBJECT))).toBe("not_found");
  });

  it("tries once more without an answer and then accepts that it is gone", async () => {
    const { removal, fetchMock } = workos(null, 404);
    expect(await reasonOf(removal.remove(SUBJECT))).toBe("deleted");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("accepts a repeated deletion after the first one went through", async () => {
    const { removal } = workos(200, 404);
    await removal.remove(SUBJECT);
    expect(await reasonOf(removal.remove(SUBJECT))).toBe("deleted");
  });

  it.each([
    [[401], "unauthorized"],
    [[403], "unauthorized"],
    [[429], "rate_limited"],
    [[400], "rejected"],
    [[500, 503], "unreachable"],
    [[null, null], "unreachable"],
  ])("fails on %j as %s", async (answers, reason) => {
    const { removal } = workos(...answers);
    expect(await reasonOf(removal.remove(SUBJECT))).toBe(reason);
  });

  it("never puts anything but a WorkOS user id into the address", async () => {
    const { removal, fetchMock } = workos();
    for (const subject of ["", "client_01ABC", "user_a/../b", "user_a?x=1"])
      expect(await reasonOf(removal.remove(subject))).toBe(
        "subject_unsupported",
      );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("logs a reason without the login or the key", () => {
    const line = JSON.stringify(
      describeErrorForLog(new LoginRemovalError("not_found")),
    );
    expect(line).toBe('{"type":"login_removal_not_found"}');
  });
});

describe("WORKOS_API_KEY", () => {
  it("is optional, but a malformed one stops the start", () => {
    expect(loginRemovalFrom({})).toBeUndefined();
    expect(loginRemovalFrom({ WORKOS_API_KEY: "" })).toBeUndefined();
    expect(loginRemovalFrom({ WORKOS_API_KEY: KEY })).toBeInstanceOf(
      WorkosLoginRemoval,
    );
    for (const bad of ["client_123456789", `${KEY}\n`, `"${KEY}"`])
      expect(() => loginRemovalFrom({ WORKOS_API_KEY: bad })).toThrow(
        /WORKOS_API_KEY/,
      );
  });
});

describe("deleted logins", () => {
  it("are refused as long as a token can live, others never", () => {
    let now = 0;
    const deleted = new DeletedLogins(() => now);
    deleted.add("iss", "a");
    expect(deleted.has("iss", "a")).toBe(true);
    expect(deleted.has("iss", "b")).toBe(false);
    expect(deleted.has("other", "a")).toBe(false);
    now = 24 * 60 * 60 * 1000;
    expect(deleted.has("iss", "a")).toBe(true);
    now += 61_000;
    expect(deleted.has("iss", "a")).toBe(false);
    deleted.add("iss", "b");
    deleted.restore("iss", "b");
    expect(deleted.has("iss", "b")).toBe(false);
  });
});
