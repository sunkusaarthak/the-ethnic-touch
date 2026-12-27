import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Clock, MapPin, RotateCcw, ShoppingBag, Ticket, XCircle } from 'lucide-react';
import { apiClient } from '../utils/apiClient';
import { getOptimizedImageUrl } from '../utils/imageHelper';
import './TryAtHomePage.css';

const money = (amount) =>
    Number(amount || 0).toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });

const dateTime = (val) => {
    if (!val) return '';
    const d = new Date(val);
    return Number.isFinite(d.getTime())
        ? d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
        : '';
};

const requestStatusLabel = (status) =>
    ({
        BOOKED: 'Booked',
        PREPARED: 'Packed',
        DISPATCHED: 'Out for Delivery',
        DELIVERED: 'Delivered to Try',
        COMPLETED: 'Completed',
        CANCELLED: 'Cancelled',
    }[status] || status);

const itemStatusLabel = (status) =>
    ({
        RESERVED: 'Reserved',
        PREPARED: 'Packed',
        DISPATCHED: 'Out for Delivery',
        DELIVERED_FOR_TRY_ON: 'Ready to Confirm',
        PURCHASE_PENDING: 'Payment Pending',
        CONVERTED_TO_PURCHASE: 'Purchased',
        NOT_PURCHASED: 'Return Requested',
        RETURNED: 'Returned',
        CANCELLED: 'Cancelled',
        EXPIRED: 'Window Ended',
        DAMAGED: 'Returned Damaged',
        MISSING: 'Missing',
    }[status] || status);

const formatRemaining = (expiresAt) => {
    if (!expiresAt) return '';
    const ms = new Date(expiresAt).getTime() - Date.now();
    if (!Number.isFinite(ms)) return '';
    if (ms <= 0) return 'Window ended';
    const hrs = Math.floor(ms / 3600000);
    const mins = Math.floor((ms % 3600000) / 60000);
    return `${hrs}h ${mins}m left`;
};

