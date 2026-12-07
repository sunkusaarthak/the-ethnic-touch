import React from 'react';
import ProductSkeletonGrid from './ProductSkeletonGrid';

function SkeletonLine({ width = '100%', height = 14, radius = 6, style = {} }) {
    return (
        <div
            className="skeleton-box"
            aria-hidden="true"
            style={{ width, height, borderRadius: radius, ...style }}
        />
    );
}

export function OrderConfirmationSkeleton() {
    return (
        <div
            role="status"
            aria-label="Loading order details"
            style={{ padding: '1.5rem 1rem 3rem', maxWidth: '620px', margin: '0 auto', minHeight: '75vh', width: '100%', boxSizing: 'border-box' }}
        >
            <span className="sr-only">Loading order details…</span>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.85rem', marginBottom: '1.75rem' }}>
                <div className="skeleton-box" aria-hidden="true" style={{ width: 76, height: 76, borderRadius: '50%' }} />
                <SkeletonLine width="62%" height={28} radius={8} />
                <SkeletonLine width="78%" height={15} />
            </div>
            <div className="order-detail-card" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
                    <SkeletonLine width="46%" height={18} />
                    <SkeletonLine width={92} height={26} radius={999} />
                </div>
                <div style={{ display: 'flex', gap: '0.85rem', alignItems: 'center', paddingTop: '0.5rem', borderTop: '1px solid #f2ebe3' }}>
                    <div className="skeleton-box" aria-hidden="true" style={{ width: 64, height: 80, borderRadius: 10, flexShrink: 0 }} />
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                        <SkeletonLine width="74%" height={16} />
                        <SkeletonLine width="42%" height={13} />
                    </div>
                    <SkeletonLine width={64} height={18} />
                </div>
                <SkeletonLine width="100%" height={46} radius={12} style={{ marginTop: '0.25rem' }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '0.75rem', marginTop: '1.5rem', flexWrap: 'wrap' }}>
                <SkeletonLine width={180} height={42} radius={999} />
                <SkeletonLine width={150} height={42} radius={999} />
            </div>
        </div>
    );
}

export function OrderDetailsSkeleton() {
    return (
        <div role="status" aria-label="Loading order details">
            <span className="sr-only">Loading order details…</span>
            <header className="order-details-heading">
                <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                    <SkeletonLine width={220} height={32} radius={8} />
                    <SkeletonLine width={170} height={18} />
                    <SkeletonLine width={140} height={14} />
                </div>
                <SkeletonLine width={116} height={32} radius={999} />
            </header>
            <div className="order-details-grid">
                <section className="order-detail-card" aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
                    <SkeletonLine width="44%" height={22} />
                    {[0, 1].map((idx) => (
                        <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', paddingBottom: '0.9rem', borderBottom: '1px solid #f2ebe3' }}>
                            <div className="skeleton-box" style={{ width: 56, height: 70, borderRadius: 8, flexShrink: 0 }} />
                            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                                <SkeletonLine width="72%" height={15} />
                                <SkeletonLine width="48%" height={13} />
                                <SkeletonLine width="30%" height={13} />
                            </div>
                            <SkeletonLine width={62} height={16} />
                        </div>
                    ))}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '0.25rem' }}>
                        <SkeletonLine width={96} height={16} />
                        <SkeletonLine width={80} height={20} />
                    </div>
                </section>
                <div className="order-detail-side" aria-hidden="true">
                    <section className="order-detail-card" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                        <SkeletonLine width="52%" height={20} />
                        <SkeletonLine width="68%" height={15} />
                        <SkeletonLine width="90%" height={14} />
                        <SkeletonLine width="60%" height={14} />
                    </section>
                    <section className="order-detail-card" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                        <SkeletonLine width="58%" height={20} />
                        <SkeletonLine width="100%" height={64} radius={12} />
                    </section>
                </div>
            </div>
        </div>
    );
}

