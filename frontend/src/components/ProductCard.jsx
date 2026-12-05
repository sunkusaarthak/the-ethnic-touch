import React, { useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import ImageWithSkeleton from './ImageWithSkeleton';
import { createProductSlug } from '../utils/slugHelper';
import { productDiscountPercent, saleProduct, useSale } from '../context/SaleContext';

/**
 * Silently preloads a list of image URLs into the browser cache
 * using the Image() constructor trick — no DOM nodes are added.
 */
function prefetchImages(urls = []) {
    urls.forEach(url => {
        if (!url) return;
        const img = new Image();
        img.src = url;
    });
}

const RenderProductCard = ({ product: baseProduct, wishlist, toggleWishlist, index = 99 }) => {
    const { sale } = useSale();
    const product = saleProduct(baseProduct, sale);
    const discountPercent = productDiscountPercent(product);
    const isWished = wishlist.some(item => item.id === product.id);
    const slug = createProductSlug(product.name);

    // Images are now served from Cloudflare R2 as static files.
    // No URL transformation required — use the URL stored in the DB directly.
    const optimizedImageUrl = product.imageUrl || '';

    // Above-fold cards (first 4) load eagerly with high priority.
    // All others load lazily as the user scrolls.
    const isAboveFold = index < 4;
    const loadingStrategy = isAboveFold ? 'eager' : 'lazy';
    const fetchPriority   = isAboveFold ? 'high'  : 'auto';

    // Hover prefetch — after 200ms hover, silently load all gallery images
    // so the product detail page renders instantly when the user clicks.
    const hoverTimer = useRef(null);
    const prefetchedRef = useRef(false);

    const handleMouseEnter = useCallback(() => {
        if (prefetchedRef.current) return;
        hoverTimer.current = setTimeout(() => {
            if (product.galleryImages && product.galleryImages.length > 0) {
                // Skip index 0 (same as imageUrl, already loaded as primary)
                prefetchImages(product.galleryImages.slice(1));
            }
            prefetchedRef.current = true;
        }, 200);
    }, [product.galleryImages]);

    const handleMouseLeave = useCallback(() => {
        clearTimeout(hoverTimer.current);
    }, []);

    return (
        <div
            style={{ position: 'relative' }}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
        >
            <Link to={`/product/${product.id}/${slug}`} className="product-card" style={{ display: 'block' }}>
                <div className="product-image-container">
                    {discountPercent > 0 && (
                        <span className="product-discount-badge">{discountPercent}% OFF</span>
                    )}
                    <ImageWithSkeleton
                        src={optimizedImageUrl}
                        alt={`${product.name} - Premium ${product.category || 'Kurti'} by The Ethnic Touch`}
                        loading={loadingStrategy}
                        fetchPriority={fetchPriority}
                        className="product-image"
                    />
                </div>
                <div className="product-info">
                    <div style={{ flex: 1, minWidth: 0, paddingRight: '8px' }}>
                        <h3 className="product-name" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{product.name}</h3>
                        <p className="product-desc" style={{ marginTop: '0.2rem' }}>{product.description}</p>
                        
                        <div style={{ display: 'flex', gap: '6px', marginTop: '6px', flexWrap: 'wrap' }}>
                            {product.isPreorder && (
                                <span style={{ fontSize: '0.65rem', background: '#f3e8ff', color: '#6b21a8', padding: '2px 8px', borderRadius: '4px', fontWeight: '700', letterSpacing: '0.5px' }}>PREORDER</span>
                            )}
                            {product.isNewArrival && (
                                <span style={{ fontSize: '0.65rem', background: '#faeedd', color: '#6E4221', padding: '2px 8px', borderRadius: '4px', fontWeight: '600' }}>New</span>
                            )}
                            {product.isBestSeller && (
                                <span style={{ fontSize: '0.65rem', background: '#e8f5e9', color: '#1b5e20', padding: '2px 8px', borderRadius: '4px', fontWeight: '600' }}>Best Seller</span>
                            )}
                        </div>
                    </div>
                    <div className="product-price-row">
                        <div className="product-price">₹{Number(product.price).toLocaleString('en-IN')}</div>
                        {discountPercent > 0 && (
                            <div className="product-offer-meta">
                                <del className="product-original-price">
                                    ₹{Number(product.originalPrice).toLocaleString('en-IN')}
                                </del>
                                <span className="product-discount-tag">{discountPercent}% OFF</span>
                            </div>
                        )}
                    </div>
                </div>
            </Link>

            <button
                className={`wishlist-heart-btn ${isWished ? 'active' : ''}`}
                onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleWishlist(product);
                }}
                aria-label={isWished ? "Remove from wishlist" : "Add to wishlist"}
            >
                <svg viewBox="0 0 24 24">
                    <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
                </svg>
            </button>
        </div>
    );
};

export default RenderProductCard;
