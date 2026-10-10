import { Api, createApi } from "./api";
import { HttpOptions, createHttp } from "./http";

export * from "./api";
export * from "./autosave";
export * from "./http";

/** One call to get a ready client: `const api = createClient({ baseUrl, tokens })`. */
export function createClient(opts: HttpOptions): Api {
  return createApi(createHttp(opts));
}
