/**
 * The SPA's shell (v1-spec.md §7.1): the login screen until there is a
 * token, then whichever screen the hash names.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AccountRole, TenantRole } from '@cat-tool/core';

import { api, ApiError } from './api.js';
import { Accept } from './Accept.js';
import { Account } from './Account.js';
import { Connect } from './Connect.js';
import { Grid } from './Grid.js';
import { JobScreen } from './Job.js';
import { Login, takeLanding } from './Login.js';
import { Memories } from './Memories.js';
import { Payables } from './Payables.js';
import { Payments } from './Payments.js';
import { Statement } from './Statement.js';
import { Statements } from './Statements.js';
import { ProjectFiles, Projects } from './Projects.js';
import { Staff } from './Staff.js';
import { AiSpend } from './AiSpend.js';
import { Margins } from './Margins.js';
import { Offer } from './Offer.js';
import { Audit } from './Audit.js';
import { parseProjectKey } from './project-key.js';
import { loadTheme, saveTheme } from './prefs.js';
import { screenAllowed } from './screen-access.js';
import { formatRoute, parseRoute, type Route } from './route.js';
import { SessionContext, type SessionValue } from './session-context.js';
import { clearToken, loadToken, saveToken } from './session.js';
import { applyTheme, followSystem, nextThemeChoice, type ThemeChoice } from './theme.js';
import { takePending, type PendingSso, type SsoFragment } from './sso.js';
import { VendorFeed } from './VendorFeed.js';
import { Vendors } from './Vendors.js';

/**
 * A sign-in at a provider that comes back (`#sso=<code>`), with what the page was doing when it
 * left (issue #317): read once, at module level, because the code is single use. A link goes back
 * to the account screen; an invitation to its page; a login (no record) to the login screen.
 */
let returned: { landing: SsoFragment; pending: PendingSso | null } | null | undefined;
function takeReturn() {
  if (returned === undefined) {
    const landing = takeLanding();
    returned = landing === null ? null : { landing, pending: takePending() };
    if (returned?.pending?.purpose === 'link') {
      window.history.replaceState(null, '', formatRoute({ screen: 'account' }));
    }
  }
  return returned;
}

