import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import ReactDOM from 'react-dom';
import { useNavigate, Link, useLocation, useParams, Routes, Route, Navigate, BrowserRouter } from 'react-router-dom';
import Cart from '../pages/Cart';
import Home from '../pages/Home';
import Shop from '../pages/Shop';

const Navbar = ({ products, cartCount, wishlistCount, authUser, authLoading, onSearchSubmit, globalSearch, setGlobalSearch, profileIncomplete, pendingReviewCount = 0, unseenReviewCount = 0 }) => {
    const [animateCart, setAnimateCart] = useState(false);
    const [animateWishlist, setAnimateWishlist] = useState(false);
    const [isFocused, setIsFocused] = useState(false);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
    const [recentSearches, setRecentSearches] = useState([]);
    const overlayRef = useRef(null);
    const profileMenuRef = useRef(null);
    const navigate = useNavigate();
    const [profileMenuOpen, setProfileMenuOpen] = useState(false);

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (profileMenuRef.current && !profileMenuRef.current.contains(e.target)) {
                setProfileMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    useEffect(() => {
        if (cartCount > 0) {
            setAnimateCart(true);
            const timer = setTimeout(() => setAnimateCart(false), 450);
            return () => clearTimeout(timer);
        }
    }, [cartCount]);

    useEffect(() => {
        if (wishlistCount > 0) {
            setAnimateWishlist(true);
            const timer = setTimeout(() => setAnimateWishlist(false), 450);
            return () => clearTimeout(timer);
        }
    }, [wishlistCount]);

    useEffect(() => {
        const stored = localStorage.getItem('tet_recent_searches');
        if (stored) {
            try { setRecentSearches(JSON.parse(stored)); } catch (e) { }
        }
    }, []);

    const addRecentSearch = (q) => {
        if (!q.trim()) return;
        const filtered = [q.trim(), ...recentSearches.filter(s => s.toLowerCase() !== q.trim().toLowerCase())].slice(0, 5);
        setRecentSearches(filtered);
        localStorage.setItem('tet_recent_searches', JSON.stringify(filtered));
    };

    const handleSearchSubmit = (q) => {
        addRecentSearch(q);
        setGlobalSearch(q);
        setIsFocused(false);
        setMobileMenuOpen(false);
        setMobileSearchOpen(false);
        onSearchSubmit(q);
    };

    const popularTags = ["Silk", "Cotton", "Daily Wear", "Anarkali", "Embroidered"];

    const matchingProducts = (globalSearch.trim().length > 1 && Array.isArray(products))
        ? products.filter(p =>
            p.name.toLowerCase().includes(globalSearch.toLowerCase()) ||
            (p.category && p.category.toLowerCase().includes(globalSearch.toLowerCase())) ||
            (p.tags && p.tags.toLowerCase().includes(globalSearch.toLowerCase()))
        ).slice(0, 4)
        : [];

    return (
        <nav className="navbar" style={{ padding: '0.7rem 4%' }}>
            <div className="nav-container" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '1rem' }}>
                {/* Mobile Hamburger Button */}
                <button
                    type="button"
                    className="mobile-hamburger-btn"
                    onClick={() => setMobileMenuOpen(true)}
                    aria-label="Open mobile menu"
                    style={{ position: 'relative' }}
                >
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="3" y1="12" x2="21" y2="12"></line>
                        <line x1="3" y1="6" x2="21" y2="6"></line>
                        <line x1="3" y1="18" x2="21" y2="18"></line>
                    </svg>
                    {authUser && (profileIncomplete || unseenReviewCount > 0) && (
                        <span style={{ position: 'absolute', top: '4px', right: '4px', width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#d32f2f' }} aria-hidden="true"></span>
                    )}
                </button>

                <Link to="/" onClick={() => { setGlobalSearch(''); setMobileMenuOpen(false); setMobileSearchOpen(false); }} className="logo" style={{ flexShrink: 0, display: 'flex', alignItems: 'center', textDecoration: 'none' }}>
                    <img src="/navbar-logo.png" alt="Icon" width="61" height="46" style={{ height: '46px', width: 'auto', objectFit: 'contain', marginRight: '0px' }} />
                    <span className="logo-separator" style={{ borderLeft: '1.5px solid var(--color-primary)', height: '26px', borderRadius: '2px', marginRight: '14px' }}></span>
                    <span className="logo-text" style={{ fontFamily: "'Playfair Display', serif", fontStyle: 'italic', fontWeight: '500', letterSpacing: '0.2px', fontSize: '1.45rem', color: '#2c2c2c' }}>
                        The Ethnic Touch
                    </span>
                </Link>

                {/* Center: Desktop Category Navigation */}
                <ul className="desktop-category-nav">
                    <li><Link to="/">Home</Link></li>
                    <li><Link to="/shop">Shop</Link></li>
                    <li><Link to="/about">About Us</Link></li>
                    <li><Link to="/shop/straight-cut">Straight Cut</Link></li>
                    <li><Link to="/shop/anarkali">Anarkali</Link></li>
                    <li><Link to="/shop/tunic">Tunic</Link></li>
                    <li><Link to="/shop/fusion">Fusion</Link></li>
                </ul>

                {/* Right: Compact Search Bar & Icon Badges */}
                <div className="desktop-header-right">
                    {/* Compact Search Container */}
                    <div className="search-container compact-search-wrapper" ref={overlayRef}>
                        <div className="search-input-wrapper" style={{ border: '1px solid #e0e0e0', borderRadius: '50px', background: '#f9f9f9', padding: '0 10px 0 12px', height: '32px', display: 'flex', alignItems: 'center' }}>
                            <span className="search-icon" style={{ display: 'flex', alignItems: 'center' }}>
                                <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" strokeWidth="2" fill="none"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                            </span>
                            <input
                                type="text"
                                className="search-input"
                                placeholder="Search wardrobe..."
                                value={globalSearch}
                                onChange={(e) => setGlobalSearch(e.target.value)}
                                onFocus={() => setIsFocused(true)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleSearchSubmit(globalSearch);
                                }}
                                style={{ fontSize: '0.78rem', padding: '0 6px', height: '100%', border: 'none', background: 'transparent' }}
                            />
                            {globalSearch && (
                                <button
                                    onClick={() => setGlobalSearch('')}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#999', fontSize: '1rem', padding: '0 4px' }}
                                >
                                    &times;
                                </button>
                            )}
                        </div>

                        {/* Desktop Suggestions Overlay */}
                        {isFocused && !mobileSearchOpen && (
                            <div className="search-suggestions-overlay" style={{ left: 'auto', right: 0, width: '320px' }}>
                                {globalSearch.trim().length <= 1 ? (
                                    <div>
                                        {recentSearches.length > 0 && (
                                            <div style={{ marginBottom: '1rem' }}>
                                                <div className="suggestion-section-title">Recent Searches</div>
                                                <div className="suggestion-tags">
                                                    {recentSearches.map((s, idx) => (
                                                        <span
                                                            key={idx}
                                                            className="suggestion-tag-chip"
                                                            onClick={() => handleSearchSubmit(s)}
                                                        >
                                                            {s}
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                        <div>
                                            <div className="suggestion-section-title">Trending Now</div>
                                            <div className="suggestion-tags">
                                                {popularTags.map((tag, idx) => (
                                                    <span
                                                        key={idx}
                                                        className="suggestion-tag-chip"
                                                        onClick={() => handleSearchSubmit(tag)}
                                                    >
                                                        {tag}
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                ) : (
                                    <div>
                                        <div className="suggestion-section-title">Suggested Products</div>
                                        {matchingProducts.length === 0 ? (
                                            <div style={{ fontSize: '0.85rem', color: '#999', padding: '8px 0' }}>No products matching "{globalSearch}"</div>
                                        ) : (
                                            <div className="matching-products-list">
                                                {matchingProducts.map(p => (
                                                    <Link
                                                        key={p.id}
                                                        to={`/product/${p.id}/${p.name ? p.name.toLowerCase().replace(/[\s\/]+/g, '-') : ''}`}
                                                        className="matching-product-item"
                                                        onClick={() => setIsFocused(false)}
                                                    >
                                                        <img src={p.imageUrl} className="matching-product-img" alt={p.name} />
                                                        <div style={{ flex: 1, minWidth: 0 }}>
                                                            <div className="matching-product-name" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</div>
                                                            <div className="matching-product-price">₹{p.price.toLocaleString('en-IN')}</div>
                                                        </div>
                                                    </Link>
                                                ))}
                                                <div
                                                    onClick={() => handleSearchSubmit(globalSearch)}
                                                    style={{ textAlign: 'center', fontSize: '0.8rem', color: 'var(--color-primary)', fontWeight: '600', padding: '6px 0', borderTop: '1px solid #f5f5f5', marginTop: '4px', cursor: 'pointer' }}
                                                >
                                                    View all matches &rarr;
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Wishlist Icon Badge */}
                    <Link to="/wishlist" className="desktop-icon-badge" title="Wishlist">
                        <svg viewBox="0 0 24 24" width="19" height="19" fill={wishlistCount > 0 ? "#8F5E36" : "none"} stroke={wishlistCount > 0 ? "#8F5E36" : "currentColor"} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
                        </svg>
                        {wishlistCount > 0 && <span className="desktop-badge-dot">{wishlistCount}</span>}
                    </Link>

                    {/* Cart Icon Badge */}
                    <Link to="/cart" className="desktop-icon-badge" title="Cart">
                        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M16 11V7a4 4 0 0 0-8 0v4M5 9h14l1 12H4L5 9z" />
                        </svg>
                        {cartCount > 0 && <span className="desktop-badge-dot">{cartCount}</span>}
                    </Link>

                    {/* Profile / Account Badge */}
                    {authUser ? (
                        <div className="desktop-icon-badge" style={{ position: 'relative', cursor: 'pointer', overflow: 'visible' }} ref={profileMenuRef} title={unseenReviewCount > 0 ? "Rate your order to earn a free spin" : profileIncomplete ? "Profile Incomplete - Add Address" : "Profile"}>
                            <div onClick={() => setProfileMenuOpen(!profileMenuOpen)} style={{ display: 'flex', alignItems: 'center' }}>
                                <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                                    <circle cx="12" cy="7" r="4" />
                                </svg>
                                {(profileIncomplete || unseenReviewCount > 0) && <span className="desktop-badge-dot" aria-label="Action needed in profile"></span>}
                            </div>

                            {profileMenuOpen && (
                                <div style={{
                                    position: 'absolute',
                                    top: '130%',
                                    right: '-10px',
                                    background: '#fff',
                                    borderRadius: '12px',
                                    boxShadow: '0 8px 30px rgba(0,0,0,0.12)',
                                    width: '240px',
                                    zIndex: 100,
                                    border: '1px solid #EAE6E1',
                                    padding: '0.5rem 0'
                                }}>
                                    <div style={{ padding: '0.75rem 1rem', borderBottom: '1px solid #f0f0f0', marginBottom: '0.25rem' }}>
                                        <div style={{ fontSize: '0.8rem', color: '#8F5E36', fontWeight: 600 }}>Hi, {authUser.displayName?.split(' ')[0] || 'There'}</div>
                                    </div>
                                    <Link to="/profile" onClick={() => setProfileMenuOpen(false)} style={{ display: 'block', padding: '0.65rem 1rem', fontSize: '0.85rem', color: '#2D2A26', textDecoration: 'none' }}>
                                        My Profile &amp; Orders
                                    </Link>
                                    {pendingReviewCount > 0 && (
                                        <Link to="/rate-orders" onClick={() => setProfileMenuOpen(false)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 1rem', fontSize: '0.85rem', color: '#8F5E36', textDecoration: 'none', background: '#FAF3ED', fontWeight: 600 }}>
                                            <span>Rate Orders · Free Spin</span>
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                                <span style={{ fontSize: '0.72rem', color: '#8F5E36' }}>{pendingReviewCount}</span>
                                                {unseenReviewCount > 0 && (
                                                    <span aria-label="Unseen pending order ratings" style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#d32f2f' }}></span>
                                                )}
                                            </span>
                                        </Link>
                                    )}
                                    {profileIncomplete && (
                                        <Link to="/profile?action=add_address" onClick={() => setProfileMenuOpen(false)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 1rem', fontSize: '0.85rem', color: '#d32f2f', textDecoration: 'none', background: '#FDF5F5', fontWeight: 500 }}>
                                            Add Address
                                            <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#d32f2f' }}></span>
                                        </Link>
                                    )}
                                </div>
                            )}
                        </div>
                    ) : (
                        <Link to="/auth" style={{ fontSize: '0.82rem', fontWeight: '600', textDecoration: 'none', color: 'var(--color-primary)', border: '1.5px solid var(--color-primary)', padding: '0.35rem 0.9rem', borderRadius: '50px', whiteSpace: 'nowrap' }}>
                            Sign In
                        </Link>
                    )}
                </div>

                {/* Mobile Quick Action Badges (Search, Wishlist & Cart) */}
                <div className="mobile-header-actions">
                    <button
                        type="button"
                        className="mobile-search-toggle-btn"
                        onClick={() => { setMobileSearchOpen(!mobileSearchOpen); setIsFocused(!mobileSearchOpen); }}
                        title="Search wardrobe"
                    >
                        <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" strokeWidth="2" fill="none">
                            <circle cx="11" cy="11" r="8"></circle>
                            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
                        </svg>
                    </button>

                    <Link to="/wishlist" className="mobile-icon-badge" title="Wishlist">
                        <svg viewBox="0 0 24 24" width="19" height="19" fill={wishlistCount > 0 ? "#8F5E36" : "none"} stroke={wishlistCount > 0 ? "#8F5E36" : "currentColor"} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
                        </svg>
                        {wishlistCount > 0 && <span className="mobile-badge-count">{wishlistCount}</span>}
                    </Link>

                    <Link to="/cart" className="mobile-icon-badge" title="Cart">
                        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M16 11V7a4 4 0 0 0-8 0v4M5 9h14l1 12H4L5 9z" />
                        </svg>
                        {cartCount > 0 && <span className="mobile-badge-count">{cartCount}</span>}
                    </Link>
                </div>
            </div>

            {/* Mobile Expandable Search Row */}
            {mobileSearchOpen && (
                <div className="mobile-search-row">
                    <div className="search-input-wrapper">
                        <span className="search-icon">
                            <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" strokeWidth="2" fill="none"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                        </span>
                        <input
                            type="text"
                            className="search-input"
                            placeholder="Search wardrobe, fabrics..."
                            value={globalSearch}
                            onChange={(e) => setGlobalSearch(e.target.value)}
                            onFocus={() => setIsFocused(true)}
                            autoFocus
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') handleSearchSubmit(globalSearch);
                            }}
                        />
                        <button
                            onClick={() => setMobileSearchOpen(false)}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#999', fontSize: '1.2rem', padding: '0 8px' }}
                        >
                            &times;
                        </button>
                    </div>

                    {/* Mobile Suggestions Overlay */}
                    {isFocused && (
                        <div className="search-suggestions-overlay" style={{ left: 0, right: 0, width: '100%', top: '100%', position: 'absolute', zIndex: 9999 }}>
                            {globalSearch.trim().length <= 1 ? (
                                <div>
                                    {recentSearches.length > 0 && (
                                        <div style={{ marginBottom: '1rem' }}>
                                            <div className="suggestion-section-title">Recent Searches</div>
                                            <div className="suggestion-tags">
                                                {recentSearches.map((s, idx) => (
                                                    <span
                                                        key={idx}
                                                        className="suggestion-tag-chip"
                                                        onClick={() => handleSearchSubmit(s)}
                                                    >
                                                        {s}
                                                    </span>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    <div>
                                        <div className="suggestion-section-title">Trending Now</div>
                                        <div className="suggestion-tags">
                                            {popularTags.map((tag, idx) => (
                                                <span
                                                    key={idx}
                                                    className="suggestion-tag-chip"
                                                    onClick={() => handleSearchSubmit(tag)}
                                                >
                                                    {tag}
                                                </span>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div>
                                    <div className="suggestion-section-title">Suggested Products</div>
                                    {matchingProducts.length === 0 ? (
                                        <div style={{ fontSize: '0.85rem', color: '#999', padding: '8px 0' }}>No products matching "{globalSearch}"</div>
                                    ) : (
                                        <div className="matching-products-list">
                                            {matchingProducts.map(p => (
                                                <Link
                                                    key={p.id}
                                                    to={`/product/${p.id}/${p.name ? p.name.toLowerCase().replace(/[\s\/]+/g, '-') : ''}`}
                                                    className="matching-product-item"
                                                    onClick={() => { setIsFocused(false); setMobileSearchOpen(false); }}
                                                >
                                                    <img src={p.imageUrl} className="matching-product-img" alt={p.name} />
                                                    <div style={{ flex: 1, minWidth: 0 }}>
                                                        <div className="matching-product-name" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</div>
                                                        <div className="matching-product-price">₹{p.price.toLocaleString('en-IN')}</div>
                                                    </div>
                                                </Link>
                                            ))}
                                            <div
                                                onClick={() => handleSearchSubmit(globalSearch)}
                                                style={{ textAlign: 'center', fontSize: '0.8rem', color: 'var(--color-primary)', fontWeight: '600', padding: '6px 0', borderTop: '1px solid #f5f5f5', marginTop: '4px', cursor: 'pointer' }}
                                            >
                                                View all matches &rarr;
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* Mobile Navigation Drawer (Portaled directly to document.body) */}
            {mobileMenuOpen && ReactDOM.createPortal(
                <React.Fragment>
                    <div className="mobile-drawer-overlay" onClick={() => setMobileMenuOpen(false)} />
                    <div className="mobile-drawer-content">
                        <div className="mobile-drawer-header">
                            <Link to="/" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-logo">
                                The Ethnic Touch
                            </Link>
                            <button className="mobile-drawer-close" onClick={() => setMobileMenuOpen(false)} aria-label="Close menu">&times;</button>
                        </div>

                        <div className="mobile-drawer-body">
                            <div className="mobile-drawer-nav-group">
                                <Link to="/" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-item">
                                    <div className="drawer-item-icon">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg>
                                    </div>
                                    <span className="drawer-item-label">Home Collection</span>
                                </Link>

                                <Link to="/shop" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-item">
                                    <div className="drawer-item-icon">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>
                                    </div>
                                    <span className="drawer-item-label">Explore Shop & Fabrics</span>
                                </Link>

                                <Link to="/contact" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-item">
                                    <div className="drawer-item-icon">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>
                                    </div>
                                    <span className="drawer-item-label">Contact Us</span>
                                </Link>

                                <Link to="/about" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-item">
                                    <div className="drawer-item-icon">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
                                    </div>
                                    <span className="drawer-item-label">About Us</span>
                                </Link>

                                <Link to="/wishlist" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-item">
                                    <div className="drawer-item-icon">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill={wishlistCount > 0 ? "var(--color-primary)" : "none"} stroke={wishlistCount > 0 ? "var(--color-primary)" : "currentColor"} strokeWidth="1.8"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
                                    </div>
                                    <span className="drawer-item-label">My Wishlist</span>
                                    {wishlistCount > 0 && <span className="drawer-badge-pill">{wishlistCount}</span>}
                                </Link>

                                <Link to="/cart" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-item">
                                    <div className="drawer-item-icon">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M16 11V7a4 4 0 0 0-8 0v4M5 9h14l1 12H4L5 9z" /></svg>
                                    </div>
                                    <span className="drawer-item-label">Shopping Cart</span>
                                    {cartCount > 0 && <span className="drawer-badge-pill">{cartCount}</span>}
                                </Link>

                                {authUser ? (
                                    <>
                                        <Link to="/profile" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-item">
                                            <div className="drawer-item-icon">
                                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
                                            </div>
                                            <span className="drawer-item-label">My Profile &amp; Orders</span>
                                            {profileIncomplete && (
                                                <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#d32f2f', marginLeft: 'auto' }}></span>
                                            )}
                                        </Link>
                                        {pendingReviewCount > 0 && (
                                            <Link to="/rate-orders" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-item" style={{ background: '#FAF3ED', color: '#8F5E36' }}>
                                                <div className="drawer-item-icon">
                                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="#D4A373" stroke="#8F5E36" strokeWidth="1.8"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                                                </div>
                                                <span className="drawer-item-label">Rate Orders · Free Spin</span>
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginLeft: 'auto' }}>
                                                    {unseenReviewCount > 0 && (
                                                        <span aria-label="Unseen pending order ratings" style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#d32f2f' }}></span>
                                                    )}
                                                    <span className="drawer-badge-pill">{pendingReviewCount}</span>
                                                </span>
                                            </Link>
                                        )}
                                    </>
                                ) : (
                                    <Link to="/auth" onClick={() => setMobileMenuOpen(false)} className="mobile-drawer-item">
                                        <div className="drawer-item-icon">
                                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"></path><polyline points="10 17 15 12 10 7"></polyline><line x1="15" y1="12" x2="3" y2="12"></line></svg>
                                        </div>
                                        <span className="drawer-item-label">Sign In / Register</span>
                                    </Link>
                                )}
                            </div>

                            <div className="mobile-drawer-sub-group">
                                <div className="drawer-sub-heading">Featured Silhouettes</div>
                                <div className="drawer-sub-grid">
                                    <Link to="/shop/straight-cut" onClick={() => setMobileMenuOpen(false)} className="drawer-sub-chip">Straight Cut</Link>
                                    <Link to="/shop/anarkali" onClick={() => setMobileMenuOpen(false)} className="drawer-sub-chip">Anarkali Sets</Link>
                                    <Link to="/shop/tunic" onClick={() => setMobileMenuOpen(false)} className="drawer-sub-chip">Tunic Dresses</Link>
                                    <Link to="/shop/fusion" onClick={() => setMobileMenuOpen(false)} className="drawer-sub-chip">Fusion Wear</Link>
                                </div>
                            </div>
                        </div>

                        <div className="mobile-drawer-footer">
                            <div className="drawer-footer-badge">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--color-primary)" strokeWidth="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                                <span>100% Handcrafted Luxury Guarantee</span>
                            </div>
                        </div>
                    </div>
                </React.Fragment>,
                document.body
            )}

            {/* Click outside listener for search */}
            {isFocused && (
                <div onClick={() => setIsFocused(false)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 999 }} />
            )}
        </nav>
    );
};

export default Navbar;
