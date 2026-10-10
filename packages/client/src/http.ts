/**
 * Small fetch wrapper used by every A1 Squad front end.
 *
 *  - Sends the access token; on a 401 it refreshes ONCE (shared by all
 *    requests that fail at the same moment) and retries the request.
 *  - Turns every failure into an `ApiError` with the server's machine code,
 *    a student-safe message, and any extra fields (e.g. `resetsAt`).
 *  - Network failures become `ApiError` with `status = 0` and
 *    `code = "network"` so callers can queue and retry.
 *
 * It needs only `fetch`, so it runs in React Native, browsers and Node.
 */

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

/** Where tokens live. The app supplies secure storage; tests use memory. */
export interface TokenStore {
  get(): Promise<Tokens | null> | Tokens | null;
  set(tokens: Tokens | null): Promise<void> | void;
}

export class MemoryTokenStore implements TokenStore {
  private tokens: Tokens | null = null;
  get() {
    return this.tokens;
  }
  set(tokens: Tokens | null) {
    this.tokens = tokens;
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
  get isNetwork() {
    return this.status === 0;
  }
  get isAuth() {
    return this.status === 401;
  }
}

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface HttpOptions {
  baseUrl: string;
  tokens?: TokenStore;
  fetch?: FetchLike;
  /** Called when the refresh token no longer works: send the user to sign-in. */
  onSignedOut?: () => void;
  /** Sent as the `device` label on sign-in. */
  device?: string;
}

export type Query = Record<string, string | number | boolean | undefined | null | string[]>;

export interface Http {
  get<T>(path: string, query?: Query): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  put<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  delete<T>(path: string, query?: Query): Promise<T>;
  /** A file download (PDF, SVG): returns the bytes and the content type. */
  download(path: string, query?: Query): Promise<{ bytes: ArrayBuffer; contentType: string }>;
  setTokens(tokens: Tokens | null): Promise<void>;
  tokens(): Promise<Tokens | null>;
  readonly baseUrl: string;
  readonly device: string | undefined;
}

export function createHttp(opts: HttpOptions): Http {
  const store = opts.tokens ?? new MemoryTokenStore();
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init) as ReturnType<FetchLike>);
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  let refreshing: Promise<boolean> | null = null;

  const url = (path: string, query?: Query) => {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined || v === null || v === "") continue;
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(Array.isArray(v) ? v.join(",") : String(v))}`);
    }
    return baseUrl + path + (parts.length ? `?${parts.join("&")}` : "");
  };

  async function send(method: string, path: string, body: unknown, query: Query | undefined, auth: boolean) {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth) {
      const t = await store.get();
      if (t) headers.Authorization = `Bearer ${t.accessToken}`;
    }
    try {
      return await doFetch(url(path, query), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new ApiError(0, "network", "You appear to be offline. Check your connection and try again.");
    }
  }

  async function refresh(): Promise<boolean> {
    refreshing ??= (async () => {
      const t = await store.get();
      if (!t) return false;
      try {
        const res = await send("POST", "/auth/refresh", { refreshToken: t.refreshToken }, undefined, false);
        if (!res.ok) {
          await store.set(null);
          opts.onSignedOut?.();
          return false;
        }
        const data = (await res.json()) as { session: Tokens };
        await store.set({ accessToken: data.session.accessToken, refreshToken: data.session.refreshToken });
        return true;
      } catch (e) {
        // a dropped connection is not a sign-out: keep the tokens and let the caller retry later
        if (e instanceof ApiError && e.isNetwork) throw e;
        return false;
      }
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function toError(res: Awaited<ReturnType<FetchLike>>): Promise<ApiError> {
    let body: Record<string, unknown> = {};
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
    const { error, message, ...rest } = body;
    const code = typeof error === "string" ? error : res.status === 401 ? "unauthorized" : "error";
    const text = typeof message === "string" && message ? message : typeof message === "undefined" && Array.isArray(rest.issues) ? "Please check what you entered and try again." : "Something went wrong. Please try again.";
    return new ApiError(res.status, code, text, rest);
  }

  async function call(method: string, path: string, body?: unknown, query?: Query, retried = false): Promise<Awaited<ReturnType<FetchLike>>> {
    const res = await send(method, path, body, query, true);
    if (res.status === 401 && !retried && !path.startsWith("/auth/")) {
      if (await refresh()) return call(method, path, body, query, true);
    }
    if (!res.ok) throw await toError(res);
    return res;
  }

  async function json<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
    const res = await call(method, path, body, query);
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  return {
    baseUrl,
    device: opts.device,
    get: (path, query) => json("GET", path, undefined, query),
    post: (path, body) => json("POST", path, body ?? {}),
    put: (path, body) => json("PUT", path, body ?? {}),
    patch: (path, body) => json("PATCH", path, body ?? {}),
    delete: (path, query) => json("DELETE", path, undefined, query),
    async download(path, query) {
      const res = await call("GET", path, undefined, query);
      return { bytes: await res.arrayBuffer(), contentType: res.headers.get("content-type") ?? "application/octet-stream" };
    },
    async setTokens(t) {
      await store.set(t);
    },
    async tokens() {
      return store.get();
    },
  };
}
