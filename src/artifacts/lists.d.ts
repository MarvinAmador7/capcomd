export type Row = Record<string, unknown> & { id: string; at: string; by: string | null; editedAt?: string; editedBy?: string };
export interface Act { at: string; by: string; action: string; input: unknown; error: string | null }
export type Entry = ["kv" | "rows" | "acts", Record<string, any>];
export interface Lists {
	do(method: string, by: string, args: unknown[]): unknown;
	names(): Array<{ list: string; rows: number }>;
	total(): number;
	clear(whole?: boolean): void;
	dump(after?: string | null): { entries: Entry[]; next: string | null };
	load(entries: Entry[]): void;
	replace(entries: Entry[]): void;
	did(a: { by: string; action: string; input: unknown; error?: string | null }): void;
	acts(limit?: number): Act[];
}
export const MOST: { row: number; page: number; add: number; bytes: number };
export function lists(o: { sql: (q: string, ...values: any[]) => any[]; size: () => number; together: <T>(fn: () => T) => T }): Lists;
