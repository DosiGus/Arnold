/**
 * Reads of one request, fetched once.
 *
 * One tool call asks for the same rows several times: the setup gate, the
 * service and the presenter each read the user's data on their own, and in
 * production every read is a network trip to the database. Inside
 * `withRequestReads` the raw rows of a read are kept for the rest of that one
 * request and handed to the next reader, who parses them afresh (no shared
 * objects). Any write in the request drops all of them, whoever wrote, so
 * nothing read after a write is older than the write.
 *
 * Nothing outlives the request, and nothing is shared between requests or
 * users: the scope is the async context of one call, the key is the store or
 * repository instance of that one user. Reads inside a write transaction
 * (`tx.read()`, row locks) never come from here.
 */
import { AsyncLocalStorage } from "node:async_hooks";

type Reads = Map<object, Map<string, Promise<unknown>>>;

const scope = new AsyncLocalStorage<Reads>();

/** Runs one request; reads inside it may be shared. */
export function withRequestReads<T>(action: () => T): T {
  return scope.run(new Map(), action);
}

/**
 * The rows for `key` of `owner`: fetched once per request, straight from
 * `fetch` outside of a request. A failed fetch is not kept.
 */
export function readOncePerRequest<T>(
  owner: object,
  key: string,
  fetch: () => Promise<T>,
): Promise<T> {
  const reads = scope.getStore();
  if (!reads) return fetch();
  let own = reads.get(owner);
  if (!own) reads.set(owner, (own = new Map()));
  const known = own.get(key) as Promise<T> | undefined;
  if (known) return known;
  const pending = fetch();
  own.set(key, pending);
  pending.catch(() => {
    if (own.get(key) === pending) own.delete(key);
  });
  return pending;
}

/**
 * Forgets everything this request read; called around every write. All of it,
 * not only the writer's own rows: a setup write and the dataset it leads to
 * live in different stores.
 */
export function forgetRequestReads(): void {
  scope.getStore()?.clear();
}
