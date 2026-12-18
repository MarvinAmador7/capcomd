import { normalizeRemote } from "./config";
import { hostGit } from "./host-git";

export type CommitIdentity = { name: string; email: string };
const valid = (s: string | undefined): s is string => !!s?.trim() && !/[<>\x00-\x1f\x7f]/.test(s);

/** Resolve only from operator input or the matching project's local Git configuration.
 * Never consult a worker branch, includes, or the daemon's own checkout. */
export async function projectIdentity(cwd: string, remote: string): Promise<CommitIdentity | null> {
  const g = hostGit(cwd);
  const get = async (key: string) => {
    const r = await g.run(["config", "--local", "--no-includes", "--get", key]);
    return r.code === 0 ? r.stdout.trim() : "";
  };
  if (!remote || normalizeRemote(await get("remote.origin.url")) !== normalizeRemote(remote)) return null;
  const [name, email] = await Promise.all([get("user.name"), get("user.email")]);
  return valid(name) && valid(email) ? { name, email } : null;
}

export function identityOf(source?: Record<string, string>): CommitIdentity | undefined {
  const name = source?.CAPCOMD_COMMIT_NAME, email = source?.CAPCOMD_COMMIT_EMAIL;
  if (valid(name) && valid(email)) return { name, email };
}

export function writerEnv(identity?: CommitIdentity): Record<string, string> {
  if (!identity) return {};
  return {
    GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email,
  };
}
