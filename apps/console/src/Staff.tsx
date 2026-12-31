import { useEffect, useState, type FormEvent } from 'react';
import { icons } from './heritageAssets';

export type StaffScope = 'admin' | 'dispatch' | 'finance' | 'support' | 'verification';

const scopes: { value: StaffScope; label: string; short: string; desc: string; icon: keyof typeof icons }[] = [
  { value: 'admin', label: 'Administrator (Full Access)', short: 'Admin', desc: 'All operations, pricing, finance, staff & roles', icon: 'shield' },
  { value: 'dispatch', label: 'Dispatch Operator', short: 'Dispatch', desc: 'Live fleet, trips, offers, broadcast & schedules', icon: 'route' },
  { value: 'finance', label: 'Finance Officer', short: 'Finance', desc: 'Commission ledger, payouts, settlements & refunds', icon: 'cash' },
  { value: 'support', label: 'Customer Support', short: 'Support', desc: 'Rider CRM, feedback, lost items & SOS safety', icon: 'support' },
  { value: 'verification', label: 'KYC Verification', short: 'KYC', desc: 'Driver & vehicle document review and approvals', icon: 'fileCheck' },
];

type PermItem = { key: string; label: string; desc: string; icon: keyof typeof icons };

const PERM_GROUPS: { title: string; items: PermItem[] }[] = [
  {
    title: 'Operations & Fleet',
    items: [
      { key: 'dispatch', label: 'Dispatch & Trips', desc: 'Assign drivers, monitor active rides & schedules', icon: 'route' },
      { key: 'pricing', label: 'Pricing & Categories', desc: 'Vehicle tiers, surge zones, geofences & packages', icon: 'car' },
      { key: 'verification', label: 'Driver KYC Review', desc: 'Approve or reject driver & vehicle documents', icon: 'fileCheck' },
      { key: 'broadcast', label: 'Driver Broadcasts', desc: 'Send targeted announcements to drivers', icon: 'send' },
    ],
  },
  {
    title: 'Finance & Growth',
    items: [
      { key: 'finance', label: 'Finance & Payouts', desc: 'Commission ledger, settlements & driver payouts', icon: 'cash' },
      { key: 'refunds', label: 'Refunds & Wallet', desc: 'Issue card refunds & rider wallet credits', icon: 'receipt' },
      { key: 'promotions', label: 'Promotions & Referrals', desc: 'Create discount codes & referral reward budgets', icon: 'zap' },
    ],
  },
  {
    title: 'Insights & Governance',
    items: [
      { key: 'analytics', label: 'Analytics & Reports', desc: 'View KPIs, revenue charts & completion metrics', icon: 'chart' },
      { key: 'roles', label: 'Staff & Roles', desc: 'Invite admins/staff & manage role permissions', icon: 'users' },
    ],
  },
];

const ALL_PERMS: PermItem[] = PERM_GROUPS.flatMap(g => g.items);

const ROLE_PRESETS = [
  { label: 'Super Admin', code: 'super_admin', name: 'Super Admin', description: 'Full platform access across all operations, finance, and settings', permissions: ALL_PERMS.map(p => p.key) },
  { label: 'Operations Lead', code: 'ops_lead', name: 'Operations Manager', description: 'Manages live dispatch, pricing, surge, and broadcasts', permissions: ['dispatch', 'pricing', 'analytics', 'broadcast'] },
  { label: 'Finance Manager', code: 'finance_mgr', name: 'Finance Manager', description: 'Manages commission ledger, payouts, refunds, and analytics', permissions: ['finance', 'refunds', 'analytics'] },
  { label: 'Support Specialist', code: 'support_lead', name: 'Support Specialist', description: 'Handles rider support, lost items, and wallet refunds', permissions: ['refunds', 'analytics', 'broadcast'] },
  { label: 'KYC Officer', code: 'kyc_officer', name: 'KYC Verification Officer', description: 'Reviews and approves driver & vehicle onboarding documents', permissions: ['verification', 'analytics'] },
];

