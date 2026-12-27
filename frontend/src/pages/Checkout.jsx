import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, Link, useLocation, useParams, Routes, Route, Navigate, BrowserRouter } from 'react-router-dom';
import Cart from './Cart';
import { API_BASE_URL } from '../data/config';
import ShippingTimeline from '../components/ShippingTimeline';
import { fetchWithAuth } from '../utils/apiClient';
import { cartSaleSavings, useSale } from '../context/SaleContext';
import { ArrowLeft, Banknote, CheckCircle2, CreditCard, Home, Loader2, Lock, Mail, MapPin, ShieldCheck, ShoppingBag, Store, Truck, Zap } from 'lucide-react';
import { formatError } from '../utils/errors';
import TryAtHomeCheckoutSection from '../components/TryAtHomeCheckoutSection';
import './Checkout.css';

const showAlert = (message, title = "Notice", type = "warning") => {
    if (window.customAlert) {
        window.customAlert(message, title, type);
    } else {
        alert(`${title}: ${message}`);
    }
};

const Checkout = ({ cart, discount, clearCart, updateQuantity, removeFromCart, authUser, authLoading, setProfileIncomplete, isPreorder: isPreorderProp = false }) => {
    const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams('');
    const isConfirmMode = searchParams.get('mode') === 'try-at-home-confirm';
    const confirmItemIdsParam = searchParams.get('items') || '';
    const confirmItemIds = confirmItemIdsParam
        .split(',')
        .map(s => Number(s.trim()))
        .filter(n => Number.isInteger(n) && n > 0);
    const [checkoutMode, setCheckoutMode] = useState(isConfirmMode ? 'confirm' : 'normal'); // 'normal' | 'try_at_home' | 'confirm'
    const [tryAtHomeSelectedItems, setTryAtHomeSelectedItems] = useState([]);
    const [confirmPreview, setConfirmPreview] = useState(null);
    const [confirmLoading, setConfirmLoading] = useState(isConfirmMode);
    const [confirmError, setConfirmError] = useState('');
    const isPreorder = !isConfirmMode && (isPreorderProp || (cart && cart.some(item => !!item.isPreorder)) || searchParams.get('preorder') === 'true');
    const [email, setEmail] = useState('');
    const [addresses, setAddresses] = useState([]);
    const [selectedAddressID, setSelectedAddressID] = useState(null);
    const [checkoutType, setCheckoutType] = useState('delivery');
    const [preorderFulfilment, setPreorderFulfilment] = useState('HOME_DELIVERY'); // 'HOME_DELIVERY' | 'STORE_PICKUP'
    const [preorderPickupConfig, setPreorderPickupConfig] = useState(null); // 'delivery' | 'pickup' | 'hyderabad_instant'
    const [paymentMethod, setPaymentMethod] = useState('online'); // 'online' | 'offline_qr'
    const [confirmPaymentMethod, setConfirmPaymentMethod] = useState('online'); // 'online' | 'cash'
    const [shippingForm, setShippingForm] = useState({
        fullName: '',
        phone: '',
        addressLine: '',
        city: '',
        state: '',
        zipCode: ''
    });
    const [showNewAddressForm, setShowNewAddressForm] = useState(false);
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
        if (paymentCompleteRef.current) return;
        if (authLoading) return; // Wait for Firebase session restoration on page refresh
        if (!authUser) {
            navigate(`/auth?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`);
            return;
        }
        if (isConfirmMode) return;
        if (!cart || cart.length === 0) {
            navigate('/cart');
        }
    }, [cart, authUser, authLoading, navigate, isConfirmMode]);

    useEffect(() => {
        if (!isConfirmMode || !authUser || authLoading) return;
        if (confirmItemIds.length === 0) {
            setConfirmError('No Try at Home items selected.');
            setConfirmLoading(false);
            return;
        }
        let cancelled = false;
        setConfirmLoading(true);
        setConfirmError('');
        fetchWithAuth('/api/try-at-home/confirm-preview', {
            method: 'POST',
            body: JSON.stringify({ itemIds: confirmItemIds })
        })
            .then(async res => {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Could not load selected Try at Home items.');
                if (!cancelled) setConfirmPreview(data);
            })
            .catch(err => {
                if (!cancelled) setConfirmError(err.message || 'Could not load selected Try at Home items.');
            })
            .finally(() => {
                if (!cancelled) setConfirmLoading(false);
            });
        return () => { cancelled = true; };
    }, [isConfirmMode, confirmItemIdsParam, authUser, authLoading]);

    const handleTryAtHomeBooked = (bookedItems) => {
        paymentCompleteRef.current = true;
        if (Array.isArray(bookedItems) && bookedItems.length > 0 && (updateQuantity || removeFromCart)) {
            bookedItems.forEach((booked) => {
                const match = (cart || []).find(
                    c => String(c.id) === String(booked.productId) && String(c.size || '') === String(booked.size || '')
                );
                if (!match) return;
                const remaining = (match.quantity || 1) - (booked.quantity || 1);
                if (remaining > 0 && updateQuantity) {
                    updateQuantity(match.id, match.size, remaining);
                } else if (removeFromCart) {
                    removeFromCart(match.id, match.size);
                }
            });
        }
        navigate('/profile/try-at-home', {
            state: { message: 'Try at Home booked successfully! Your ticket has been applied (₹0 due today).' }
        });
    };

    const effectiveCart = isConfirmMode
        ? (confirmPreview?.items || []).map(it => ({
            id: it.productId,
            name: it.name,
            price: it.originalPrice > 0 ? it.originalPrice : it.price,
            quantity: 1,
            size: it.size,
            imageUrl: it.imageUrl,
            isPreorder: false
        }))
        : checkoutMode === 'try_at_home'
            ? tryAtHomeSelectedItems
            : (cart || []);
    const confirmHasOutOfStock = isConfirmMode && Boolean((confirmPreview?.items || []).some(it => it.inStock === false));
    const subtotal = effectiveCart.reduce((sum, item) => sum + (item.price || 0) * (item.quantity || 1), 0);
    const { sale, catalog } = useSale();
    const saleAmount = isConfirmMode
        ? Math.round((confirmPreview?.items || []).reduce((sum, it) => sum + (it.originalPrice > it.price ? (it.originalPrice - it.price) : 0), 0) * 100) / 100
        : cartSaleSavings(cart, catalog, sale);
    const couponAmount = discount?.amt || 0;
    const saleWins = saleAmount > 0 && saleAmount >= couponAmount;
    const netPaise = Math.round((subtotal - Math.max(saleAmount, couponAmount)) * 100);
    const activeAddr = authUser && addresses.length > 0 ? addresses.find(a => a.id === selectedAddressID) : null;
    const deliveryType = isConfirmMode ? 'delivery' : isPreorder ? (preorderFulfilment === 'HOME_DELIVERY' ? 'delivery' : 'pickup') : checkoutType;
    const needsQuote = !isConfirmMode && deliveryType !== 'pickup';
    const pin = (activeAddr?.zipCode || '').trim();
    const city = (activeAddr?.city || '').trim().toLowerCase();
    const isInstantDeliveryBlocked = deliveryType === 'hyderabad_instant' && activeAddr &&
        (!(city === 'hyderabad' || city === 'secunderabad') || !/^500\d{3}$/.test(pin));
    const cartSize = effectiveCart.reduce((sum, item) => sum + (item.quantity || 1), 0);
    const quoteQuery = needsQuote && activeAddr && !isInstantDeliveryBlocked && cartSize > 0
        ? new URLSearchParams({ checkout_type: deliveryType, pincode: pin, city, cart_size: cartSize, net_paise: netPaise }).toString()
        : '';
    const activeQuote = quoteQuery && shippingQuote?.query === quoteQuery ? shippingQuote : null;
    const shippingLoading = Boolean(quoteQuery && !activeQuote);
    const applicableShipping = activeQuote?.status === 'ready' ? activeQuote.chargePaise / 100 : 0;
    const finalTotal = netPaise / 100 + applicableShipping;
    const reviewKey = JSON.stringify([effectiveCart, discount?.code, selectedAddressID, deliveryType,
        paymentMethod, preorderFulfilment, sale?.endsAt, quoteQuery, applicableShipping, confirmItemIdsParam]);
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
                    setShippingQuote({ query: quoteQuery, status: data.serviceable ? 'ready' : 'unavailable', chargePaise: data.chargePaise });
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
                } else if (data.length > 0) {
                    setSelectedAddressID(data[0].id);
                } else {
                    setShowNewAddressForm(true);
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
        if (isConfirmMode && (!confirmPreview || confirmPreview.items.length === 0)) {
            return showAlert('Select delivered Try at Home items from your Try at Home page first.', 'Try at Home', 'warning');
        }
        if (needsQuote && activeQuote?.status !== 'ready') return;

        let order = {};
        if (isConfirmMode) {
            order = {
                customerEmail: email,
                couponCode: discount?.code || '',
                tryAtHomeItemIds: confirmPreview.items.map(it => it.itemId),
                checkoutType: 'delivery',
                paymentMethod: confirmPaymentMethod,
                shippingName: activeAddr?.fullName || confirmPreview.shippingName || authUser?.displayName || 'Customer',
                shippingPhone: activeAddr?.phone || confirmPreview.shippingPhone || '',
                shippingAddress: activeAddr?.addressLine || confirmPreview.shippingAddress || '',
                shippingCity: activeAddr?.city || confirmPreview.shippingCity || 'Hyderabad',
                shippingState: activeAddr?.state || confirmPreview.shippingState || 'Telangana',
                shippingZipCode: activeAddr?.zipCode || confirmPreview.shippingZIPCode || ''
            };
        } else if (isPreorder) {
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
                if (!activeAddr) {
                    setShowNewAddressForm(true);
                    return showAlert('Please enter your delivery address below to proceed with your preorder.', 'Address Required', 'warning');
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
                    shippingAddress: activeAddr.addressLine,
                    shippingCity: activeAddr.city,
                    shippingState: activeAddr.state,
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
            if (!activeAddr) {
                setShowNewAddressForm(true);
                return showAlert('Please enter your delivery address below to proceed with your order.', 'Address Required', 'warning');
            }
            if (checkoutType === 'hyderabad_instant') {
                const city = (activeAddr.city || '').trim().toLowerCase();
                if (city !== 'hyderabad' && city !== 'secunderabad') {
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
                shippingAddress: activeAddr.addressLine,
                shippingCity: activeAddr.city,
                shippingState: activeAddr.state,
                shippingZipCode: activeAddr.zipCode
            };
        }

        setOrdering(true);

        try {
            order.expectedTotalPaise = Math.round((reviewedTotal ?? finalTotal) * 100);
            const res = await fetchWithAuth('/api/orders', {
                method: 'POST',
                body: JSON.stringify(order),
                ...(isConfirmMode ? { timeout: 26000 } : {})
            });

            if (!res.ok) {
                const errData = await res.json();
                if (isConfirmMode && res.status === 409 && Number.isSafeInteger(errData.totalPaise)) {
                    setReviewedPrice({ key: reviewKey, totalPaise: errData.totalPaise });
                }
                showAlert(errData.error || 'Failed to create order', 'Order Error', 'error');
                setOrdering(false);
                return;
            }

            const data = await res.json();
            if (data.checkoutUrl === 'existing') {
                navigate('/checkout-success?orderId=' + encodeURIComponent(data.orderId));
                return;
            }

            // Handle Cash Payment for Try at Home Confirmation
            if (data.paymentMethod === 'cash') {
                paymentCompleteRef.current = true;
                navigate('/checkout-success?orderId=' + encodeURIComponent(data.orderId), {
                    state: {
                        orderId: data.orderId,
                        checkoutType: 'delivery',
                        paymentMethod: 'cash',
                        amount: data.amount,
                        isPreorder: false,
                        fulfilmentType: ''
                    }
                });
                return;
            }

            // Handle Offline Store Pickup QR Code
            if (data.paymentMethod === 'offline_qr') {
                paymentCompleteRef.current = true;
                clearCart();
                const effectiveCheckoutType = isPreorder ? (preorderFulfilment === 'STORE_PICKUP' ? 'pickup' : 'delivery') : 'pickup';
                const effectiveFulfilmentType = isPreorder ? (preorderFulfilment === 'STORE_PICKUP' ? 'PREORDER_STORE_PICKUP' : 'PREORDER_HOME_DELIVERY') : '';
                navigate('/checkout-success?orderId=' + encodeURIComponent(data.orderId), {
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
            const orderStatusUrl = '/checkout-success?orderId=' + encodeURIComponent(data.orderId);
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
                        prefill: {
                            name: order.shippingName || authUser?.displayName || '',
                            email: email,
                            contact: (order.shippingPhone || authUser?.phone || '').replace(/[^\d+]/g, '')
                        },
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
                                    if (!isConfirmMode && verifyData.status !== 'payment_review') clearCart();
                                    const effectiveCheckoutType = isPreorder
                                        ? (preorderFulfilment === 'STORE_PICKUP' ? 'pickup' : 'delivery')
                                        : (verifyData.checkoutType || checkoutType);
                                    const effectiveFulfilmentType = isPreorder
                                        ? (preorderFulfilment === 'STORE_PICKUP' ? 'PREORDER_STORE_PICKUP' : 'PREORDER_HOME_DELIVERY')
                                        : (verifyData.fulfilmentType || '');

                                    navigate(orderStatusUrl, {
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
                                    showAlert("Payment verification failed. Please contact store support.", "Payment Error", "error");
                                    setVerifyingPayment(false);
                                    setOrdering(false);
                                }
                            } catch (e) {
                                navigate(orderStatusUrl);
                            } finally {
                                setVerifyingPayment(false);
                                setOrdering(false);
                            }
                        },
                        modal: {
                            backdropclose: false,
                            ondismiss: function () {
                                setOrdering(false);
                                if (data && data.orderId && !paymentCompleteRef.current) {
                                    navigate(orderStatusUrl);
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
                if (data && data.orderId) {
                    fetchWithAuth(`/api/orders/${data.orderId}/cancel`, { method: 'POST' }).catch(() => { });
                }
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
            <div style={{ padding: '1.25rem 5% 3rem', maxWidth: '1150px', margin: '0 auto', minHeight: '75vh' }}>
                <div className="skeleton-box" style={{ height: '36px', width: '180px', borderRadius: '8px', marginBottom: '1.5rem' }} />
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1.5rem' }}>
                    <div className="skeleton-box" style={{ height: '380px', borderRadius: '16px' }} />
                    <div className="skeleton-box" style={{ height: '380px', borderRadius: '16px' }} />
                </div>
            </div>
        );
    }

    return (
        <div className="checkout-page-container et-checkout">
            <div className="et-checkout-topbar">
                <a href="#" onClick={handleBackClick} className="et-checkout-back">
                    <ArrowLeft size={16} /> Back to {isConfirmMode ? 'Try at Home' : 'Cart'}
                </a>
                <span className="et-checkout-trust">
                    <Lock size={13} /> 100% Secure Checkout
                </span>
            </div>

            <header className="et-checkout-header">
                <div>
                    <h1 className="et-checkout-title">
                        {isConfirmMode ? 'Confirm Try at Home Order' : 'Checkout'}
                    </h1>
                    <p className="et-checkout-subtitle">
                        {isConfirmMode
                            ? 'Review your selected kurtis — ₹0 shipping, live prices & coupons apply.'
                            : isPreorder
                                ? 'Reserve your handcrafted preorder piece below.'
                                : 'Choose Normal Checkout or try up to 2 kurtis at home for ₹0.'}
                    </p>
                </div>
            </header>

            {/* Two-option mode selector for standard non-preorder carts */}
            {!isConfirmMode && !isPreorder && (
                <div className="et-mode-grid" role="group" aria-label="Checkout mode">
                    <button
                        type="button"
                        onClick={() => setCheckoutMode('normal')}
                        className={`et-mode-card ${checkoutMode === 'normal' ? 'is-active' : ''}`}
                    >
                        <div className="et-mode-icon"><ShoppingBag size={20} /></div>
                        <div className="et-mode-body">
                            <div className="et-mode-title-row">
                                <span className="et-mode-title">Normal Checkout</span>
                                <span className="et-mode-pill">+1 Ticket</span>
                            </div>
                            <div className="et-mode-desc">
                                Pay &amp; get delivery or store pickup. Automatically earns 1 free Try-on ticket!
                            </div>
                        </div>
                    </button>

                    <button
                        type="button"
                        onClick={() => setCheckoutMode('try_at_home')}
                        className={`et-mode-card ${checkoutMode === 'try_at_home' ? 'is-active' : ''}`}
                    >
                        <div className="et-mode-icon"><Home size={18} /></div>
                        <div className="et-mode-body">
                            <div className="et-mode-title-row">
                                <span className="et-mode-title">Try at Home</span>
                                <span className="et-mode-pill is-free">Free · ₹0</span>
                            </div>
                            <div className="et-mode-desc">
                                Uses 1 Try-on ticket · Try up to 2 kurtis at home for 48 hours before paying.
                            </div>
                        </div>
                    </button>
                </div>
            )}

            {isConfirmMode && confirmLoading && (
                <div className="et-card" style={{ marginBottom: '1.25rem', color: '#6C6863' }}>
                    Loading your selected Try at Home kurtis…
                </div>
            )}
            {isConfirmMode && confirmError && (
                <div className="et-warn-box" style={{ marginBottom: '1.25rem' }}>
                    <span>
                        {confirmError}{' '}
                        <Link to="/profile/try-at-home" style={{ color: '#8F5E36', fontWeight: 700, textDecoration: 'underline' }}>
                            Back to Try at Home
                        </Link>
                    </span>
                </div>
            )}

            <div className="et-checkout-grid">
                {/* Left Column: Delivery & Shipping Forms */}
                <div className="et-checkout-main">

                    {checkoutMode === 'try_at_home' && !isConfirmMode && !isPreorder && (
                        <TryAtHomeCheckoutSection
                            cart={cart || []}
                            authUser={authUser}
                            addresses={addresses}
                            selectedAddressID={selectedAddressID}
                            onSelectAddress={setSelectedAddressID}
                            onOpenAddAddress={() => {
                                setCheckoutMode('normal');
                                setShowNewAddressForm(true);
                            }}
                            onBooked={handleTryAtHomeBooked}
                            onSwitchToNormal={() => setCheckoutMode('normal')}
                            onSelectionChange={setTryAtHomeSelectedItems}
                        />
                    )}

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
                    {!isPreorder && !isConfirmMode && checkoutMode === 'normal' && (
                        <div className="et-card">
                            <div className="et-card-header">
                                <h3 className="et-card-title">
                                    <span className="et-step-num">1</span> Choose Delivery Method
                                </h3>
                            </div>
                            <div className="et-delivery-grid">
                                <button
                                    type="button"
                                    disabled={!checkoutConfig.standard_delivery_enabled}
                                    onClick={() => {
                                        if (checkoutConfig.standard_delivery_enabled) {
                                            setCheckoutType('delivery');
                                            setPaymentMethod('online');
                                        }
                                    }}
                                    className={`et-delivery-btn ${checkoutType === 'delivery' ? 'is-active' : ''}`}
                                >
                                    <Truck size={20} />
                                    <span className="et-delivery-btn-label">Standard Delivery</span>
                                    <span className="et-delivery-btn-eta">
                                        {checkoutConfig.standard_delivery_enabled ? '3–5 business days' : 'Unavailable'}
                                    </span>
                                </button>

                                {(checkoutConfig.store_pickup_prepay_enabled || checkoutConfig.store_pickup_pay_in_store_enabled) && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCheckoutType('pickup');
                                            if (checkoutConfig.store_pickup_prepay_enabled) setPaymentMethod('online');
                                            else if (checkoutConfig.store_pickup_pay_in_store_enabled) setPaymentMethod('offline_qr');
                                        }}
                                        className={`et-delivery-btn ${checkoutType === 'pickup' ? 'is-active' : ''}`}
                                    >
                                        <Store size={20} />
                                        <span className="et-delivery-btn-label">Store Pickup</span>
                                        <span className="et-delivery-btn-eta">Khajaguda · Free</span>
                                    </button>
                                )}

                                <button
                                    type="button"
                                    disabled={!checkoutConfig.hyderabad_instant_enabled}
                                    onClick={() => {
                                        if (checkoutConfig.hyderabad_instant_enabled) {
                                            setCheckoutType('hyderabad_instant');
                                            setPaymentMethod('online');
                                        }
                                    }}
                                    className={`et-delivery-btn ${checkoutType === 'hyderabad_instant' ? 'is-active' : ''}`}
                                >
                                    <Zap size={20} />
                                    <span className="et-delivery-btn-label">Hyderabad Instant</span>
                                    <span className="et-delivery-btn-eta">
                                        {checkoutConfig.hyderabad_instant_enabled ? '2–4 hrs courier' : 'Unavailable'}
                                    </span>
                                </button>
                            </div>

                            {checkoutType === 'delivery' && (
                                <div className="et-info-banner">
                                    <Truck size={18} color="#8F5E36" style={{ flexShrink: 0 }} />
                                    <div>
                                        <strong>Standard Shipping:</strong> Dispatched via express post (Delhivery / BlueDart). Expected delivery in <strong>3–5 business days</strong> nationwide.
                                    </div>
                                </div>
                            )}

                            {checkoutType === 'hyderabad_instant' && (
                                <div className="et-info-banner is-instant">
                                    <Zap size={18} color="#8F5E36" style={{ flexShrink: 0 }} />
                                    <div>
                                        <strong>Local Instant Courier:</strong> Delivered within <strong>2–4 hours</strong> via Uber/Rapido directly from our Khajaguda boutique.
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    <div className="et-card">
                        <div className="et-card-header" style={{ marginBottom: '0.65rem' }}>
                            <h3 className="et-card-title">
                                <Mail size={16} color="#8F5E36" /> Order Confirmation Email
                            </h3>
                            {authUser?.emailVerified && (
                                <span className="et-verified-chip">
                                    <CheckCircle2 size={12} /> Verified
                                </span>
                            )}
                        </div>
                        <div className="et-email-row">
                            <input
                                type="email"
                                className="checkout-email-input"
                                value={email}
                                readOnly
                                placeholder="you@example.com"
                                disabled={ordering}
                                required
                            />
                        </div>
                    </div>

                    {/* Store Pickup Details UI */}
                    {!isPreorder && !isConfirmMode && checkoutMode === 'normal' && checkoutType === 'pickup' && (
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

                    {/* Address Selector list (Hidden for Store Pickup and Try at Home booking mode) */}
                    {checkoutMode !== 'try_at_home' && ((!isPreorder && checkoutType !== 'pickup') || (isPreorder && preorderFulfilment === 'HOME_DELIVERY')) && (
                        <div className="et-card">
                            <div className="et-card-header">
                                <h3 className="et-card-title">
                                    <span className="et-step-num">{isConfirmMode ? '1' : '2'}</span>
                                    <MapPin size={16} color="#8F5E36" /> Shipping Address
                                </h3>
                                {authUser && (
                                    <button className="btn btn-secondary" style={{ padding: '0.4rem 0.9rem', fontSize: '0.78rem', borderRadius: '999px' }} onClick={() => {
                                        setShippingForm({ fullName: '', phone: '', addressLine: '', city: '', state: '', zipCode: '' });
                                        setShowNewAddressForm(prev => !prev);
                                        setAddressMessage('');
                                    }}>
                                        {showNewAddressForm ? 'Cancel' : '+ Add New Address'}
                                    </button>
                                )}
                            </div>

                            {addressMessage && <div className="profile-message error" style={{ marginBottom: '1rem' }}>{addressMessage}</div>}

                            {showNewAddressForm && (
                                <form onSubmit={handleAddAddress} style={{ background: '#FAF8F5', border: '1px solid #E6DDD2', padding: '1rem', borderRadius: '10px', marginBottom: '0.85rem' }}>
                                    <h4 style={{ fontSize: '0.88rem', fontWeight: 600, margin: '0 0 0.75rem', color: '#2D2A26' }}>New Shipping Address</h4>
                                    <div className="profile-grid">
                                        <label className="profile-field">
                                            <span>Contact Name *</span>
                                            <input className="profile-input" value={shippingForm.fullName} onChange={e => setShippingForm({ ...shippingForm, fullName: e.target.value })} required />
                                        </label>
                                        <label className="profile-field">
                                            <span>Phone Number *</span>
                                            <input className="profile-input" value={shippingForm.phone} onChange={e => setShippingForm({ ...shippingForm, phone: e.target.value })} required />
                                        </label>
                                        <label className="profile-field profile-span-2">
                                            <span>Address Line *</span>
                                            <input className="profile-input" value={shippingForm.addressLine} onChange={e => setShippingForm({ ...shippingForm, addressLine: e.target.value })} required />
                                        </label>
                                        <label className="profile-field">
                                            <span>City *</span>
                                            <input className="profile-input" value={shippingForm.city} onChange={e => setShippingForm({ ...shippingForm, city: e.target.value })} required />
                                        </label>
                                        <label className="profile-field">
                                            <span>State *</span>
                                            <input className="profile-input" value={shippingForm.state} onChange={e => setShippingForm({ ...shippingForm, state: e.target.value })} required />
                                        </label>
                                        <label className="profile-field">
                                            <span>ZIP / Postal Code *</span>
                                            <input className="profile-input" value={shippingForm.zipCode} onChange={e => setShippingForm({ ...shippingForm, zipCode: e.target.value })} required style={{ letterSpacing: '0.1em' }} placeholder="6 digits" />
                                        </label>
                                    </div>
                                    <button className="btn btn-primary" type="submit" style={{ marginTop: '1.2rem', padding: '0.75rem 1.8rem', borderRadius: '50px' }}>Save and Use Address</button>
                                </form>
                            )}

                            {addresses.length === 0 ? (
                                <div style={{ background: '#fafafa', border: '1px dashed #ccc', padding: '1.25rem 1rem', borderRadius: '10px', textAlign: 'center' }}>
                                    <p style={{ fontSize: '0.8rem', color: '#6C6863', margin: '0 0 0.75rem' }}>You don't have any saved shipping addresses.</p>
                                    {!showNewAddressForm && authUser && (
                                        <button className="btn btn-primary" style={{ padding: '0.45rem 1rem', fontSize: '0.78rem', borderRadius: '999px' }} onClick={() => setShowNewAddressForm(true)}>+ Add Shipping Address</button>
                                    )}
                                    {!authUser && (
                                        <p style={{ fontSize: '0.76rem', color: '#999', margin: 0 }}>Please sign in to save and manage shipping addresses.</p>
                                    )}
                                </div>
                            ) : (
                                <div className="et-address-list">
                                    {addresses.map(addr => {
                                        const isSelected = selectedAddressID === addr.id;
                                        return (
                                            <div
                                                key={addr.id}
                                                onClick={() => setSelectedAddressID(addr.id)}
                                                className={`et-address-card ${isSelected ? 'is-selected' : ''}`}
                                            >
                                                <input
                                                    type="radio"
                                                    checked={isSelected}
                                                    onChange={() => setSelectedAddressID(addr.id)}
                                                    style={{ cursor: 'pointer', accentColor: '#8F5E36', marginTop: '3px', flexShrink: 0 }}
                                                />
                                                <div style={{ flex: 1, minWidth: 0 }}>
                                                    <div className="et-addr-title-row">
                                                        <h4 className="et-addr-name">{addr.fullName}</h4>
                                                        {addr.isDefault && <span className="et-addr-default">Default</span>}
                                                        <span style={{ fontSize: '0.72rem', color: '#7D746B' }}>· {addr.phone}</span>
                                                    </div>
                                                    <p className="et-addr-line">
                                                        {addr.addressLine}, {addr.city}, {addr.state} - {addr.zipCode}
                                                    </p>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            {/* Instant Shipping Warning if City is not Hyderabad */}
                            {isInstantDeliveryBlocked && (
                                <div className="et-warn-box">
                                    <div>
                                        <strong>Local Instant Courier Blocked:</strong> Your address ({activeAddr?.city || 'Selected location'}) is outside Hyderabad/Secunderabad. Choose Standard Delivery, Store Pickup, or update your address.
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Payment Method Selector for Try at Home Confirmation */}
                    {isConfirmMode && (
                        <div className="et-card">
                            <div className="et-card-header">
                                <h3 className="et-card-title">
                                    <span className="et-step-num">2</span> Payment Method
                                </h3>
                            </div>
                            <div className="et-pay-grid" role="radiogroup" aria-label="Payment method">
                                <button
                                    type="button"
                                    role="radio"
                                    aria-checked={confirmPaymentMethod === 'online'}
                                    onClick={() => setConfirmPaymentMethod('online')}
                                    className={`et-pay-card ${confirmPaymentMethod === 'online' ? 'is-active' : ''}`}
                                >
                                    <span className="et-pay-icon"><CreditCard size={18} /></span>
                                    <span className="et-pay-body">
                                        <strong>Pay Online</strong>
                                        <span>UPI, Card, Netbanking</span>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    role="radio"
                                    aria-checked={confirmPaymentMethod === 'cash'}
                                    onClick={() => setConfirmPaymentMethod('cash')}
                                    className={`et-pay-card ${confirmPaymentMethod === 'cash' ? 'is-active' : ''}`}
                                >
                                    <span className="et-pay-icon"><Banknote size={18} /></span>
                                    <span className="et-pay-body">
                                        <strong>Pay with Cash</strong>
                                        <span>Pay cash to our rider</span>
                                    </span>
                                </button>
                            </div>
                        </div>
                    )}

                </div>

                {/* Right Column: Sticky Order Summary Box */}
                <aside className="et-summary-card">
                    <div className="et-summary-head">
                        <h3>Order Summary</h3>
                        <span className="et-summary-count">
                            {effectiveCart.reduce((sum, item) => sum + (item.quantity || 1), 0)} {effectiveCart.reduce((sum, item) => sum + (item.quantity || 1), 0) === 1 ? 'item' : 'items'}
                        </span>
                    </div>

                    {/* Item list mini preview */}
                    <div className="et-summary-items">
                        {effectiveCart.length === 0 ? (
                            <p style={{ fontSize: '0.78rem', color: '#7D746B', margin: '0.35rem 0', textAlign: 'center' }}>
                                Select 1 or 2 kurtis to try at home.
                            </p>
                        ) : effectiveCart.map((item, idx) => (
                            <div key={idx} className="et-summary-item">
                                <img src={item.imageUrl} alt={item.name} className="et-summary-thumb" />
                                <div className="et-summary-item-info">
                                    <div className="et-summary-item-name">
                                        {item.name}
                                        {item.isPreorder && (
                                            <span style={{ fontSize: '0.6rem', background: '#f3e8ff', color: '#7e22ce', padding: '1px 5px', borderRadius: '3px', fontWeight: '700', marginLeft: '5px' }}>
                                                PREORDER
                                            </span>
                                        )}
                                    </div>
                                    <div className="et-summary-item-meta">Qty {item.quantity || 1}{item.size ? ` · Size ${item.size}` : ''}</div>
                                </div>
                                <div className="et-summary-item-price">₹{(item.price * (item.quantity || 1)).toLocaleString('en-IN')}</div>
                            </div>
                        ))}
                    </div>

                    <div className="et-summary-rows">
                        <div className="et-summary-row">
                            <span>{checkoutMode === 'try_at_home' ? 'Selected Value' : 'Subtotal'}</span>
                            <span style={{ fontWeight: '600', color: '#2D2A26' }}>₹{subtotal.toLocaleString('en-IN')}</span>
                        </div>
                        {checkoutMode === 'try_at_home' && (cart || []).reduce((s, i) => s + (i.quantity || 1), 0) > effectiveCart.length && (
                            <div style={{ fontSize: '0.7rem', color: '#7D746B' }}>
                                Unselected cart items remain safely in your cart.
                            </div>
                        )}
                        {discount && !saleWins && (
                            <div className="et-summary-row is-savings">
                                <span>Discount ({discount.code})</span>
                                <span>−₹{discount.amt.toLocaleString('en-IN')}</span>
                            </div>
                        )}
                        {saleWins && (
                            <div className="et-summary-row is-savings">
                                <span>{sale.name} savings</span>
                                <span>−₹{saleAmount.toLocaleString('en-IN')}</span>
                            </div>
                        )}
                        <div className="et-summary-row">
                            <span>Shipping</span>
                            <span aria-live="polite" style={{ fontWeight: 600, color: (checkoutMode === 'try_at_home' || !needsQuote || (activeQuote?.status === 'ready' && applicableShipping === 0)) ? '#166534' : '#2D2A26' }}>
                                {checkoutMode === 'try_at_home' ? 'FREE (Try at Home)' : !needsQuote ? 'FREE' : shippingLoading ? 'Calculating…' : activeQuote?.status === 'ready'
                                    ? (applicableShipping > 0 ? `₹${applicableShipping.toLocaleString('en-IN')}` : 'FREE') : '—'}
                            </span>
                        </div>
                        {needsQuote && checkoutMode !== 'try_at_home' && <ShippingTimeline cutoffHour={checkoutConfig.shipping_cutoff_hour || 16} />}
                        {!needsQuote && !isConfirmMode && (
                            <div className="et-free-ship-nudge">
                                <strong>Pickup Timeline:</strong> {paymentMethod === 'offline_qr' ? `Ready to collect within ${checkoutConfig.pickup_hold_hours || 48} hours` : 'Collect anytime once placed'}
                            </div>
                        )}
                        <div className="et-summary-row">
                            <span>{isConfirmMode ? 'Order Mode' : isPreorder ? 'Preorder Mode' : 'Mode'}</span>
                            <span className={`et-mode-badge ${isPreorder ? 'is-preorder' : ''}`}>
                                {isConfirmMode ? 'Try at Home Confirmation' : checkoutMode === 'try_at_home' ? 'Try at Home · 1 ticket' : isPreorder ? (preorderFulfilment === 'STORE_PICKUP' ? 'Store Pickup' : 'Home Delivery') : checkoutType === 'hyderabad_instant' ? 'Hyderabad Instant' : checkoutType === 'pickup' ? 'Store Pickup' : 'Standard Delivery'}
                            </span>
                        </div>
                        <div className="et-summary-total">
                            <span>{checkoutMode === 'try_at_home' ? 'Due Today' : 'Total Payable'}</span>
                            <strong>
                                {checkoutMode === 'try_at_home' ? '₹0' : needsQuote && activeQuote?.status !== 'ready' ? '—' : `₹${(reviewedTotal ?? finalTotal).toLocaleString('en-IN')}`}
                            </strong>
                        </div>
                    </div>

                    {needsQuote && checkoutMode === 'normal' && checkoutConfig.free_shipping_threshold > 0 && applicableShipping > 0 && subtotal < checkoutConfig.free_shipping_threshold && (
                        <div className="et-free-ship-nudge" style={{ background: '#FAF6F0', borderColor: '#E8D5BF', color: '#7A4B26' }}>
                            Add ₹{Math.ceil(checkoutConfig.free_shipping_threshold - subtotal).toLocaleString('en-IN')} more for free shipping!
                        </div>
                    )}

                    {checkoutMode !== 'try_at_home' && needsQuote && addresses.length === 0 && (
                        <div className="et-soft-note">
                            <MapPin size={15} style={{ flexShrink: 0, marginTop: '1px' }} />
                            <span>Add a delivery address to continue to payment.</span>
                        </div>
                    )}

                    {checkoutMode !== 'try_at_home' && needsQuote && activeQuote?.status === 'unavailable' && (
                        <div className="et-warn-box">
                            <span>Delivery is not serviceable at this pincode ({activeAddr.zipCode}).</span>
                        </div>
                    )}
                    {checkoutMode !== 'try_at_home' && activeQuote?.status === 'error' && (
                        <p role="alert" style={{ fontSize: '0.78rem', color: '#7A4B26', marginTop: '0.6rem' }}>
                            Could not get a delivery quote.{' '}
                            <button type="button" style={{ background: 'none', border: 'none', color: '#8F5E36', fontWeight: 600, textDecoration: 'underline', cursor: 'pointer', padding: 0 }} onClick={() => {
                                setShippingQuote(null);
                                setQuoteAttempt(attempt => attempt + 1);
                            }}>Retry quote</button>
                        </p>
                    )}

                    {confirmHasOutOfStock && (
                        <div className="et-warn-box">
                            <span>One or more selected items are currently out of stock. Return to Try at Home to update your selection.</span>
                        </div>
                    )}

                    {checkoutMode !== 'try_at_home' && (
                        <>
                            <button
                                className="et-checkout-cta"
                                onClick={() => {
                                    if (needsQuote && addresses.length === 0) {
                                        navigate('/profile?action=add_address&redirect=/checkout');
                                        return;
                                    }
                                    placeOrder();
                                }}
                                disabled={
                                    ordering || verifyingPayment ||
                                    (isConfirmMode && (!confirmPreview || confirmPreview.items.length === 0 || confirmLoading || confirmHasOutOfStock)) ||
                                    (needsQuote && addresses.length > 0 && activeQuote?.status !== 'ready')
                                }
                            >
                                {(ordering || verifyingPayment) && <Loader2 size={16} color="#FFF" style={{ animation: 'spin-checkout 1s linear infinite' }} />}
                                {verifyingPayment ? "Processing Payment..." :
                                    ordering ? "Verifying Stock..." :
                                        isConfirmMode ? (confirmPaymentMethod === 'cash' ? "Confirm Order (Pay Cash)" : "Pay & Confirm Try at Home Order") :
                                            (needsQuote && addresses.length === 0) ? "Add Delivery Address" :
                                                checkoutType === 'pickup' && paymentMethod === 'offline_qr' ? "Book Store Pickup Pass" :
                                                    "Secure Checkout & Prepay"}
                            </button>
                            <div className="et-summary-footer">
                                <ShieldCheck size={13} />
                                {isConfirmMode && confirmPaymentMethod === 'cash'
                                    ? 'Pay cash on confirmation · Ticket awarded after collection'
                                    : 'Secured by Razorpay · Encrypted Payments'}
                            </div>
                        </>
                    )}
                </aside>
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
