import { onRequest } from '../functions/[[path]].ts';
import { chatHistory } from './chat-history.ts';

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  RELAY_URL?: string;
}

/** Reuse the Pages preview/crawler policy while the old site remains available. */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const history = await chatHistory(request);
    if (history) return history;

    const url = new URL(request.url);
    if (url.hostname === 'www.mingomart.net') {
      url.hostname = 'mingomart.net';
      url.protocol = 'https:';
      url.port = '';
      return Response.redirect(url.toString(), 308);
    }
    return onRequest({ request, env, next: () => env.ASSETS.fetch(request) });
  },
};
