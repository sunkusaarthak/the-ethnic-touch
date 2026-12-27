import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Circle, Loader2, LocateFixed, MapPin, ShieldCheck, Ticket, XCircle } from 'lucide-react';
import { apiClient } from '../utils/apiClient';
import { getOptimizedImageUrl } from '../utils/imageHelper';
import './tryAtHome.css';

const ALLOWED_AREAS = [
    'Manikonda', 'Puppalguda', 'Kajaguda', 'Shaikpet', 'Friends Colony', 'Gachibowly', 'Madhapur',
];

function expandCartUnits(cart) {
    const units = [];
    (cart || []).forEach((item) => {
        const qty = Math.max(1, Number(item.quantity || 1));
        for (let i = 0; i < qty; i += 1) {
            units.push({
                unitKey: `${item.id}::${item.size || ''}::${i}`,
                id: String(item.id),
                name: item.name,
                size: item.size || '',
                price: Number(item.price || 0),
                imageUrl: item.imageUrl || '',
                isPreorder: Boolean(item.isPreorder),
            });
        }
    });
    return units;
}

function collapseUnitsToPayload(selectedUnits) {
    const map = new Map();
    selectedUnits.forEach((u) => {
        const k = `${u.id}\u0000${u.size}`;
        const existing = map.get(k);
        if (existing) {
            existing.quantity += 1;
        } else {
            map.set(k, { productId: u.id, size: u.size, quantity: 1 });
        }
    });
    return Array.from(map.values());
}

