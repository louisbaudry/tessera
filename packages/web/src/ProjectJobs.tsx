/**
 * A project's jobs and each one's process record (issue #335, vendor-spec.md's #335 note):
 * staff open a job to read what it went through, read from the logs when asked, and download
 * it as JSON for an auditor. The record holds no client text and no file name; the wording is
 * `process-record-view.ts`'s.
 */
import { useCallback, useState } from 'react';

import { api, type ProcessRecord } from './api.js';
import { formatDeadline, STATUS_LABEL } from './jobs.js';
import {
  projectJobs,
  RECORD_CAVEAT,
  recordFileName,
  recordLines,
  stepLine,
} from './process-record-view.js';
import { useAction } from './use-action.js';
import { useLoad } from './use-load.js';

export function ProjectJobs({ project }: { project: string }) {
  const loaded = useLoad(useCallback((token, signal) => api.ownJobs(token, signal), []));
  if (loaded.state === 'loading') return <p className="muted">Loading jobs{'\u2026'}</p>;
  if (loaded.state === 'error') return <p className="error">{loaded.message}</p>;
  const jobs = projectJobs(loaded.data.assignments, project);
  return (
    <section className="panel" aria-label="Jobs">
      <h2>Jobs</h2>
      {jobs.length === 0 ? (
        <p className="muted">No job has been offered on this project.</p>
      ) : (
        <ul>
          {jobs.map((j) => (
            <JobEntry
              key={j.id}
              id={j.id}
              status={STATUS_LABEL[j.status]}
              offeredAt={j.offeredAt}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function JobEntry({
  id,
  status,
  offeredAt,
}: {
  id: number;
  status: string;
  offeredAt: string;
}) {
  const action = useAction();
  const [shown, setShown] = useState<{
    record: ProcessRecord;
    projectGone: boolean;
  } | null>(null);
  const open = async () => {
    if (shown) return setShown(null);
    const answer = await action.run((token) => api.processRecord(token, id));
    if (answer) setShown(answer);
  };
  const download = (record: ProcessRecord) => {
    const blob = new Blob([JSON.stringify(record, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = recordFileName(record);
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <li>
      <span>
        Job {id}{' '}
        <span className="muted">
          {status}, offered {formatDeadline(offeredAt)}
        </span>
      </span>{' '}
      <button
        type="button"
        className="link"
        disabled={action.busy}
        aria-expanded={shown !== null}
        onClick={() => void open()}
      >
        {shown ? 'Hide process record' : 'Process record'}
      </button>
      {action.error && (
        <span className="error" role="alert">
          {action.error}
        </span>
      )}
      {shown && (
        <div className="process-record">
          <h3>Process record of job {id}</h3>
          {shown.projectGone && (
            <p className="hint">
              The project{'\u2019'}s file is gone: this is what the roster alone recorded.
            </p>
          )}
          <dl>
            {recordLines(shown.record).map((l) => (
              <div key={l.label}>
                <dt>{l.label}</dt>
                <dd>{l.value}</dd>
              </div>
            ))}
          </dl>
          <h4>Steps</h4>
          <ol>
            {shown.record.steps.map((step, i) => (
              <li key={i}>{stepLine(step, STATUS_LABEL[step.to])}</li>
            ))}
          </ol>
          <p className="hint">{RECORD_CAVEAT}</p>
          <button type="button" onClick={() => download(shown.record)}>
            Download (JSON)
          </button>
        </div>
      )}
    </li>
  );
}