const TryAtHomePage = ({ authUser }) => {
    const navigate = useNavigate();
    const location = useLocation();
    const [loading, setLoading] = useState(true);
    const [summary, setSummary] = useState(null);
    const [requests, setRequests] = useState([]);
    const [selectedIds, setSelectedIds] = useState([]);
    const [busyId, setBusyId] = useState('');
    const [message, setMessage] = useState({ type: '', text: location.state?.message || '' });
    // In-app confirmation modal state ({ type: 'cancel' | 'return', req?, item? })
    const [confirmModal, setConfirmModal] = useState(null);

    const loadData = async () => {
        if (!authUser || !authUser.emailVerified) {
            setLoading(false);
            return;
        }
        try {
            const [sum, reqs] = await Promise.all([
                apiClient.get('/api/try-at-home/summary', { cache: 'no-store' }),
                apiClient.get('/api/try-at-home/requests', { cache: 'no-store' }),
            ]);
            setSummary(sum);
            setRequests(Array.isArray(reqs) ? reqs : []);
        } catch (err) {
            setMessage({ type: 'error', text: err.message || 'Could not load your Try at Home details.' });
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadData();
    }, [authUser]);

    const selectableItems = useMemo(() => {
        const list = [];
        requests.forEach((req) => {
            (req.items || []).forEach((it) => {
                if (it.canBuy && it.status === 'DELIVERED_FOR_TRY_ON') {
                    list.push(it);
                }
            });
        });
        return list;
    }, [requests]);

    const selectedAcrossMultipleBookings = useMemo(() => {
        const bookingIds = new Set();
        selectableItems.forEach((it) => {
            if (selectedIds.includes(it.id)) {
                bookingIds.add(it.checkoutId);
            }
        });
        return bookingIds.size >= 2;
    }, [selectableItems, selectedIds]);

    const toggleItem = (itemId) => {
        setSelectedIds((prev) =>
            prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId]
        );
    };

    const handleConfirmSelected = (ids) => {
        const finalIds = (ids && ids.length > 0 ? ids : selectedIds).filter((id) => Number(id) > 0);
        if (finalIds.length === 0) {
            setMessage({ type: 'error', text: 'Select at least one delivered kurti to confirm and checkout.' });
            return;
        }
        navigate(`/checkout?mode=try-at-home-confirm&items=${encodeURIComponent(finalIds.join(','))}`);
    };

    const executeCancelRequest = async (req) => {
        setBusyId(req.id);
        setConfirmModal(null);
        setMessage({ type: '', text: '' });
        try {
            const res = await apiClient.post('/api/try-at-home/cancel', { checkoutId: req.id });
            setMessage({
                type: 'success',
                text: res.ticketRefunded
                    ? 'Try at Home booking cancelled and your ticket has been restored!'
                    : 'Try at Home booking cancelled.',
            });
            await loadData();
        } catch (err) {
            setMessage({ type: 'error', text: err.message || 'Could not cancel this Try at Home booking.' });
        } finally {
            setBusyId('');
        }
    };

    const executeReturnItem = async (item) => {
        setBusyId(`item-${item.id}`);
        setConfirmModal(null);
        setMessage({ type: '', text: '' });
        try {
            await apiClient.post('/api/try-at-home/return', { itemId: item.id });
            setSelectedIds((prev) => prev.filter((id) => id !== item.id));
            setMessage({ type: 'success', text: `Return requested for ${item.name}. Our store team will arrange collection.` });
            await loadData();
        } catch (err) {
            setMessage({ type: 'error', text: err.message || 'Could not request a return.' });
        } finally {
            setBusyId('');
        }
    };

    if (!authUser) {
        return (
            <main className="tah-page">
                <div className="tah-empty-card">
                    <h1>Try at Home</h1>
                    <p className="tah-muted">Sign in to view your free Try-on tickets and manage your Try at Home orders.</p>
                    <Link to="/auth?redirect=/profile/try-at-home" className="tah-btn-primary">Sign In</Link>
                </div>
            </main>
        );
    }

    if (!authUser.emailVerified) {
        return (
            <main className="tah-page">
                <div className="tah-empty-card">
                    <h1>Verify your email</h1>
                    <p className="tah-muted">Please verify your email address to use Try at Home tickets and place Try at Home bookings.</p>
                    <Link to="/profile" className="tah-btn-outline">Back to Profile</Link>
                </div>
            </main>
        );
    }

    if (loading) {
        return (
            <main className="tah-page">
                <div className="tah-skeleton-stack">
                    <div className="skeleton-box" style={{ height: '38px', width: '210px', borderRadius: '8px' }} />
                    <div className="skeleton-box" style={{ height: '78px', borderRadius: '14px' }} />
                    <div className="skeleton-box" style={{ height: '210px', borderRadius: '14px' }} />
                </div>
            </main>
        );
    }

    const availableTickets = summary?.availableCount || 0;
    const selectedTotal = selectableItems
        .filter((it) => selectedIds.includes(it.id))
        .reduce((sum, it) => sum + Number(it.pricePaise || 0) / 100, 0);

    return (
        <main className="tah-page">
            <div className="tah-topbar">
                <Link to="/profile" className="tah-back-link">
                    <ArrowLeft size={15} /> Back to Profile
                </Link>
                <div className="tah-ticket-pill">
                    <Ticket size={15} />
                    <span>{availableTickets} {availableTickets === 1 ? 'Ticket' : 'Tickets'} Available</span>
                </div>
            </div>

            <header className="tah-header">
                <h1>Try at Home</h1>
            </header>

            {/* Minimal Ticket Status Bar */}
            {availableTickets === 0 ? (
                <div className="tah-banner tah-banner-warn" role="status">
                    <div>
                        <strong>Order kurtis for more try-ons.</strong>
                    </div>
                    <Link to="/shop" className="tah-btn-primary">Shop Kurtis</Link>
                </div>
            ) : (
                <div className="tah-banner tah-banner-ok">
                    <div>
                        <strong>{availableTickets} free {availableTickets === 1 ? 'ticket' : 'tickets'}</strong>
                        {summary?.nextExpiringAt && <span className="tah-banner-meta"> · Expires {dateTime(summary.nextExpiringAt)}</span>}
                    </div>
                    <Link to="/shop" className="tah-btn-outline">Browse Kurtis</Link>
                </div>
            )}

            {message.text && (
                <div className={`tah-alert ${message.type === 'error' ? 'tah-alert-error' : 'tah-alert-success'}`} role="status">
                    {message.text}
                </div>
            )}

            {/* Show combined confirm bar only when selections span multiple bookings */}
            {selectedAcrossMultipleBookings && (
                <div className="tah-confirm-bar">
                    <div className="tah-confirm-bar-text">
                        <strong>{selectedIds.length} kurtis selected across bookings</strong>
                        <span className="tah-confirm-total"> · Est. {money(selectedTotal)}</span>
                    </div>
                    <button
                        type="button"
                        className="tah-btn-primary"
                        onClick={() => handleConfirmSelected(selectedIds)}
                    >
                        Confirm All Selected ({selectedIds.length})
                    </button>
                </div>
            )}

            {/* SECTION 1: MY TRY AT HOME ORDERS */}
            <section className="tah-section" aria-labelledby="tah-orders-heading">
                <div className="tah-section-head">
                    <h2 id="tah-orders-heading"><ShoppingBag size={18} /> My Try at Home Orders</h2>
                    <Link to="/checkout" className="tah-link-btn">Book from Cart &rarr;</Link>
                </div>

                {requests.length === 0 ? (
                    <div className="tah-empty-card">
                        <p className="tah-empty-title">No Try at Home orders yet.</p>
                        <Link to="/shop" className="tah-btn-primary" style={{ marginTop: '0.6rem' }}>Shop Kurtis</Link>
                    </div>
                ) : (
                    <div className="tah-orders-list">
                        {requests.map((req) => {
                            const deliveredIdsInReq = (req.items || [])
                                .filter((it) => it.canBuy && it.status === 'DELIVERED_FOR_TRY_ON')
                                .map((it) => it.id);
                            const selectedInReq = deliveredIdsInReq.filter((id) => selectedIds.includes(id));
                            const mapsUrl = req.shippingLat != null && req.shippingLng != null
                                ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${req.shippingLat},${req.shippingLng}`)}`
                                : '';

                            return (
                                <article key={req.id} className="tah-order-card">
                                    <div className="tah-order-top">
                                        <div className="tah-order-heading">
                                            <div className="tah-order-id">Booking #{req.id}</div>
                                            <div className="tah-order-sub">
                                                {req.submittedAt ? dateTime(req.submittedAt) : ''}
                                                {req.ticketRefunded ? ' · Ticket refunded' : req.ticketId ? ' · 1 Ticket used' : ''}
                                            </div>
                                        </div>
                                        <div className="tah-order-badges">
                                            {req.expiresAt && req.status === 'DELIVERED' && (
                                                <span className="tah-timer"><Clock size={12} /> {formatRemaining(req.expiresAt)}</span>
                                            )}
                                            <span className={`tah-status tah-status-${req.status.toLowerCase()}`}>
                                                {requestStatusLabel(req.status)}
                                            </span>
                                        </div>
                                    </div>

                                    {(req.shippingAddress || mapsUrl || req.shippingPhone) && (
                                        <div className="tah-address">
                                            <MapPin size={14} className="tah-address-icon" />
                                            <div>
                                                {req.shippingName && <strong>{req.shippingName}</strong>}
                                                {req.shippingPhone && <span className="tah-muted"> · {req.shippingPhone}</span>}
                                                {req.shippingAddress && (
                                                    <div className="tah-address-text">
                                                        {[req.shippingAddress, req.shippingCity, req.shippingState].filter(Boolean).join(', ')}
                                                        {req.shippingZIPCode ? ` - ${req.shippingZIPCode}` : ''}
                                                    </div>
                                                )}
                                                {mapsUrl && (
                                                    <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="tah-inline-link">
                                                        Open Pinned Location in Maps ↗
                                                    </a>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    <ul className="tah-items-list">
                                        {(req.items || []).map((it) => {
                                            const checked = selectedIds.includes(it.id);
                                            const canPick = it.canBuy && it.status === 'DELIVERED_FOR_TRY_ON';
                                            return (
                                                <li key={it.id} className={`tah-item-row ${checked ? 'is-selected' : ''}`}>
                                                    {canPick && (
                                                        <input
                                                            type="checkbox"
                                                            className="tah-checkbox"
                                                            checked={checked}
                                                            onChange={() => toggleItem(it.id)}
                                                            aria-label={`Select ${it.name} size ${it.size} to buy`}
                                                        />
                                                    )}
                                                    {it.imageUrl && (
                                                        <img src={getOptimizedImageUrl(it.imageUrl)} alt={it.name} className="tah-item-img" />
                                                    )}
                                                    <div className="tah-item-info">
                                                        <Link to={it.path || `/product/${it.productId}`} className="tah-item-name">{it.name}</Link>
                                                        <div className="tah-muted">
                                                            {it.colour && it.colour.toLowerCase() !== 'standard' ? `${it.colour} · ` : ''}Size {it.size} · <strong>{money(Number(it.pricePaise || 0) / 100)}</strong>
                                                        </div>
                                                        <div className="tah-item-meta">
                                                            <span className="tah-item-status">{itemStatusLabel(it.status)}</span>
                                                            {it.saleOrderId && (
                                                                <Link to={`/profile/orders/${encodeURIComponent(it.saleOrderId)}`} className="tah-inline-link">
                                                                    View Order #{it.saleOrderId}
                                                                </Link>
                                                            )}
                                                        </div>
                                                    </div>
                                                    {['DELIVERED_FOR_TRY_ON', 'EXPIRED'].includes(it.status) && (
                                                        <button
                                                            type="button"
                                                            className="tah-btn-outline tah-return-btn"
                                                            disabled={busyId === `item-${it.id}`}
                                                            onClick={() => setConfirmModal({ type: 'return', item: it })}
                                                        >
                                                            <RotateCcw size={13} /> Arrange Return
                                                        </button>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>

                                    <div className="tah-order-actions">
                                        <button
                                            type="button"
                                            className="tah-btn-primary"
                                            disabled={deliveredIdsInReq.length === 0}
                                            onClick={() => handleConfirmSelected(selectedInReq.length > 0 ? selectedInReq : deliveredIdsInReq)}
                                        >
                                            <CheckCircle2 size={15} />
                                            <span>
                                                {selectedInReq.length > 0
                                                    ? `Confirm (${selectedInReq.length} Selected)`
                                                    : deliveredIdsInReq.length > 0
                                                        ? `Confirm Order (${deliveredIdsInReq.length})`
                                                        : 'Confirm (After Delivery)'}
                                            </span>
                                        </button>

                                        <button
                                            type="button"
                                            className="tah-btn-outline tah-cancel-btn"
                                            disabled={!req.canCancel || busyId === req.id}
                                            onClick={() => setConfirmModal({ type: 'cancel', req })}
                                        >
                                            <XCircle size={15} />
                                            <span>{busyId === req.id ? 'Cancelling…' : 'Cancel Booking'}</span>
                                        </button>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                )}
            </section>

            {/* SECTION 2: EARN TRY-ON TICKETS */}
            <section className="tah-section" id="earn-tickets" aria-labelledby="tah-tickets-heading">
                <h2 id="tah-tickets-heading"><Ticket size={18} /> Tickets</h2>
                <div className="tah-earn-card">
                    <div>
                        <h3>1 order = 1 free ticket</h3>
                        <p className="tah-muted">Valid 30 days · 2 kurtis per ticket</p>
                    </div>
                    <Link to="/shop" className="tah-btn-primary">Shop Kurtis</Link>
                </div>

                {(summary?.tickets || []).length > 0 && (
                    <>
                        {/* Desktop Table */}
                        <div className="tah-ticket-table-wrap">
                            <table className="tah-ticket-table">
                                <thead>
                                    <tr>
                                        <th>Source</th>
                                        <th>Status</th>
                                        <th>Issued</th>
                                        <th>Expires</th>
                                        <th>Linked Order</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {summary.tickets.map((tk) => (
                                        <tr key={tk.id}>
                                            <td>{tk.source === 'starter' ? 'Starter Welcome Ticket' : 'Order Reward Ticket'}</td>
                                            <td><span className={`tah-tk-status tah-tk-${tk.status}`}>{tk.status}</span></td>
                                            <td>{dateTime(tk.issuedAt)}</td>
                                            <td>{dateTime(tk.expiresAt)}</td>
                                            <td>
                                                {tk.sourceOrderId ? (
                                                    <Link to={`/profile/orders/${encodeURIComponent(tk.sourceOrderId)}`} className="tah-inline-link">
                                                        #{tk.sourceOrderId}
                                                    </Link>
                                                ) : '—'}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        {/* Mobile Ticket Cards */}
                        <div className="tah-ticket-cards">
                            {summary.tickets.map((tk) => (
                                <div key={tk.id} className="tah-ticket-card">
                                    <div className="tah-ticket-card-top">
                                        <strong>{tk.source === 'starter' ? 'Starter Welcome Ticket' : 'Order Reward Ticket'}</strong>
                                        <span className={`tah-tk-status tah-tk-${tk.status}`}>{tk.status}</span>
                                    </div>
                                    <div className="tah-muted">Issued: {dateTime(tk.issuedAt)}</div>
                                    <div className="tah-muted">Expires: {dateTime(tk.expiresAt)}</div>
                                    {tk.sourceOrderId && (
                                        <Link to={`/profile/orders/${encodeURIComponent(tk.sourceOrderId)}`} className="tah-inline-link">
                                            Order #{tk.sourceOrderId}
                                        </Link>
                                    )}
                                </div>
                            ))}
                        </div>
                    </>
                )}
            </section>

            {/* In-App Confirmation Modal (inspired by Checkout Leave Modal) */}
            {confirmModal && (
                <div
                    className="tah-modal-backdrop"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="tah-modal-title"
                    onClick={() => setConfirmModal(null)}
                >
                    <div className="tah-modal-card" onClick={(e) => e.stopPropagation()}>
                        <div className="tah-modal-icon">
                            {confirmModal.type === 'cancel' ? <XCircle size={22} /> : <RotateCcw size={22} />}
                        </div>
                        <h3 id="tah-modal-title" className="tah-modal-title">
                            {confirmModal.type === 'cancel' ? 'Cancel Booking?' : 'Arrange Return?'}
                        </h3>
                        {confirmModal.type === 'cancel' ? (
                            <p className="tah-modal-text">
                                Cancel <strong>#{confirmModal.req?.id}</strong>? Your ticket will be restored if still within its 30-day validity.
                            </p>
                        ) : (
                            <p className="tah-modal-text">
                                Request pickup for <strong>{confirmModal.item?.name}</strong> (Size {confirmModal.item?.size})?
                            </p>
                        )}
                        <div className="tah-modal-actions">
                            <button
                                type="button"
                                className="tah-btn-outline"
                                onClick={() => setConfirmModal(null)}
                            >
                                {confirmModal.type === 'cancel' ? 'Keep Booking' : 'Not Now'}
                            </button>
                            <button
                                type="button"
                                className={confirmModal.type === 'cancel' ? 'tah-btn-danger' : 'tah-btn-primary'}
                                onClick={() => {
                                    if (confirmModal.type === 'cancel') {
                                        executeCancelRequest(confirmModal.req);
                                    } else {
                                        executeReturnItem(confirmModal.item);
                                    }
                                }}
                            >
                                {confirmModal.type === 'cancel' ? 'Cancel Booking' : 'Confirm Return'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </main>
    );
};

export default TryAtHomePage;