function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function App() {
  const [back, setBack] = useState(takeReturn);
  const [token, setToken] = useState(loadToken);
  const route = useRoute();
  // Where the skip link lands: the segment rows on a file's screen (Enter opens one there),
  // otherwise the screen itself, which takes focus without being a tab stop.
  const mainRef = useRef<HTMLElement>(null);

  const signOut = useCallback(() => {
    clearToken();
    setToken(null);
  }, []);
  const session = useMemo<SessionValue | null>(
    () => (token === null ? null : { token, signOut }),
    [token, signOut],
  );

  // What the account is decides its home and its navigation (backlog #52a): an owner
  // has projects and memories, a vendor has jobs. Unknown until `/api/me` answers.
  const [role, setRole] = useState<AccountRole | null>(null);
  // Staff only: `admin` sees the staff screen and the webhooks; a `pm` sees neither, because
  // the server would refuse both (backlog #206). Null for a vendor and until `/api/me` answers.
  const [staffRole, setStaffRole] = useState<TenantRole | null>(null);
  useEffect(() => {
    if (token === null) return;
    let live = true;
    api.me(token).then(
      (account) => {
        if (!live) return;
        setRole(account.role);
        setStaffRole(account.staffRole);
      },
      (err: unknown) => {
        if (live && err instanceof ApiError && err.status === 401) signOut();
      },
    );
    return () => {
      live = false;
    };
  }, [token, signOut]);

  // Back from a provider with an invitation's sign-in (issue #317): its page finishes it.
  const invited = back?.pending && back.pending.purpose !== 'link' ? back.pending : null;
  if (back && invited) {
    return (
      <Accept
        token={invited.token}
        kind={invited.purpose === 'staff_invite' ? 'staff' : 'vendor'}
        returning={{ purpose: invited.purpose, fragment: back.landing }}
        onToken={(t) => {
          saveToken(t);
          setBack(null);
          setRole(null);
          setStaffRole(null);
          setToken(t);
          window.location.hash = formatRoute({ screen: 'projects' });
        }}
      />
    );
  }

  // An invitation link is the one screen reached without a session (backlog #111).
  // Accepting it signs the new vendor in; whoever was signed in before is replaced,
  // and the role is read again from the new session.
  // A staff link (backlog #210) is the same: it signs the new colleague in.
  if (route.screen === 'invite' || route.screen === 'join') {
    return (
      <Accept
        token={route.token}
        kind={route.screen === 'join' ? 'staff' : 'vendor'}
        onToken={(t) => {
          saveToken(t);
          setRole(null);
          setStaffRole(null);
          setToken(t);
          window.location.hash = formatRoute({ screen: 'projects' });
        }}
      />
    );
  }

  if (session === null) {
    return (
      <Login
        onToken={(t) => {
          saveToken(t);
          setToken(t);
        }}
      />
    );
  }

  const skipToContent = () => {
    const rows = mainRef.current?.querySelector<HTMLElement>('.grid-scroll');
    (rows ?? mainRef.current)?.focus();
  };

  const logOut = async () => {
    // An editor still open saves as it loses focus (§7.2), and that save
    // must reach the server before the session it uses is revoked.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await api.settled();
    // Revoke server-side, but never keep someone signed in because the
    // server could not be reached to hear it.
    void api.logout(session.token).catch(() => undefined);
    signOut();
  };

  return (
    <SessionContext.Provider value={session}>
      <div className="app">
        {/* The first tab stop (issue #391, audit K5): past the banner's links to the screen,
            or on a file's screen to its segments. A button, not a link: the address is the
            route, so a `#` target would navigate. Shown only while it has focus. */}
        <button type="button" className="skip-link" onClick={skipToContent}>
          {route.screen === 'grid' ? 'Skip to segments' : 'Skip to content'}
        </button>
        <header className="topbar">
          <a className="brand" href={formatRoute({ screen: 'projects' })}>
            Tessera
          </a>
          <Breadcrumbs route={route} role={role} />
          <nav className="mainnav" aria-label="Main">
            {role === 'owner' && <a href={formatRoute({ screen: 'tms' })}>Memories</a>}
            {role === 'owner' && <a href={formatRoute({ screen: 'vendors' })}>Vendors</a>}
            {role === 'owner' && (
              <a href={formatRoute({ screen: 'payables' })}>Pay run</a>
            )}
            {role === 'owner' && (
              <a href={formatRoute({ screen: 'statements' })}>Statements</a>
            )}
            {staffRole === 'admin' && (
              <a href={formatRoute({ screen: 'staff' })}>Staff</a>
            )}
            {staffRole === 'admin' && (
              <a href={formatRoute({ screen: 'audit' })}>Activity</a>
            )}
            {staffRole === 'admin' && (
              <a href={formatRoute({ screen: 'ai-spend' })}>AI spend</a>
            )}
            {staffRole === 'admin' && (
              <a href={formatRoute({ screen: 'margins' })}>Margins</a>
            )}
            {role === 'vendor' && (
              <a href={formatRoute({ screen: 'payments' })}>Payments</a>
            )}
            <a href={formatRoute({ screen: 'account' })}>Account</a>
          </nav>
          <ThemeToggle />
          <button type="button" className="link" onClick={() => void logOut()}>
            Sign out
          </button>
        </header>
        <main className="screen" ref={mainRef} tabIndex={-1}>
          {role === null && <p className="muted">Loading{'\u2026'}</p>}
          {role !== null && !screenAllowed(route.screen, { role, staffRole }) && (
            // Never an empty page (issue #391, audit O4): say so, and offer the way home.
            <p className="muted" role="status">
              This page is not part of your account.{' '}
              <a href={formatRoute({ screen: 'projects' })}>Go to the first page</a>
            </p>
          )}
          {role !== null &&
            route.screen === 'projects' &&
            (role === 'vendor' ? <VendorFeed /> : <Projects />)}
          {route.screen === 'job' && (
            <JobScreen tenantId={route.tenantId} id={route.id} />
          )}
          {route.screen === 'tms' && role === 'owner' && <Memories />}
          {route.screen === 'vendors' && role === 'owner' && (
            <Vendors canManageWebhooks={staffRole === 'admin'} />
          )}
          {route.screen === 'staff' && staffRole === 'admin' && <Staff />}
          {route.screen === 'audit' && staffRole === 'admin' && <Audit />}
          {route.screen === 'ai-spend' && staffRole === 'admin' && <AiSpend />}
          {route.screen === 'margins' && staffRole === 'admin' && <Margins />}
          {route.screen === 'account' && role !== null && (
            <Account
              staffRole={staffRole}
              returning={back?.pending?.purpose === 'link' ? back.landing : undefined}
            />
          )}
          {route.screen === 'connect' && <Connect request={route.request} />}
          {route.screen === 'payables' && role === 'owner' && <Payables />}
          {route.screen === 'payments' && role === 'vendor' && <Payments />}
          {route.screen === 'statements' && role === 'owner' && <Statements />}
          {route.screen === 'statement' && role === 'owner' && (
            <Statement id={route.id} />
          )}
          {route.screen === 'project' && <ProjectFiles name={route.project} />}
          {route.screen === 'offer' && role === 'owner' && (
            <Offer project={route.project} />
          )}
          {route.screen === 'grid' && (
            <Grid
              key={`${route.project}/${route.fileId}`}
              project={route.project}
              fileId={route.fileId}
            />
          )}
        </main>
      </div>
    </SessionContext.Provider>
  );
}

