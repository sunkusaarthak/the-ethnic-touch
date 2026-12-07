import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, Link, useLocation, useParams, Routes, Route, Navigate, BrowserRouter } from 'react-router-dom';
import Cart from './Cart';
import { API_BASE_URL } from '../data/config';
import ShippingTimeline from '../components/ShippingTimeline';
import { fetchWithAuth } from '../utils/apiClient';
import { cartSaleSavings, useSale } from '../context/SaleContext';
import { Loader2, ArrowLeft } from 'lucide-react';
import { formatError } from '../utils/errors';

const showAlert = (message, title = "Notice", type = "warning") => {
    if (window.customAlert) {
        window.customAlert(message, title, type);
    } else {
        alert(`${title}: ${message}`);
    }
};

async function getCheckoutAttempt(userID, order, attempts) {
    const payload = new TextEncoder().encode(JSON.stringify([userID, order]));
    const digest = await crypto.subtle.digest('SHA-256', payload);
    const key = 'tet_checkout_attempt_' + Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
    const getOrCreate = () => {
        let id;
        try { id = localStorage.getItem(key); } catch { /* Storage may be blocked. */ }
        id ||= attempts.get(key) || crypto.randomUUID();
        attempts.set(key, id);
        try { localStorage.setItem(key, id); } catch { /* Keep the attempt in memory. */ }
        return { key, id };
    };
    return navigator.locks ? navigator.locks.request(key, getOrCreate) : getOrCreate();
}

function clearCheckoutAttempt({ key, id }, attempts) {
    attempts.delete(key);
    try {
        if (localStorage.getItem(key) === id) localStorage.removeItem(key);
    } catch { /* Storage may be blocked. */ }
}

