import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useNavigate, Link, useLocation, useParams, Routes, Route, Navigate, BrowserRouter } from 'react-router-dom';
import Footer from './components/Footer';
import StorePreferences from './components/StorePreferences';
import ReviewBacklogPrompt from './components/ReviewBacklogPrompt';
import Navbar from './components/Navbar';
import AnnouncementTicker from './components/home/AnnouncementTicker';
import ScrollToTop from './components/ScrollToTop';
import ErrorBoundary from './components/ErrorBoundary';
import Auth from './pages/Auth';
import Cart from './pages/Cart';
import Checkout from './pages/Checkout';
import CheckoutSuccess from './pages/CheckoutSuccess';
import MockPayment from './pages/MockPayment';
import Home from './pages/Home';
import ProductDetails from './pages/ProductDetails';
import ShoppingDrop from './pages/ShoppingDrop';
import ProfilePage from './pages/ProfilePage';
import OrderDetails from './pages/OrderDetails';
import CompleteProfile from './pages/CompleteProfile';
import Shop from './pages/Shop';
import About from './pages/About';
import Blog from './pages/Blog';
import WishlistPage from './pages/WishlistPage';
import SpinWheel from './pages/SpinWheel';
import RateOrdersPage from './pages/RateOrdersPage';
import PrivacyPolicy from './pages/PrivacyPolicy';
import RefundPolicy from './pages/RefundPolicy';
import ContactUs from './pages/ContactUs';
import { API_BASE_URL } from './data/config';
import apiClient from './utils/apiClient';

import { AuthProvider, useAuth } from './context/AuthContext';
import { AlertProvider, useAlert } from './context/AlertContext';
import { CartProvider, useCart } from './context/CartContext';
import { SaleContext, saleProduct, useStoreSale } from './context/SaleContext';

const AdminRedirect = () => {
    useEffect(() => {
        window.location.href = '/admin/index.html';
    }, []);
    return null;
};

const AppFooterWrapper = () => {
    const location = useLocation();
    if (location.pathname === '/auth') return null;
    return <Footer />;
};

