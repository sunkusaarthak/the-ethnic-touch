import { useEffect, useId, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Gift, MapPin, Package, ShieldCheck, Truck } from 'lucide-react';
import CopyButton from '../components/CopyButton';
import CouponOfferPreview from '../components/CouponOfferPreview';
import OrderAddressCompletionForm from '../components/OrderAddressCompletionForm';
import { OrderDetailsSkeleton } from '../components/LoadingSkeletons';
import { useAuth } from '../context/AuthContext';
import { apiClient } from '../utils/apiClient';
import { getOptimizedImageUrl } from '../utils/imageHelper';
import { createProductSlug } from '../utils/slugHelper';
import { isStorePickupOrder } from '../utils/orderFulfilment';
import './OrderDetails.css';

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const shortDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'long', timeZone: 'Asia/Kolkata' });
const weekdayDate = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
const eventDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const historyPath = '/profile?tab=orders';

function formatLastContactDateIST(contactBefore) {
    const ms = Date.parse(contactBefore);
    if (!contactBefore || !Number.isFinite(ms)) return '';
    // Backend contactBefore is exclusive midnight IST (day + 5 00:00 IST); subtract 1ms to show final inclusive calendar day.
    return weekdayDate.format(new Date(ms - 1));
}

const statusLabels = {
    pending: 'Awaiting payment', pending_payment: 'Payment due at pickup', paid: 'Order confirmed',
    payment_review: 'Payment under review', refunded: 'Refunded', dispatching: 'Preparing your shipment', dispatch_review: 'Preparing your shipment',
    shipped: 'Shipment booked', delivered: 'Delivered', picked_up: 'Collected', dispatched_instant: 'Dispatched',
    cancelled: 'Cancelled', payment_failed: 'Payment failed', AWAITING_PICKUP: 'Preparing for pickup',
    READY_FOR_PICKUP: 'Ready for pickup', ready_for_pickup: 'Ready for pickup', COLLECTED: 'Collected',
    waybill_created: 'Waybill created', pickup_scheduled: 'Pickup scheduled', in_transit: 'In transit',
    out_for_delivery: 'Out for delivery', return_in_progress: 'Return in progress', returned: 'Returned to store',
};

const labelForStatus = status => statusLabels[status] || 'Order received';

function formatOrderDate(value, formatter) {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? formatter.format(date) : '';
}

function pickupInstructions(order) {
    if (order.pickupLocationSnapshot) {
        try {
            const location = JSON.parse(order.pickupLocationSnapshot);
            if (location && typeof location === 'object') return location;
        } catch { }
    }
    return { address: order.shippingAddress, city: order.shippingCity, state: order.shippingState, zipCode: order.shippingZipCode };
}

