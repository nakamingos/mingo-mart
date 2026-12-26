/**
 * Passes chat history through to XMTP's history server. A chat inbox's older messages reach its new
 * devices through that server: one device leaves them there, encrypted, for the new one to fetch.
 *
 * XMTP's own (Dec 2026) is a version from mid-2024 (github.com/xmtp/xmtp-message-history-server,
 * before 39423ef), which its SDKs no longer work with:
 * - It turns down uploads from web pages, answering the browser's CORS check with a 405. This
 *   answers it.
 * - It wants a file's HMAC to fetch it, made with any key, sent along. Only whoever has the file can
 *   make it, so this makes it at the upload and puts it in the file's name: <id>.<hmac>.
 * Newer versions do neither, and work through this too.
 *
 * Only these two requests go through, from any site: the devices of an inbox can be on others.
 */
const HISTORY_SERVER = 'https://message-history.production.ephemera.network';

export const CHAT_HISTORY_PATH = '/xmtp-history';

const FILE = /^\/files\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\.([0-9a-f]{64}))?$/i;

const FILE_TRIES = 8;

/** Not a secret: the server only checks that the file is the one the HMAC was made of */
const SIGNING_KEY = 'mingomart.net';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-max-age': '86400',
};

/** The answer to a chat history request; null if it isn't one */
export async function chatHistory(request: Request): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(`${CHAT_HISTORY_PATH}/`)) return null;

  const path = pathname.slice(CHAT_HISTORY_PATH.length);
  const file = FILE.exec(path);
  const method = path === '/upload' ? 'POST' : file ? 'GET' : null;
  if (!method) return answer('Not found', 404);
  if (request.method === 'OPTIONS') return answer(null, 204);
  if (request.method !== method) return answer('Method not allowed', 405);

  try {
    // Without the visitor's own headers
    if (file) {
      const [, id, hmac] = file;
      const headers: Record<string, string> = hmac ? { 'X-HMAC': hmac, 'X-SIGNING-KEY': SIGNING_KEY } : {};
      // It's more than one server, and some say 404 for a file another has
      for (let tries = 1; ; tries++) {
        const { body, status } = await fetch(`${HISTORY_SERVER}/files/${id}`, { headers });
        if (status !== 404 || tries === FILE_TRIES) return answer(body, status);
        await body?.cancel();
      }
    }
    const archive = await request.arrayBuffer();
    const upload = await fetch(`${HISTORY_SERVER}/upload`, { method, body: archive });
    const id = await upload.text();
    return answer(upload.ok ? `${id}.${await hmacOf(archive)}` : id, upload.status);
  } catch {
    return answer('XMTP\'s history server can\'t be reached', 502);
  }
}

async function hmacOf(data: ArrayBuffer): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SIGNING_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
  return [...hmac].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function answer(body: BodyInit | null, status: number): Response {
  return new Response(body, { status, headers: { ...CORS, 'cache-control': 'no-store', 'content-type': 'application/octet-stream' } });
}
