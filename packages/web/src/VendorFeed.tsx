/**
 * A vendor's home (vendor-spec.md §7, backlog #52): one feed across every
 * owner who engages them, the jobs that need an answer first. Each job is a
 * link to its screen; nothing here answers one, because a vendor decides
 * with the offer in front of them (decision 11), not from a list.
 */
import { useCallback } from 'react';

import { api, type FeedJob } from './api.js';
import { Capacity } from './Capacity.js';
import { DeadlineChip } from './DeadlineChip.js';
import { byUrgency, FEED_GROUPS, formatDeadline, STATUS_LABEL } from './jobs.js';
import { projectKey } from './project-key.js';
import { formatRoute } from './route.js';
import { useLoad } from './use-load.js';

export function VendorFeed() {
  return (
    <>
      <div className="page jobs">
        <Capacity />
      </div>
      <FeedBody />
    </>
  );
}

function FeedBody() {
  const feed = useLoad(useCallback((token, signal) => api.vendorFeed(token, signal), []));
  if (feed.state === 'loading') return <p className="muted">Loading your jobs{'…'}</p>;
  if (feed.state === 'error') return <p className="error">{feed.message}</p>;

  // The projects a reviser grant opens (issue #447): no job stands for them, so they are a
  // section of their own, after the jobs.
  const revising = feed.data.revising ?? [];
  const total =
    FEED_GROUPS.reduce((n, g) => n + feed.data[g.key].length, 0) + revising.length;
  if (total === 0) {
    return (
      <div className="page jobs">
        <section className="list">
          <h1>Your jobs</h1>
          <p className="muted">
            Nothing for you yet. A job offered to you, or posted for you to claim, appears
            here.
          </p>
        </section>
      </div>
    );
  }
  return (
    <div className="page jobs">
      {/* The groups are the screen's sections; its title is read and not drawn, so the
          feed looks as it did (issue #391, audit O3). */}
      <h1 className="visually-hidden">Your jobs</h1>
      {FEED_GROUPS.map(({ key, title }) => {
        const jobs = feed.data[key];
        if (jobs.length === 0) return null;
        return (
          <section className="list" key={key} aria-label={title}>
            <h2>
              {title} <span className="muted">{jobs.length}</span>
            </h2>
            <ul>
              {byUrgency(jobs).map((job) => (
                <JobRow key={`${job.tenantId}/${job.id}`} job={job} />
              ))}
            </ul>
          </section>
        );
      })}
      {revising.length > 0 && (
        <section className="list" aria-label="Projects to revise">
          <h2>
            Projects to revise <span className="muted">{revising.length}</span>
          </h2>
          <ul>
            {revising.map((r) => (
              <li key={`${r.tenantId}/${r.project}`}>
                <a
                  href={formatRoute({
                    screen: 'project',
                    project: projectKey(r.project, r.tenantId),
                  })}
                >
                  {r.project}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function JobRow({ job }: { job: FeedJob }) {
  return (
    <li>
      <span className="job-main">
        <a href={formatRoute({ screen: 'job', tenantId: job.tenantId, id: job.id })}>
          {job.project}
        </a>
        <span className="muted">{formatDeadline(job.deadline)}</span>
        <DeadlineChip state={job.deadlineState} />
        {job.status === 'in_progress' && job.reworkRounds > 0 && (
          <span className="chip rework">sent back</span>
        )}
      </span>
      <span className={`chip status-${job.status}`}>{STATUS_LABEL[job.status]}</span>
    </li>
  );
}
