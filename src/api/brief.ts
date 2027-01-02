// Agent.brief: what an agent was asked to do, as formatted text. The app lists agents often and a task never changes,
// so each is parsed once.
import type { BlockNode } from "../../packages/agent-thread/src/index";
import { readable } from "./skills";

const MAX = 16 * 1024, KEPT = 500;
const parsed = new Map<string, BlockNode[]>();

export function briefOf(task: string): { brief?: BlockNode[] } {
	if (!task.trim() || task.length > MAX) return {};
	let brief = parsed.get(task);
	if (!brief) {
		brief = readable(task);
		if (parsed.size >= KEPT) parsed.delete(parsed.keys().next().value!);
		parsed.set(task, brief);
	}
	return { brief };
}