type CustomRole = { code: string; name: string; description: string; permissions: string[] };
type Data = {
  staff: { self:boolean; id: string; name: string; scope: StaffScope; enabled: boolean }[];
  invites: { id: string; name: string; email: string; scope: StaffScope; expiresAt: string; usedAt?: string; revokedAt?: string }[];
};
type Request = <T>(path: string, body?: object) => Promise<T>;

const slugify = (raw: string) =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 32);

function PermToggle({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      style={{
        width: 42,
        height: 23,
        minHeight: 23,
        borderRadius: 999,
        border: 'none',
        padding: 0,
        position: 'relative',
        background: checked ? '#0F766E' : '#D5CEC0',
        transition: 'background 180ms ease',
        flexShrink: 0,
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          top: 2.5,
          left: 3,
          width: 18,
          height: 18,
          borderRadius: '50%',
          background: '#FFFFFF',
          boxShadow: '0 2px 5px rgba(0,0,0,0.2)',
          transform: checked ? 'translateX(18px)' : 'translateX(0)',
          transition: 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      />
    </button>
  );
}

export function Staff({ request }: { request: Request }) {
  const [data, setData] = useState<Data>();
  const [roles, setRoles] = useState<CustomRole[]>([]);
  const [tab, setTab] = useState<'team' | 'roles'>('team');
  const [token, setToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Invite Admin controlled form
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteScope, setInviteScope] = useState<StaffScope>('dispatch');

  // Role Permission Matrix editor state
  const [roleCode, setRoleCode] = useState('');
  const [roleCodeTouched, setRoleCodeTouched] = useState(false);
  const [roleName, setRoleName] = useState('');
  const [roleDesc, setRoleDesc] = useState('');
  const [selectedPerms, setSelectedPerms] = useState<string[]>(['dispatch', 'analytics']);

  async function load(change?: object, msg?: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (change) {
        setToken('');
        const result = await request<{ token?: string }>('admin/staff', change);
        if (result.token) {
          setToken(result.token);
          setCopied(false);
        }
      }
      const [staffData, roleList] = await Promise.all([
        request<Data>('admin/staff'),
        request<CustomRole[]>('admin/roles').catch(() => []),
      ]);
      setData(staffData);
      setRoles(roleList);
      if (msg) setNotice(msg);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update staff access. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanName = inviteName.trim();
    const cleanEmail = inviteEmail.trim().toLowerCase();
    if (cleanName.length < 2) {
      setError('Enter the staff member’s full name (at least 2 characters).');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Enter a valid verified work email address.');
      return;
    }
    const ok = await load(
      { action: 'invite', name: cleanName, email: cleanEmail, scope: inviteScope },
      `Invitation code generated for ${cleanName} (${inviteScope}).`,
    );
    if (ok) {
      setInviteName('');
      setInviteEmail('');
      setInviteScope('dispatch');
    }
  }

  async function saveRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanCode = slugify(roleCode || roleName);
    const cleanName = roleName.trim();
    if (!/^[a-z][a-z0-9_-]{1,31}$/.test(cleanCode)) {
      setError('Role code must start with a letter and contain 2–32 lowercase letters, numbers, underscores, or hyphens.');
      return;
    }
    if (cleanName.length < 2) {
      setError('Enter a role name (at least 2 characters).');
      return;
    }
    if (!selectedPerms.length) {
      setError('Enable at least one permission in the matrix for this role.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await request<CustomRole[]>('admin/roles', {
        code: cleanCode,
        name: cleanName,
        description: roleDesc.trim(),
        permissions: selectedPerms,
      });
      setRoles(updated);
      setNotice(`Saved custom role "${cleanName}" (${cleanCode}) with ${selectedPerms.length} permissions.`);
      setRoleCode('');
      setRoleCodeTouched(false);
      setRoleName('');
      setRoleDesc('');
      setSelectedPerms(['dispatch', 'analytics']);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save role. Check the fields and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleExistingRolePerm(role: CustomRole, permKey: string) {
    const has = role.permissions.includes(permKey);
    const nextPerms = has ? role.permissions.filter(p => p !== permKey) : [...role.permissions, permKey];
    if (!nextPerms.length) {
      setError(`Role "${role.name}" must keep at least 1 active permission.`);
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const updated = await request<CustomRole[]>('admin/roles', {
        code: role.code,
        name: role.name,
        description: role.description ?? '',
        permissions: nextPerms,
      });
      setRoles(updated);
      setNotice(`Updated "${role.name}" permission (${permKey} ${has ? 'disabled' : 'enabled'}).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update role permissions.');
    } finally {
      setBusy(false);
    }
  }

  function togglePerm(key: string) {
    setSelectedPerms(prev => (prev.includes(key) ? prev.filter(p => p !== key) : [...prev, key]));
  }

  function applyPreset(p: (typeof ROLE_PRESETS)[number]) {
    setRoleCode(p.code);
    setRoleCodeTouched(false);
    setRoleName(p.name);
    setRoleDesc(p.description);
    setSelectedPerms([...p.permissions]);
    setError('');
  }

  function editRole(r: CustomRole) {
    setTab('roles');
    setRoleCode(r.code);
    setRoleCodeTouched(true);
    setRoleName(r.name);
    setRoleDesc(r.description || '');
    setSelectedPerms([...r.permissions]);
    setError('');
    setNotice(`Editing role "${r.name}" (${r.code}) — adjust toggles below and click Save Role.`);
  }

  function copyToken() {
    void navigator.clipboard
      ?.writeText(token)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      })
      .catch(() => {});
  }

  const adminCount = data?.staff.filter(s => s.scope === 'admin' && s.enabled).length ?? 0;
  const pendingInvites = data?.invites.filter(i => !i.usedAt && !i.revokedAt && Date.parse(i.expiresAt) > Date.now()).length ?? 0;
  const computedCode = slugify(roleCode || roleName);
  const isUpdatingExistingRole = roles.some(r => r.code === computedCode);

  return (
    <section className="surface matching" style={{ display: 'grid', gap: 18, padding: 20, borderRadius: 22 }}>
      {/* Header */}
      <div className="panel-head" style={{ padding: 0, alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ width: 44, height: 44, borderRadius: 15, background: 'linear-gradient(135deg,#0B3F36,#145C4F)', color: '#FBF8F3', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{ __html: icons.shield }} />
          </span>
          <div>
            <h2 style={{ margin: '0 0 3px', color: '#0B3F36', fontSize: 19 }}>Staff, Admin Invites &amp; Role Permission Matrix</h2>
            <small className="queue-subtotal" style={{ margin: 0 }}>
              Invite staff and manage access. The role assigned in the team list controls access.
            </small>
          </div>
        </div>
        <button type="button" className="secondary" disabled={busy} onClick={() => void load()}>
          {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,155px),1fr))', gap: 12 }}>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Total Staff</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0B3F36', marginTop: 4 }}>{data ? data.staff.length : '—'}</div>
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Active Admins</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0F766E', marginTop: 4 }}>{data ? adminCount : '—'}</div>
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Pending Invites</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#B45309', marginTop: 4 }}>{data ? pendingInvites : '—'}</div>
        </div>
        <div style={{ background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)', border: '1px solid rgba(15,61,62,0.09)', borderRadius: 18, padding: '14px 16px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#566B6B' }}>Custom Roles</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#0B3F36', marginTop: 4 }}>{data ? roles.length : '—'}</div>
        </div>
      </div>

      {/* Segmented Navigation Bar */}
      <div style={{ display: 'inline-flex', gap: 4, padding: 4, borderRadius: 999, background: '#EFE9DE', width: 'fit-content', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => setTab('team')}
          style={{
            padding: '8px 16px',
            minHeight: 38,
            borderRadius: 999,
            border: 'none',
            fontWeight: 700,
            fontSize: 12.8,
            background: tab === 'team' ? '#0B3F36' : 'transparent',
            color: tab === 'team' ? '#FFFFFF' : '#566B6B',
          }}
        >
          Invite &amp; Team Access ({data?.staff.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setTab('roles')}
          style={{
            padding: '8px 16px',
            minHeight: 38,
            borderRadius: 999,
            border: 'none',
            fontWeight: 700,
            fontSize: 12.8,
            background: tab === 'roles' ? '#0B3F36' : 'transparent',
            color: tab === 'roles' ? '#FFFFFF' : '#566B6B',
          }}
        >
          Role templates ({roles.length})
        </button>
      </div>

      {error && <p className="error" role="alert" style={{ margin: 0 }}>{error}</p>}
      {notice && (
        <p role="status" style={{ margin: 0, padding: '11px 16px', borderRadius: 14, background: '#E4F3EB', color: '#0B3F36', fontWeight: 700, border: '1px solid #A7DFC2' }}>
          {notice}
        </p>
      )}

      {!data && !error ? (
        <div
          className="dashboard-loading"
          role="status"
          style={{ width: '100%', minHeight: '16rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, textAlign: 'center' }}
        >
          <span aria-hidden="true" />
          <p>Loading staff accounts &amp; role permissions…</p>
        </div>
      ) : tab === 'team' ? (
        <div style={{ display: 'grid', gap: 18 }}>
          {/* Sleek Invite / Create Admin Card */}
          <form
            className="receipt"
            style={{
              background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
              border: '1px solid rgba(15,61,62,0.12)',
              borderTop: '4px solid #0B3F36',
              borderRadius: 20,
              padding: 18,
              display: 'grid',
              gap: 14,
              color: '#132222',
            }}
            onSubmit={e => void invite(e)}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <strong style={{ fontSize: 16, color: '#0B3F36' }}>+ Invite Admin or Staff Member</strong>
                <div style={{ fontSize: 12.2, color: '#566B6B' }}>The code works once within 24 hours, after authenticator verification.</div>
              </div>
              <span style={{ background: '#E4F3EB', color: '#065F46', padding: '4px 10px', borderRadius: 99, fontSize: 11.5, fontWeight: 700 }}>
                MFA Enforced
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,220px),1fr))', gap: 10 }}>
              <label>
                Full Name
                <input
                  value={inviteName}
                  onChange={e => setInviteName(e.target.value)}
                  placeholder="e.g. Kamal Perera"
                  required
                  minLength={2}
                  maxLength={100}
                />
              </label>
              <label>
                Verified Work Email
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={e => setInviteEmail(e.target.value)}
                  placeholder="name@yamu.taxi"
                  required
                  maxLength={254}
                />
              </label>
            </div>

            <div style={{ display: 'grid', gap: 8 }}>
              <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0B3F36' }}>Select Staff Access Scope</span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,190px),1fr))', gap: 8 }}>
                {scopes.map(s => {
                  const active = inviteScope === s.value;
                  return (
                    <button
                      key={s.value}
                      type="button"
                      onClick={() => setInviteScope(s.value)}
                      style={{
                        textAlign: 'left',
                        padding: '10px 12px',
                        borderRadius: 14,
                        border: active ? '2px solid #0B3F36' : '1px solid rgba(15,61,62,0.12)',
                        background: active ? '#E4F3EB' : '#FFFFFF',
                        display: 'grid',
                        gap: 3,
                        color: '#132222',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 800, fontSize: 13, color: '#0B3F36' }}>
                        <span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{ __html: icons[s.icon] }} />
                        <span>{s.short}</span>
                      </div>
                      <div style={{ fontSize: 11.2, color: '#566B6B', lineHeight: 1.35 }}>{s.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button disabled={busy} className="primary">Generate 24h Invitation Code</button>
              <small>A new code replaces earlier invitations to the same email. Change existing staff access in the team list.</small>
            </div>
          </form>

          {token && (
            <div role="status" style={{ background: '#FEF3C7', border: '1.5px solid #E8A838', borderRadius: 18, padding: 16, display: 'grid', gap: 10 }}>
              <strong style={{ color: '#0B3F36', fontSize: 15 }}>Single-Use Staff Invitation Code (Valid 24 Hours)</strong>
              <p style={{ margin: 0, fontSize: 13, color: '#566B6B' }}>
                Share this code privately with the invited person. They sign in with their work email + authenticator app, then choose <strong>Staff invitation</strong> and paste this code.
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input readOnly value={token} aria-label="Invitation code" style={{ flex: 1, minWidth: 220, fontFamily: 'monospace', fontWeight: 700 }} />
                <button type="button" className="primary" onClick={copyToken}>{copied ? 'Copied ✓' : 'Copy Code'}</button>
                <button type="button" className="secondary" onClick={() => setToken('')}>Dismiss</button>
              </div>
            </div>
          )}

          {/* Active Staff List */}
          <div style={{ display: 'grid', gap: 10 }}>
            <h3 style={{ margin: 0, color: '#0B3F36', fontSize: 16 }}>Active Staff &amp; Administrators</h3>
            <div style={{ display: 'grid', gap: 10 }}>
              {data?.staff.map(row => (
                <div
                  key={row.id}
                  style={{
                    background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                    border: '1px solid rgba(15,61,62,0.1)',
                    borderLeft: `4px solid ${row.scope === 'admin' ? '#0B3F36' : row.enabled ? '#0F766E' : '#DC2626'}`,
                    borderRadius: 16,
                    padding: '13px 16px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 12,
                  }}
                >
                  <div>
                    <strong style={{ fontSize: 15, color: '#0B3F36' }}>{row.name}</strong>
                    <div style={{ display: 'flex', gap: 7, alignItems: 'center', marginTop: 4, flexWrap: 'wrap' }}>
                      <span style={{ padding: '2px 9px', borderRadius: 99, fontSize: 11, fontWeight: 700, background: row.enabled ? '#D1FAE5' : '#FEE2E2', color: row.enabled ? '#065F46' : '#991B1B' }}>
                        {row.enabled ? 'Enabled' : 'Suspended'}
                      </span>
                      <span style={{ padding: '2px 9px', borderRadius: 99, fontSize: 11, fontWeight: 700, background: row.scope === 'admin' ? '#FEF3C7' : '#E0F2FE', color: row.scope === 'admin' ? '#92400E' : '#075985' }}>
                        {row.scope === 'admin' ? 'Administrator' : row.scope}
                      </span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <select
                      aria-label={'Role for ' + row.name}
                      value={row.scope}
                      disabled={busy||row.self}
                      onChange={e => void load({ action: 'scope', id: row.id, scope: e.target.value }, `Updated ${row.name} to ${e.target.value}.`)}
                      style={{ width: 'auto', minWidth: 190 }}
                    >
                      {scopes.map(s => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy||row.self}
                      onClick={() => void load({ action: 'access', id: row.id, enabled: !row.enabled }, `${row.name} ${row.enabled ? 'suspended' : 'restored'}.`)}
                    >
                      {row.self?'Your account':row.enabled ? 'Suspend' : 'Restore'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Recent Invitations */}
          {!!data?.invites.length && (
            <div style={{ display: 'grid', gap: 10 }}>
              <h3 style={{ margin: 0, color: '#0B3F36', fontSize: 16 }}>Recent Invitations</h3>
              <div style={{ display: 'grid', gap: 8 }}>
                {data.invites.map(row => {
                  const isPending = !row.usedAt && !row.revokedAt && Date.parse(row.expiresAt) > Date.now();
                  const label = row.usedAt ? 'Accepted' : row.revokedAt ? 'Revoked' : isPending ? 'Awaiting acceptance' : 'Expired';
                  const pillBg = row.usedAt ? '#D1FAE5' : isPending ? '#FEF3C7' : '#F3F4F6';
                  const pillFg = row.usedAt ? '#065F46' : isPending ? '#92400E' : '#4B5563';
                  return (
                    <div
                      key={row.id}
                      style={{
                        background: '#FBF8F3',
                        border: '1px solid #E5DFD3',
                        borderRadius: 14,
                        padding: '11px 14px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 10,
                      }}
                    >
                      <div>
                        <strong style={{ color: '#0B3F36' }}>{row.name}</strong> <span style={{ color: '#566B6B', fontSize: 13 }}>({row.email})</span>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4, fontSize: 12, color: '#566B6B' }}>
                          <span>Scope: <strong>{row.scope}</strong></span>
                          <span style={{ background: pillBg, color: pillFg, padding: '2px 8px', borderRadius: 99, fontWeight: 700, fontSize: 11 }}>{label}</span>
                        </div>
                      </div>
                      {isPending && (
                        <button type="button" className="secondary" disabled={busy} onClick={() => void load({ action: 'revoke', id: row.id }, `Revoked invitation for ${row.email}.`)}>
                          Revoke
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* TAB 2: Custom Roles & Visual Permission Matrix */
        <div style={{ display: 'grid', gap: 18 }}>
          <p className="sub">These templates are for planning. To change access, assign a staff role in the team list.</p>
          {roles.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,290px),1fr))', gap: 14 }}>
              {roles.map(r => (
                <article
                  key={r.code}
                  style={{
                    background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                    border: '1px solid rgba(15,61,62,0.1)',
                    borderTop: '4px solid #E8A838',
                    borderRadius: 20,
                    padding: 16,
                    display: 'grid',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div>
                      <strong style={{ fontSize: 15.5, color: '#0B3F36' }}>{r.name}</strong>
                      <div style={{ fontSize: 12, color: '#566B6B', marginTop: 2 }}>
                        <code>{r.code}</code> · {r.permissions.length}/{ALL_PERMS.length} enabled
                      </div>
                    </div>
                    <button type="button" className="secondary" style={{ minHeight: 32, padding: '4px 11px', fontSize: 12 }} onClick={() => editRole(r)}>
                      Edit
                    </button>
                  </div>
                  {!!r.description && <p style={{ margin: 0, fontSize: 12.5, color: '#566B6B' }}>{r.description}</p>}
                  <div style={{ background: '#FFFFFF', borderRadius: 14, padding: '10px 12px', border: '1px solid rgba(15,61,62,0.08)', display: 'grid', gap: 8 }}>
                    {ALL_PERMS.map(perm => {
                      const active = r.permissions.includes(perm.key);
                      return (
                        <div key={perm.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 700, color: active ? '#0B3F36' : '#6B7280' }}>
                            <span aria-hidden="true" className="heritage-icon" dangerouslySetInnerHTML={{ __html: icons[perm.icon] }} />
                            {perm.label}
                          </span>
                          <PermToggle
                            checked={active}
                            disabled={busy}
                            label={`Toggle ${perm.label} for ${r.name}`}
                            onChange={() => void toggleExistingRolePerm(r, perm.key)}
                          />
                        </div>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          )}

          {/* Create / Edit Role Studio with Grouped Permission Matrix */}
          <form
            className="receipt"
            style={{
              background: '#FFFFFF',
              border: '1.5px solid #0F766E',
              borderRadius: 20,
              padding: 18,
              display: 'grid',
              gap: 14,
              color: '#132222',
            }}
            onSubmit={e => void saveRole(e)}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <strong style={{ fontSize: 16, color: '#0B3F36' }}>
                  {isUpdatingExistingRole ? `Edit Custom Role · ${computedCode}` : '+ Create Custom Role'}
                </strong>
                <div style={{ fontSize: 12.2, color: '#566B6B' }}>Pick a preset or toggle individual permissions across operations, finance &amp; governance</div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {ROLE_PRESETS.map(p => (
                  <button key={p.code} type="button" className="secondary" style={{ padding: '4px 11px', minHeight: 32, fontSize: 12 }} onClick={() => applyPreset(p)}>
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,200px),1fr))', gap: 10 }}>
              <label>
                Role Name
                <input
                  value={roleName}
                  onChange={e => {
                    const v = e.target.value;
                    setRoleName(v);
                    if (!roleCodeTouched) setRoleCode(slugify(v));
                  }}
                  placeholder="e.g. Regional Operations Lead"
                  required
                  minLength={2}
                  maxLength={60}
                />
              </label>
              <label>
                Role Code (auto-formatted)
                <input
                  value={roleCode}
                  onChange={e => {
                    setRoleCodeTouched(true);
                    setRoleCode(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32));
                  }}
                  placeholder="e.g. regional_ops"
                  required
                  maxLength={32}
                />
              </label>
              <label>
                Description (optional)
                <input value={roleDesc} onChange={e => setRoleDesc(e.target.value)} placeholder="Scope of responsibilities" maxLength={200} />
              </label>
            </div>

            <div style={{ display: 'grid', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <strong style={{ fontSize: 13.5, color: '#0B3F36' }}>
                  Permission Matrix ({selectedPerms.length} / {ALL_PERMS.length} enabled)
                </strong>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="secondary" style={{ padding: '4px 11px', minHeight: 32, fontSize: 12 }} onClick={() => setSelectedPerms(ALL_PERMS.map(p => p.key))}>
                    Enable All
                  </button>
                  <button type="button" className="secondary" style={{ padding: '4px 11px', minHeight: 32, fontSize: 12 }} onClick={() => setSelectedPerms([])}>
                    Clear All
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,260px),1fr))', gap: 12 }}>
                {PERM_GROUPS.map(group => (
                  <div
                    key={group.title}
                    style={{
                      background: 'linear-gradient(180deg,#FCFBF8,#F6F1E7)',
                      border: '1px solid rgba(15,61,62,0.09)',
                      borderRadius: 16,
                      padding: 13,
                      display: 'grid',
                      gap: 10,
                      alignContent: 'start',
                    }}
                  >
                    <div style={{ fontSize: 11.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#0B3F36' }}>
                      {group.title}
                    </div>
                    {group.items.map(perm => {
                      const active = selectedPerms.includes(perm.key);
                      return (
                        <div
                          key={perm.key}
                          onClick={() => togglePerm(perm.key)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            padding: '9px 11px',
                            borderRadius: 12,
                            cursor: 'pointer',
                            border: `1.5px solid ${active ? '#0F766E' : 'rgba(15,61,62,0.1)'}`,
                            background: active ? '#E4F3EB' : '#FFFFFF',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0 }}>
                            <span
                              aria-hidden="true"
                              className="heritage-icon"
                              style={{ color: active ? '#0B3F36' : '#566B6B', marginTop: 2 }}
                              dangerouslySetInnerHTML={{ __html: icons[perm.icon] }}
                            />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: 12.8, color: '#0B3F36' }}>{perm.label}</div>
                              <div style={{ fontSize: 11, color: '#566B6B', lineHeight: 1.3 }}>{perm.desc}</div>
                            </div>
                          </div>
                          <div onClick={e => e.stopPropagation()}>
                            <PermToggle checked={active} label={`Toggle ${perm.label}`} onChange={() => togglePerm(perm.key)} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              {!!(roleCode || roleName) && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setRoleCode('');
                    setRoleCodeTouched(false);
                    setRoleName('');
                    setRoleDesc('');
                    setSelectedPerms(['dispatch', 'analytics']);
                  }}
                >
                  Reset
                </button>
              )}
              <button disabled={busy} className="primary">
                {isUpdatingExistingRole ? 'Update Role' : 'Save Custom Role'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
