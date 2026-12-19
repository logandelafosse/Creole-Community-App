import { appleConfig } from '../_shared/apple.ts';
import type { RpcCall } from '../_shared/db.ts';
import { makeLogger } from '../_shared/log.ts';
import { serve } from '../_shared/serve.ts';
import { callerDeps, denoEnv, serviceClient } from '../_shared/service.ts';
import {
  appleTokens,
  type GetUser,
  type ListFiles,
  makeAdapter,
  makeAppleRevoker,
  PAGE,
  type RemoveFiles,
} from './adapter.ts';
import { spec } from './handler.ts';

serve(spec, () => {
  const client = serviceClient(denoEnv);
  const log = makeLogger(spec.name);
  // Untyped call: the api types live in packages/kernel, which Deno doesn't load.
  const rpc = client as unknown as { rpc: RpcCall };
  const call: RpcCall = (fn, args) => rpc.rpc(fn, args);
  const list: ListFiles = (bucket, prefix, offset) =>
    client.storage.from(bucket).list(prefix, { limit: PAGE, offset });
  const remove: RemoveFiles = (bucket, files) => client.storage.from(bucket).remove(files);
  const getUser: GetUser = (id) => client.auth.admin.getUserById(id);
  return {
    callers: callerDeps(denoEnv, client),
    adapter: makeAdapter(
      call,
      list,
      remove,
      makeAppleRevoker(getUser, log, appleTokens(call, appleConfig(denoEnv), fetch)),
      log,
    ),
    log,
  };
});
