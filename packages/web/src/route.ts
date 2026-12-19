/**
 * The SPA's screens are a hash, not a router (v1-spec.md §7.1):
 * `#/` lists projects, `#/p/<name>` one project's files and memories,
 * `#/p/<name>/f/<id>` a file's grid, and `#/tms` the account's memories
 * (§7.5). Anything else is the project list — a stale or hand-typed
 * link lands somewhere, never on a blank page. A vendor's job (backlog
 * #52) is `#/jobs/<tenant>/<assignment>`: the tenant is part of the
 * address because a job lives on that tenant's roster. The money screens (backlog
 * #113) are `#/payables`, the owner's pay run, and `#/payments`, a vendor's own
 * record; each account sees only its own, whatever a hand-typed link says.
 * `#/statements` lists the owner's statements of locked payables and issues one, and
 * `#/statements/<id>` is one of them, printable (issue #158).
 * `#/vendors` is the owner's roster and invitations, and `#/invite/<token>` the
 * page a vendor's invitation link opens (backlog #111). `#/audit` is an admin's activity log (backlog #211), `#/ai-spend` an admin's AI spend (issue #150), `#/margins` an admin's margin report (issue #154), `#/staff` an admin's staff
 * list and `#/join/<token>` the page a staff link opens (backlog #210). The two link
 * pages are the only screens reached without a session. `#/account` is the signed-in
 * account's own settings: its linked sign-ins and, for an admin, the tenant's single sign-on
 * policy (issue #317). `#/connect?<request>` is the page a chat host sends a browser to, to ask
 * the signed-in person whether it may connect (backlog #381); it needs a session, so the login
 * screen comes first and the request waits in the address.
 */

import { parseConnectRequest, type ConnectRequest } from './connect.js';

export type Route =
  | { readonly screen: 'projects' }
  | { readonly screen: 'tms' }
  | { readonly screen: 'payables' }
  | { readonly screen: 'payments' }
  | { readonly screen: 'statements' }
  | { readonly screen: 'statement'; readonly id: number }
  | { readonly screen: 'vendors' }
  | { readonly screen: 'staff' }
  | { readonly screen: 'audit' }
  | { readonly screen: 'ai-spend' }
  | { readonly screen: 'margins' }
  | { readonly screen: 'account' }
  | { readonly screen: 'connect'; readonly request: ConnectRequest }
  | { readonly screen: 'join'; readonly token: string }
  | { readonly screen: 'invite'; readonly token: string }
  | { readonly screen: 'job'; readonly tenantId: number; readonly id: number }
  | { readonly screen: 'project'; readonly project: string }
  | { readonly screen: 'offer'; readonly project: string }
  | { readonly screen: 'grid'; readonly project: string; readonly fileId: number };

const HOME: Route = { screen: 'projects' };

/** What `generateSessionToken` makes: base64url, 43 characters; the bounds are loose. */
const INVITE_TOKEN = /^[A-Za-z0-9_-]{20,200}$/;

/** Whether a text has the shape of an invitation link's token. */
export const isInviteToken = (text: string): boolean => INVITE_TOKEN.test(text);

const CONNECT = /^#\/?connect\?(.*)$/s;

export function parseRoute(hash: string): Route {
  // The one screen with a query: read before the hash is split on its slashes, which a
  // redirect address is full of.
  const connect = CONNECT.exec(hash);
  if (connect) {
    const request = parseConnectRequest(connect[1]!);
    return request === null ? HOME : { screen: 'connect', request };
  }
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts.length === 1 && parts[0] === 'tms') return { screen: 'tms' };
  if (parts.length === 1 && parts[0] === 'payables') return { screen: 'payables' };
  if (parts.length === 1 && parts[0] === 'payments') return { screen: 'payments' };
  if (parts.length === 1 && parts[0] === 'statements') return { screen: 'statements' };
  if (parts.length === 2 && parts[0] === 'statements') {
    return /^[1-9]\d{0,14}$/.test(parts[1]!)
      ? { screen: 'statement', id: Number(parts[1]) }
      : HOME;
  }
  if (parts.length === 1 && parts[0] === 'vendors') return { screen: 'vendors' };
  if (parts.length === 1 && parts[0] === 'staff') return { screen: 'staff' };
  if (parts.length === 1 && parts[0] === 'audit') return { screen: 'audit' };
  if (parts.length === 1 && parts[0] === 'ai-spend') return { screen: 'ai-spend' };
  if (parts.length === 1 && parts[0] === 'margins') return { screen: 'margins' };
  if (parts.length === 1 && parts[0] === 'account') return { screen: 'account' };
  if (parts.length === 2 && parts[0] === 'join') {
    // A staff link, like a vendor's, lives in the fragment and is never sent to a server.
    return INVITE_TOKEN.test(parts[1]!) ? { screen: 'join', token: parts[1]! } : HOME;
  }
  if (parts.length === 2 && parts[0] === 'invite') {
    // The token lives in the fragment, which a browser never sends to a server.
    return INVITE_TOKEN.test(parts[1]!) ? { screen: 'invite', token: parts[1]! } : HOME;
  }
  if (parts.length === 3 && parts[0] === 'jobs') {
    const [, tenant, id] = parts;
    if (/^[1-9]\d{0,14}$/.test(tenant!) && /^[1-9]\d{0,14}$/.test(id!)) {
      return { screen: 'job', tenantId: Number(tenant), id: Number(id) };
    }
    return HOME;
  }
  if (parts[0] !== 'p' || parts[1] === undefined) return HOME;
  let project: string;
  try {
    project = decodeURIComponent(parts[1]);
  } catch {
    return HOME;
  }
  if (parts.length === 2) return { screen: 'project', project };
  if (parts.length === 3 && parts[2] === 'offer') return { screen: 'offer', project };
  if (parts.length === 4 && parts[2] === 'f' && /^[1-9]\d*$/.test(parts[3]!)) {
    return { screen: 'grid', project, fileId: Number(parts[3]) };
  }
  return HOME;
}

export function formatRoute(route: Route): string {
  switch (route.screen) {
    case 'projects':
      return '#/';
    case 'tms':
      return '#/tms';
    case 'payables':
      return '#/payables';
    case 'payments':
      return '#/payments';
    case 'statements':
      return '#/statements';
    case 'statement':
      return `#/statements/${route.id}`;
    case 'vendors':
      return '#/vendors';
    case 'staff':
      return '#/staff';
    case 'audit':
      return '#/audit';
    case 'ai-spend':
      return '#/ai-spend';
    case 'margins':
      return '#/margins';
    case 'account':
      return '#/account';
    case 'connect':
      return `#/connect?${new URLSearchParams({
        client_id: route.request.clientId,
        redirect_uri: route.request.redirectUri,
        code_challenge: route.request.codeChallenge,
        ...(route.request.state === null ? {} : { state: route.request.state }),
      }).toString()}`;
    case 'join':
      return `#/join/${route.token}`;
    case 'invite':
      return `#/invite/${route.token}`;
    case 'job':
      return `#/jobs/${route.tenantId}/${route.id}`;
    case 'project':
      return `#/p/${encodeURIComponent(route.project)}`;
    case 'offer':
      return `#/p/${encodeURIComponent(route.project)}/offer`;
    case 'grid':
      return `#/p/${encodeURIComponent(route.project)}/f/${route.fileId}`;
  }
}
