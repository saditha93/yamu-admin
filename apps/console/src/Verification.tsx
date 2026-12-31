import { useEffect, useState } from 'react';
import { icons } from './heritageAssets';

type Application = {
  driverId: string;
  revision: string;
  account: string;
  categoryCode?: string;
  categoryName?: string | null;
  fullName: string;
  vehicle: string;
  plate: string;
  colour: string;
  licenceUntil: string;
  insuranceUntil: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'suspended';
  reason: string | null;
  updatedAt?: string;
  hasProfilePhoto?: boolean;
  hasVehiclePhoto?: boolean;
  hasCard?: boolean;
};

type Request = <T>(path: string, body?: object) => Promise<T>;

const docs = {
  licence: 'Driving licence',
  registration: 'Vehicle registration',
  insurance: 'Insurance certificate',
} as const;
type Kind = keyof typeof docs;

const root = 'admin/verifications';
const message = (error: unknown) => (error instanceof Error ? error.message : 'Please retry.');

function isExpiredDate(isoDate: string): boolean {
  const ts = Date.parse(isoDate + 'T23:59:59+05:30');
  return Number.isFinite(ts) && ts < Date.now();
}

function daysUntil(isoDate: string): number | null {
  const ts = Date.parse(isoDate + 'T23:59:59+05:30');
  if (!Number.isFinite(ts)) return null;
  return Math.ceil((ts - Date.now()) / 86400000);
}

function statusPillClass(status: Application['status']) {
  if (status === 'approved') return 'pill pill-ok';
  if (status === 'pending') return 'pill pill-warn';
  return 'pill pill-danger';
}

