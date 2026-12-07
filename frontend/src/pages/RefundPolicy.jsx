import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import useSEO from '../utils/useSEO';

const RefundPolicy = () => {
    useSEO({
        title: "Refund & Cancellation Policy | The Ethnic Touch",
        description: "Read The Ethnic Touch refund and cancellation terms for orders.",
        canonicalUrl: "https://www.theethnictouch.com/refund-policy"
    });

    useEffect(() => {
        window.scrollTo(0, 0);
    }, []);

    return (
        <main className="order-details-page" style={{ maxWidth: '820px' }}>
            <Link to="/shop" className="site-back-link order-details-back">
                <ArrowLeft size={16} aria-hidden="true" /> Back to Store
            </Link>

            <header className="order-details-heading" style={{ marginBottom: '1.5rem' }}>
                <div>
                    <h1>Refund &amp; Cancellation Policy</h1>
                    <p className="order-detail-muted">Check eligibility on your individual order inside Order Details or contact our team for help.</p>
                </div>
            </header>

            <section className="order-detail-card" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', fontSize: 'var(--font-size-body)', lineHeight: 1.7, color: '#4A4540' }}>
                <p style={{ margin: 0 }}><strong style={{ color: 'var(--color-text)' }}>Returns &amp; Refunds:</strong> Please note that we maintain a strict <strong style={{ color: 'var(--color-text)' }}>No Returns</strong> policy for all orders. We encourage you to review your cart and size selections carefully before completing your purchase.</p>
                <p style={{ margin: 0 }}><strong style={{ color: 'var(--color-text)' }}>Cancellations:</strong> If you wish to cancel an order, cancellation requests must be submitted in writing to our support team.</p>
                <p style={{ margin: 0 }}>You must write to us within <strong style={{ color: 'var(--color-text)' }}>6 hours</strong> of placing the order. Once the 6-hour window has passed, or if the order has already been processed for shipping, the order cannot be canceled.</p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', paddingTop: '0.5rem' }}>
                    <Link to="/profile?tab=orders" className="btn">View Order History</Link>
                    <Link to="/contact" className="btn btn-primary">Contact Support</Link>
                </div>
            </section>
        </main>
    );
};

export default RefundPolicy;
