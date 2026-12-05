import { useEffect, useId, useState } from 'react';
import { MapPin, CheckCircle2 } from 'lucide-react';
import { fetchWithAuth } from '../utils/apiClient';
import { formatError } from '../utils/errors';

export default function OrderAddressCompletionForm({
    order,
    onAddressSaved,
    title = 'Payment Confirmed — Add Your Delivery Address',
    subtitle = 'Add your flat, house number, and street so our courier partner can dispatch your order.',
    compact = false,
}) {
    const headingId = useId();
    const [street, setStreet] = useState('');
    const [landmark, setLandmark] = useState('');
    const [city, setCity] = useState(order?.shippingCity || '');
    const [stateName, setStateName] = useState(order?.shippingState || '');
    const [saveToProfile, setSaveToProfile] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        setCity(prev => prev || order?.shippingCity || '');
        setStateName(prev => prev || order?.shippingState || '');
    }, [order?.shippingCity, order?.shippingState]);

    if (!order?.id) return null;

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        const cleanStreet = street.trim();
        const cleanCity = city.trim();
        const cleanState = stateName.trim();
        if (cleanStreet.length < 3) {
            setError('Please enter your flat / house number and street address.');
            return;
        }
        if (cleanCity.length < 2 || cleanState.length < 2) {
            setError('Please enter a valid city and state.');
            return;
        }
        setSaving(true);
        try {
            const res = await fetchWithAuth(`/api/orders/${encodeURIComponent(order.id)}/address`, {
                method: 'PATCH',
                body: JSON.stringify({
                    shippingName: order.shippingName || '',
                    shippingPhone: order.shippingPhone || '',
                    shippingAddress: cleanStreet,
                    landmark: landmark.trim(),
                    shippingCity: cleanCity,
                    shippingState: cleanState,
                    saveToProfile,
                }),
            });
            const updatedOrder = await res.json();
            onAddressSaved?.(updatedOrder);
        } catch (err) {
            setError(formatError(err, 'Could not save your delivery address. Please try again.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <section
            aria-labelledby={headingId}
            style={{
                background: '#FFFDF9',
                border: '1.5px solid #E4C8A8',
                borderRadius: compact ? '12px' : '16px',
                padding: compact ? '1rem' : '1.35rem',
                textAlign: 'left',
                boxShadow: '0 8px 24px rgba(143, 94, 54, 0.08)',
            }}
        >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.65rem', marginBottom: '0.9rem' }}>
                <span style={{
                    width: '34px',
                    height: '34px',
                    borderRadius: '10px',
                    background: '#FFF4E5',
                    color: '#7A4100',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                }}>
                    <MapPin size={18} aria-hidden="true" />
                </span>
                <div>
                    <h2 id={headingId} style={{
                        margin: 0,
                        fontFamily: 'var(--font-heading)',
                        fontSize: compact ? '1.05rem' : '1.2rem',
                        color: '#2D2A26',
                        fontWeight: 600,
                    }}>
                        {title}
                    </h2>
                    <p style={{ margin: '0.25rem 0 0', fontSize: '0.84rem', color: '#5C5854', lineHeight: 1.5 }}>
                        {subtitle}
                    </p>
                </div>
            </div>

            {order.shippingZipCode && (
                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '0.5rem',
                    padding: '0.55rem 0.8rem',
                    borderRadius: '8px',
                    background: '#F7F1EB',
                    border: '1px solid #E5D7C8',
                    marginBottom: '0.95rem',
                    fontSize: '0.82rem',
                    color: '#4A3F37',
                }}>
                    <span>
                        Verified Pincode: <strong style={{ fontFamily: 'monospace', color: '#2D2A26' }}>{order.shippingZipCode}</strong>
                    </span>
                    <span style={{ color: '#6E4221', fontWeight: 500 }}>
                        {order.checkoutType === 'hyderabad_instant'
                            ? 'Locked for Hyderabad Instant Courier'
                            : 'Locked from shipping calculation'}
                    </span>
                </div>
            )}

            {error && (
                <div role="alert" style={{
                    marginBottom: '0.85rem',
                    padding: '0.65rem 0.85rem',
                    borderRadius: '8px',
                    background: '#FDECEC',
                    border: '1px solid #F5C2C2',
                    color: '#991B1B',
                    fontSize: '0.84rem',
                }}>
                    {error}
                </div>
            )}

            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                <label className="profile-field" style={{ margin: 0 }}>
                    <span>Flat / House No., Building &amp; Street *</span>
                    <input
                        className="profile-input"
                        type="text"
                        value={street}
                        onChange={e => setStreet(e.target.value)}
                        placeholder="e.g., Flat 402, Lotus Enclave, Jubilee Hills"
                        required
                        disabled={saving}
                    />
                </label>

                <label className="profile-field" style={{ margin: 0 }}>
                    <span>Landmark / Area</span>
                    <input
                        className="profile-input"
                        type="text"
                        value={landmark}
                        onChange={e => setLandmark(e.target.value)}
                        placeholder="e.g., Near Apollo Hospital Gate 2"
                        disabled={saving}
                    />
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem' }}>
                    <label className="profile-field" style={{ margin: 0 }}>
                        <span>City *</span>
                        <input
                            className="profile-input"
                            type="text"
                            value={city}
                            onChange={e => setCity(e.target.value)}
                            required
                            disabled={saving}
                        />
                    </label>
                    <label className="profile-field" style={{ margin: 0 }}>
                        <span>State *</span>
                        <input
                            className="profile-input"
                            type="text"
                            value={stateName}
                            onChange={e => setStateName(e.target.value)}
                            required
                            disabled={saving}
                        />
                    </label>
                </div>

                <label style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    fontSize: '0.85rem',
                    color: '#4A4540',
                    cursor: 'pointer',
                    userSelect: 'none',
                }}>
                    <input
                        type="checkbox"
                        checked={saveToProfile}
                        onChange={e => setSaveToProfile(e.target.checked)}
                        style={{ width: '16px', height: '16px', accentColor: '#8F5E36', cursor: 'pointer' }}
                    />
                    <span>Save to my address book</span>
                </label>

                <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={saving}
                    style={{
                        minHeight: '44px',
                        borderRadius: '50px',
                        padding: '0.6rem 1.5rem',
                        fontSize: '0.92rem',
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '0.45rem',
                    }}
                >
                    <CheckCircle2 size={16} aria-hidden="true" />
                    <span>{saving ? 'Saving Delivery Address…' : 'Save & Confirm Delivery Address'}</span>
                </button>
            </form>
        </section>
    );
}