export function ProductDetailsSkeleton() {
    return (
        <div
            className="product-details-page-container"
            role="status"
            aria-label="Loading product details"
            style={{ maxWidth: '1200px', margin: '0 auto', minHeight: '80vh' }}
        >
            <span className="sr-only">Loading product details…</span>
            <SkeletonLine width={150} height={18} style={{ marginBottom: '1.25rem' }} />
            <div className="desktop-split-layout product-details-layout" style={{ gap: '3rem', alignItems: 'flex-start' }}>
                <div className="product-gallery-layout" aria-hidden="true">
                    <div className="skeleton-box" style={{ width: '100%', aspectRatio: '3/4', borderRadius: 20 }} />
                </div>
                <div className="product-summary-pane" aria-hidden="true" style={{ flex: 1, minWidth: '300px', display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
                    <SkeletonLine width="35%" height={14} />
                    <SkeletonLine width="82%" height={34} radius={8} />
                    <SkeletonLine width="42%" height={18} />
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <SkeletonLine width={96} height={30} />
                        <SkeletonLine width={64} height={20} />
                        <SkeletonLine width={74} height={24} radius={6} />
                    </div>
                    <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.5rem' }}>
                        {[0, 1, 2, 3, 4].map((idx) => (
                            <SkeletonLine key={idx} width={48} height={38} radius={8} />
                        ))}
                    </div>
                    <SkeletonLine width="100%" height={86} radius={14} style={{ marginTop: '0.35rem' }} />
                    <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.25rem' }}>
                        <SkeletonLine width="75%" height={48} radius={999} />
                        <SkeletonLine width={48} height={48} radius="50%" />
                    </div>
                    <SkeletonLine width="95%" height={14} />
                    <SkeletonLine width="78%" height={14} />
                </div>
            </div>
        </div>
    );
}

export function RateOrdersSkeleton({ count = 2 }) {
    return (
        <div role="status" aria-label="Loading orders to rate" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <span className="sr-only">Loading orders ready to rate…</span>
            {Array.from({ length: count }).map((_, idx) => (
                <div key={idx} className="order-rating-card" aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
                        <SkeletonLine width="54%" height={20} />
                        <SkeletonLine width={88} height={24} radius={999} />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
                        <div className="skeleton-box" style={{ width: 52, height: 64, borderRadius: 8, flexShrink: 0 }} />
                        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                            <SkeletonLine width="65%" height={15} />
                            <SkeletonLine width="35%" height={13} />
                        </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                        {[0, 1, 2, 3, 4].map((star) => (
                            <SkeletonLine key={star} width={28} height={28} radius="50%" />
                        ))}
                    </div>
                    <SkeletonLine width="100%" height={76} radius={10} />
                    <SkeletonLine width={150} height={40} radius={999} />
                </div>
            ))}
        </div>
    );
}

export function SpinWheelSkeleton() {
    return (
        <div
            role="status"
            aria-label="Loading Spin and Win"
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1.25rem', padding: '1.5rem 1rem', width: '100%' }}
        >
            <span className="sr-only">Loading Spin &amp; Win…</span>
            <SkeletonLine width="68%" height={16} style={{ maxWidth: 360 }} />
            <SkeletonLine width={180} height={38} radius={999} />
            <div className="skeleton-box" aria-hidden="true" style={{ width: 270, height: 270, borderRadius: '50%' }} />
            <SkeletonLine width={200} height={46} radius={999} />
        </div>
    );
}

export function SpinRewardsSkeleton() {
    return (
        <div role="status" aria-label="Loading rewards" style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', width: '100%' }}>
            <span className="sr-only">Loading rewards…</span>
            <SkeletonLine width="100%" height={42} radius={10} />
            <SkeletonLine width="88%" height={42} radius={10} />
        </div>
    );
}

export function DropPageSkeleton() {
    return (
        <div role="status" aria-label="Loading drop" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <span className="sr-only">Loading drop…</span>
            <SkeletonLine width={240} height={32} radius={8} />
            <SkeletonLine width={200} height={18} />
            <ProductSkeletonGrid count={4} />
        </div>
    );
}

export function SavedAlertsSkeleton() {
    return (
        <div role="status" aria-label="Loading saved alerts" style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', paddingTop: '0.25rem' }}>
            <span className="sr-only">Loading alerts…</span>
            <SkeletonLine width="100%" height={36} radius={8} />
            <SkeletonLine width="82%" height={36} radius={8} />
        </div>
    );
}
