import { onRequest } from '../functions/[[path]].ts';

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  RELAY_URL?: string;
}

/** Reuse the Pages preview/crawler policy while the old site remains available. */
export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return onRequest({ request, env, next: () => env.ASSETS.fetch(request) });
  },
};
