import { Link, useLocation } from 'react-router-dom';
import { Ticket, ChevronRight } from 'lucide-react';
import CopyButton from './CopyButton';

export function maskCouponCode(code) {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) return '••••';
    if (clean.length <= 3) return `${clean.slice(0, 1)}••`;
    if (clean.length <= 6) return `${clean.slice(0, 3)}•••`;
    return `${clean.slice(0, 4)}••••`;
}

export default function CouponOfferPreview({
    offers = [],
    heading = 'Available Offers & Coupons',
    compact = false,
}) {
    const { pathname, search } = useLocation();
    if (!Array.isArray(offers) || offers.length === 0) {
        return null;
    }

    const visibleOffers = offers.slice(0, 2);
    const currentTarget = `${pathname}${search || ''}`;
    const seeAllTo = pathname && !pathname.startsWith('/profile')
        ? `/profile?tab=coupons&returnTo=${encodeURIComponent(currentTarget)}`
        : '/profile?tab=coupons';

    return (
        <section
            aria-label={heading}
            style={{
                marginTop: compact ? '0.9rem' : 0,
                marginBottom: compact ? 0 : '1.5rem',
                padding: compact ? '0.8rem 0.85rem' : '0.95rem 1rem',
                borderRadius: '12px',
                background: '#FAF6F1',
                border: '1px solid #E8D9C8',
            }}
        >
            <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                marginBottom: '0.65rem',
            }}>
                <div style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    fontSize: '0.86rem',
                    fontWeight: 700,
                    color: '#5A3E28',
                }}>
                    <Ticket size={16} aria-hidden="true" />
                    <span>{heading}</span>
                </div>
                <Link
                    to={seeAllTo}
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '2px',
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        color: '#6E4221',
                        textDecoration: 'underline',
                        textUnderlineOffset: '0.2em',
                        whiteSpace: 'nowrap',
                    }}
                >
                    <span>See all</span>
                    <ChevronRight size={14} aria-hidden="true" />
                </Link>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {visibleOffers.map((offer) => {
                    const benefit = offer.type === 'percentage'
                        ? `${offer.value}% OFF`
                        : `₹${offer.value} OFF`;
                    const minOrderNote = offer.minOrder > 0
                        ? `Min order ₹${Number(offer.minOrder).toLocaleString('en-IN')}`
                        : 'No minimum order';
                    return (
                        <div
                            key={offer.id || offer.code}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '0.75rem',
                                padding: '0.6rem 0.75rem',
                                borderRadius: '8px',
                                background: '#FFFFFF',
                                border: '1px dashed #D8BE9F',
                            }}
                        >
                            <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                <code style={{
                                    alignSelf: 'flex-start',
                                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                                    fontSize: '0.84rem',
                                    fontWeight: 700,
                                    color: '#6E4221',
                                    background: '#FAF3ED',
                                    border: '1px solid #E5D4C3',
                                    borderRadius: '6px',
                                    padding: '0.18rem 0.5rem',
                                    letterSpacing: '0.06em',
                                    whiteSpace: 'nowrap',
                                }}>
                                    {maskCouponCode(offer.code)}
                                </code>
                                <div style={{ fontSize: '0.8rem', color: '#2D2A26' }}>
                                    <strong style={{ color: '#5A3E28' }}>{benefit}</strong>
                                    <span style={{ color: '#5C5854' }}> &middot; {minOrderNote}</span>
                                </div>
                            </div>
                            <CopyButton
                                text={offer.code}
                                label="Copy"
                                style={{ flexShrink: 0, minHeight: '34px', padding: '0.25rem 0.7rem' }}
                            />
                        </div>
                    );
                })}
            </div>
        </section>
    );
}
