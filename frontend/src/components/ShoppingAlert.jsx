import { useEffect, useId, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { API_BASE_URL } from '../data/config';

export default function ShoppingAlert({ authUser, productId, sizes = [], drop }) {
    const id = useId();
    const location = useLocation();
    const [enabled, setEnabled] = useState(false);
    const [size, setSize] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        fetch(`${API_BASE_URL}/api/shopping-alerts`, { signal: controller.signal })
            .then(response => response.ok ? response.json() : null)
            .then(data => setEnabled(data?.enabled === true))
            .catch(() => {});
        return () => controller.abort();
    }, []);

    if (!enabled) return null;
    const selectedSize = sizes.includes(size) ? size : sizes[0];
    async function update(method) {
        setBusy(true);
        setMessage('');
        try {
            const response = await fetch(`${API_BASE_URL}/api/shopping-alerts`, {
                method,
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await authUser.getIdToken()}` },
                body: JSON.stringify(drop ? { drop } : { productId, size: selectedSize }),
            });
            if (!response.ok) {
                const error = await response.json().catch(() => ({}));
                throw new Error(error.error || 'Could not update your alert. Please try again.');
            }
            setMessage(method === 'DELETE' ? 'Alert cancelled.' : 'Alert saved.');
        } catch (error) {
            setMessage(error.message);
        } finally {
            setBusy(false);
        }
    }

    return <section id={drop ? undefined : "stock-alert"} className="shopping-alert">
        <strong>{drop ? 'Get a drop email' : 'Notify me when my size returns'}</strong>
        <p>{drop ? 'One email five hours after launch if the drop is still open and styles are available.'
            : 'One email once your size has been back in stock for five hours.'}</p>
        {!authUser?.emailVerified
            ? <p><Link to="/auth" state={{ from: location.pathname + location.search }}>Sign in</Link> with a verified email to request an alert.</p>
            : <div className="shopping-alert__actions">
                {!drop && <><label htmlFor={id}>Size</label><select id={id} value={selectedSize} onChange={event => { setSize(event.target.value); setMessage(''); }}>
                    {sizes.map(option => <option key={option}>{option}</option>)}
                </select></>}
                <button type="button" className="btn-primary" disabled={busy} onClick={() => update('POST')}>Email me</button>
                <button type="button" disabled={busy} onClick={() => update('DELETE')}>Cancel alert</button>
            </div>}
        <p role="status">{message}</p>
    </section>;
}