function OrderDelivery({ order, onAddressSaved }) {
    const headingId = useId();
    const isPickup = isStorePickupOrder(order);
    const events = order.trackingEvents || [];
    const address = isPickup ? pickupInstructions(order) : {
        locationName: order.shippingName, address: order.shippingAddress, city: order.shippingCity,
        state: order.shippingState, zipCode: order.shippingZipCode, contactInfo: order.shippingPhone,
    };
    const needsStreetAddress = !isPickup &&
        !['cancelled', 'payment_failed', 'dispatching', 'shipped', 'delivered', 'dispatched_instant', 'refunded'].includes(order.status) &&
        !(address.address || '').trim();
    const locality = [address.city, address.state, address.zipCode].filter(Boolean).join(', ');
    const tracking = order.trackingNumber;
    const hasWaybill = tracking && /^[a-z0-9-]{8,64}$/i.test(tracking) &&
        !['DLV_UPDATE', 'DUMMY_TRACKING', 'DELHIVERY_DISPATCHED', 'STORE-PICKUP'].includes(tracking);
    const mapsLink = isPickup && /^https?:\/\//i.test(address.mapsLink || '') ? address.mapsLink : '';

    return (
        <section className="order-detail-card" aria-labelledby={headingId}>
            <h2 id={headingId}>{isPickup ? <MapPin size={20} aria-hidden="true" /> : <Truck size={20} aria-hidden="true" />}{isPickup ? 'Store pickup' : 'Delivery'}</h2>
            {needsStreetAddress ? (
                <div style={{ marginBottom: '0.75rem' }}>
                    <div className="order-detail-action-alert" role="status">
                        <strong>Action Required: Add your street address to ship</strong>
                        <span>Your payment for pincode {order.shippingZipCode} is confirmed. Add your full street address below to schedule courier dispatch.</span>
                    </div>
                    <OrderAddressCompletionForm
                        compact
                        order={order}
                        title="Add Delivery Street Address"
                        subtitle="Required before our team can dispatch your shipment."
                        onAddressSaved={onAddressSaved}
                    />
                </div>
            ) : (
                <address className="order-detail-address">
                    {address.locationName && <strong>{address.locationName}</strong>}
                    {address.address && <span>{address.address}</span>}
                    {locality && <span>{locality}</span>}
                    {address.contactInfo && <span>{address.contactInfo}</span>}
                </address>
            )}
            {isPickup && address.availability && <p className="order-detail-muted">Pickup hours: {address.availability}</p>}
            {isPickup && address.estimatedPickupDate && <p className="order-detail-muted">Estimated pickup: {address.estimatedPickupDate}</p>}
            {isPickup && address.instructions && <p className="order-detail-muted">{address.instructions}</p>}
            {mapsLink && <a className="order-history-link" href={mapsLink} target="_blank" rel="noopener noreferrer">View pickup location on map</a>}
            {!isPickup && hasWaybill && (
                <div className="order-detail-waybill">
                    <span>Tracking number <strong>{tracking}</strong></span>
                    <CopyButton text={tracking} label="Copy tracking number" />
                </div>
            )}
            {!isPickup && events.length > 0 && (
                <ol className="order-detail-timeline" aria-label="Delivery tracking history">
                    {events.map(event => (
                        <li key={`${event.occurredAt}:${event.status}`}>
                            <strong>{labelForStatus(event.status)}</strong>
                            <span>{[event.location, formatOrderDate(event.occurredAt, eventDate)].filter(Boolean).join(' · ')} IST</span>
                        </li>
                    ))}
                </ol>
            )}
            {!isPickup && order.deliveredAt && (
                <p className="order-detail-muted">
                    Delivered on <strong>{formatOrderDate(order.deliveredAt, eventDate)} IST</strong>
                </p>
            )}
            {!isPickup && !events.length && !order.deliveredAt && order.checkoutType !== 'hyderabad_instant' && !['delivered', 'cancelled'].includes(order.status) && (
                <p className="order-detail-muted">{hasWaybill ? 'Tracking will appear here after the carrier’s first scan.' : 'Tracking will appear here after a shipment is booked.'}</p>
            )}
        </section>
    );
}

