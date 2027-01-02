export function standIn(key: string): string;
export interface Filled {
	method: string; url: URL; headers: Record<string, string>; body: string | undefined; changes: boolean; keys: string[];
	place(x: { url: URL; headers: Record<string, string> }): { url: URL; headers: Record<string, string> };
	clean(text: string): string;
}
export function filled(w: { method?: unknown; url?: unknown; headers?: unknown; body?: unknown }, needs: string[], may: (key: string, changes: boolean) => { name: string; sites: string[]; value: string }, held?: Array<{ name: string; value: string }>): Filled;
