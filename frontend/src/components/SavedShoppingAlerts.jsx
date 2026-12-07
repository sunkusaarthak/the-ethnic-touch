import { useEffect, useState } from 'react';
import { Bell, ChevronDown } from 'lucide-react';
import { API_BASE_URL } from '../data/config';
import { SavedAlertsSkeleton } from './LoadingSkeletons';
import './StorePreferences.css';

export default function SavedShoppingAlerts({ user }) {
    const [alerts, setAlerts] = useState([]);
    const [open, setOpen] = useState(false);
    const [status, setStatus] = useState('');
    const [cancelling, setCancelling] = useState(false);
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        async function load() {
            setStatus('Loading alerts…');
            try {
                const response = await fetch(`${API_BASE_URL}/api/shopping-alerts/mine`, {
                    headers: { Authorization: `Bearer ${await user.getIdToken()}` }, signal: controller.signal,
                });
                if (!response.ok) throw new Error();
                setAlerts(await response.json());
                setStatus('');
            } catch {
                if (!controller.signal.aborted) setStatus('Could not load alerts. Close and reopen this section to try again.');
            }
        }
        load();
        return () => controller.abort();
    }, [user, open]);

    async function cancel(alert) {
        setCancelling(true);
        try {
            const response = await fetch(`${API_BASE_URL}/api/shopping-alerts`, {
                method: 'DELETE', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
                body: JSON.stringify({ productId: alert.productId, size: alert.size, drop: alert.drop }),
            });
            if (!response.ok) throw new Error();
            setAlerts(current => current.filter(item => item !== alert));
            setStatus('Alert cancelled.');
        } catch {
            setStatus('Could not cancel this alert. Please try again.');
        } finally {
            setCancelling(false);
        }
    }

    return <details className="account-preference-card account-alerts" onToggle={event => setOpen(event.currentTarget.open)}>
        <summary className="account-preference-header">
            <span className="account-preference-icon"><Bell size={19} aria-hidden="true" /></span>
            <span>Restock and launch alerts</span>
            <ChevronDown className="account-alerts-chevron" size={17} aria-hidden="true" />
        </summary>
        <div className="account-preference-body">
            {status === 'Loading alerts…' ? (
                <SavedAlertsSkeleton />
            ) : (
                <p className="account-preference-status" role="status">{status || (alerts.length === 0 ? 'No pending alerts.' : '')}</p>
            )}
            {alerts.length > 0 && <ul>{alerts.map(alert =>
                <li key={JSON.stringify([alert.productId, alert.size, alert.drop])}>
                    <span>{alert.label}{alert.size && ` · Size ${alert.size}`}</span>
                    <button className="account-preference-button" type="button" disabled={cancelling} onClick={() => cancel(alert)}>Cancel alert</button>
                </li>)}</ul>}
        </div>
    </details>;
}