function OrderAfterSales({ order, afterSales, afterSalesError, onRefresh }) {
    const headingId = useId();
    const dialogTitleId = useId();
    const dialogRef = useRef(null);
    const triggerRef = useRef(null);
    const [cancelOpen, setCancelOpen] = useState(false);
    const [cancelling, setCancelling] = useState(false);
    const [cancelError, setCancelError] = useState('');

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        if (cancelOpen && !dialog.open) {
            dialog.showModal?.();
        } else if (!cancelOpen && dialog.open) {
            dialog.close?.();
        }
    }, [cancelOpen]);

    const statusLower = String(order.status || '').toLowerCase();
    const canRequestLegacyCancel = !['cancelled', 'payment_failed', 'refunded', 'shipped', 'delivered', 'dispatched_instant', 'picked_up', 'collected'].includes(statusLower) &&
        (!order.trackingNumber || order.trackingNumber === 'Pending checkout / paid dispatch');

    if (!afterSales) {
        return (
            <section id="after-sales" className="order-detail-card" aria-labelledby={headingId}>
                <h2 id={headingId}><ShieldCheck size={20} aria-hidden="true" /> Cancellation &amp; Returns</h2>
                <div className="order-after-sales-rows">
                    <div className="order-after-sales-block">
                        <div className="order-after-sales-head">
                            <span className="order-after-sales-label">Eligibility</span>
                            <span className="order-badge order-badge--warning">Status unavailable</span>
                        </div>
                        <p className="order-detail-muted">
                            {afterSalesError
                                ? 'We could not load live cancellation and return eligibility right now.'
                                : 'Checking cancellation and return eligibility for this order.'}
                        </p>
                        <div className="order-after-sales-actions">
                            <button type="button" className="btn" onClick={() => onRefresh?.()}>
                                Refresh status
                            </button>
                            {canRequestLegacyCancel && (
                                <Link className="btn btn-primary" to={`/contact?orderId=${encodeURIComponent(order.id)}&topic=cancel`}>
                                    Request cancellation
                                </Link>
                            )}
                        </div>
                    </div>
                </div>
            </section>
        );
    }

    const cancellation = afterSales.cancellationEligibility || 'policy_unavailable';
    const returnContact = afterSales.returnContact || 'policy_unavailable';
    const lastContactDate = formatLastContactDateIST(afterSales.contactBefore);
    const isUnpaidPending = order.status === 'pending' ||
        (order.status === 'pending_payment' && order.paymentMethod === 'offline_qr');
    const availableActions = Array.isArray(afterSales.availableActions) ? afterSales.availableActions : [];
    const canSubmitPaidCancel = availableActions.includes('cancel');
    const canSelfCancel = cancellation === 'eligible' && (isUnpaidPending || canSubmitPaidCancel);
    const paidAmountLabel = isUnpaidPending ? 'No payment to refund' : money.format(order.totalAmount || 0);
    const paymentMethodLabel = order.paymentMethod === 'offline_qr'
        ? 'Store UPI / offline payment'
        : 'Razorpay (original payment method)';

    const openCancelDialog = () => {
        setCancelError('');
        setCancelOpen(true);
    };

    const closeCancelDialog = () => {
        if (cancelling) return;
        setCancelOpen(false);
        triggerRef.current?.focus();
    };

    const confirmCancellation = async () => {
        setCancelling(true);
        setCancelError('');
        try {
            const endpoint = isUnpaidPending
                ? `/api/orders/${encodeURIComponent(order.id)}/cancel`
                : `/api/orders/${encodeURIComponent(order.id)}/cancellations`;
            await apiClient.post(endpoint, {});
            setCancelOpen(false);
            onRefresh?.();
        } catch (err) {
            if (err.status === 409) {
                setCancelError(err.message || 'Shipment booking or collection already closed cancellation. Order details have been refreshed.');
                onRefresh?.();
            } else {
                setCancelError(err.message || 'Could not confirm cancellation. Please refresh and check the order status.');
            }
        } finally {
            setCancelling(false);
        }
    };

    const returnHref = `/contact?orderId=${encodeURIComponent(order.id)}&topic=return`;
    const cancelHref = `/contact?orderId=${encodeURIComponent(order.id)}&topic=cancel`;
    const cancelTone = cancellation === 'eligible' ? 'success'
        : cancellation === 'booking_review' ? 'warning'
            : cancellation === 'cancelled' ? 'danger' : 'neutral';
    const cancelPillLabel = cancellation === 'eligible' ? 'Eligible'
        : cancellation === 'booking_review' ? 'Checking'
            : cancellation === 'cancelled' ? 'Cancelled'
                : cancellation === 'closed' ? 'Closed' : 'Legacy terms';
    const returnTone = returnContact === 'window_open' ? 'success'
        : returnContact === 'fulfillment_time_review' ? 'warning'
            : returnContact === 'awaiting_fulfillment' ? 'neutral' : 'neutral';
    const returnPillLabel = returnContact === 'window_open' ? 'Window Open'
        : returnContact === 'fulfillment_time_review' ? 'Verifying Date'
            : returnContact === 'awaiting_fulfillment' ? 'Pending Delivery'
                : returnContact === 'window_closed' || returnContact === 'closed' ? 'Closed' : 'Legacy terms';

    return (
        <section id="after-sales" className="order-detail-card" aria-labelledby={headingId}>
            <h2 id={headingId}><ShieldCheck size={20} aria-hidden="true" /> Cancellation &amp; Returns</h2>
            <div className="order-after-sales-rows">
                <div className="order-after-sales-block">
                    <div className="order-after-sales-head">
                        <span className="order-after-sales-label">Cancellation</span>
                        <span className={`order-badge order-badge--${cancelTone}`}>{cancelPillLabel}</span>
                    </div>
                    {cancellation === 'eligible' && (
                        <>
                            <span className="order-after-sales-value">Eligible for cancellation</span>
                            <p className="order-detail-muted">
                                {isUnpaidPending
                                    ? 'No payment has been captured yet. You can cancel this order right away.'
                                    : 'This order has not been booked with a courier or collected yet.'}
                            </p>
                            <div className="order-after-sales-actions">
                                <button
                                    ref={triggerRef}
                                    type="button"
                                    className="btn btn-primary"
                                    onClick={openCancelDialog}
                                >
                                    Cancel order
                                </button>
                            </div>
                        </>
                    )}
                    {cancellation === 'booking_review' && (
                        <>
                            <span className="order-after-sales-value">Checking shipment booking</span>
                            <p className="order-detail-muted">
                                We are confirming whether the courier accepted this booking before cancellation can proceed.
                            </p>
                            <div className="order-after-sales-actions">
                                <button type="button" className="btn" onClick={() => onRefresh?.()}>
                                    Refresh status
                                </button>
                            </div>
                        </>
                    )}
                    {cancellation === 'closed' && (
                        <>
                            <span className="order-after-sales-value">Cancellation closed</span>
                            <p className="order-detail-muted">
                                Cancellation closes once shipment booking is accepted or the order is collected/delivered.
                            </p>
                        </>
                    )}
                    {cancellation === 'cancelled' && (
                        <>
                            <span className="order-after-sales-value">Order cancelled</span>
                            <p className="order-detail-muted">
                                {order.status === 'refunded'
                                    ? 'Refund status: Refunded to your original payment method.'
                                    : isUnpaidPending
                                        ? 'Payment status: No payment to refund.'
                                        : 'If a payment was captured, check below or contact support for refund status.'}
                            </p>
                        </>
                    )}
                    {cancellation === 'policy_unavailable' && (
                        <>
                            <span className="order-after-sales-value">Earlier order terms apply</span>
                            <p className="order-detail-muted">
                                This order was placed under our earlier store policy (cancellation requests within 6 hours before dispatch).
                            </p>
                            {canRequestLegacyCancel && (
                                <div className="order-after-sales-actions">
                                    <Link className="btn" to={cancelHref}>
                                        Request cancellation
                                    </Link>
                                </div>
                            )}
                        </>
                    )}
                </div>

                <div className="order-after-sales-block">
                    <div className="order-after-sales-head">
                        <span className="order-after-sales-label">Return &amp; Exchange Window</span>
                        <span className={`order-badge order-badge--${returnTone}`}>{returnPillLabel}</span>
                    </div>
                    {returnContact === 'window_open' && (
                        <>
                            <span className="order-after-sales-value">
                                {lastContactDate
                                    ? `Open until ${lastContactDate} (IST)`
                                    : 'Within 4-day return window'}
                            </span>
                            <p className="order-detail-muted">
                                {lastContactDate
                                    ? `Last day to contact the store: ${lastContactDate} (before 12:00 AM IST the next day).`
                                    : 'Contact us within 4 days of delivery or collection to report an issue or request an exchange.'}
                            </p>
                            <div className="order-after-sales-actions">
                                <Link className="btn btn-primary" to={returnHref}>
                                    Request return or exchange
                                </Link>
                            </div>
                        </>
                    )}
                    {returnContact === 'window_closed' && (
                        <>
                            <span className="order-after-sales-value">Contact window closed</span>
                            <p className="order-detail-muted">
                                {lastContactDate
                                    ? `The 4-day first-contact window closed after ${lastContactDate} (IST).`
                                    : 'The 4-day first-contact window for this order has ended.'}
                            </p>
                        </>
                    )}
                    {returnContact === 'fulfillment_time_review' && (
                        <>
                            <span className="order-after-sales-value">Delivery time being verified</span>
                            <p className="order-detail-muted">
                                Our team is verifying your exact delivery timestamp. Contact us immediately so your request time is recorded.
                            </p>
                            <div className="order-after-sales-actions">
                                <Link className="btn btn-primary" to={returnHref}>
                                    Contact store now
                                </Link>
                            </div>
                        </>
                    )}
                    {returnContact === 'awaiting_fulfillment' && (
                        <>
                            <span className="order-after-sales-value">Opens after delivery or collection</span>
                            <p className="order-detail-muted">
                                You have 4 calendar days in IST after verified delivery or pickup collection to contact us about an item.
                            </p>
                        </>
                    )}
                    {returnContact === 'closed' && (
                        <>
                            <span className="order-after-sales-value">Return window closed</span>
                            <p className="order-detail-muted">
                                This order is closed for new return or exchange requests.
                            </p>
                        </>
                    )}
                    {returnContact === 'policy_unavailable' && (
                        <>
                            <span className="order-after-sales-value">Earlier store policy</span>
                            <p className="order-detail-muted">
                                Standard store policy from the time of purchase applies to this order.
                            </p>
                        </>
                    )}
                </div>

                {order.status === 'refunded' && cancellation !== 'cancelled' && (
                    <div className="order-after-sales-block">
                        <span className="order-after-sales-label">Refund Status</span>
                        <span className="order-after-sales-value">Refunded</span>
                        <p className="order-detail-muted">
                            {money.format(order.totalAmount || 0)} has been marked refunded to your original payment method.
                        </p>
                    </div>
                )}
            </div>
            <p className="order-after-sales-policy-link">
                <Link className="order-history-link" to="/refund-policy">View Refund &amp; Cancellation Policy</Link>
            </p>

            <dialog
                ref={dialogRef}
                className="order-cancel-dialog"
                aria-labelledby={dialogTitleId}
                onClose={closeCancelDialog}
                onCancel={(e) => {
                    if (cancelling) e.preventDefault();
                }}
            >
                <h3 id={dialogTitleId}>Confirm order cancellation</h3>
                <dl className="order-cancel-summary">
                    <div><dt>Order number</dt><dd>#{order.id}</dd></div>
                    <div><dt>Amount already paid</dt><dd>{paidAmountLabel}</dd></div>
                    <div><dt>Estimated refund</dt><dd>{paidAmountLabel}</dd></div>
                    {!isUnpaidPending && <div><dt>Payment method</dt><dd>{paymentMethodLabel}</dd></div>}
                </dl>
                {!canSelfCancel && (
                    <p className="order-detail-muted" style={{ marginBottom: '0.75rem' }}>
                        Automatic paid-order cancellation is not active yet on the server. Send a priority cancellation request with your order number before dispatch.
                    </p>
                )}
                {cancelError && <p role="alert" style={{ color: '#9E2A2B', fontSize: '0.88rem', margin: '0 0 0.75rem' }}>{cancelError}</p>}
                <div className="order-cancel-dialog-actions">
                    <button type="button" className="btn" disabled={cancelling} onClick={closeCancelDialog}>
                        Keep order
                    </button>
                    {canSelfCancel ? (
                        <button type="button" className="btn btn-primary" disabled={cancelling} onClick={confirmCancellation}>
                            {cancelling ? 'Cancelling…' : 'Confirm cancellation'}
                        </button>
                    ) : (
                        <Link className="btn btn-primary" to={cancelHref}>
                            Request cancellation
                        </Link>
                    )}
                </div>
            </dialog>
        </section>
    );
}