export function Verification({
  request,
  onChange,
  embedded = false,
}: {
  request: Request;
  onChange: () => void;
  embedded?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Application[]>([]);
  const [selected, select] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Application['status'] | 'all'>('all');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const filtered = rows.filter(
    item =>
      (filter === 'all' || item.status === filter) &&
      [item.fullName, item.plate, item.vehicle, item.categoryName ?? '', item.account ?? ''].some(value =>
        value.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / 10));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * 10, currentPage * 10);
  const row = rows.find(item => item.revision === selected);

  const pendingRows = rows.filter(r => r.status === 'pending');
  const readyCount = pendingRows.filter(r => Boolean(r.hasProfilePhoto && r.hasVehiclePhoto && r.hasCard)).length;
  const incompleteCount = pendingRows.length - readyCount;

  async function refresh(result = '') {
    setBusy(true);
    setNotice(result);
    setError('');
    try {
      const next = await request<Application[]>(root);
      setRows(next);
      select(prev => {
        if (prev && next.some(item => item.revision === prev)) return prev;
        return next[0]?.revision ?? '';
      });
    } catch (e) {
      setError(message(e));
      setRows([]);
      select('');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (embedded) void refresh();
  }, [embedded]);

  const content = (
    <div className="verification-shell">
      <div className="verification-toolbar">
        <div className="title-group">
          <span className={'icon-badge ' + (pendingRows.length > 0 ? 'amber' : 'emerald')}>
            <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.shield }} />
            {pendingRows.length > 0 && <span className="badge-pulse-dot" />}
          </span>
          <div>
            <h2>Driver Onboarding &amp; 3-Asset KYC Gate</h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
              <span className="pill pill-warn">{pendingRows.length} Pending</span>
              {pendingRows.length > 0 && <span className="pill pill-ok">{readyCount} Ready to Approve</span>}
              {incompleteCount > 0 && <span className="pill pill-danger">{incompleteCount} Missing Prerequisites</span>}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="secondary admin-icon-button"
          aria-label="Refresh applications"
          title="Refresh applications"
          disabled={busy}
          onClick={() => void refresh()}
        >
          <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.refresh }} />
        </button>
      </div>

      <div className="verification-filters">
        <label>
          Search drivers
          <input
            type="search"
            placeholder="Name, registration plate, vehicle, or class…"
            value={query}
            onChange={event => {
              setQuery(event.target.value);
              setPage(1);
            }}
          />
        </label>
        <div className="seg-bar" role="group" aria-label="Filter applications by status">
          {(['all', 'pending', 'approved', 'rejected', 'expired', 'suspended'] as const).map(value => (
            <button
              key={value}
              type="button"
              className={'seg-btn' + (filter === value ? ' active' : '')}
              aria-pressed={filter === value}
              onClick={() => {
                setFilter(value);
                setPage(1);
              }}
            >
              {value === 'all' ? `All (${rows.length})` : value[0].toUpperCase() + value.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <p className="feedback" role="status" style={{ margin: 0 }}>
          {notice}
        </p>
      )}
      {error && (
        <p className="error" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}

      {busy && !rows.length ? (
        <div className="dashboard-loading" role="status">
          <span aria-hidden="true" />
          <p>Loading driver KYC applications…</p>
        </div>
      ) : !busy && !error && !rows.length ? (
        <p className="empty">No applications yet. Drivers submit their portrait, vehicle photo, card, and documents from the Driver app.</p>
      ) : (
        <section className="reviews">
          <div style={{ display: 'grid', gap: 10 }}>
            <div className="verification-queue" aria-label="Applications">
              {visible.map(item => {
                const hasProfile = Boolean(item.hasProfilePhoto);
                const hasVehicle = Boolean(item.hasVehiclePhoto);
                const hasCard = Boolean(item.hasCard);
                const all3 = hasProfile && hasVehicle && hasCard;
                const initials = item.fullName
                  .trim()
                  .split(/\s+/)
                  .slice(0, 2)
                  .map(word => word[0])
                  .join('')
                  .toUpperCase();
                return (
                  <button
                    type="button"
                    key={item.revision}
                    className="verification-queue-item"
                    aria-pressed={selected === item.revision}
                    onClick={() => {
                      select(item.revision);
                      setNotice('');
                    }}
                  >
                    <div className="verification-queue-top">
                      <span className="verification-avatar">{initials || 'DR'}</span>
                      <span className="verification-identity">
                        <strong>{item.fullName}</strong>
                        <small>
                          <code>{item.plate}</code> · {item.vehicle}
                        </small>
                      </span>
                      <span className={statusPillClass(item.status)}>{item.status}</span>
                    </div>
                    <div className="kyc-mini-prereqs">
                      <span className={'kyc-mini-pill ' + (hasProfile ? 'ok' : 'missing')}>
                        {hasProfile ? '✓' : '✕'} Portrait
                      </span>
                      <span className={'kyc-mini-pill ' + (hasVehicle ? 'ok' : 'missing')}>
                        {hasVehicle ? '✓' : '✕'} Vehicle
                      </span>
                      <span className={'kyc-mini-pill ' + (hasCard ? 'ok' : 'missing')}>
                        {hasCard ? '✓' : '✕'} Card
                      </span>
                      {item.status === 'pending' && (
                        <span className={'kyc-mini-pill ' + (all3 ? 'ok' : 'missing')} style={{ marginLeft: 'auto' }}>
                          {all3 ? 'Ready' : 'Blocked'}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {!visible.length && <p className="empty">No matching applications.</p>}

            {filtered.length > 10 && (
              <nav className="queue-pages" aria-label="Application pages">
                <span>
                  Page {currentPage} of {pageCount}
                </span>
                <div>
                  <button type="button" className="secondary btn-sm" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>
                    Previous
                  </button>
                  <button
                    type="button"
                    className="secondary btn-sm"
                    disabled={currentPage === pageCount}
                    onClick={() => setPage(currentPage + 1)}
                  >
                    Next
                  </button>
                </div>
              </nav>
            )}
          </div>

          {row ? (
            <Review
              key={row.revision}
              row={row}
              request={request}
              done={result => {
                onChange();
                void refresh(result);
              }}
            />
          ) : (
            <div className="soft-tile" style={{ textAlign: 'center', padding: 32, justifyItems: 'center' }}>
              <span className="icon-badge teal lg">
                <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.fileCheck }} />
              </span>
              <strong>Select a driver application</strong>
              <span className="sub">Inspect the 3 mandatory onboarding assets (portrait, vehicle photo, saved card) and compliance documents.</span>
            </div>
          )}
        </section>
      )}
    </div>
  );

  if (embedded) return <div className="surface matching">{content}</div>;
  return (
    <details
      className="surface matching"
      onToggle={event => {
        setOpen(event.currentTarget.open);
        if (event.currentTarget.open) void refresh();
        else select('');
      }}
    >
      <summary>Driver &amp; vehicle verification</summary>
      {open && content}
    </details>
  );
}

function Review({
  row,
  request,
  done,
}: {
  row: Application;
  request: Request;
  done: (result: string) => void;
}) {
  const [checked, setChecked] = useState<Kind[]>([]);
  const [photo, setPhoto] = useState<{ kind: Kind; src: string }>();
  const [docLoading, setDocLoading] = useState<Kind | null>(null);
  const [photosLoading, setPhotosLoading] = useState(true);
  const [driverPhotos, setDriverPhotos] = useState<{ profilePhoto: string | null; vehiclePhoto: string | null }>({
    profilePhoto: null,
    vehiclePhoto: null,
  });
  const [lightbox, setLightbox] = useState<{ title: string; src: string } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setPhotosLoading(true);
    setDriverPhotos({ profilePhoto: null, vehiclePhoto: null });
    void request<{ profilePhoto: string | null; vehiclePhoto: string | null }>('admin/drivers/' + row.driverId + '/photos')
      .then(res => {
        if (active && res) setDriverPhotos({ profilePhoto: res.profilePhoto ?? null, vehiclePhoto: res.vehiclePhoto ?? null });
      })
      .catch(() => {})
      .finally(() => {
        if (active) setPhotosLoading(false);
      });
    return () => {
      active = false;
    };
  }, [row.driverId, request]);

  async function view(kind: Kind) {
    setDocLoading(kind);
    setError('');
    setPhoto(undefined);
    try {
      const result = await request<{ photo: string }>(root + '/' + row.revision + '/' + kind);
      setPhoto({ kind, src: 'data:image/jpeg;base64,' + result.photo });
    } catch (e) {
      setError(message(e));
    } finally {
      setDocLoading(null);
    }
  }

  async function decide(action: 'approved' | 'rejected' | 'suspended' | 'pending') {
    setBusy(true);
    setError('');
    try {
      await request(root, {
        action,
        revision: row.revision,
        reason: action === 'approved' ? '' : reason.trim(),
        checked,
      });
      done(`${row.fullName} · ${row.plate} · ${action.toUpperCase()}`);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const pending = row.status === 'pending';
  const hasProfile = Boolean(row.hasProfilePhoto || driverPhotos.profilePhoto);
  const hasVehicle = Boolean(row.hasVehiclePhoto || driverPhotos.vehiclePhoto);
  const hasCard = Boolean(row.hasCard);

  const missingAssets: string[] = [];
  if (!hasProfile) missingAssets.push('Driver Portrait Photo');
  if (!hasVehicle) missingAssets.push('Vehicle Photo (Plate Visible)');
  if (!hasCard) missingAssets.push('Saved Payment Card');
  const allAssetsPresent = missingAssets.length === 0;

  const licenceExpired = isExpiredDate(row.licenceUntil);
  const insuranceExpired = isExpiredDate(row.insuranceUntil);
  const docsExpired = licenceExpired || insuranceExpired;
  const licenceDays = daysUntil(row.licenceUntil);
  const insuranceDays = daysUntil(row.insuranceUntil);

  const approveDisabled = busy || !allAssetsPresent || checked.length !== 3 || docsExpired;
  const approveBlockReasons: string[] = [];
  if (!allAssetsPresent) approveBlockReasons.push('Missing mandatory onboarding assets: ' + missingAssets.join(', '));
  if (checked.length !== 3) approveBlockReasons.push(`Inspect & verify all 3 documents (${checked.length}/3 checked)`);
  if (docsExpired) approveBlockReasons.push('Driving licence or insurance certificate is expired');
  const approveTooltip = approveBlockReasons.length
    ? 'Approval blocked — ' + approveBlockReasons.join(' • ')
    : 'All 3 mandatory assets and 3 documents verified. Click to approve and activate partner.';

  return (
    <article className={'kyc-detail-card ' + (pending ? (allAssetsPresent && !docsExpired ? 'ready' : 'blocked') : '')}>
      <div className="section-head">
        <div className="title-group">
          <span className={'icon-badge ' + (pending ? (allAssetsPresent ? 'emerald' : 'coral') : row.status === 'approved' ? 'teal' : 'amber')}>
            <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.shield }} />
            {pending && <span className={'badge-pulse-dot' + (allAssetsPresent ? '' : ' coral')} />}
          </span>
          <div>
            <h3 style={{ fontSize: '1.15rem' }}>{row.fullName}</h3>
            <div className="sub">
              <code>{row.plate}</code> · {row.colour} {row.vehicle}
              {row.categoryName ? ` · ${row.categoryName}` : ''}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className={statusPillClass(row.status)}>{row.status.toUpperCase()}</span>
          {pending && (
            <span className={'pill ' + (allAssetsPresent && !docsExpired ? 'pill-ok' : 'pill-danger')}>
              {allAssetsPresent && !docsExpired ? '✓ Ready to Approve' : '✕ Incomplete Gate'}
            </span>
          )}
        </div>
      </div>

      {/* Mandatory 3-Asset Visual Verification Strip */}
      <div className="kyc-assets-grid" aria-label="Mandatory 3-asset onboarding check">
        {/* 1. Driver Portrait Photo */}
        <div className={'kyc-asset-box ' + (!photosLoading && !hasProfile ? 'missing' : '')}>
          {photosLoading ? (
            <div className="inline-loader">
              <div className="inline-loader-spinner" aria-hidden="true" />
              <span>Loading portrait…</span>
            </div>
          ) : driverPhotos.profilePhoto ? (
            <button
              type="button"
              className="kyc-asset-img-btn"
              title="Click to inspect full driver portrait"
              onClick={() =>
                setLightbox({
                  title: `${row.fullName} — Driver Portrait Photo`,
                  src: 'data:image/jpeg;base64,' + driverPhotos.profilePhoto,
                })
              }
            >
              <img
                src={'data:image/jpeg;base64,' + driverPhotos.profilePhoto}
                alt={row.fullName + ' portrait'}
                className="kyc-asset-portrait"
              />
              <span className="kyc-asset-tag">✓ Portrait</span>
            </button>
          ) : hasProfile ? (
            <div style={{ padding: 8 }}>
              <strong style={{ color: '#065F46', fontSize: 12 }}>✓ Portrait On File</strong>
              <div className="sub" style={{ fontSize: 11 }}>Preview unavailable</div>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 4, justifyItems: 'center' }}>
              <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.user }} />
              <strong style={{ fontSize: 12 }}>✕ Missing Driver Portrait</strong>
              <span style={{ fontSize: 10.5, opacity: 0.85 }}>Required for rider safety</span>
            </div>
          )}
        </div>

        {/* 2. Vehicle Photo (Plate Visible) */}
        <div className={'kyc-asset-box ' + (!photosLoading && !hasVehicle ? 'missing' : '')}>
          {photosLoading ? (
            <div className="inline-loader">
              <div className="inline-loader-spinner" aria-hidden="true" />
              <span>Loading vehicle…</span>
            </div>
          ) : driverPhotos.vehiclePhoto ? (
            <button
              type="button"
              className="kyc-asset-img-btn"
              title="Click to zoom vehicle photo & verify registration plate"
              onClick={() =>
                setLightbox({
                  title: `${row.vehicle} (${row.plate}) — Vehicle Photo`,
                  src: 'data:image/jpeg;base64,' + driverPhotos.vehiclePhoto,
                })
              }
            >
              <img
                src={'data:image/jpeg;base64,' + driverPhotos.vehiclePhoto}
                alt={`${row.vehicle} (${row.plate}) photo`}
                className="kyc-asset-img"
              />
              <span className="kyc-asset-tag">✓ Vehicle · {row.plate}</span>
            </button>
          ) : hasVehicle ? (
            <div style={{ padding: 8 }}>
              <strong style={{ color: '#065F46', fontSize: 12 }}>✓ Vehicle Photo On File</strong>
              <div className="sub" style={{ fontSize: 11 }}>{row.plate}</div>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 4, justifyItems: 'center' }}>
              <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.car }} />
              <strong style={{ fontSize: 12 }}>✕ Missing Vehicle Photo</strong>
              <span style={{ fontSize: 10.5, opacity: 0.85 }}>Plate must be visible</span>
            </div>
          )}
        </div>

        {/* 3. Saved Card Prerequisite */}
        <div className={'kyc-asset-box ' + (hasCard ? 'card-ok' : 'missing')}>
          <span className="heritage-icon" style={{ fontSize: 22 }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.card }} />
          <strong style={{ fontSize: 12.5, marginTop: 4 }}>{hasCard ? '✓ Payment Card Saved' : '✕ Saved Card Missing'}</strong>
          <span style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>
            {hasCard ? 'Commission card verified on file' : 'Mandatory to activate driver'}
          </span>
        </div>
      </div>

      {/* Explicit Green / Red Mandatory Status Pills */}
      <div className="kyc-checklist-pills" aria-label="Mandatory approval prerequisites">
        <span className={'pill ' + (hasProfile ? 'pill-ok' : 'pill-danger')}>
          {hasProfile ? '✓ Driver Portrait Photo' : '✕ Missing Driver Portrait'}
        </span>
        <span className={'pill ' + (hasVehicle ? 'pill-ok' : 'pill-danger')}>
          {hasVehicle ? '✓ Vehicle Photo (Plate Visible)' : '✕ Missing Vehicle Photo'}
        </span>
        <span className={'pill ' + (hasCard ? 'pill-ok' : 'pill-danger')}>
          {hasCard ? '✓ Saved Payment Card' : '✕ Missing Saved Card'}
        </span>
        <span className={'pill ' + (licenceExpired ? 'pill-danger' : licenceDays !== null && licenceDays <= 30 ? 'pill-warn' : 'pill-neutral')}>
          Licence: {row.licenceUntil}
          {licenceExpired ? ' (Expired)' : ''}
        </span>
        <span className={'pill ' + (insuranceExpired ? 'pill-danger' : insuranceDays !== null && insuranceDays <= 30 ? 'pill-warn' : 'pill-neutral')}>
          Insurance: {row.insuranceUntil}
          {insuranceExpired ? ' (Expired)' : ''}
        </span>
      </div>

      {row.reason && (
        <div className="soft-tile" style={{ padding: '10px 14px' }}>
          <strong style={{ fontSize: 12, color: 'var(--brand-primary)' }}>Last reviewer note</strong>
          <span className="sub">{row.reason}</span>
        </div>
      )}

      {pending && !allAssetsPresent && (
        <div className="kyc-block-banner" role="alert">
          <span>Approval blocked by server policy until all 3 mandatory assets are on file:</span>
          <span>Missing: {missingAssets.join(' · ')}</span>
        </div>
      )}

      {/* 3 Compliance Documents Inspection */}
      <div style={{ display: 'grid', gap: 10 }}>
        <div className="section-head">
          <strong style={{ fontSize: 13.5, color: 'var(--brand-primary)' }}>Compliance Documents ({checked.length}/3 verified)</strong>
          <span className={'pill ' + (checked.length === 3 ? 'pill-ok' : 'pill-warn')}>
            {checked.length === 3 ? '✓ All 3 Docs Checked' : 'Inspect each document below'}
          </span>
        </div>
        <div className="review-actions">
          {(Object.keys(docs) as Kind[]).map(kind => {
            const isChecked = checked.includes(kind);
            const isActive = photo?.kind === kind;
            return (
              <button
                key={kind}
                type="button"
                disabled={busy || docLoading !== null}
                className={isActive ? 'btn btn-teal btn-sm' : isChecked ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                onClick={() => void view(kind)}
              >
                <span
                  className="heritage-icon"
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{ __html: icons[isChecked ? 'check' : 'fileCheck'] }}
                />
                {docs[kind]}
              </button>
            );
          })}
        </div>

        {docLoading && (
          <div className="kyc-doc-frame">
            <div className="inline-loader" role="status">
              <div className="inline-loader-spinner" aria-hidden="true" />
              <span>Loading {docs[docLoading].toLowerCase()}…</span>
            </div>
          </div>
        )}

        {photo && !docLoading && (
          <div className="kyc-doc-frame">
            <div className="section-head">
              <strong style={{ fontSize: 13, color: 'var(--brand-primary)' }}>{docs[photo.kind]}</strong>
              <button
                type="button"
                className="secondary btn-sm"
                onClick={() => setLightbox({ title: `${row.fullName} — ${docs[photo.kind]}`, src: photo.src })}
              >
                Zoom Full View
              </button>
            </div>
            <img src={photo.src} alt={docs[photo.kind]} />
            {pending && (
              <label>
                <input
                  type="checkbox"
                  checked={checked.includes(photo.kind)}
                  onChange={e =>
                    setChecked(e.target.checked ? [...checked, photo.kind] : checked.filter(k => k !== photo.kind))
                  }
                />
                I verified the {docs[photo.kind].toLowerCase()} matches {row.fullName} &amp; {row.plate}
              </label>
            )}
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="error" style={{ margin: 0 }}>
          {error}
        </p>
      )}

      {/* Reviewer Note & Guarded Action Bar */}
      {['pending', 'approved', 'suspended'].includes(row.status) ? (
        <div style={{ display: 'grid', gap: 12, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
          <label>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>Reviewer note (shown to driver for corrections, suspension, or reopening)</span>
              {pending && !allAssetsPresent && (
                <button
                  type="button"
                  className="secondary btn-sm"
                  onClick={() =>
                    setReason(
                      `Please upload/add the missing onboarding items before resubmitting: ${missingAssets.join(', ')}.`,
                    )
                  }
                >
                  Auto-fill missing items note
                </button>
              )}
            </div>
            <input
              value={reason}
              maxLength={300}
              placeholder="e.g. Please upload a clearer vehicle photo showing the licence plate…"
              onChange={e => setReason(e.target.value)}
            />
          </label>

          {pending && approveDisabled && !busy && (
            <div className="sub" style={{ color: !allAssetsPresent || docsExpired ? 'var(--danger)' : 'var(--warning)', fontWeight: 700 }}>
              {approveTooltip}
            </div>
          )}

          <div className="review-actions" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || reason.trim().length < 3}
              title={reason.trim().length < 3 ? 'Enter a reviewer note (at least 3 characters) first.' : undefined}
              onClick={() => void decide(pending ? 'rejected' : row.status === 'approved' ? 'suspended' : 'pending')}
            >
              {pending ? 'Request Corrections' : row.status === 'approved' ? 'Suspend Approval' : 'Reopen for Review'}
            </button>
            {pending && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={approveDisabled}
                title={approveTooltip}
                onClick={() => void decide('approved')}
              >
                <span className="heritage-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icons.check }} />
                {!allAssetsPresent
                  ? 'Approval Blocked (Missing Assets)'
                  : docsExpired
                    ? 'Approval Blocked (Expired Docs)'
                    : checked.length < 3
                      ? `Approve Partner (${checked.length}/3 Docs)`
                      : 'Approve & Activate Partner'}
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="sub" style={{ fontWeight: 600 }}>
          Waiting for the driver to submit updated documents from the Driver app.
        </p>
      )}

      {lightbox && (
        <div
          className="kyc-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.title}
          onClick={() => setLightbox(null)}
        >
          <div className="kyc-lightbox-dialog" onClick={e => e.stopPropagation()}>
            <div className="section-head">
              <strong>{lightbox.title}</strong>
              <button type="button" className="secondary btn-sm" onClick={() => setLightbox(null)}>
                Close ✕
              </button>
            </div>
            <img src={lightbox.src} alt={lightbox.title} />
          </div>
        </div>
      )}
    </article>
  );
}
