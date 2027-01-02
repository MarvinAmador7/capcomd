// Loaded into a daemon that uses the stand-in: pages' addresses go to it instead of the internet.
const to = process.env.CAPCOMD_TEST_CLOUDFLARE, real = globalThis.fetch;
if (to && /^http:\/\/127\.0\.0\.1:\d+$/.test(to)) globalThis.fetch = (async (i: any, o?: any) => {
	const r = new Request(i, o), u = new URL(r.url);
	if (!u.hostname.endsWith(".workers.dev")) return real(i, o);
	const h = new Headers(r.headers); h.set("x-stand-in-host", u.hostname);
	return real(`${to}${u.pathname}${u.search}`, { method: r.method, headers: h, redirect: "manual", signal: r.signal, ...(r.body ? { body: await r.arrayBuffer() } : {}) });
}) as typeof fetch;
export {};