function OrderRewards({ order, availableCoupons = [] }) {
    const headingId = useId();
    const hasOrderRewards = Boolean(order.couponCode || order.discountAmt > 0 || order.spinTicketsAwarded || order.earnedCoupon || order.unlockedGift);
    if (!hasOrderRewards && availableCoupons.length === 0) return null;
    return (
        <section className="order-detail-card order-detail-rewards" aria-labelledby={headingId}>
            <h2 id={headingId}><Gift size={20} aria-hidden="true" /> Coupons &amp; Rewards</h2>
            {(order.couponCode || order.discountAmt > 0) && (
                <p>
                    Savings applied: <strong>{money.format(order.discountAmt || 0)}</strong>
                    {order.couponCode ? <> with coupon <strong>{order.couponCode}</strong></> : null}
                </p>
            )}
            {order.spinTicketsAwarded > 0 && (
                <p><strong>{order.spinTicketsAwarded} {order.spinTicketsAwarded === 1 ? 'spin ticket' : 'spin tickets'}</strong> earned on this order. <Link to="/spin-and-win">Visit Spin &amp; Win</Link></p>
            )}
            {order.earnedCoupon ? (
                <div className="order-detail-waybill">
                    <span>Reward coupon <strong>{order.earnedCoupon}</strong></span>
                    <CopyButton text={order.earnedCoupon} label="Copy coupon" />
                </div>
            ) : order.unlockedGift && <p>Order reward <strong>{order.unlockedGift}</strong></p>}

            <CouponOfferPreview
                offers={availableCoupons}
                heading="Available for your next order"
                compact
            />
        </section>
    );
}