const Checkout = ({ cart, discount, clearCart, authUser, authLoading, setProfileIncomplete, isPreorder: isPreorderProp = false }) => {
    const checkoutAttempts = useRef(new Map());
    const isPreorder = isPreorderProp || (cart && cart.some(item => !!item.isPreorder)) || (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('preorder') === 'true');
    const [email, setEmail] = useState('');
    const [addresses, setAddresses] = useState([]);
    const [selectedAddressID, setSelectedAddressID] = useState(null);
    const [checkoutType, setCheckoutType] = useState('delivery');
    const [preorderFulfilment, setPreorderFulfilment] = useState('HOME_DELIVERY'); // 'HOME_DELIVERY' | 'STORE_PICKUP'
    const [preorderPickupConfig, setPreorderPickupConfig] = useState(null); // 'delivery' | 'pickup' | 'hyderabad_instant'
    const [paymentMethod, setPaymentMethod] = useState('online'); // 'online' | 'offline_qr'
    const [shippingForm, setShippingForm] = useState({
        fullName: '',
        phone: '',
        addressLine: '',
        city: '',
        state: '',
        zipCode: ''
    });
    const [showNewAddressForm, setShowNewAddressForm] = useState(false);
    const [expressMode, setExpressMode] = useState(false);
    const [expressForm, setExpressForm] = useState({
        fullName: '',
        phone: '',
        zipCode: '',
        city: '',
        state: ''
    });
    const [addressMessage, setAddressMessage] = useState('');
    const [ordering, setOrdering] = useState(false);
    const [showLeaveModal, setShowLeaveModal] = useState(false);
    const [pendingPaymentOrder, setPendingPaymentOrder] = useState(null);
    const [verifyingPayment, setVerifyingPayment] = useState(false);
    const [shippingQuote, setShippingQuote] = useState(null);
    const [quoteAttempt, setQuoteAttempt] = useState(0);
    const [shippingTimeline, setShippingTimeline] = useState(null);
    const navigate = useNavigate();
    const paymentCompleteRef = useRef(false);

    const [checkoutConfig, setCheckoutConfig] = useState({
        standard_delivery_enabled: true,
        hyderabad_instant_enabled: true,
        store_pickup_prepay_enabled: true,
        store_pickup_pay_in_store_enabled: true,
        free_shipping_threshold: 1449.0
    });

    useEffect(() => {
        if (!isPreorder) return;
        fetch(`${API_BASE_URL}/api/config/preorder-pickup`)
            .then(res => res.ok ? res.json() : null)
            .then(data => {
                if (data) setPreorderPickupConfig(data);
            })
            .catch(err => console.error("Failed to load preorder pickup config:", err));
    }, [isPreorder]);

    useEffect(() => {
        fetch(`${API_BASE_URL}/api/config/checkout`)
            .then(res => res.ok ? res.json() : null)
            .then(data => {
                if (data) {
                    setCheckoutConfig(data);

                    // Fallback logic if current selection is disabled
                    let cType = checkoutType;
                    let pMethod = paymentMethod;

                    if (cType === 'delivery' && !data.standard_delivery_enabled) cType = null;
                    if (cType === 'hyderabad_instant' && !data.hyderabad_instant_enabled) cType = null;
                    if (cType === 'pickup') {
                        if (!data.store_pickup_prepay_enabled && !data.store_pickup_pay_in_store_enabled) {
                            cType = null;
                        } else if (pMethod === 'online' && !data.store_pickup_prepay_enabled) {
                            pMethod = 'offline_qr';
                        } else if (pMethod === 'offline_qr' && !data.store_pickup_pay_in_store_enabled) {
                            pMethod = 'online';
                        }
                    }

                    if (!cType) {
                        if (data.standard_delivery_enabled) cType = 'delivery';
                        else if (data.store_pickup_prepay_enabled || data.store_pickup_pay_in_store_enabled) cType = 'pickup';
                        else if (data.hyderabad_instant_enabled) cType = 'hyderabad_instant';
                    }

                    if (cType && cType !== checkoutType) setCheckoutType(cType);
                    if (pMethod && pMethod !== paymentMethod) setPaymentMethod(pMethod);
                }
            })
            .catch(err => console.error("Failed to fetch checkout config", err));
    }, []);

    const handleBackClick = (e) => {
        if (e) e.preventDefault();
        setShowLeaveModal(true);
    };

    const confirmLeaveCheckout = () => {
        setShowLeaveModal(false);
        if (window.history.state && window.history.state.idx > 0) {
            navigate(-1);
        } else {
            navigate('/cart');
        }
    };

    useEffect(() => {
        if (ordering || paymentCompleteRef.current) return;
        if (authLoading) return; // Wait for Firebase session restoration on page refresh
        if (!authUser) {
            navigate('/auth?redirect=/checkout');
            return;
        }
        // This entry belongs to one checkout. A reload or gateway return resumes its server-backed status.
        const submitted = window.history.state?.submittedOrder;
        if (submitted?.uid === authUser.uid && submitted.orderId) {
            navigate('/checkout-success?orderId=' + encodeURIComponent(submitted.orderId), { replace: true });
        } else if (!cart || cart.length === 0) {
            navigate('/cart', { replace: true });
        }
    }, [cart, authUser, authLoading, ordering, navigate]);

    const subtotal = (cart || []).reduce((sum, item) => sum + (item.price || 0) * (item.quantity || 1), 0);
    const { sale, catalog } = useSale();
    const saleAmount = cartSaleSavings(cart, catalog, sale);
    const couponAmount = discount?.amt || 0;
    const saleWins = saleAmount > 0 && saleAmount >= couponAmount;
    const netPaise = Math.round((subtotal - Math.max(saleAmount, couponAmount)) * 100);
    const deliveryType = isPreorder ? (preorderFulfilment === 'HOME_DELIVERY' ? 'delivery' : 'pickup') : checkoutType;
    const needsQuote = deliveryType !== 'pickup';
    const usingExpress = needsQuote && (expressMode || addresses.length === 0);
    const expressPin = (expressForm.zipCode || '').trim();
    const expressCity = (expressForm.city || (deliveryType === 'hyderabad_instant' && /^500\d{3}$/.test(expressPin) ? 'Hyderabad' : '')).trim();
    const expressState = (expressForm.state || (deliveryType === 'hyderabad_instant' && /^500\d{3}$/.test(expressPin) ? 'Telangana' : '')).trim();
    const savedActiveAddr = !usingExpress && authUser && addresses.length > 0 ? addresses.find(a => a.id === selectedAddressID) : null;
    const activeAddr = usingExpress
        ? (/^\d{6}$/.test(expressPin) ? {
            fullName: expressForm.fullName.trim(),
            phone: expressForm.phone.trim(),
            addressLine: '',
            city: expressCity,
            state: expressState,
            zipCode: expressPin,
        } : null)
        : savedActiveAddr;
    const pin = (activeAddr?.zipCode || '').trim();
    const city = (activeAddr?.city || '').trim().toLowerCase();
    const isInstantDeliveryBlocked = deliveryType === 'hyderabad_instant' && activeAddr &&
        (!/^500\d{3}$/.test(pin) || (city !== '' && city !== 'hyderabad' && city !== 'secunderabad'));
    const cartSize = (cart || []).reduce((sum, item) => sum + (item.quantity || 1), 0);
    const quoteQuery = needsQuote && activeAddr && !isInstantDeliveryBlocked && cartSize > 0
        ? new URLSearchParams({ checkout_type: deliveryType, pincode: pin, city, cart_size: cartSize, net_paise: netPaise }).toString()
        : '';
    const activeQuote = quoteQuery && shippingQuote?.query === quoteQuery ? shippingQuote : null;
    const shippingLoading = Boolean(quoteQuery && !activeQuote);
    const applicableShipping = activeQuote?.status === 'ready' ? activeQuote.chargePaise / 100 : 0;
    const finalTotal = netPaise / 100 + applicableShipping;
    const reviewKey = JSON.stringify([cart, discount?.code, usingExpress ? `express:${expressPin}` : selectedAddressID, deliveryType,
        paymentMethod, preorderFulfilment, sale?.endsAt, quoteQuery, applicableShipping]);
    const [reviewedPrice, setReviewedPrice] = useState(null);
    const reviewedTotal = reviewedPrice?.key === reviewKey ? reviewedPrice.totalPaise / 100 : null;

    useEffect(() => {
        fetch(`${API_BASE_URL}/api/checkout/shipping-timeline`)
            .then(res => res.ok ? res.json() : null)
            .then(data => {
                if (data) setShippingTimeline(data);
            })
            .catch(err => console.error("Failed to fetch timeline", err));
    }, []);

    useEffect(() => {
        if (!quoteQuery) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            fetch(`${API_BASE_URL}/api/checkout/shipping-estimate?${quoteQuery}`, { signal: controller.signal, cache: 'no-store' })
                .then(res => {
                    if (!res.ok) throw new Error('Delivery quote unavailable');
                    return res.json();
                })
                .then(data => {
                    if (controller.signal.aborted) return;
                    if (data.serviceable && (!Number.isSafeInteger(data.chargePaise) || data.chargePaise < 0)) throw new Error('Invalid delivery quote');
                    setShippingQuote({
                        query: quoteQuery,
                        status: data.serviceable ? 'ready' : 'unavailable',
                        chargePaise: data.chargePaise,
                        city: data.city || '',
                        state: data.state || '',
                    });
                    if (data.serviceable && (data.city || data.state)) {
                        setExpressForm(prev => ({
                            ...prev,
                            city: prev.city || data.city || '',
                            state: prev.state || data.state || '',
                        }));
                    }
                })
                .catch(() => {
                    if (!controller.signal.aborted) setShippingQuote({ query: quoteQuery, status: 'error' });
                });
        }, 350);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [quoteQuery, quoteAttempt]);

    useEffect(() => {
        if (authUser) {
            setEmail(authUser.email || '');
            setExpressForm(prev => ({
                ...prev,
                fullName: prev.fullName || authUser.displayName || '',
            }));
            fetchWithAuth('/api/profile/me')
                .then(res => res.ok ? res.json() : null)
                .then(profileData => {
                    if (profileData) {
                        setExpressForm(prev => ({
                            ...prev,
                            fullName: prev.fullName || profileData.fullName || '',
                            phone: prev.phone || profileData.phone || '',
                        }));
                    }
                })
                .catch(() => {});

            loadAddresses();
        }
    }, [authUser]);

    const loadAddresses = async () => {
        if (!authUser) return;
        try {
            const response = await fetchWithAuth('/api/profile/addresses');
            if (response.ok) {
                const data = await response.json();
                setAddresses(data);

                if (setProfileIncomplete) {
                    setProfileIncomplete(data.length === 0);
                }

                const def = data.find(a => a.isDefault);
                if (def) {
                    setSelectedAddressID(def.id);
                    setExpressMode(false);
                } else if (data.length > 0) {
                    setSelectedAddressID(data[0].id);
                    setExpressMode(false);
                } else {
                    setExpressMode(true);
                }
            }
        } catch (err) {
            console.error(err);
        }
    };

    const handleAddAddress = async (e) => {
        e.preventDefault();
        setAddressMessage('');
        if (!authUser) return;
        try {
            await fetchWithAuth('/api/profile/addresses', {
                method: 'POST',
                body: JSON.stringify(shippingForm)
            });
            setShippingForm({ fullName: '', phone: '', addressLine: '', city: '', state: '', zipCode: '' });
            setShowNewAddressForm(false);

            const loadRes = await fetchWithAuth('/api/profile/addresses');
            if (loadRes.ok) {
                const data = await loadRes.json();
                setAddresses(data);
                if (data.length > 0) {
                    setSelectedAddressID(data[0].id);
                }
            }
        } catch (err) {
            setAddressMessage(formatError(err, 'Failed to load addresses'));
        }
    };

    const placeOrder = async () => {
        if (!authUser) {
            navigate('/auth?redirect=/checkout');
            return;
        }
        if (!email || !authUser.emailVerified) {
            return showAlert('Verify your account email before placing an order.', 'Verified email required', 'warning');
        }
        if (needsQuote && activeQuote?.status !== 'ready') return;

        let order = {};
        if (isPreorder) {
            if (preorderFulfilment === 'STORE_PICKUP') {
                order = {
                    customerEmail: email,
                    couponCode: discount?.code || '',
                    items: cart.map(item => ({
                        productId: item.id,
                        quantity: item.quantity || 1,
                        size: item.size || ''
                    })),
                    checkoutType: 'pickup',
                    paymentMethod: 'online',
                    isPreorder: true,
                    fulfilmentType: 'PREORDER_STORE_PICKUP',
                    shippingName: authUser?.displayName || authUser?.name || "Store Pickup Customer",
                    shippingPhone: authUser?.phone || "",
                    shippingAddress: preorderPickupConfig?.address || "The Ethnic Touch Store, Khajaguda Lake",
                    shippingCity: preorderPickupConfig?.city || "Hyderabad",
                    shippingState: preorderPickupConfig?.state || "Telangana",
                    shippingZipCode: preorderPickupConfig?.zipCode || "500075"
                };
            } else {
                if (!activeAddr || !activeAddr.fullName || !activeAddr.phone || activeAddr.phone.replace(/\D/g, '').length < 8) {
                    return showAlert('Please enter your name, valid phone number, and 6-digit pincode to continue.', 'Delivery Details Required', 'warning');
                }
                order = {
                    customerEmail: email,
                    couponCode: discount?.code || '',
                    items: cart.map(item => ({
                        productId: item.id,
                        quantity: item.quantity || 1,
                        size: item.size || ''
                    })),
                    checkoutType: 'delivery',
                    paymentMethod: 'online',
                    isPreorder: true,
                    fulfilmentType: 'PREORDER_HOME_DELIVERY',
                    shippingName: activeAddr.fullName,
                    shippingPhone: activeAddr.phone,
                    shippingAddress: activeAddr.addressLine || '',
                    shippingCity: activeAddr.city || '',
                    shippingState: activeAddr.state || '',
                    shippingZipCode: activeAddr.zipCode
                };
            }
        } else if (checkoutType === 'pickup') {
            order = {
                customerEmail: email,
                couponCode: discount?.code || '',
                items: cart.map(item => ({
                    productId: item.id,
                    quantity: item.quantity || 1,
                    size: item.size || ''
                })),
                checkoutType: 'pickup',
                paymentMethod: paymentMethod,
                shippingName: authUser?.displayName || authUser?.name || "Store Pickup Customer",
                shippingPhone: authUser?.phone || "",
                shippingAddress: "The Ethnic Touch Store, Khajaguda Lake",
                shippingCity: "Hyderabad",
                shippingState: "Telangana",
                shippingZipCode: "500075"
            };
        } else {
            if (!activeAddr || !activeAddr.fullName || !activeAddr.phone || activeAddr.phone.replace(/\D/g, '').length < 8) {
                return showAlert('Please enter your name, valid phone number, and 6-digit pincode to proceed.', 'Delivery Details Required', 'warning');
            }
            if (checkoutType === 'hyderabad_instant') {
                const cityCheck = (activeAddr.city || '').trim().toLowerCase();
                if (cityCheck && cityCheck !== 'hyderabad' && cityCheck !== 'secunderabad') {
                    return showAlert('Instant delivery is only available inside Hyderabad/Secunderabad.', 'Location Restriction', 'warning');
                }
                const zip = (activeAddr.zipCode || '').trim();
                if (!zip.startsWith('500') || zip.length !== 6) {
                    return showAlert('Instant delivery requires a local Hyderabad pincode starting with 500 (e.g., 500081).', 'Pincode Required', 'warning');
                }
            }
            order = {
                customerEmail: email,
                couponCode: discount?.code || '',
                items: cart.map(item => ({
                    productId: item.id,
                    quantity: item.quantity || 1,
                    size: item.size || ''
                })),
                checkoutType: checkoutType,
                paymentMethod: 'online',
                shippingName: activeAddr.fullName,
                shippingPhone: activeAddr.phone,
                shippingAddress: activeAddr.addressLine || '',
                shippingCity: activeAddr.city || '',
                shippingState: activeAddr.state || '',
                shippingZipCode: activeAddr.zipCode
            };
        }

        setOrdering(true);

        try {
            order.expectedTotalPaise = Math.round((reviewedTotal ?? finalTotal) * 100);
            const attempt = await getCheckoutAttempt(authUser.uid, order, checkoutAttempts.current);
            const res = await fetchWithAuth('/api/orders', {
                method: 'POST',
                body: JSON.stringify({ ...order, attemptId: attempt.id })
            });

            if (!res.ok) {
                const errData = await res.json();
                showAlert(errData.error || 'Failed to create order', 'Order Error', 'error');
                setOrdering(false);
                return;
            }

            const data = await res.json();
            const orderStatusUrl = '/checkout-success?orderId=' + encodeURIComponent(data.orderId);
            if (['cancelled', 'payment_failed'].includes(data.status)) {
                clearCheckoutAttempt(attempt, checkoutAttempts.current);
                setOrdering(false);
                showAlert('Your previous checkout is closed. Select checkout again to start a new attempt.', 'Checkout closed', 'notice');
                return;
            }
            if (!data.orderId) throw new Error('Order confirmation was missing an order ID.');
            window.history.replaceState({ ...window.history.state, submittedOrder: { uid: authUser.uid, orderId: data.orderId } }, '');
            if (data.status && !['pending', 'pending_payment'].includes(data.status)) {
                paymentCompleteRef.current = true;
                clearCheckoutAttempt(attempt, checkoutAttempts.current);
                if (!['payment_review', 'refunded'].includes(data.status)) clearCart();
                navigate(orderStatusUrl, { replace: true });
                return;
            }

            // Handle Offline Store Pickup QR Code
            if (data.paymentMethod === 'offline_qr') {
                clearCheckoutAttempt(attempt, checkoutAttempts.current);
                paymentCompleteRef.current = true;
                clearCart();
                const effectiveCheckoutType = isPreorder ? (preorderFulfilment === 'STORE_PICKUP' ? 'pickup' : 'delivery') : 'pickup';
                const effectiveFulfilmentType = isPreorder ? (preorderFulfilment === 'STORE_PICKUP' ? 'PREORDER_STORE_PICKUP' : 'PREORDER_HOME_DELIVERY') : '';
                navigate(orderStatusUrl, {
                    replace: true,
                    state: {
                        orderId: data.orderId,
                        checkoutType: effectiveCheckoutType,
                        paymentMethod: 'offline_qr',
                        amount: data.amount,
                        isPreorder: isPreorder,
                        fulfilmentType: effectiveFulfilmentType,
                        pickupConfig: preorderPickupConfig
                    }
                });
                return;
            }

            // Handle Razorpay Gateway Modal
            const isRazorpay = data.checkoutUrl === "razorpay" && Boolean(data.razorpayKey) && Boolean(data.razorpayOrderId) && !data.razorpayOrderId.startsWith("MOCK_");

            if (isRazorpay) {
                if (window.Razorpay) {
                    const options = {
                        key: data.razorpayKey,
                        amount: Math.round(data.amount * 100),
                        currency: "INR",
                        order_id: data.razorpayOrderId,
                        name: "The Ethnic Touch",
                        description: `Store Order #${data.orderId}`,
                        prefill: { email: email },
                        theme: { color: "#B97A66" },
                        handler: async function (response) {
                            paymentCompleteRef.current = true;
                            setVerifyingPayment(true);
                            try {
                                const verifyRes = await fetchWithAuth(`/api/orders/verify`, {
                                    method: 'POST',
                                    body: JSON.stringify({
                                        orderId: data.orderId,
                                        razorpayOrderId: response.razorpay_order_id,
                                        razorpayPaymentId: response.razorpay_payment_id,
                                        razorpaySignature: response.razorpay_signature,
                                        mock: false
                                    })
                                });

                                if (verifyRes.ok) {
                                    const verifyData = await verifyRes.json();
                                    clearCheckoutAttempt(attempt, checkoutAttempts.current);
                                    if (!['payment_review', 'refunded'].includes(verifyData.status)) clearCart();
                                    const effectiveCheckoutType = isPreorder
                                        ? (preorderFulfilment === 'STORE_PICKUP' ? 'pickup' : 'delivery')
                                        : (verifyData.checkoutType || checkoutType);
                                    const effectiveFulfilmentType = isPreorder
                                        ? (preorderFulfilment === 'STORE_PICKUP' ? 'PREORDER_STORE_PICKUP' : 'PREORDER_HOME_DELIVERY')
                                        : (verifyData.fulfilmentType || '');

                                    navigate(orderStatusUrl, {
                                        replace: true,
                                        state: {
                                            orderId: data.orderId,
                                            gift: verifyData.giftCode,
                                            unlockedGift: verifyData.unlockedGift,
                                            giftType: verifyData.giftType,
                                            giftExpiryDate: verifyData.giftExpiryDate,
                                            tracking: verifyData.trackingNumber,
                                            checkoutType: effectiveCheckoutType,
                                            isPreorder: isPreorder,
                                            fulfilmentType: effectiveFulfilmentType,
                                            pickupConfig: preorderPickupConfig,
                                            pickupLocationSnapshot: verifyData.pickupLocationSnapshot,
                                            paymentMethod: 'online',
                                            amount: data.amount
                                        }
                                    });
                                } else {
                                    navigate(orderStatusUrl, { replace: true });
                                    setVerifyingPayment(false);
                                    setOrdering(false);
                                }
                            } catch (e) {
                                navigate(orderStatusUrl, { replace: true });
                            } finally {
                                setVerifyingPayment(false);
                                setOrdering(false);
                            }
                        },
                        modal: {
                            ondismiss: function () {
                                setOrdering(false);
                                if (data && data.orderId && !paymentCompleteRef.current) {
                                    navigate(orderStatusUrl, { replace: true });
                                }
                            }
                        }
                    };

                    const rzp = new window.Razorpay(options);
                    rzp.on('payment.failed', function (resp) {
                        showAlert("Payment failed: " + ((resp && resp.error && resp.error.description) || "Payment was declined"), "Payment Failed", "error");
                    });
                    rzp.open();
                } else {
                    showAlert("Razorpay SDK is loading. Please try again in a moment.", "SDK Error", "notice");
                    setOrdering(false);
                }
            } else {
                showAlert("Payment gateway is temporarily unavailable. Please try again later.", "Order Error", "error");
                setOrdering(false);
            }
        } catch (err) {
            if (err.status === 409 && Number.isSafeInteger(err.data?.totalPaise)) {
                setReviewedPrice({ key: reviewKey, totalPaise: err.data.totalPaise });
                const updated = (err.data.totalPaise / 100).toLocaleString('en-IN');
                showAlert('Your updated total is ₹' + updated + '. Review it, then select the payment button again.', 'Review updated total', 'notice');
            } else {
                showAlert(formatError(err, "Error placing order. Please try again."), "Order Error", "error");
            }
            setOrdering(false);
        }
    };

    if (authLoading) {
        return (
            <div role="status" aria-label="Loading checkout" style={{ padding: '1.25rem 5% 3rem', maxWidth: '1150px', margin: '0 auto', minHeight: '75vh' }}>
                <span className="sr-only">Loading checkout…</span>
                <div className="skeleton-box" style={{ height: '36px', width: '180px', borderRadius: '8px', marginBottom: '1.5rem' }} />
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1.5rem' }}>
                    <div className="skeleton-box" style={{ height: '380px', borderRadius: '16px' }} />
                    <div className="skeleton-box" style={{ height: '380px', borderRadius: '16px' }} />
                </div>
            </div>
        );
    }

    return (
        <div className="checkout-page-container" style={{ padding: '1.25rem 5% 3rem', maxWidth: '1150px', margin: '0 auto', minHeight: '75vh' }}>
            <a
                href="#"
                onClick={handleBackClick}
                className="site-back-link checkout-back-link"
            >
                <ArrowLeft size={16} aria-hidden="true" /> Back
            </a>
            <h1 className="page-title">Checkout</h1>

            <div className="desktop-split-layout checkout-layout" style={{ gap: '1.25rem' }}>
                {/* Left Column: Delivery & Shipping Forms */}
                <div style={{ flex: 1, minWidth: '280px' }}>

                    {/* Preorder Fulfilment Selector (Home Delivery vs Store Pickup) */}
                    {isPreorder && (
                        <div style={{ marginBottom: '2rem' }}>
                            <div style={{ marginBottom: '1rem' }}>
                                <span style={{ display: 'inline-block', background: '#f3e8ff', color: '#7e22ce', padding: '4px 10px', borderRadius: '12px', fontSize: '0.78rem', fontWeight: '700', textTransform: 'uppercase', marginBottom: '0.4rem' }}>
                                    Preorder Purchase
                                </span>
                                <h3 style={{ fontSize: '1.2rem', fontWeight: 700, color: '#1e293b', margin: 0 }}>
                                    How would you like to receive your preorder?
                                </h3>
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px', marginBottom: '1.25rem' }}>
                                <div
                                    onClick={() => setPreorderFulfilment('HOME_DELIVERY')}
                                    style={{
                                        border: preorderFulfilment === 'HOME_DELIVERY' ? '2px solid #D4A373' : '1px solid #E6E4E0',
                                        background: preorderFulfilment === 'HOME_DELIVERY' ? '#FAF3ED' : '#fff',
                                        borderRadius: '12px',
                                        padding: '1rem',
                                        cursor: 'pointer',
                                        transition: 'all 0.2s',
                                        boxShadow: preorderFulfilment === 'HOME_DELIVERY' ? '0 4px 12px rgba(212,163,115,0.15)' : 'none'
                                    }}
                                >
                                    <div style={{ fontSize: '0.98rem', fontWeight: 700, color: '#8F5E36', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                                        🚚 Home Delivery
                                    </div>
                                    <div style={{ fontSize: '0.8rem', color: '#6C6863' }}>Dispatched directly to your address after production</div>
                                </div>

                                <div
                                    onClick={() => setPreorderFulfilment('STORE_PICKUP')}
                                    style={{
                                        border: preorderFulfilment === 'STORE_PICKUP' ? '2px solid #7c3aed' : '1px solid #E6E4E0',
                                        background: preorderFulfilment === 'STORE_PICKUP' ? '#f5f3ff' : '#fff',
                                        borderRadius: '12px',
                                        padding: '1rem',
                                        cursor: 'pointer',
                                        transition: 'all 0.2s',
                                        boxShadow: preorderFulfilment === 'STORE_PICKUP' ? '0 4px 12px rgba(124,58,237,0.15)' : 'none'
                                    }}
                                >
                                    <div style={{ fontSize: '0.98rem', fontWeight: 700, color: '#6b21a8', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                                        🏪 Store Pickup (Hyderabad)
                                    </div>
                                    <div style={{ fontSize: '0.8rem', color: '#7e22ce' }}>₹0 Shipping · Collect at our Hyderabad store</div>
                                </div>
                            </div>

                            {preorderFulfilment === 'STORE_PICKUP' && (
                                <div style={{
                                    background: '#FAF3ED',
                                    border: '1px solid #FFE5D9',
                                    borderRadius: '12px',
                                    padding: '1.4rem',
                                    marginBottom: '1.5rem'
                                }}>
                                    <h4 style={{ margin: '0 0 0.5rem', color: '#8F5E36', fontSize: '1.05rem', fontWeight: 700 }}>
                                        📍 {preorderPickupConfig?.locationName || 'The Ethnic Touch Hyderabad Store'}
                                    </h4>
                                    <p style={{ margin: '0 0 0.6rem', fontSize: '0.9rem', color: '#2D2A26', lineHeight: 1.5 }}>
                                        {preorderPickupConfig?.address || 'ESCI Road, Khajaguda'}<br />
                                        {preorderPickupConfig?.city || 'Hyderabad'}, {preorderPickupConfig?.state || 'Telangana'} - {preorderPickupConfig?.zipCode || '500032'}
                                    </p>
                                    {preorderPickupConfig?.mapsLink && (
                                        <a
                                            href={preorderPickupConfig.mapsLink}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            style={{ display: 'inline-block', color: '#7c3aed', fontSize: '0.85rem', fontWeight: 600, textDecoration: 'none', marginBottom: '0.8rem' }}
                                        >
                                            🗺 Open Location on Google Maps ↗
                                        </a>
                                    )}
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.6rem', borderTop: '1px solid rgba(212,163,115,0.25)', paddingTop: '0.8rem', fontSize: '0.82rem', color: '#5C5854' }}>
                                        <div>
                                            <span style={{ color: '#8F5E36', fontWeight: 600 }}>Estimated Pickup Window:</span><br />
                                            {preorderPickupConfig?.estimatedPickupDate || 'Within 2-3 weeks after manufacturing'}
                                        </div>
                                        <div>
                                            <span style={{ color: '#8F5E36', fontWeight: 600 }}>Store Timings:</span><br />
                                            {preorderPickupConfig?.availability || 'Fri - Sun: 7:00 PM - 10:30 PM'}
                                        </div>
                                    </div>
                                    {preorderPickupConfig?.contactInfo && (
                                        <p style={{ margin: '0.6rem 0 0', fontSize: '0.82rem', color: '#5C5854' }}>
                                            📞 Store Contact: <strong>{preorderPickupConfig.contactInfo}</strong>
                                        </p>
                                    )}
                                    <div style={{ marginTop: '0.8rem', padding: '0.6rem 0.8rem', background: '#fff', borderRadius: '6px', color: '#8F5E36', fontSize: '0.8rem', border: '1px solid #FFE5D9' }}>
                                        ⚠️ No delivery charge will be applied. Your order will be ready for pickup after manufacturing and quality checks are completed. We will notify you via SMS / email.
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Regular Delivery Methods Selector */}
                    {!isPreorder && (
                        <div style={{
                            display: 'grid',
                            gridTemplateColumns: '1fr 1fr 1fr',
                            gap: '8px',
                            marginBottom: '1.25rem',
                        }}>
                            <button
                                onClick={() => {
                                    if (checkoutConfig.standard_delivery_enabled) {
                                        setCheckoutType('delivery');
                                        setPaymentMethod('online');
                                    }
                                }}
                                style={{
                                    padding: '8px 6px',
                                    borderRadius: '8px',
                                    border: '1.5px solid',
                                    borderColor: checkoutType === 'delivery' ? '#D4A373' : '#E6E4E0',
                                    background: checkoutType === 'delivery' ? '#FAF3ED' : '#fff',
                                    color: checkoutType === 'delivery' ? '#8F5E36' : '#5C5854',
                                    fontWeight: '600',
                                    fontSize: '0.78rem',
                                    cursor: checkoutConfig.standard_delivery_enabled ? 'pointer' : 'not-allowed',
                                    opacity: checkoutConfig.standard_delivery_enabled ? 1 : 0.4,
                                    transition: 'all 0.3s cubic-bezier(0.25, 0.8, 0.25, 1)',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    gap: '4px',
                                    boxShadow: checkoutType === 'delivery' ? '0 4px 10px rgba(212,163,115,0.12)' : 'none',
                                    outline: 'none',
                                    position: 'relative'
                                }}
                            >
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <rect x="1" y="3" width="15" height="13" rx="2" ry="2" />
                                    <polygon points="16 8 20 8 23 11 23 16 16 16 16 8" />
                                    <circle cx="5.5" cy="18.5" r="2.5" />
                                    <circle cx="18.5" cy="18.5" r="2.5" />
                                </svg>
                                <span style={{ fontFamily: 'Inter, sans-serif', letterSpacing: '-0.01em' }}>Standard Delivery</span>
                                {!checkoutConfig.standard_delivery_enabled && <span style={{ fontSize: '0.6rem', color: 'red', position: 'absolute', bottom: '-15px' }}>Unavailable</span>}
                            </button>

                            {(checkoutConfig.store_pickup_prepay_enabled || checkoutConfig.store_pickup_pay_in_store_enabled) && (
                                <button
                                    onClick={() => {
                                        setCheckoutType('pickup');
                                        if (checkoutConfig.store_pickup_prepay_enabled) setPaymentMethod('online');
                                        else if (checkoutConfig.store_pickup_pay_in_store_enabled) setPaymentMethod('offline_qr');
                                    }}
                                    style={{
                                        padding: '8px 6px',
                                        borderRadius: '8px',
                                        border: '1.5px solid',
                                        borderColor: checkoutType === 'pickup' ? '#D4A373' : '#E6E4E0',
                                        background: checkoutType === 'pickup' ? '#FAF3ED' : '#fff',
                                        color: checkoutType === 'pickup' ? '#8F5E36' : '#5C5854',
                                        fontWeight: '600',
                                        fontSize: '0.78rem',
                                        cursor: 'pointer',
                                        transition: 'all 0.3s cubic-bezier(0.25, 0.8, 0.25, 1)',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'center',
                                        gap: '4px',
                                        boxShadow: checkoutType === 'pickup' ? '0 4px 10px rgba(212,163,115,0.12)' : 'none',
                                        outline: 'none'
                                    }}
                                >
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                                        <polyline points="9 22 9 12 15 12 15 22" />
                                    </svg>
                                    <span style={{ fontFamily: 'Inter, sans-serif', letterSpacing: '-0.01em' }}>Store Pickup</span>
                                </button>
                            )}

                            <button
                                onClick={() => {
                                    if (checkoutConfig.hyderabad_instant_enabled) {
                                        setCheckoutType('hyderabad_instant');
                                        setPaymentMethod('online');
                                    }
                                }}
                                style={{
                                    padding: '8px 6px',
                                    borderRadius: '8px',
                                    border: '1.5px solid',
                                    borderColor: checkoutType === 'hyderabad_instant' ? '#D4A373' : '#E6E4E0',
                                    background: checkoutType === 'hyderabad_instant' ? '#FAF3ED' : '#fff',
                                    color: checkoutType === 'hyderabad_instant' ? '#8F5E36' : '#5C5854',
                                    fontWeight: '600',
                                    fontSize: '0.78rem',
                                    cursor: checkoutConfig.hyderabad_instant_enabled ? 'pointer' : 'not-allowed',
                                    opacity: checkoutConfig.hyderabad_instant_enabled ? 1 : 0.4,
                                    transition: 'all 0.3s cubic-bezier(0.25, 0.8, 0.25, 1)',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    gap: '4px',
                                    boxShadow: checkoutType === 'hyderabad_instant' ? '0 6px 15px rgba(212,163,115,0.15)' : 'none',
                                    outline: 'none',
                                    position: 'relative'
                                }}
                            >
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                                </svg>
                                <span style={{ fontFamily: 'Inter, sans-serif', letterSpacing: '-0.01em' }}>Hyderabad Instant</span>
                                {!checkoutConfig.hyderabad_instant_enabled && <span style={{ fontSize: '0.6rem', color: 'red', position: 'absolute', bottom: '-15px' }}>Unavailable</span>}
                            </button>
                        </div>
                    )}

                    <div style={{ marginBottom: '1.25rem' }}>
                        <label style={{ display: 'block', marginBottom: '0.35rem', fontWeight: 600, fontSize: '0.78rem', color: '#555' }}>Order email</label>
                        <input
                            type="email"
                            className="checkout-email-input"
                            value={email}
                            readOnly
                            placeholder="you@example.com"
                            style={{ border: '1px solid #ddd', borderRadius: '8px', width: '100%', fontSize: '0.75rem', height: '34px', padding: '0.35rem 0.65rem' }}
                            disabled={ordering}
                            required
                        />
                    </div>

                    {/* Store Pickup Details UI */}
                    {!isPreorder && checkoutType === 'pickup' && (
                        <div style={{ marginBottom: '2.5rem' }}>
                            <div style={{
                                background: '#FAF3ED',
                                border: '1px solid #FFE5D9',
                                borderRadius: '12px',
                                padding: '1.8rem',
                                marginBottom: '2rem',
                                boxShadow: '0 4px 12px rgba(212,163,115,0.06)'
                            }}>
                                <h4 style={{ fontFamily: 'var(--font-title)', color: '#8F5E36', marginBottom: '0.8rem', fontSize: '1.2rem', display: 'flex', alignItems: 'center', gap: '10px' }}>
                                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: '#8F5E36' }}>
                                        <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                                        <polyline points="9 22 9 12 15 12 15 22" />
                                    </svg>
                                    The Ethnic Touch Collection
                                </h4>
                                <p style={{ fontSize: '0.95rem', color: '#2D2A26', fontWeight: 600, margin: '0 0 0.4rem' }}>The Ethnic Touch</p>
                                <p style={{ fontSize: '0.88rem', color: '#6C6863', margin: '0 0 0.8rem', lineHeight: '1.5' }}>
                                    ESCI Road, Khajaguda, Manikonda, Gacibowli, Hyderabad, Telangana - 500032<br />
                                    Assistant Desk: <strong>+91 76748 55289</strong>
                                </p>
                                <p style={{ fontSize: '0.85rem', color: '#8F5E36', fontStyle: 'italic', margin: 0, borderTop: '1px solid rgba(212,163,115,0.2)', paddingTop: '0.8rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: '#8F5E36', flexShrink: 0 }}>
                                        <circle cx="12" cy="12" r="10" />
                                        <line x1="12" y1="16" x2="12" y2="12" />
                                        <line x1="12" y1="8" x2="12.01" y2="8" />
                                    </svg>
                                    <span>Collected packages are custom steamed and gift-wrapped on arrival. Pickups available 10:30 AM - 8:30 PM.</span>
                                </p>
                            </div>

                            {/* Payment Mode (Online / Offline QR) */}
                            <div style={{ marginBottom: '2rem' }}>
                                <h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: '#333', marginBottom: '1.1rem' }}>Select Payment Mode</h3>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                                    <div
                                        onClick={() => {
                                            if (checkoutConfig.store_pickup_prepay_enabled) {
                                                setPaymentMethod('online');
                                            }
                                        }}
                                        style={{
                                            border: paymentMethod === 'online' ? '2px solid #D4A373' : '1px solid #E6E4E0',
                                            borderRadius: '12px',
                                            padding: '1.5rem 1rem',
                                            background: paymentMethod === 'online' ? '#FAF3ED' : '#fff',
                                            cursor: checkoutConfig.store_pickup_prepay_enabled ? 'pointer' : 'not-allowed',
                                            opacity: checkoutConfig.store_pickup_prepay_enabled ? 1 : 0.4,
                                            display: 'flex',
                                            flexDirection: 'column',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '12px',
                                            transition: 'all 0.3s ease',
                                            boxShadow: paymentMethod === 'online' ? '0 6px 15px rgba(212,163,115,0.15)' : 'none',
                                            position: 'relative'
                                        }}
                                    >
                                        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: '#8F5E36' }}>
                                            <rect x="1" y="4" width="22" height="16" rx="2" ry="2" />
                                            <line x1="1" y1="10" x2="23" y2="10" />
                                        </svg>
                                        <span style={{ fontSize: '0.98rem', fontWeight: 600, color: '#2D2A26' }}>Prepay Online</span>
                                        <span style={{ fontSize: '0.75rem', color: '#6C6863', textAlign: 'center' }}>Instant checkout verification</span>
                                        {!checkoutConfig.store_pickup_prepay_enabled && <span style={{ fontSize: '0.7rem', color: 'red', position: 'absolute', bottom: '10px' }}>Unavailable</span>}
                                    </div>

                                    <div
                                        onClick={() => {
                                            if (checkoutConfig.store_pickup_pay_in_store_enabled) {
                                                setPaymentMethod('offline_qr');
                                            }
                                        }}
                                        style={{
                                            border: paymentMethod === 'offline_qr' ? '2px solid #D4A373' : '1px solid #E6E4E0',
                                            borderRadius: '12px',
                                            padding: '1.5rem 1rem',
                                            background: paymentMethod === 'offline_qr' ? '#FAF3ED' : '#fff',
                                            cursor: checkoutConfig.store_pickup_pay_in_store_enabled ? 'pointer' : 'not-allowed',
                                            opacity: checkoutConfig.store_pickup_pay_in_store_enabled ? 1 : 0.4,
                                            display: 'flex',
                                            flexDirection: 'column',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: '12px',
                                            transition: 'all 0.3s ease',
                                            boxShadow: paymentMethod === 'offline_qr' ? '0 6px 15px rgba(212,163,115,0.15)' : 'none',
                                            position: 'relative'
                                        }}
                                    >
                                        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: '#8F5E36' }}>
                                            <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
                                            <line x1="12" y1="18" x2="12.01" y2="18" />
                                        </svg>
                                        <span style={{ fontSize: '0.98rem', fontWeight: 600, color: '#2D2A26' }}>Pay In-Store</span>
                                        <span style={{ fontSize: '0.75rem', color: '#6C6863', textAlign: 'center' }}>Book now, scan pass at store</span>
                                        {!checkoutConfig.store_pickup_pay_in_store_enabled && <span style={{ fontSize: '0.7rem', color: 'red', position: 'absolute', bottom: '10px' }}>Unavailable</span>}
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Standard Delivery Mode Info Banner */}
                    {!isPreorder && checkoutType === 'delivery' && (
                        <div style={{
                            background: '#F9FAF9',
                            border: '1px solid #E6E6E6',
                            borderRadius: '12px',
                            padding: '1.2rem',
                            marginBottom: '2rem',
                            fontSize: '0.88rem',
                            color: '#555',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '14px'
                        }}>
                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: '#555', flexShrink: 0 }}>
                                <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                                <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                            </svg>
                            <div>
                                <strong>Standard Shipping Details:</strong> Dispatched via premium express post (Delhivery/BlueDart). Expected delivery within <strong>3-5 business days</strong> nationwide.
                            </div>
                        </div>
                    )}

                    {/* Hyderabad Instant Courier Mode Info Banner */}
                    {!isPreorder && checkoutType === 'hyderabad_instant' && (
                        <div style={{
                            background: '#FFF9F2',
                            border: '1px solid #FFE9D1',
                            borderRadius: '12px',
                            padding: '1.2rem',
                            marginBottom: '2rem',
                            fontSize: '0.88rem',
                            color: '#8F5E36',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '14px'
                        }}>
                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: '#8F5E36', flexShrink: 0 }}>
                                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                            </svg>
                            <div>
                                <strong>Local courier dispatch:</strong> Delivered within <strong>2-4 hours</strong> via instant courier (Uber/Rapido) direct from Khajaguda store.
                            </div>
                        </div>
                    )}

                    {/* Address Selector / Express Pincode-First Checkout (Hidden for Store Pickup) */}
                    {((!isPreorder && checkoutType !== 'pickup') || (isPreorder && preorderFulfilment === 'HOME_DELIVERY')) && (
                        <div style={{ marginBottom: '2rem' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.65rem', marginBottom: '1.15rem' }}>
                                <h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: '#2D2A26', margin: 0 }}>
                                    {usingExpress ? 'Express Delivery Details *' : 'Select Shipping Address *'}
                                </h3>
                                {authUser && addresses.length > 0 && (
                                    <button
                                        type="button"
                                        className="btn btn-secondary"
                                        style={{ padding: '0.45rem 0.9rem', fontSize: '0.8rem', minHeight: '36px' }}
                                        onClick={() => {
                                            setExpressMode(prev => !prev);
                                            setShowNewAddressForm(false);
                                            setAddressMessage('');
                                        }}
                                    >
                                        {expressMode ? 'Use Saved Address' : 'Deliver to a new pincode (quick checkout)'}
                                    </button>
                                )}
                            </div>

                            {addressMessage && <div className="profile-message error" style={{ marginBottom: '1rem' }}>{addressMessage}</div>}

                            {usingExpress ? (
                                <div style={{ background: '#FAF8F5', border: '1.5px solid #E5D7C8', padding: '1.35rem', borderRadius: '14px' }}>
                                    <p style={{ margin: '0 0 1rem', fontSize: '0.84rem', color: '#5C5854', lineHeight: 1.5 }}>
                                        Enter your name, phone, and 6-digit pincode to calculate delivery. You&apos;ll add your flat/house &amp; street address right after payment.
                                    </p>
                                    <div className="profile-grid">
                                        <label className="profile-field">
                                            <span>Full Name *</span>
                                            <input
                                                className="profile-input"
                                                value={expressForm.fullName}
                                                onChange={e => setExpressForm(prev => ({ ...prev, fullName: e.target.value }))}
                                                placeholder="Recipient full name"
                                                required
                                            />
                                        </label>
                                        <label className="profile-field">
                                            <span>Phone Number *</span>
                                            <input
                                                className="profile-input"
                                                type="tel"
                                                value={expressForm.phone}
                                                onChange={e => setExpressForm(prev => ({ ...prev, phone: e.target.value }))}
                                                placeholder="10-digit mobile number"
                                                required
                                            />
                                        </label>
                                        <label className="profile-field profile-span-2">
                                            <span>6-Digit Delivery Pincode *</span>
                                            <input
                                                className="profile-input"
                                                inputMode="numeric"
                                                maxLength={6}
                                                value={expressForm.zipCode}
                                                onChange={e => {
                                                    const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                                                    setExpressForm(prev => ({ ...prev, zipCode: digits, city: '', state: '' }));
                                                }}
                                                placeholder="e.g., 500032"
                                                style={{ letterSpacing: '0.12em', fontWeight: 600 }}
                                                required
                                            />
                                        </label>
                                    </div>

                                    {/^\d{6}$/.test(expressPin) && !isInstantDeliveryBlocked && (
                                        <div style={{ marginTop: '0.9rem' }}>
                                            {shippingLoading && (
                                                <div style={{ fontSize: '0.84rem', color: '#5C5854' }}>Checking delivery serviceability for {expressPin}…</div>
                                            )}
                                            {activeQuote?.status === 'ready' && (
                                                <div style={{
                                                    padding: '0.7rem 0.9rem',
                                                    borderRadius: '10px',
                                                    background: '#EAF7EE',
                                                    border: '1px solid #B8DFC5',
                                                    color: '#165B31',
                                                    fontSize: '0.84rem',
                                                    fontWeight: 600,
                                                }}>
                                                    Delivers to {[expressCity, expressState].filter(Boolean).join(', ') || `pincode ${expressPin}`} &middot;{' '}
                                                    {activeQuote.chargePaise === 0 ? 'FREE Shipping' : `Shipping ₹${(activeQuote.chargePaise / 100).toLocaleString('en-IN')}`}
                                                </div>
                                            )}
                                            {activeQuote?.status === 'ready' && !activeQuote.city && !activeQuote.state && !expressCity && (
                                                <div className="profile-grid" style={{ marginTop: '0.85rem' }}>
                                                    <label className="profile-field">
                                                        <span>City *</span>
                                                        <input
                                                            className="profile-input"
                                                            value={expressForm.city}
                                                            onChange={e => setExpressForm(prev => ({ ...prev, city: e.target.value }))}
                                                            placeholder="Enter your city"
                                                        />
                                                    </label>
                                                    <label className="profile-field">
                                                        <span>State *</span>
                                                        <input
                                                            className="profile-input"
                                                            value={expressForm.state}
                                                            onChange={e => setExpressForm(prev => ({ ...prev, state: e.target.value }))}
                                                            placeholder="Enter your state"
                                                        />
                                                    </label>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '1.2rem' }}>
                                    {addresses.map(addr => {
                                        const isSelected = selectedAddressID === addr.id;
                                        return (
                                            <div
                                                key={addr.id}
                                                onClick={() => setSelectedAddressID(addr.id)}
                                                style={{
                                                    border: isSelected ? '2px solid #D4A373' : '1px solid #E6E4E0',
                                                    borderRadius: '12px',
                                                    padding: '1.5rem',
                                                    background: isSelected ? '#FAF3ED' : '#fff',
                                                    cursor: 'pointer',
                                                    position: 'relative',
                                                    transition: 'all 0.3s ease',
                                                    boxShadow: isSelected ? '0 6px 15px rgba(212,163,115,0.12)' : 'none'
                                                }}
                                            >
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '0.5rem' }}>
                                                    <input
                                                        type="radio"
                                                        checked={isSelected}
                                                        onChange={() => setSelectedAddressID(addr.id)}
                                                        style={{ cursor: 'pointer', accentColor: '#D4A373' }}
                                                    />
                                                    <h4 style={{ fontSize: '0.98rem', fontWeight: 600, margin: 0, color: '#2D2A26' }}>{addr.fullName}</h4>
                                                    {addr.isDefault && <span style={{ background: '#FFE5D9', color: '#8F5E36', fontSize: '0.65rem', padding: '3px 8px', borderRadius: '20px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Default</span>}
                                                </div>
                                                <p style={{ fontSize: '0.88rem', color: '#6C6863', margin: '0.2rem 0 0.2rem 24px', lineHeight: '1.5' }}>{addr.addressLine}</p>
                                                <p style={{ fontSize: '0.88rem', color: '#6C6863', margin: '0 0 0.2rem 24px', lineHeight: '1.5' }}>{addr.city}, {addr.state} - {addr.zipCode}</p>
                                                <p style={{ fontSize: '0.88rem', color: '#6C6863', margin: '0 0 0 24px' }}>Phone: <strong>{addr.phone}</strong></p>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            {/* Instant Shipping Warning if City is not Hyderabad */}
                            {isInstantDeliveryBlocked && (
                                <div style={{
                                    background: '#FDF2F2',
                                    border: '1.5px solid #F8D7DA',
                                    color: '#721C24',
                                    borderRadius: '12px',
                                    padding: '1.2rem',
                                    marginTop: '1.5rem',
                                    fontSize: '0.9rem',
                                    lineHeight: '1.5',
                                    display: 'flex',
                                    alignItems: 'flex-start',
                                    gap: '12px'
                                }}>
                                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: '#721C24', flexShrink: 0 }}>
                                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                                        <line x1="12" y1="9" x2="12" y2="13" />
                                        <line x1="12" y1="17" x2="12.01" y2="17" />
                                    </svg>
                                    <div>
                                        <strong>Local Instant Courier Blocked:</strong> Your shipping address city ({activeAddr?.city || 'Selected location'}) is outside the Hyderabad/Secunderabad delivery radius.<br />
                                        <span style={{ fontSize: '0.85rem', color: '#90242E', marginTop: '0.4rem', display: 'block' }}>
                                            To proceed, select standard nationwide delivery, pick up in store, or update your shipping address.
                                        </span>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                </div>

                {/* Right Column: Sticky Order Summary Box */}
                <div className="sticky-summary-box" style={{
                    width: '310px',
                    flexShrink: 0,
                    padding: '1.25rem',
                    backgroundColor: '#FFFdfc',
                    borderRadius: '16px',
                    border: '1.5px solid rgba(212, 163, 115, 0.35)',
                    boxShadow: '0 8px 30px rgba(212, 163, 115, 0.08)'
                }}>
                    <h3 style={{
                        fontFamily: 'var(--font-heading)',
                        fontSize: '1.05rem',
                        fontWeight: '500',
                        marginBottom: '0.85rem',
                        color: '#2D2A26',
                        letterSpacing: '0.03em',
                        borderBottom: '1px solid rgba(212, 163, 115, 0.25)',
                        paddingBottom: '0.45rem'
                    }}>
                        Order Summary
                    </h3>

                    {/* Item list mini preview */}
                    <div style={{
                        maxHeight: '180px',
                        overflowY: 'auto',
                        marginBottom: '1rem',
                        padding: '0.5rem 0.6rem',
                        backgroundColor: '#FAF7F4',
                        borderRadius: '10px',
                        border: '1px solid rgba(212, 163, 115, 0.18)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.5rem'
                    }}>
                        {cart.map((item, idx) => (
                            <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontSize: '0.78rem' }}>
                                <img src={item.imageUrl} alt={item.name} style={{ width: '36px', height: '36px', borderRadius: '8px', objectFit: 'cover', border: '1px solid rgba(212, 163, 115, 0.25)' }} />
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ fontWeight: '500', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#2D2A26', display: 'flex', alignItems: 'center', gap: '5px' }}>
                                        <span>{item.name}</span>
                                        {item.isPreorder && (
                                            <span style={{ fontSize: '0.62rem', background: '#f3e8ff', color: '#7e22ce', padding: '1px 5px', borderRadius: '3px', fontWeight: '700' }}>
                                                PREORDER
                                            </span>
                                        )}
                                    </div>
                                    <div style={{ color: '#8C8883', fontSize: '0.72rem' }}>Qty: {item.quantity || 1} {item.size ? `| Size: ${item.size}` : ''}</div>
                                </div>
                                <div style={{ fontWeight: '600', color: '#8F5E36' }}>₹{(item.price * (item.quantity || 1)).toLocaleString('en-IN')}</div>
                            </div>
                        ))}
                    </div>

                    <div style={{ borderTop: '1px solid rgba(212, 163, 115, 0.2)', paddingTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem', fontSize: '0.82rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', color: '#6C6863' }}>
                            <span>Subtotal ({cart.reduce((sum, item) => sum + (item.quantity || 1), 0)} items):</span>
                            <span style={{ fontWeight: '600', color: '#2D2A26' }}>₹{subtotal.toLocaleString('en-IN')}</span>
                        </div>
                        {discount && !saleWins && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#2E7D32', fontWeight: '500' }}>
                                <span>Discount ({discount.code}):</span>
                                <span>-₹{discount.amt.toLocaleString('en-IN')}</span>
                            </div>
                        )}
                        {saleWins && <div style={{ display: 'flex', justifyContent: 'space-between', color: '#2E7D32' }}>
                            <span>{sale.name} savings</span><span>-₹{saleAmount.toLocaleString('en-IN')}</span>
                        </div>}
                        <div style={{ display: 'flex', justifyContent: 'space-between', color: '#6C6863' }}>
                            <span>Shipping:</span>
                            <span aria-live="polite">
                                {!needsQuote ? 'FREE' : shippingLoading ? 'Calculating…' : activeQuote?.status === 'ready'
                                    ? (applicableShipping > 0 ? `₹${applicableShipping.toLocaleString('en-IN')}` : 'FREE') : '—'}
                            </span>
                        </div>
                        {needsQuote && <ShippingTimeline cutoffHour={checkoutConfig.shipping_cutoff_hour || 16} />}
                        {!needsQuote && (
                            <div style={{ marginTop: '0.3rem', padding: '0.5rem', backgroundColor: '#F5F9F1', borderRadius: '4px', fontSize: '0.75rem', color: '#2E7D32', border: '1px solid rgba(46, 125, 50, 0.2)' }}>
                                <strong>Pickup Timeline:</strong> {paymentMethod === 'offline_qr' ? `You can pick up within ${checkoutConfig.pickup_hold_hours || 48} hours once placed` : 'You can pick up anytime once placed'}
                            </div>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#6C6863' }}>
                            <span>{isPreorder ? 'Preorder Mode:' : 'Delivery Mode:'}</span>
                            <span style={{ backgroundColor: isPreorder ? '#f3e8ff' : '#FAF3ED', color: isPreorder ? '#7e22ce' : '#8F5E36', padding: '2px 8px', borderRadius: '20px', fontWeight: '600', fontSize: '0.75rem', border: '1px solid rgba(212,163,115,0.25)' }}>
                                {isPreorder ? (preorderFulfilment === 'STORE_PICKUP' ? 'Store Pickup' : 'Home Delivery') : checkoutType.replace('_', ' ')}
                            </span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px dashed rgba(212, 163, 115, 0.35)', paddingTop: '0.65rem', marginTop: '0.3rem' }}>
                            <span style={{ fontWeight: 600, color: '#2D2A26', fontSize: '0.92rem' }}>Total Amount:</span>
                            <strong style={{ fontSize: '1.1rem', color: '#8F5E36', fontFamily: 'var(--font-body)' }}>
                                {needsQuote && activeQuote?.status !== 'ready' ? '—' : `₹${(reviewedTotal ?? finalTotal).toLocaleString('en-IN')}`}
                            </strong>
                        </div>
                    </div>

                    {needsQuote && !activeAddr && (
                        <div style={{
                            marginTop: '1rem',
                            padding: '0.65rem 0.85rem',
                            background: '#FAF3ED',
                            border: '1px solid #E5D4C3',
                            borderRadius: '8px',
                            color: '#6E4221',
                            fontSize: '0.8rem',
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: '8px'
                        }}>
                            <span>
                                {usingExpress
                                    ? 'Enter your name, phone, and 6-digit pincode to calculate delivery and pay.'
                                    : 'Please select a delivery address to proceed to payment.'}
                            </span>
                        </div>
                    )}

                    {needsQuote && activeQuote?.status === 'unavailable' && (
                        <div style={{
                            marginTop: '1rem',
                            padding: '0.65rem 0.85rem',
                            background: '#FDF2F2',
                            border: '1px solid #F8D7DA',
                            borderRadius: '8px',
                            color: '#721C24',
                            fontSize: '0.8rem',
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: '8px'
                        }}>
                            <span>Delivery is not serviceable at this pincode ({activeAddr?.zipCode}).</span>
                        </div>
                    )}
                    {activeQuote?.status === 'error' && (
                        <p role="alert">Could not get a delivery quote. <button type="button" onClick={() => {
                            setShippingQuote(null);
                            setQuoteAttempt(attempt => attempt + 1);
                        }}>Retry quote</button></p>
                    )}

                    <style>{`
                        @keyframes spin-checkout { 100% { transform: rotate(360deg); } }
                    `}</style>
                    <button
                        onClick={placeOrder}
                        disabled={
                            ordering || verifyingPayment ||
                            (needsQuote && (!activeAddr || activeQuote?.status !== 'ready'))
                        }
                        style={{
                            marginTop: '0.9rem',
                            width: '100%',
                            height: '38px',
                            padding: '0',
                            fontSize: '0.85rem',
                            fontWeight: '600',
                            borderRadius: '50px',
                            letterSpacing: '0.02em',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '0.5rem',
                            background: 'linear-gradient(135deg, #D4A373 0%, #C49363 100%)',
                            color: '#FFF',
                            border: 'none',
                            cursor: (ordering || verifyingPayment || (needsQuote && (!activeAddr || activeQuote?.status !== 'ready'))) ? 'not-allowed' : 'pointer',
                            opacity: (needsQuote && (!activeAddr || activeQuote?.status !== 'ready')) ? 0.65 : 1,
                            boxShadow: '0 4px 15px rgba(212, 163, 115, 0.25)',
                            transition: 'all 0.3s ease'
                        }}
                    >
                        {(ordering || verifyingPayment) && <Loader2 size={16} color="#FFF" style={{ animation: 'spin-checkout 1s linear infinite' }} />}
                        {verifyingPayment ? "Processing Payment..." :
                            ordering ? "Verifying Stock..." :
                                checkoutType === 'pickup' && paymentMethod === 'offline_qr' ? "Book Store Pickup Pass" :
                                    "Secure Checkout & Prepay"}
                    </button>
                </div>
            </div>

            {/* Leave Checkout Confirmation Modal */}
            {showLeaveModal && (
                <div style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: 'rgba(45, 42, 38, 0.45)',
                    backdropFilter: 'blur(8px)',
                    WebkitBackdropFilter: 'blur(8px)',
                    zIndex: 99999,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '1.25rem'
                }}>
                    <div style={{
                        background: '#FFF',
                        borderRadius: '20px',
                        padding: '1.75rem 1.5rem',
                        maxWidth: '380px',
                        width: '100%',
                        boxShadow: '0 25px 50px rgba(0,0,0,0.18)',
                        border: '1px solid rgba(212, 163, 115, 0.3)'
                    }}>
                        <div style={{
                            width: '48px',
                            height: '48px',
                            borderRadius: '50%',
                            backgroundColor: '#FAF7F4',
                            border: '1.5px solid rgba(212, 163, 115, 0.35)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            margin: '0 auto 0.85rem auto',
                            color: '#B97A66'
                        }}>
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M16 11V7a4 4 0 0 0-8 0v4M5 9h14l1 12H4L5 9z" />
                            </svg>
                        </div>
                        <h3 style={{ margin: '0 0 0.5rem 0', fontFamily: 'var(--font-heading)', fontSize: '1.25rem', color: '#2D2A26' }}>
                            Leave Checkout?
                        </h3>
                        <p style={{ margin: '0 0 1.5rem 0', fontSize: '0.88rem', color: '#686461', lineHeight: '1.55' }}>
                            Are you sure you want to leave checkout? Your items and cart selections are safely saved.
                        </p>
                        <div style={{ display: 'flex', gap: '0.75rem' }}>
                            <button
                                onClick={() => setShowLeaveModal(false)}
                                style={{
                                    flex: 1,
                                    height: '42px',
                                    borderRadius: '50px',
                                    border: '1px solid rgba(212, 163, 115, 0.35)',
                                    background: '#FAF7F4',
                                    color: '#5C5853',
                                    fontSize: '0.85rem',
                                    fontWeight: '500',
                                    cursor: 'pointer'
                                }}
                            >
                                Stay Here
                            </button>
                            <button
                                onClick={confirmLeaveCheckout}
                                style={{
                                    flex: 1,
                                    height: '42px',
                                    borderRadius: '50px',
                                    border: 'none',
                                    background: 'linear-gradient(135deg, #B97A66 0%, #A46855 100%)',
                                    color: '#FFF',
                                    fontSize: '0.85rem',
                                    fontWeight: '600',
                                    cursor: 'pointer',
                                    boxShadow: '0 4px 12px rgba(185, 122, 102, 0.25)'
                                }}
                            >
                                Leave Checkout
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default Checkout;
