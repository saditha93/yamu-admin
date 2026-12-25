import { useState } from 'react';

type Request = <T>(path: string, body?: object) => Promise<T>;
type Preview = { mode: 'preview'; count: number; names: string[] };
type Sent = { mode: 'send'; count: number; recordedAt: string };

export function Broadcast({ request }: { request: Request }) {
  const [audience, setAudience] = useState<'available' | 'online' | 'all_approved'>('available');
  const [categoryCode, setCategoryCode] = useState('');
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const [sent, setSent] = useState<Sent>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(mode: 'preview' | 'send') {
    setBusy(true);
    setError('');
    setSent(undefined);
    try {
      const payload = {
        mode,
        audience,
        ...(categoryCode ? { categoryCode } : {}),
        message: message.trim(),
      };
      const result = await request<Preview | Sent>('admin/broadcast', payload);
      if (result.mode === 'preview') {
        setPreview(result);
      } else {
        setSent(result);
        setPreview(undefined);
        setMessage('');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Broadcast request failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="surface broadcast-card" aria-label="Driver broadcast">
      <div className="panel-head">
        <div>
          <h2>Driver broadcast</h2>
          <small className="queue-subtotal">Preview eligible drivers before recording an audited fleet announcement</small>
        </div>
      </div>

      <div className="broadcast-form">
        <select
          aria-label="Broadcast audience"
          value={audience}
          onChange={e => {
            setAudience(e.target.value as 'available' | 'online' | 'all_approved');
            setPreview(undefined);
          }}
        >
          <option value="available">Available online drivers</option>
          <option value="online">All online drivers</option>
          <option value="all_approved">All approved drivers</option>
        </select>
        <select
          aria-label="Vehicle category"
          value={categoryCode}
          onChange={e => {
            setCategoryCode(e.target.value);
            setPreview(undefined);
          }}
        >
          <option value="">All categories</option>
          <option value="tuk">Tuk</option>
          <option value="flex">Flex</option>
          <option value="standard">Standard</option>
          <option value="van">Van</option>
        </select>
        <input
          value={message}
          maxLength={240}
          placeholder="e.g. High demand near Ella Railway Station — move closer for faster trips"
          onChange={e => {
            setMessage(e.target.value);
            setPreview(undefined);
          }}
        />
        <button
          type="button"
          className="secondary"
          disabled={busy || message.trim().length < 5}
          onClick={() => void run('preview')}
        >
          Preview recipients
        </button>
      </div>

      {preview && (
        <div className="broadcast-preview">
          <div>
            <strong>{preview.count} eligible driver{preview.count === 1 ? '' : 's'}</strong>
            {preview.names.length > 0 && (
              <small> · {preview.names.join(', ')}{preview.count > preview.names.length ? '…' : ''}</small>
            )}
          </div>
          <button
            type="button"
            className="primary"
            disabled={busy || preview.count === 0}
            onClick={() => void run('send')}
          >
            Confirm &amp; send broadcast
          </button>
        </div>
      )}

      {sent && (
        <p className="broadcast-sent" role="status">
          Broadcast recorded for {sent.count} driver{sent.count === 1 ? '' : 's'} and logged to Audit log.
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