function Breadcrumbs({ route, role }: { route: Route; role: AccountRole | null }) {
  const home = role === 'vendor' ? 'Jobs' : 'Projects';
  if (route.screen === 'projects')
    return <nav className="crumbs" aria-label="Breadcrumb" />;
  if (route.screen === 'statement') {
    return (
      <nav className="crumbs" aria-label="Breadcrumb">
        <a href={formatRoute({ screen: 'projects' })}>{home}</a>
        <span aria-hidden="true">/</span>
        <a href={formatRoute({ screen: 'statements' })}>Statements</a>
        <span aria-hidden="true">/</span>
        <span>#{route.id}</span>
      </nav>
    );
  }
  if (route.screen === 'job') {
    return (
      <nav className="crumbs" aria-label="Breadcrumb">
        <a href={formatRoute({ screen: 'projects' })}>{home}</a>
        <span aria-hidden="true">/</span>
        <span>Job</span>
      </nav>
    );
  }
  if (
    route.screen === 'tms' ||
    route.screen === 'payables' ||
    route.screen === 'payments' ||
    route.screen === 'statements' ||
    route.screen === 'vendors' ||
    route.screen === 'staff' ||
    route.screen === 'audit' ||
    route.screen === 'ai-spend' ||
    route.screen === 'margins' ||
    route.screen === 'account' ||
    route.screen === 'connect'
  ) {
    const here = {
      tms: 'Memories',
      payables: 'Pay run',
      payments: 'Payments',
      statements: 'Statements',
      vendors: 'Vendors',
      staff: 'Staff',
      audit: 'Activity',
      'ai-spend': 'AI spend',
      margins: 'Margins',
      account: 'Account',
      connect: 'Connect',
    }[route.screen];
    return (
      <nav className="crumbs" aria-label="Breadcrumb">
        <a href={formatRoute({ screen: 'projects' })}>{home}</a>
        <span aria-hidden="true">/</span>
        <span>{here}</span>
      </nav>
    );
  }
  // The invitation pages are shown without the shell, so they have no crumbs.
  if (route.screen === 'invite' || route.screen === 'join')
    return <nav className="crumbs" aria-label="Breadcrumb" />;
  // Another account's project (a vendor's job) is a key; the crumb shows its name.
  const shown = parseProjectKey(route.project).name;
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <a href={formatRoute({ screen: 'projects' })}>{home}</a>
      <span aria-hidden="true">/</span>
      {route.screen === 'grid' || route.screen === 'offer' ? (
        <a href={formatRoute({ screen: 'project', project: route.project })}>{shown}</a>
      ) : (
        <span>{shown}</span>
      )}
      {route.screen === 'offer' && (
        <>
          <span aria-hidden="true">/</span>
          <span>Offer</span>
        </>
      )}
    </nav>
  );
}

const THEME_LABEL: Record<ThemeChoice, string> = {
  system: 'Theme: system',
  light: 'Theme: light',
  dark: 'Theme: dark',
};

/** Cycles system → light → dark; the choice is a per-browser preference. */
function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>(loadTheme);
  useEffect(() => followSystem(() => choice), [choice]);
  return (
    <button
      type="button"
      className="link"
      onClick={() => {
        const next = nextThemeChoice(choice);
        saveTheme(next);
        applyTheme(next);
        setChoice(next);
      }}
    >
      {THEME_LABEL[choice]}
    </button>
  );
}