const AppRoutesContent = () => {
    const [catalog, setProducts] = useState([]);
    const sale = useStoreSale();
    const products = React.useMemo(() => catalog.map(product => saleProduct(product, sale)), [catalog, sale]);
    const [catalogStatus, setCatalogStatus] = useState('loading');
    const [catalogAttempt, setCatalogAttempt] = useState(0);
    const [globalSearch, setGlobalSearch] = useState('');
    const [profileIncomplete, setProfileIncomplete] = useState(false);
    const [reviewBacklog, setReviewBacklog] = useState([]);
    const [seenReviewIds, setSeenReviewIds] = useState([]);

    const { authUser, authLoading } = useAuth();
    const { 
        cart, 
        wishlist, 
        addToCart, 
        updateQuantity, 
        removeFromCart, 
        clearCart, 
        discount, 
        setDiscount, 
        toggleWishlist, 
        toastProduct,
        closeToast
    } = useCart();
    const { showAlert, closeAlert } = useAlert();

    useEffect(() => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        let active = true;
        setCatalogStatus('loading');
        async function loadCatalog() {
            try {
                const response = await fetch(`${API_BASE_URL}/api/products?sortBy=newest`, { signal: controller.signal });
                if (!response.ok) throw new Error('Catalog unavailable');
                const data = await response.json();
                const items = Array.isArray(data) ? data : data?.products;
                if (!Array.isArray(items) && data !== null) throw new Error('Invalid catalog response');
                if (active) {
                    setProducts(items ?? []);
                    setCatalogStatus('ready');
                }
            } catch {
                if (active) setCatalogStatus('error');
            } finally {
                clearTimeout(timeout);
            }
        }
        loadCatalog();
        return () => {
            active = false;
            clearTimeout(timeout);
            controller.abort();
        };
    }, [catalogAttempt]);

    const refreshReviewBacklog = useCallback(() => {
        if (!authUser) {
            setReviewBacklog([]);
            return;
        }
        apiClient.get('/api/profile/review-backlog')
            .then(data => {
                if (data && Array.isArray(data.items)) {
                    setReviewBacklog(data.items);
                } else {
                    setReviewBacklog([]);
                }
            })
            .catch(() => {});
    }, [authUser]);

    useEffect(() => {
        refreshReviewBacklog();
    }, [refreshReviewBacklog]);

    const handleReviewCompleted = useCallback((completedOrderId) => {
        if (completedOrderId) {
            setReviewBacklog(prev => prev.filter(item => item.orderId !== completedOrderId));
        }
        refreshReviewBacklog();
    }, [refreshReviewBacklog]);

    useEffect(() => {
        if (!authUser?.uid) {
            setSeenReviewIds([]);
            return;
        }
        try {
            const raw = localStorage.getItem(`tet_seen_review_orders_${authUser.uid}`);
            const parsed = raw ? JSON.parse(raw) : [];
            setSeenReviewIds(Array.isArray(parsed) ? parsed : []);
        } catch {
            setSeenReviewIds([]);
        }
    }, [authUser?.uid]);

    const markReviewBacklogSeen = useCallback(() => {
        if (!authUser?.uid || reviewBacklog.length === 0) return;
        const incomingIds = reviewBacklog.map(item => item.orderId).filter(Boolean);
        setSeenReviewIds(prev => {
            const merged = Array.from(new Set([...prev, ...incomingIds]));
            if (merged.length === prev.length) return prev;
            try {
                localStorage.setItem(`tet_seen_review_orders_${authUser.uid}`, JSON.stringify(merged));
            } catch {
                // Ignore storage errors when private mode blocks storage.
            }
            return merged;
        });
    }, [authUser?.uid, reviewBacklog]);

    const unseenReviewCount = useMemo(
        () => reviewBacklog.filter(item => !seenReviewIds.includes(item.orderId)).length,
        [reviewBacklog, seenReviewIds]
    );

    useEffect(() => {
        if (authUser) {
            apiClient.get('/api/profile/addresses', { headers: { 'X-User-Id': authUser.uid } })
                .then(data => {
                    if (Array.isArray(data) && data.length === 0) {
                        setProfileIncomplete(true);
                    } else {
                        setProfileIncomplete(false);
                    }
                })
                .catch(err => console.error('Failed to load addresses for navbar', err));
        } else {
            setProfileIncomplete(false);
        }
    }, [authUser]);

    const handleSearchSubmit = (q) => {
        setGlobalSearch(q);
        if (window.location.pathname !== "/shop") {
            window.history.pushState(null, '', '/shop');
            window.dispatchEvent(new Event('popstate'));
        }
    };

    const cartCount = (cart || []).reduce((sum, item) => sum + (item.quantity || 1), 0);

    return (
        <SaleContext.Provider value={{ sale, catalog }}>
        <BrowserRouter>
            <ScrollToTop />
            <AnnouncementTicker sale={sale} />
            <Navbar 
                products={products}
                cartCount={cartCount} 
                wishlistCount={(wishlist || []).length} 
                authUser={authUser} 
                authLoading={authLoading} 
                onSearchSubmit={handleSearchSubmit}
                globalSearch={globalSearch}
                setGlobalSearch={setGlobalSearch}
                profileIncomplete={profileIncomplete}
                pendingReviewCount={reviewBacklog.length}
                unseenReviewCount={unseenReviewCount}
            />
            <Routes>
                <Route 
                    path="/" 
                    element={
                        <Home 
                            productsGlobal={products}
                            catalogStatus={catalogStatus}
                            retryCatalog={() => setCatalogAttempt(n => n + 1)}
                            wishlist={wishlist}
                            toggleWishlist={toggleWishlist}
                            addToCart={addToCart}
                        />
                    } 
                />
                <Route 
                    path="/shop/:category?" 
                    element={
                        <Shop 
                            productsGlobal={products}
                            wishlist={wishlist}
                            toggleWishlist={toggleWishlist}
                            globalSearch={globalSearch}
                            setGlobalSearch={setGlobalSearch}
                        />
                    } 
                />

                <Route path="/about" element={<About />} />
                <Route path="/blog" element={<Blog />} />
                <Route path="/drop/:slug" element={<ShoppingDrop authUser={authUser} />} />
                <Route path="/product/:id/:slug?" element={<ProductDetails products={products} addToCart={addToCart} wishlist={wishlist} toggleWishlist={toggleWishlist} authUser={authUser} onReviewPosted={refreshReviewBacklog} />} />
                <Route path="/cart" element={<Cart cart={cart} updateQuantity={updateQuantity} removeFromCart={removeFromCart} onApplyCoupon={setDiscount} discount={discount} authUser={authUser} wishlist={wishlist} toggleWishlist={toggleWishlist} profileIncomplete={profileIncomplete} />} />
                <Route 
                    path="/checkout" 
                    element={<Checkout cart={cart} discount={discount} clearCart={clearCart} authUser={authUser} authLoading={authLoading} setProfileIncomplete={setProfileIncomplete} />} 
                />
                <Route path="/mock-payment" element={<MockPayment onPaymentSuccess={clearCart} />} />
                <Route path="/checkout-success" element={<CheckoutSuccess reviewBacklog={reviewBacklog} onReviewCompleted={handleReviewCompleted} refreshReviewBacklog={refreshReviewBacklog} />} />
                <Route path="/spin-and-win" element={<SpinWheel authUser={authUser} reviewBacklog={reviewBacklog} />} />
                <Route path="/rate-orders" element={<RateOrdersPage authUser={authUser} reviewBacklog={reviewBacklog} onReviewCompleted={handleReviewCompleted} refreshReviewBacklog={refreshReviewBacklog} onViewed={markReviewBacklogSeen} />} />
                <Route path="/profile" element={<ProfilePage authUser={authUser} setProfileIncomplete={setProfileIncomplete} />} />
                <Route path="/profile/orders/:orderId" element={<OrderDetails />} />
                <Route path="/complete-profile" element={<CompleteProfile authUser={authUser} />} />
                <Route path="/auth" element={<Auth />} />
                <Route 
                    path="/wishlist" 
                    element={
                        <WishlistPage 
                            wishlist={wishlist}
                            toggleWishlist={toggleWishlist}
                            addToCart={addToCart}
                        />
                    } />
                <Route path="/admin" element={<AdminRedirect />} />
                <Route path="/admin/*" element={<AdminRedirect />} />
                <Route path="/privacy-policy" element={<PrivacyPolicy />} />
                <Route path="/refund-policy" element={<RefundPolicy />} />
                <Route path="/contact" element={<ContactUs />} />
                <Route path="*" element={
                    <div style={{ padding: '6rem 2rem', textAlign: 'center', minHeight: '60vh' }}>
                        <h1 style={{ fontSize: '3rem', fontFamily: 'var(--font-serif, serif)', color: '#8F5E36', marginBottom: '1rem' }}>404</h1>
                        <p style={{ fontSize: '1.2rem', color: '#686461', marginBottom: '2rem' }}>The page you are looking for does not exist or has been moved.</p>
                        <Link to="/" style={{ display: 'inline-block', padding: '0.85rem 2rem', background: '#8F5E36', color: '#fff', borderRadius: '50px', textDecoration: 'none', fontWeight: 600 }}>
                            Return to Store
                        </Link>
                    </div>
                } />
            </Routes>
            <AppFooterWrapper />
            <StorePreferences user={authUser} />
            <ReviewBacklogPrompt authUser={authUser} reviewBacklog={reviewBacklog} onCompleted={handleReviewCompleted} />

            {/* Premium Toast Drawer Notification */}
            {toastProduct && (
                <div className="cart-success-notification show">
                    <div style={{ display: 'flex', gap: '1.2rem', alignItems: 'flex-start', marginBottom: '1.2rem' }}>
                        <div style={{ width: '60px', height: '80px', borderRadius: '6px', overflow: 'hidden', flexShrink: 0, boxShadow: '0 4px 10px rgba(0,0,0,0.05)' }}>
                            <img src={toastProduct.imageUrl} alt={toastProduct.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        </div>
                        <div style={{ flex: 1 }}>
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-primary)', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '1.2px', marginBottom: '4px' }}>
                                ✓ Added to Wardrobe
                            </div>
                            <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: '600', color: 'var(--color-text)', lineHeight: '1.4' }}>{toastProduct.name}</h4>
                            <div style={{ fontSize: '0.85rem', color: '#686461', marginTop: '3px' }}>
                                Size: <strong style={{color:'var(--color-text)'}}>{toastProduct.size || 'Standard'}</strong> &bull; ₹{Number(toastProduct.price || 0).toLocaleString('en-IN')}
                            </div>
                        </div>
                        <button 
                            style={{ background: 'none', border: 'none', fontSize: '1.4rem', cursor: 'pointer', color: '#ccc', padding: 0, lineHeight: 0 }}
                            aria-label="Close notification"
                            onClick={closeToast}
                        >
                            &times;
                        </button>
                    </div>
                    
                    <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'center' }}>
                        <Link 
                            to="/shop"
                            style={{ 
                                flex: 1, 
                                height: '40px',
                                padding: '0 0.85rem', 
                                fontSize: '0.8rem', 
                                background: '#FAF7F4', 
                                color: '#5C5853', 
                                border: '1px solid rgba(212, 163, 115, 0.35)', 
                                borderRadius: '50px', 
                                cursor: 'pointer', 
                                fontWeight: '500',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                whiteSpace: 'nowrap',
                                boxSizing: 'border-box',
                                textDecoration: 'none'
                            }}
                            onClick={closeToast}
                        >
                            Continue Shopping
                        </Link>
                        <Link 
                            to="/cart" 
                            style={{ 
                                flex: 1, 
                                height: '40px',
                                padding: '0 0.85rem', 
                                fontSize: '0.82rem', 
                                background: 'linear-gradient(135deg, #D4A373 0%, #C49363 100%)',
                                color: '#FFF', 
                                border: 'none',
                                borderRadius: '50px', 
                                fontWeight: '600', 
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                textDecoration: 'none',
                                boxShadow: '0 4px 12px rgba(212, 163, 115, 0.25)',
                                whiteSpace: 'nowrap',
                                boxSizing: 'border-box'
                            }}
                            onClick={closeToast}
                        >
                            Checkout &rarr;
                        </Link>
                    </div>
                </div>
            )}
        </BrowserRouter>
        </SaleContext.Provider>
    );
};

const App = () => {
    return (
        <ErrorBoundary>
            <AuthProvider>
                <AlertProvider>
                    <CartProvider>
                        <AppRoutesContent />
                    </CartProvider>
                </AlertProvider>
            </AuthProvider>
        </ErrorBoundary>
    );
};

export default App;
