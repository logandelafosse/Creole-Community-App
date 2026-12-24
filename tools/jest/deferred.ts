// Test helper for async UI: a promise you resolve or reject when the test
// says so. Use it to make a request finish late, twice, out of order, or after
// the screen closed or the account changed:
//
//   const first = deferred<Result<Post>>();
//   client.rpc.mockReturnValueOnce(first.promise);
//   ... unmount, sign out, or start a newer request ...
//   await act(() => first.resolve(ok(post)));
//   expect(...).toBe(...); // the late result changed nothing
//
// After an unmount nothing renders again, so the screen and result.current can't show a late
// result. Use watchGate() from ./watchGate there; the tests/no-assert-after-unmount lint rule
// refuses the rest.
//
// The cases every hook or screen with a request should test are listed in
// docs/testing.md ("Requests that finish late").
export type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => Promise<void>;
  reject: (error: unknown) => Promise<void>;
};

export function deferred<T>(): Deferred<T> {
  let res!: (value: T) => void;
  let rej!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    res = resolve;
    rej = reject;
  });
  // Resolving returns a promise that settles after pending callbacks run.
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));
  return {
    promise,
    resolve: (value) => {
      res(value);
      return flush();
    },
    reject: (error) => {
      rej(error);
      return flush();
    },
  };
}
