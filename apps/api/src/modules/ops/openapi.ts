/**
 * OpenAPI 3 document built from the routes Nest actually registered.
 * Summaries are inferred from the path so a new controller appears here
 * without another decorator pass. Served at GET /openapi.json and GET /docs.
 */

export type HttpRoute = { method: string; path: string };

const PUBLIC = [
  /^GET \/health$/,
  /^GET \/ready$/,
  /^GET \/openapi\.json$/,
  /^GET \/docs$/,
  /^GET \/auth\/nickname$/,
  /^POST \/auth\/(otp\/request|otp\/verify|register\/\w+|login(?:\/\w+)?|password\/\w+|forgot\/\w+|refresh|logout)$/,
  /^GET \/consent\/:id$/,
  /^POST \/consent\//,
  /^GET \/schools$/,
  /^POST \/schools\/licence-requests$/,
  /^GET \/exams$/,
  /^POST \/webhooks\//,
  /^(GET|POST) \/public\/challenges\//,
  /^GET \/r\/:code$/,
  /^GET \/share\//,
];

export function isPublicRoute(method: string, path: string): boolean {
  const id = `${method.toUpperCase()} ${path}`;
  return PUBLIC.some((rx) => rx.test(id));
}

export function listHttpRoutes(instance: { router?: { stack: unknown[] }; _router?: { stack: unknown[] } }): HttpRoute[] {
  const stack = (instance.router ?? instance._router)?.stack ?? [];
  const out: HttpRoute[] = [];
  for (const layer of stack as Array<{ route?: { path: string; methods: Record<string, boolean> } }>) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      out.push({ method: method.toUpperCase(), path: layer.route.path });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

function tagOf(path: string): string {
  const first = path.replace(/^\//, "").split("/")[0] ?? "other";
  if (first === "admin") return "admin";
  if (first === "me") return "me";
  if (first === "public") return "public";
  if (first === "parent") return "parent";
  if (first === "school" || first === "schools") return "school";
  if (first === "teacher" || first === "classes") return "teacher";
  if (first === "billing" || first === "webhooks") return "billing";
  if (first === "sessions") return "sessions";
  if (first === "practice" || first === "questions") return "practice";
  if (first === "reports") return "reports";
  if (first === "auth" || first === "consent") return "auth";
  if (first === "groups" || first === "leaderboards") return "groups";
  if (first === "share-cards" || first === "challenges" || first === "r") return "sharing";
  if (first === "reseller") return "reseller";
  if (first === "health" || first === "ready" || first === "openapi.json" || first === "docs") return "ops";
  return first || "other";
}

function summaryOf(method: string, path: string): string {
  const action =
    method === "GET" ? "Read" : method === "POST" ? "Create or act on" : method === "PUT" || method === "PATCH" ? "Update" : method === "DELETE" ? "Remove" : method;
  return `${action} ${path}`;
}

export function buildOpenApi(routes: HttpRoute[], opts: { server?: string } = {}) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    const path = r.path.startsWith("/") ? r.path : `/${r.path}`;
    const open = isPublicRoute(r.method, path);
    paths[path] ??= {};
    paths[path][r.method.toLowerCase()] = {
      tags: [tagOf(path)],
      summary: summaryOf(r.method, path),
      operationId: `${r.method.toLowerCase()}_${path.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "")}`,
      security: open ? [] : [{ bearer: [] }],
      responses: {
        200: { description: "Success" },
        ...(open ? {} : { 401: { description: "Sign in required" }, 403: { description: "Missing permission" } }),
      },
    };
  }
  return {
    openapi: "3.0.3",
    info: {
      title: "A1 Squad API",
      version: "0.1.0",
      description:
        "REST API for A1 Squad. Authenticated routes take `Authorization: Bearer <access token>`. " +
        "Scores, entitlements and payments are decided on the server. Predicted scores are a range labelled Beta and are not a guarantee.",
    },
    servers: [{ url: opts.server ?? "/", description: "This instance" }],
    paths,
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    },
  };
}

/** A readable HTML index of the spec. No colours — the no-hex rule applies to every file under apps/. */
export function docsHtml(spec: ReturnType<typeof buildOpenApi>): string {
  const groups = new Map<string, string[]>();
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(methods)) {
      const tag = ((op as { tags?: string[] }).tags?.[0] ?? "other") as string;
      const rows = groups.get(tag) ?? [];
      rows.push(`<tr><td>${method.toUpperCase()}</td><td><code>${path}</code></td></tr>`);
      groups.set(tag, rows);
    }
  }
  const body = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([tag, rows]) => `<h2>${tag}</h2><table><thead><tr><th>Method</th><th>Path</th></tr></thead><tbody>${rows.join("")}</tbody></table>`)
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>A1 Squad API</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:52rem;padding:0 1rem;line-height:1.5}
table{width:100%;border-collapse:collapse;margin:0 0 1.5rem}
th,td{text-align:left;padding:.4rem .3rem;border-bottom:1px solid currentColor;border-bottom-color:color-mix(in srgb, currentColor 20%, transparent)}
code{font-size:.9rem}
</style></head>
<body>
<h1>A1 Squad API</h1>
<p>${spec.info.description}</p>
<p>Machine-readable spec: <a href="/openapi.json">/openapi.json</a>. Sign-in routes and webhooks need no token; everything else uses a bearer access token.</p>
${body}
</body></html>`;
}
