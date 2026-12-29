// `--file` of `capcomd run` and `capcomd send`: a path here, or the id of a file the daemon already keeps.
import { resolve } from "node:path";
import { FILE_ID, FileRefused, putPath, resolveFiles, type SentFile } from "../files/store";
import { RelayError } from "../core/errors";

export async function filesArg(given: string[] | undefined): Promise<SentFile[]> {
  if (!given?.length) return [];
  try {
    const ids: string[] = [];
    for (const f of given) ids.push(FILE_ID.test(f) ? f : (await putPath(resolve(f))).id);
    const r = resolveFiles(ids);
    if ("error" in r) throw new RelayError("usage", r.error, "Pass a path with --file.");
    return r.files;
  } catch (e) {
    if (e instanceof FileRefused) throw new RelayError("usage", `--file: ${e.message}`, "Pass a file of at most 100 MB, or a folder.");
    throw e;
  }
}
