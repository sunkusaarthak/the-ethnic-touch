import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiClient } from '../utils/apiClient';
import './tryAtHome.css';

const currency = paise => (paise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
const statusLabel = status => ({
    RESERVED: 'Reserved',
    PREPARED: 'Packed',
    DISPATCHED: 'Out for delivery',
    DELIVERED_FOR_TRY_ON: 'Delivered to try',
    PURCHASE_PENDING: 'Purchase payment pending',
    CONVERTED_TO_PURCHASE: 'Purchased',
    NOT_PURCHASED: 'Awaiting return',
    RETURNED: 'Returned',
    CANCELLED: 'Cancelled',
    EXPIRED: 'Purchase window ended',
    DAMAGED: 'Returned damaged',
    MISSING: 'Awaiting reconciliation'
})[status] || status;

function productLink(item) {
    return item.path + '?tryAtHome=' + encodeURIComponent(item.id);
}

export function TryAtHomeOrderItems({ orderId }) {
    const [result, setResult] = useState(null);
    useEffect(() => {
        let current = true;
        apiClient.get('/api/try-at-home/items?orderId=' + encodeURIComponent(orderId))
            .then(items => { if (current) setResult({ orderId, items }); })
            .catch(() => { if (current) setResult({ orderId, error: true }); });
        return () => { current = false; };
    }, [orderId]);
    if (result?.orderId !== orderId) return null;
    return (
        <section className="try-at-home" aria-label="Try at Home selections">
            <h2>Try at Home</h2>
            <p>₹79 non-refundable service fee · One ₹79 deduction if you buy an item you tried.</p>
            {result.error ? <p role="alert">Could not load your Try at Home items.</p> : (
                <ul className="try-at-home-history">
                    {result.items.map(item => (
                        <li key={item.id}>
                            {item.imageUrl && <img src={item.imageUrl} alt="" />}
                            <div>
                                <strong>{item.name}</strong>
                                <p>{item.sku && item.sku + ' · '}{item.colour} · {item.size}</p>
                                <p>{new Date(item.createdAt).toLocaleDateString('en-IN')} · {statusLabel(item.status)}</p>
                                <p>{currency(item.pricePaise)}{item.creditPaise > 0 && ' · ' + currency(item.creditPaise) + ' purchase deduction'}</p>
                                {item.paymentStatus && <p>Payment: {item.paymentStatus === 'review' ? 'Under review' : item.paymentStatus}</p>}
                                {item.canBuy ? <Link to={productLink(item)} className="btn btn-outline">Buy This Item</Link> : <Link to={productLink(item)}>View product</Link>}
                                {item.saleOrderId && <Link to={'/profile/orders/' + encodeURIComponent(item.saleOrderId)}>View purchase</Link>}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

export function useTryAtHomeItem({ itemId, productId, uid }) {
    const [value, setValue] = useState(null);
    const [reload, setReload] = useState(0);
    useEffect(() => {
        if (!uid || !/^\d+$/.test(itemId || '')) return;
        let current = true;
        apiClient.get('/api/try-at-home/items?itemId=' + encodeURIComponent(itemId))
            .then(items => {
                if (current) setValue({ item: items.find(item => item.productId === productId), itemId, uid, productId });
            })
            .catch(() => { if (current) setValue({ itemId, uid, productId }); });
        return () => { current = false; };
    }, [itemId, uid, productId, reload]);
    return {
        refresh: () => setReload(previous => previous + 1),
        item: value?.itemId === itemId && value?.uid === uid && value?.productId === productId ? value.item : null
    };
}

export function TryAtHomePurchase({ item, itemId, signedIn, refresh }) {
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [closingReceipt, setClosingReceipt] = useState('');
    if (!itemId) return null;

    async function buy() {
        if (typeof window.Razorpay !== 'function') {
            setMessage('Payment checkout is temporarily unavailable. Please try again.');
            return;
        }
        setBusy(true);
        setMessage('');
        setClosingReceipt('');
        try {
            const payment = await apiClient.post('/api/try-at-home/purchase', { itemId: item.id }, { timeout: 22000 });
            const checkout = new window.Razorpay({
                key: payment.razorpayKey,
                amount: payment.amountPaise,
                currency: 'INR',
                name: 'The Ethnic Touch',
                description: 'Try at Home purchase · ' + item.name,
                order_id: payment.razorpayOrderId,
                handler: async response => {
                    try {
                        const verified = await apiClient.post('/api/try-at-home/verify', {
                            receipt: payment.receipt,
                            razorpayOrderId: response.razorpay_order_id,
                            razorpayPaymentId: response.razorpay_payment_id,
                            razorpaySignature: response.razorpay_signature
                        });
                        setMessage(verified.status === 'paid' ? 'Payment confirmed. Your purchase is in your orders.' : 'Your payment is being reviewed.');
                    } catch {
                        setMessage('Payment is awaiting confirmation. Check your order for updates before paying again.');
                    } finally {
                        refresh();
                        setBusy(false);
                    }
                },
                modal: {
                    ondismiss() {
                        setClosingReceipt(payment.receipt);
                        setMessage('You can resume payment or close this attempt and choose another item.');
                        setBusy(false);
                        refresh();
                    }
                },
                theme: { color: '#8f5e36' }
            });
            checkout.open();
        } catch (err) {
            setMessage(err.message || 'Unable to open payment checkout.');
            setBusy(false);
        }
    }

    async function closePayment() {
        setBusy(true);
        try {
            await apiClient.post('/api/try-at-home/close-payment', { receipt: closingReceipt });
            setClosingReceipt('');
            setMessage('Payment status updated. Check your Try at Home selections.');
            refresh();
        } catch (err) {
            setMessage(err.message || 'Check this payment before starting another.');
        } finally {
            setBusy(false);
        }
    }

    async function requestReturn() {
        setBusy(true);
        try {
            await apiClient.post('/api/try-at-home/return', { itemId: item.id });
            setMessage('Return requested. The store will arrange collection.');
            refresh();
        } catch (err) {
            setMessage(err.message || 'Could not request a return.');
        } finally {
            setBusy(false);
        }
    }

    if (!signedIn) {
        return <section className="try-at-home"><Link to={'/auth?redirect=' + encodeURIComponent(window.location.pathname + window.location.search)}>Sign in to view this Try at Home item</Link></section>;
    }
    if (!item) return null;
    return (
        <section className="try-at-home" aria-label="Try at Home purchase">
            <h2>Try at Home</h2>
            <p><strong>{item.name}</strong> · {item.colour} · {item.size}</p>
            <p>{statusLabel(item.status)} · <Link to={'/profile/orders/' + encodeURIComponent(item.orderId)}>View original order</Link></p>
            {item.expiresAt && item.canBuy && <p>Available to buy until {new Date(item.expiresAt).toLocaleString('en-IN')}.</p>}
            {item.canBuy && (
                <>
                    <p>{currency(item.pricePaise)}{item.creditPaise > 0 && ' − ' + currency(item.creditPaise) + ' Try at Home deduction'}</p>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={buy}>
                        {item.status === 'PURCHASE_PENDING' ? 'Resume payment' : 'Buy This Item'} · {currency(item.pricePaise - item.creditPaise)}
                    </button>
                </>
            )}
            {!item.canBuy && item.status === 'DELIVERED_FOR_TRY_ON' && <p>This item is unavailable for purchase.</p>}
            {['DELIVERED_FOR_TRY_ON', 'EXPIRED'].includes(item.status) && (
                <button type="button" className="btn btn-outline" disabled={busy} onClick={requestReturn}>Arrange return</button>
            )}
            {closingReceipt && <button type="button" className="btn btn-outline" disabled={busy} onClick={closePayment}>Close payment attempt</button>}
            {message && <p role="status">{message}</p>}
        </section>
    );
}
