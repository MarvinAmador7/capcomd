// What a process that handles an agent's code may do on this Mac: read the system and the folders it is given, write its
// own, and reach at most one port of this machine. Everything else is refused, the user's files and capcomd's own included.
import { existsSync, realpathSync } from "node:fs";

const TOOL = "/usr/bin/sandbox-exec";
/** Without a fence nothing an agent wrote is run. */
export const canFence = () => process.platform === "darwin" && existsSync(TOOL);
const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
export function fence(o: { reads: string[]; writes: string[]; /** The one port it may reach. */ port?: number; /** The folder it may listen in. */ listens?: string }): string[] {
	if (!canFence()) throw new Error("artifacts with live data need a Mac for now; a plain page (page.html) works anywhere");
	const q = (p: string) => JSON.stringify(real(p)), under = (ps: string[]) => ps.map((p) => `(subpath ${q(p)})`).join(" "), self = `(literal ${q(process.execPath)})`;
	return [TOOL, "-p", `(version 1)(allow default)
(deny mach-lookup)(deny mach-register)(deny appleevent-send)(deny signal (target others))
(deny file-read-data)(allow file-read-data (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/private/var/db/dyld") (subpath "/private/var/db/timezone") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom") ${self} ${under([...o.reads, ...o.writes])})
(deny file-write*)(allow file-write* (literal "/dev/null") ${under(o.writes)})
(deny network*)${o.port ? `(allow network-outbound (remote ip "localhost:${o.port}"))` : ""}${o.listens ? `(allow network-bind (subpath ${q(o.listens)}))(allow network-inbound (subpath ${q(o.listens)}))` : ""}
(deny process-fork)(deny process-exec*)(allow process-exec* ${self})`];
}
