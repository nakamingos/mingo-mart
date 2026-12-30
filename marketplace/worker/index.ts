import { onRequest } from '../functions/[[path]].ts';
import { chatHistory } from './chat-history.ts';

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  RELAY_URL?: string;
}

async function siteAsset(request: Request, env: Env, url: URL): Promise<Response> {
  const response = await env.ASSETS.fetch(request);
  if (response.status !== 404 || (request.method !== 'GET' && request.method !== 'HEAD')) return response;

  const mode = request.headers.get('sec-fetch-mode');
  if (mode && mode !== 'navigate') return response;
  // ENS names are part of app routes. Other file extensions should keep the asset response.
  const name = url.pathname.replace(/\/$/, '').split('/').at(-1) ?? '';
  if (name.includes('.') && !name.toLowerCase().endsWith('.eth')) return response;

  return env.ASSETS.fetch(new Request(new URL('/index.html', url), request));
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
    return onRequest({ request, env, next: () => siteAsset(request, env, url) });
  },
};