export default function OrderDetails() {
    const { orderId } = useParams();
    const { authUser, authLoading } = useAuth();
    const requestKey = authUser && `${authUser.uid}:${orderId}`;
    const [result, setResult] = useState(null);
    const [afterSalesResult, setAfterSalesResult] = useState(null);
    const [availableCoupons, setAvailableCoupons] = useState([]);
    const [attempt, setAttempt] = useState(0);
    const current = !authLoading && requestKey && result?.key === requestKey ? result : null;
    const afterSales = !authLoading && requestKey && afterSalesResult?.key === requestKey ? afterSalesResult.data : null;
    const afterSalesError = Boolean(!authLoading && requestKey && afterSalesResult?.key === requestKey && afterSalesResult.error);

    useEffect(() => {
        if (authLoading || !requestKey) return;
        let active = true;
        let timer;
        const load = async () => {
            try {
                let eligibilityError = false;
                const [order, eligibility] = await Promise.all([
                    apiClient.get(`/api/orders?orderId=${encodeURIComponent(orderId)}&details=1`, { cache: 'no-store' }),
                    apiClient.get(`/api/orders/${encodeURIComponent(orderId)}/after-sales`, { cache: 'no-store' }).catch(() => {
                        eligibilityError = true;
                        return null;
                    }),
                ]);
                if (!active) return;
                setResult({ key: requestKey, order });
                setAfterSalesResult({ key: requestKey, data: eligibility, error: eligibilityError });
                const shipmentStatus = order.trackingStatus || order.status;
                if (order.checkoutType === 'delivery' && !['delivered', 'returned', 'cancelled', 'payment_failed'].includes(shipmentStatus)) {
                    timer = setTimeout(load, 60000);
                }
            } catch (err) {
                if (active) setResult({ key: requestKey, error: err.status || 500 });
            }
        };
        load();
        return () => { active = false; clearTimeout(timer); };
    }, [authLoading, orderId, requestKey, attempt]);

    useEffect(() => {
        if (authLoading || !authUser?.emailVerified) return;
        let active = true;
        apiClient.get('/api/coupons/user', { cache: 'no-store' })
            .then(data => {
                if (active && Array.isArray(data)) setAvailableCoupons(data);
            })
            .catch(() => {});
        return () => { active = false; };
    }, [authLoading, authUser]);

    const retry = () => { setResult(null); setAttempt(value => value + 1); };

    const order = current?.order;
    const orderDate = order && formatOrderDate(order.createdAt, shortDate);
    return (
        <main className="order-details-page">
            <Link className="site-back-link order-details-back" to={historyPath}><ArrowLeft size={16} aria-hidden="true" /> Order history</Link>
            {!order ? (
                authLoading || (authUser && !current) ? (
                    <OrderDetailsSkeleton />
                ) : (
                    <section className="order-detail-card" aria-labelledby="order-details-heading">
                        <h1 id="order-details-heading">Order details</h1>
                        {!authUser ? (
                            <Link className="btn btn-primary" to={`/auth?redirect=${encodeURIComponent(`/profile/orders/${orderId}`)}`}>Sign in to view this order</Link>
                        ) : current.error === 404 ? <p role="alert">This order wasn’t found in your account.</p> : current.error === 403 ? (
                            <p role="alert">Please verify your email to view your orders.</p>
                        ) : <><p role="alert">We couldn’t load this order.</p><button type="button" className="btn" onClick={retry}>Try again</button></>}
                    </section>
                )
            ) : (
                <>
                    <header className="order-details-heading">
                        <div>
                            <h1>Order details</h1>
                            <div className="order-detail-reference"><strong>#{order.id}</strong><CopyButton text={order.id} label="Copy order number" iconOnly /></div>
                            {orderDate && <p className="order-detail-muted">Placed on {orderDate}</p>}
                        </div>
                        <span className="order-detail-status" aria-live="polite">{labelForStatus(order.trackingStatus || order.status)}</span>
                    </header>
                    <div className="order-details-grid">
                        <section className="order-detail-card" aria-labelledby="order-items-heading">
                            <h2 id="order-items-heading"><Package size={20} aria-hidden="true" /> Items ordered</h2>
                            {order.items?.length ? (
                                <ul className="order-detail-items">
                                    {order.items.map((item, index) => {
                                        const name = item.productName || 'Product';
                                        const slug = createProductSlug(name);
                                        const href = item.productId && `/product/${encodeURIComponent(item.productId)}${slug ? `/${slug}` : ''}`;
                                        const imgNode = (
                                            <img
                                                src={getOptimizedImageUrl(item.imageUrl || '/navbar-logo.png')}
                                                alt={name}
                                                loading="lazy"
                                            />
                                        );
                                        return (
                                            <li key={`${item.productId}:${item.size}:${index}`}>
                                                {href ? <Link to={href} aria-label={`View ${name}`}>{imgNode}</Link> : imgNode}
                                                <div>
                                                    {href ? <Link to={href}>{name}</Link> : <strong>{name}</strong>}
                                                    <p className="order-detail-muted">
                                                        {(item.isPreorder || order.isPreorder) && 'Preorder · '}
                                                        {item.size && `Size ${item.size} · `}
                                                        Qty {item.quantity} &middot; {money.format(item.priceAtQty)} each
                                                    </p>
                                                    {href && (
                                                        <p className="order-detail-buy-again">
                                                            <Link to={href}>View / Buy Again</Link>
                                                        </p>
                                                    )}
                                                </div>
                                                <strong>{money.format(item.priceAtQty * item.quantity)}</strong>
                                            </li>
                                        );
                                    })}
                                </ul>
                            ) : <p className="order-detail-muted">Item details are unavailable.</p>}
                            <dl className="order-detail-totals">
                                {order.discountAmt > 0 && <div><dt>Discount{order.couponCode && ` (${order.couponCode})`}</dt><dd>−{money.format(order.discountAmt)}</dd></div>}
                                <div><dt>Order total</dt><dd>{money.format(order.totalAmount)}</dd></div>
                            </dl>
                        </section>
                        <div className="order-detail-side">
                            <OrderAfterSales order={order} afterSales={afterSales} afterSalesError={afterSalesError} onRefresh={retry} />
                            <OrderDelivery
                                order={order}
                                onAddressSaved={(updatedOrder) => setResult({ key: requestKey, order: updatedOrder })}
                            />
                            <OrderRewards order={order} availableCoupons={availableCoupons} />
                        </div>
                    </div>
                </>
            )}
        </main>
    );
}