export default function TryAtHomeCheckoutSection({
    cart,
    authUser,
    addresses,
    selectedAddressID,
    onSelectAddress,
    onOpenAddAddress,
    onBooked,
    onSwitchToNormal,
    onSelectionChange,
}) {
    const allUnits = useMemo(() => expandCartUnits(cart), [cart]);
    const [selectedKeys, setSelectedKeys] = useState(() =>
        allUnits.filter((u) => !u.isPreorder).slice(0, 2).map((u) => u.unitKey)
    );
    const [validation, setValidation] = useState(null);
    const [validating, setValidating] = useState(false);
    const [validateAttempt, setValidateAttempt] = useState(0);
    const [booking, setBooking] = useState(false);
    const [error, setError] = useState('');
    const [bookError, setBookError] = useState('');
    const [locating, setLocating] = useState(false);
    const [gpsCoords, setGpsCoords] = useState(null);
    const [gpsStatus, setGpsStatus] = useState(null);
    const [contactPhone, setContactPhone] = useState(() =>
        (authUser?.phoneNumber || '').replace(/^\+91/, '')
    );
    const [contactName, setContactName] = useState(() => authUser?.displayName || '');

    useEffect(() => {
        const validKeySet = new Set(allUnits.map((u) => u.unitKey));
        setSelectedKeys((prev) => {
            const kept = prev.filter((k) => validKeySet.has(k));
            if (kept.length > 0) return kept.slice(0, 2);
            return allUnits.filter((u) => !u.isPreorder).slice(0, 2).map((u) => u.unitKey);
        });
    }, [allUnits]);

    const selectedUnits = useMemo(
        () => allUnits.filter((u) => selectedKeys.includes(u.unitKey)),
        [allUnits, selectedKeys]
    );
    const activeAddr = useMemo(
        () => (addresses || []).find((a) => a.id === selectedAddressID) || (addresses || [])[0] || null,
        [addresses, selectedAddressID]
    );

    useEffect(() => {
        if (onSelectionChange) {
            onSelectionChange(
                selectedUnits.map((u) => ({
                    id: u.id,
                    name: u.name,
                    size: u.size,
                    price: u.price,
                    quantity: 1,
                    imageUrl: u.imageUrl,
                    isPreorder: u.isPreorder,
                }))
            );
        }
    }, [selectedUnits, onSelectionChange]);

    useEffect(() => {
        if (activeAddr?.phone && !contactPhone) setContactPhone(activeAddr.phone);
        if (activeAddr?.fullName && !contactName) setContactName(activeAddr.fullName);
    }, [activeAddr?.phone, activeAddr?.fullName, contactPhone, contactName]);

    const effectivePhone = (contactPhone || activeAddr?.phone || '').trim();
    const phoneDigits = effectivePhone.replace(/\D/g, '');
    const phoneValid = phoneDigits.length >= 10 && phoneDigits.length <= 15;
    const payloadItems = useMemo(() => collapseUnitsToPayload(selectedUnits), [selectedUnits]);
    // Do NOT include phone in the server validation key — phone is validated locally
    // so typing digits never spams /api/try-at-home/validate!
    const payloadKey = JSON.stringify([payloadItems, activeAddr?.id, activeAddr?.addressLine, activeAddr?.zipCode, gpsCoords?.latitude, gpsCoords?.longitude]);

    useEffect(() => {
        if (!authUser || !authUser.emailVerified) return;
        let cancelled = false;
        const timer = setTimeout(() => {
            setValidating(true);
            setError('');
            const body = {
                items: payloadItems,
                ...(phoneValid ? { phone: effectivePhone } : {}),
                ...(gpsCoords ? { latitude: gpsCoords.latitude, longitude: gpsCoords.longitude } : {}),
                ...(activeAddr
                    ? {
                        address: {
                            addressLine: activeAddr.addressLine,
                            city: activeAddr.city,
                            state: activeAddr.state,
                            zipCode: activeAddr.zipCode,
                        },
                    }
                    : {}),
            };
            apiClient
                .post('/api/try-at-home/validate', body)
                .then((res) => {
                    if (!cancelled) setValidation(res);
                })
                .catch((err) => {
                    if (!cancelled) {
                        setValidation(null);
                        const msg = err?.message || '';
                        if (/failed to fetch|networkerror|load failed/i.test(msg)) {
                            setError('Unable to reach the server right now. Please make sure the backend is running and try again.');
                        } else {
                            setError(msg || 'Could not validate Try at Home eligibility.');
                        }
                    }
                })
                .finally(() => {
                    if (!cancelled) setValidating(false);
                });
        }, 350);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [authUser, payloadKey, validateAttempt]);

    // Merge server checks with instant local phone validation so the user gets
    // immediate feedback while typing with zero extra API calls.
    const mergedChecks = useMemo(() => {
        const base = (validation?.checks || []).filter((c) => c.key !== 'phone');
        return [
            ...base,
            {
                key: 'phone',
                label: 'Contact phone number',
                ok: phoneValid,
                message: phoneValid
                    ? 'Rider contact number provided.'
                    : 'Enter a valid 10-digit phone number so our rider can reach you.',
            },
        ];
    }, [validation, phoneValid]);

    const serverValidWithoutPhone = useMemo(() => {
        if (!validation) return false;
        const nonPhone = (validation.checks || []).filter((c) => c.key !== 'phone');
        return nonPhone.length > 0 && nonPhone.every((c) => c.ok);
    }, [validation]);

    const canBook = Boolean(serverValidWithoutPhone && phoneValid && (activeAddr || gpsCoords));

    const [limitHint, setLimitHint] = useState('');

    const toggleUnit = (unit) => {
        if (unit.isPreorder) return;
        setSelectedKeys((prev) => {
            if (prev.includes(unit.unitKey)) {
                setLimitHint('');
                return prev.filter((k) => k !== unit.unitKey);
            }
            if (prev.length >= 2) {
                setLimitHint('Updated selection to keep your 2-kurti Try at Home limit.');
                return [prev[1], unit.unitKey];
            }
            setLimitHint('');
            return [...prev, unit.unitKey];
        });
    };

    const handleUseLocation = () => {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
            setGpsStatus({ ok: false, text: 'Location is not supported in this browser. Add a delivery address to check.' });
            return;
        }
        setLocating(true);
        setGpsStatus(null);
        navigator.geolocation.getCurrentPosition(
            async (pos) => {
                const coords = {
                    latitude: pos.coords.latitude,
                    longitude: pos.coords.longitude,
                };
                setGpsCoords(coords);
                try {
                    const res = await apiClient.post('/api/try-at-home/eligibility', coords);
                    if (res.eligible) {
                        setGpsStatus({
                            ok: true,
                            text: activeAddr
                                ? `GPS pin saved (${res.distanceKm} km from Kajaguda Lake) — attached to your address for faster delivery routing!`
                                : `Your location is ${res.distanceKm} km from Kajaguda Lake — eligible! Enter your phone number below to book directly with GPS.`,
                        });
                    } else {
                        setGpsStatus({
                            ok: false,
                            text: `Your location is ${res.distanceKm} km from Kajaguda Lake (limit is 10 km). You can still add an address in one of the 7 eligible areas.`,
                        });
                    }
                } catch (err) {
                    const msg = err?.message || '';
                    setGpsStatus({
                        ok: false,
                        text: /failed to fetch|networkerror|load failed/i.test(msg)
                            ? 'Unable to reach the server to calculate distance. Please try again.'
                            : msg || 'Could not verify your current location.',
                    });
                } finally {
                    setLocating(false);
                }
            },
            (geoErr) => {
                setLocating(false);
                const msg = geoErr?.code === 1
                    ? 'Location permission denied. Add a delivery address to check eligibility.'
                    : 'Could not get your current location. Add a delivery address instead.';
                setGpsStatus({ ok: false, text: msg });
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
        );
    };

    const handleBook = async () => {
        if (!canBook) return;
        setBooking(true);
        setBookError('');
        try {
            await apiClient.post('/api/try-at-home/book', {
                items: payloadItems,
                address: {
                    fullName: (contactName || activeAddr?.fullName || authUser?.displayName || 'Customer').trim(),
                    phone: effectivePhone,
                    addressLine: activeAddr?.addressLine || '',
                    city: activeAddr?.city || 'Hyderabad',
                    state: activeAddr?.state || 'Telangana',
                    zipCode: activeAddr?.zipCode || '',
                    ...(gpsCoords ? { latitude: gpsCoords.latitude, longitude: gpsCoords.longitude } : {}),
                },
            });
            onBooked(payloadItems);
        } catch (err) {
            setBookError(err.message || 'Could not book Try at Home.');
        } finally {
            setBooking(false);
        }
    };

    if (!authUser?.emailVerified) {
        return (
            <section className="tah-co-card">
                <h3 className="tah-co-title"><Ticket size={18} /> Try at Home</h3>
                <p style={{ fontSize: '0.88rem', color: '#5C5854', margin: '0.6rem 0 1rem' }}>
                    Please verify your email address to use a free Try-on ticket.
                </p>
                <button type="button" className="btn btn-outline" onClick={onSwitchToNormal}>
                    Switch to Normal Checkout
                </button>
            </section>
        );
    }

    const noTickets = validation && validation.availableTickets === 0;

    return (
        <section className="tah-co-card" aria-labelledby="tah-checkout-heading">
            <div className="tah-co-head">
                <h3 id="tah-checkout-heading" className="tah-co-title">
                    <Ticket size={19} /> Try at Home Booking
                </h3>
                {validation && (
                    <span className={`tah-co-ticket-chip ${validation.availableTickets > 0 ? 'has-ticket' : 'no-ticket'}`}>
                        <Ticket size={13} />
                        {validation.availableTickets} {validation.availableTickets === 1 ? 'Ticket' : 'Tickets'} Available
                    </span>
                )}
            </div>

            {noTickets && (
                <div style={{
                    background: '#FFF6E5',
                    border: '1px solid #F2C97D',
                    color: '#7A4A0B',
                    borderRadius: '12px',
                    padding: '0.9rem 1rem',
                    marginBottom: '1.1rem',
                    fontSize: '0.86rem',
                    lineHeight: 1.45,
                }}>
                    <strong>Order kurtis for more try-ons!</strong>
                    <div style={{ marginTop: '0.25rem' }}>
                        Every paid order earns 1 free Try-on ticket (valid for 1 month).{' '}
                        <Link to="/profile/try-at-home#earn-tickets" style={{ color: '#8F5E36', fontWeight: 700, textDecoration: 'underline' }}>
                            View ticket rules
                        </Link>
                    </div>
                </div>
            )}

            {/* Step 1: Select up to 2 kurtis */}
            <div style={{ marginBottom: '1.15rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.55rem' }}>
                    <strong style={{ fontSize: '0.88rem', color: '#2D2A26', display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
                        <span className="et-step-num">1</span> Select Kurtis to Try
                    </strong>
                    <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#8F5E36', background: '#FAF1E6', padding: '2px 9px', borderRadius: '999px' }}>
                        {selectedUnits.length} / 2 selected
                    </span>
                </div>
                <p style={{ fontSize: '0.8rem', color: '#6C6863', margin: '0 0 0.7rem', lineHeight: 1.45 }}>
                    Choose up to 2 units from your cart (even 2 of the same kurti/size). Any unselected items stay safely in your cart.
                </p>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                    {allUnits.map((unit) => {
                        const checked = selectedKeys.includes(unit.unitKey);
                        const isBlocked = unit.isPreorder;
                        return (
                            <label
                                key={unit.unitKey}
                                className={`tah-co-unit ${checked ? 'is-checked' : ''} ${isBlocked ? 'is-disabled' : ''}`}
                                style={{ cursor: isBlocked ? 'not-allowed' : 'pointer' }}
                            >
                                <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={isBlocked}
                                    onChange={() => toggleUnit(unit)}
                                    style={{
                                        width: '17px',
                                        height: '17px',
                                        margin: 0,
                                        padding: 0,
                                        accentColor: '#8F5E36',
                                        flexShrink: 0,
                                        cursor: isBlocked ? 'not-allowed' : 'pointer',
                                        boxShadow: 'none',
                                    }}
                                />
                                {unit.imageUrl && (
                                    <img
                                        src={getOptimizedImageUrl(unit.imageUrl)}
                                        alt=""
                                        className="tah-co-thumb"
                                    />
                                )}
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ fontWeight: 600, fontSize: '0.86rem', color: '#2D2A26', lineHeight: 1.3 }}>
                                        {unit.name}{' '}
                                        {unit.isPreorder && (
                                            <span style={{ fontSize: '0.64rem', background: '#EDE9FE', color: '#6D28D9', padding: '2px 6px', borderRadius: '4px', fontWeight: 700, marginLeft: '4px' }}>
                                                PREORDER
                                            </span>
                                        )}
                                    </div>
                                    <div style={{ fontSize: '0.77rem', color: '#6C6863', marginTop: '2px' }}>
                                        {unit.size ? `Size: ${unit.size} · ` : ''}₹{unit.price.toLocaleString('en-IN')}
                                    </div>
                                </div>
                            </label>
                        );
                    })}
                </div>
                {limitHint && (
                    <p style={{ margin: '0.45rem 0 0', fontSize: '0.74rem', color: '#8F5E36' }}>
                        {limitHint}
                    </p>
                )}
            </div>

            {/* Step 2: Delivery Address */}
            <div style={{ marginBottom: '1.15rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.55rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '0.88rem', color: '#2D2A26', display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
                        <span className="et-step-num">2</span> Delivery Address
                    </strong>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                        <button
                            type="button"
                            onClick={handleUseLocation}
                            disabled={locating}
                            style={{ background: 'none', border: 'none', color: '#8F5E36', fontSize: '0.78rem', fontWeight: 600, cursor: locating ? 'wait' : 'pointer', padding: 0, display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                            {locating ? <Loader2 size={13} style={{ animation: 'spin-checkout 1s linear infinite' }} /> : <LocateFixed size={13} />}
                            {locating ? 'Locating…' : gpsCoords ? 'Update GPS Pin' : activeAddr ? 'Pin Location (Faster Route)' : 'Use Current Location'}
                        </button>
                        {(addresses || []).length > 0 && (
                            <button
                                type="button"
                                onClick={onOpenAddAddress}
                                style={{ background: 'none', border: 'none', color: '#8F5E36', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer', padding: 0 }}
                            >
                                + Add Address
                            </button>
                        )}
                    </div>
                </div>
                {gpsStatus && (
                    <div
                        style={{
                            marginBottom: '0.6rem',
                            padding: '0.55rem 0.75rem',
                            borderRadius: '9px',
                            fontSize: '0.78rem',
                            lineHeight: 1.4,
                            background: gpsStatus.ok ? '#F0FAF3' : '#FAF6F0',
                            border: `1px solid ${gpsStatus.ok ? '#BFE5CB' : '#E6D9CB'}`,
                            color: gpsStatus.ok ? '#166534' : '#6B533E',
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: '6px',
                        }}
                    >
                        {gpsStatus.ok
                            ? <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: '1px' }} />
                            : <MapPin size={15} style={{ flexShrink: 0, marginTop: '1px' }} />}
                        <span>{gpsStatus.text}</span>
                    </div>
                )}
                {(addresses || []).length === 0 ? (
                    <div className="tah-co-empty-addr">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            <MapPin size={15} color="#8F5E36" />
                            No saved delivery address yet.
                        </span>
                        <button
                            type="button"
                            className="tah-co-retry-btn"
                            onClick={onOpenAddAddress}
                        >
                            + Add Delivery Address
                        </button>
                    </div>
                ) : (
                    <div className="et-address-list">
                        {addresses.map((addr) => {
                            const active = activeAddr?.id === addr.id;
                            return (
                                <button
                                    key={addr.id}
                                    type="button"
                                    onClick={() => onSelectAddress(addr.id)}
                                    className={`et-address-card ${active ? 'is-selected' : ''}`}
                                    style={{ width: '100%', textAlign: 'left' }}
                                >
                                    <MapPin size={17} color={active ? '#8F5E36' : '#8C8278'} style={{ flexShrink: 0, marginTop: '2px' }} />
                                    <div style={{ fontSize: '0.82rem', color: '#2D2A26', lineHeight: 1.45 }}>
                                        <strong>{addr.fullName}</strong>
                                        {addr.phone && <span style={{ color: '#6C6863' }}> · {addr.phone}</span>}
                                        <div style={{ color: '#5C5854', marginTop: '2px' }}>
                                            {addr.addressLine}, {addr.city}, {addr.state} - {addr.zipCode}
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                )}
                <p style={{ fontSize: '0.74rem', color: '#7D746B', margin: '0.5rem 0 0', lineHeight: 1.45 }}>
                    Serviceable within <strong>10 km of Kajaguda Lake</strong> or in: {ALLOWED_AREAS.join(', ')}.
                    {activeAddr && !gpsCoords && ' Sharing your GPS pin helps our rider find the fastest route.'}
                </p>

                {/* Mandatory Rider Contact Phone */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.6rem', marginTop: '0.85rem' }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.76rem', fontWeight: 600, color: '#5C544C' }}>
                        <span>Contact Phone Number * (For Rider)</span>
                        <input
                            type="tel"
                            placeholder="10-digit mobile number"
                            value={contactPhone}
                            onChange={(e) => setContactPhone(e.target.value)}
                            required
                            style={{
                                height: '36px',
                                borderRadius: '8px',
                                border: '1px solid #DCD1C4',
                                padding: '0 0.7rem',
                                fontSize: '0.82rem',
                                color: '#2D2A26',
                                background: '#FFFEFC',
                            }}
                        />
                    </label>
                    {!activeAddr && (
                        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.76rem', fontWeight: 600, color: '#5C544C' }}>
                            <span>Your Name (Optional)</span>
                            <input
                                type="text"
                                placeholder="Recipient name"
                                value={contactName}
                                onChange={(e) => setContactName(e.target.value)}
                                style={{
                                    height: '36px',
                                    borderRadius: '8px',
                                    border: '1px solid #DCD1C4',
                                    padding: '0 0.7rem',
                                    fontSize: '0.82rem',
                                    color: '#2D2A26',
                                    background: '#FFFEFC',
                                }}
                            />
                        </label>
                    )}
                </div>
            </div>

            {/* Step 3: Live Validation Checklist */}
            <div className="tah-co-checklist">
                <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#7D746B', marginBottom: error || validating || (validation?.checks || []).length > 0 ? '0.5rem' : 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <ShieldCheck size={14} color="#8F5E36" />
                        {validating ? 'Running Try at Home Checks…' : 'Eligibility Checklist'}
                    </span>
                    {error && !validating && (
                        <button type="button" className="tah-co-retry-btn" onClick={() => setValidateAttempt((n) => n + 1)}>
                            Retry
                        </button>
                    )}
                </div>
                {validating ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', color: '#8F5E36' }}>
                        <Loader2 size={14} style={{ animation: 'spin-checkout 1s linear infinite' }} /> Checking ticket, stock &amp; delivery area…
                    </div>
                ) : error ? (
                    <p style={{ margin: 0, fontSize: '0.79rem', color: '#6B533E', lineHeight: 1.45 }}>
                        {error}
                    </p>
                ) : (
                    <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                        {mergedChecks.map((chk) => {
                            const isPendingAddress = !chk.ok && chk.key === 'address' && (!gpsCoords && /pin location|share your location/i.test(chk.message || ''));
                            const isPendingPhone = !chk.ok && chk.key === 'phone' && phoneDigits.length === 0;
                            return (
                                <li key={chk.key} style={{ display: 'flex', alignItems: 'flex-start', gap: '7px', fontSize: '0.79rem', lineHeight: 1.4 }}>
                                    {chk.ok
                                        ? <CheckCircle2 size={15} color="#15803D" style={{ flexShrink: 0, marginTop: '1px' }} />
                                        : (isPendingAddress || isPendingPhone)
                                            ? <Circle size={15} color="#A68B70" style={{ flexShrink: 0, marginTop: '1px' }} />
                                            : <XCircle size={15} color="#B45309" style={{ flexShrink: 0, marginTop: '1px' }} />}
                                    <div>
                                        <strong style={{ color: chk.ok ? '#166534' : (isPendingAddress || isPendingPhone) ? '#5C544C' : '#92400E' }}>{chk.label}:</strong>{' '}
                                        <span style={{ color: '#4A4642' }}>{chk.message}</span>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>

            {bookError && (
                <div className="et-warn-box" style={{ marginTop: 0, marginBottom: '0.8rem' }} role="alert">
                    <span>{bookError}</span>
                </div>
            )}

            <button
                type="button"
                className="tah-co-cta"
                disabled={validating || booking || !canBook}
                onClick={handleBook}
            >
                {booking && <Loader2 size={16} style={{ animation: 'spin-checkout 1s linear infinite' }} />}
                {booking ? 'Booking Try at Home…' : 'Book Free Try at Home · ₹0 (Uses 1 Ticket)'}
            </button>
            <div className="et-summary-footer">
                <ShieldCheck size={13} /> Stock is confirmed only when you pay after trying at home (48h window).
            </div>
        </section>
    );
}
