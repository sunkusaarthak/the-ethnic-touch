import { useEffect, useId, useState } from 'react';
import { Mail, RotateCw } from 'lucide-react';
import { API_BASE_URL } from '../data/config';
import './StorePreferences.css';

async function requestPreference(user, method, value, signal) {
    const response = await fetch(`${API_BASE_URL}/api/profile/promotional-email`, {
        method,
        signal,
        headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' },
        body: method === 'PUT' ? JSON.stringify({ enabled: value }) : undefined,
    });
    if (response.status === 401 || response.status === 403) {
        throw new Error('Sign in again to manage promotional emails.');
    }
    if (!response.ok) throw new Error(method === 'GET' ? 'Email preferences are unavailable. Try again shortly.' : 'Could not save your email preference.');
    return response.json();
}

export default function PromotionalEmailPreference({ user, onDismiss, onShown, prompt = false }) {
    const id = useId();
    const [enabled, setEnabled] = useState(null);
    const [checked, setChecked] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [retry, setRetry] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        setError('');
        setEnabled(null);
        requestPreference(user, 'GET', undefined, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])).then(data => {
            if (!controller.signal.aborted) {
                setEnabled(data.enabled === true);
                setChecked(data.enabled === true);
            }
        }).catch(err => {
            if (!controller.signal.aborted) {
                setError(err.name === 'TimeoutError' || err instanceof TypeError
                    ? 'Email preferences are unavailable. Try again shortly.' : err.message);
            }
        });
        return () => controller.abort();
    }, [user, retry]);

    useEffect(() => {
        if (!prompt || enabled !== false || !onShown) return;
        const recordIfVisible = () => {
            if (document.visibilityState === 'visible') onShown();
        };
        recordIfVisible();
        document.addEventListener('visibilitychange', recordIfVisible);
        return () => document.removeEventListener('visibilitychange', recordIfVisible);
    }, [prompt, enabled, onShown]);

    async function submit(event) {
        event.preventDefault();
        if (busy || (prompt && !checked)) return;
        setBusy(true);
        setError('');
        setMessage('');
        try {
            const data = await requestPreference(user, 'PUT', checked, AbortSignal.timeout(10000));
            setEnabled(data.enabled === true);
            setMessage(data.enabled ? 'Promotional emails enabled.' : 'Promotional emails turned off.');
            onDismiss?.();
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }

    if (prompt && (enabled === null || enabled)) return null;
    const Wrapper = prompt ? 'aside' : 'section';
    return <Wrapper className={prompt ? 'store-preferences account-preference-popup' : 'account-preference-card'} aria-labelledby={id + '-heading'}>
        <header className="account-preference-header">
            <span className="account-preference-icon"><Mail size={19} aria-hidden="true" /></span>
            <h2 id={id + '-heading'}>Promotional emails</h2>
        </header>
        <form onSubmit={submit} className={prompt ? undefined : 'account-preference-body'}>
            {enabled === null ? <div className="account-preference-feedback">
                <p className="account-preference-status" role="status">{error || 'Loading email preference…'}</p>
                {error && <button className="account-preference-button" type="button" onClick={() => setRetry(value => value + 1)}>
                    <RotateCw size={14} aria-hidden="true" /> Try again
                </button>}
            </div> : <>
                <label htmlFor={id} className="store-preferences__check">
                    <input id={id} type="checkbox" checked={checked} disabled={busy || (!user.emailVerified && !checked)}
                        onChange={event => setChecked(event.target.checked)} />
                    Email me promotions and discounts from The Ethnic Touch.
                </label>
                <p>{!user.emailVerified
                    ? 'Verify your email to subscribe.'
                    : prompt
                        ? 'You can turn this off in your profile.'
                        : 'Get early access to Jaipur cotton drops, festive edits, and member offers.'}</p>
                <div className="store-preferences__actions">
                    <button type="submit" disabled={busy || enabled === checked} className={prompt ? undefined : 'account-preference-button account-preference-button--primary'}>{busy ? 'Saving…' : 'Save preference'}</button>
                    {prompt && <button type="button" disabled={busy} onClick={onDismiss}>No thanks</button>}
                </div>
                <p className="account-preference-status" role="status">{error || message}</p>
            </>}
        </form>
    </Wrapper>;
}
