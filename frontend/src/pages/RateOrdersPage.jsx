import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Sparkles, CheckCircle2 } from 'lucide-react';
import OrderRatingCard from '../components/OrderRatingCard';
import '../components/OrderRatingCard.css';

export default function RateOrdersPage({ authUser, reviewBacklog = [], onReviewCompleted, refreshReviewBacklog, onViewed }) {
    const navigate = useNavigate();
    const [completedOrders, setCompletedOrders] = useState([]);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (reviewBacklog.length > 0) {
            onViewed?.();
        }
    }, [reviewBacklog, onViewed]);

    useEffect(() => {
        if (!authUser?.emailVerified) return;
        let cancelled = false;
        setLoading(true);
        Promise.resolve(refreshReviewBacklog?.())
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => { cancelled = true; };
    }, [authUser?.uid, authUser?.emailVerified]);

    const handleCompleted = (orderId, data) => {
        const order = reviewBacklog.find(item => item.orderId === orderId);
        if (order) {
            setCompletedOrders(prev => [
                { ...order, awardedSpins: data?.availableSpins },
                ...prev.filter(item => item.orderId !== orderId),
            ]);
        }
        onReviewCompleted?.(orderId, data);
    };

    const hasPending = reviewBacklog.length > 0;
    const hasCompletedHere = completedOrders.length > 0;

    return (
        <main className="page-container" style={{ maxWidth: '820px', margin: '0 auto', padding: '1.75rem 1.25rem 4rem' }}>
            <Link to="/" className="site-back-link" style={{ marginBottom: '1rem' }}>
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Back to Home</span>
            </Link>

            <header style={{ marginBottom: '1.75rem' }}>
                <h1 style={{
                    fontFamily: 'var(--font-heading)',
                    fontSize: 'clamp(1.75rem, 4vw, 2.3rem)',
                    color: 'var(--color-text)',
                    margin: '0 0 0.4rem',
                    fontWeight: 500
                }}>
                    Rate Orders
                </h1>
                <p style={{
                    margin: 0,
                    fontSize: 'var(--font-size-md)',
                    color: 'var(--color-text-light)',
                    lineHeight: 1.55
                }}>
                    {hasPending
                        ? `Add a rating or review for ${reviewBacklog.length === 1 ? 'your confirmed order' : `each of your ${reviewBacklog.length} confirmed orders`} to earn a free spin.`
                        : 'Share your thoughts on recent orders to unlock free spins.'}
                </p>
            </header>

            {!authUser ? (
                <section className="order-rating-card" style={{ textAlign: 'center', padding: '2.25rem 1.5rem' }}>
                    <h2 style={{ fontFamily: 'var(--font-heading)', fontSize: '1.3rem', margin: '0 0 0.5rem', color: 'var(--color-text)' }}>
                        Sign in to view orders ready to rate
                    </h2>
                    <p style={{ color: 'var(--color-text-light)', fontSize: 'var(--font-size-sm)', margin: '0 0 1.25rem' }}>
                        Any confirmed order you have not rated yet will appear right here.
                    </p>
                    <button type="button" className="btn btn-primary" onClick={() => navigate('/auth')}>
                        Sign In
                    </button>
                </section>
            ) : loading && !hasPending && !hasCompletedHere ? (
                <div style={{ padding: '3rem 1rem', textAlign: 'center', color: 'var(--color-text-light)' }}>
                    Loading your orders…
                </div>
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                    {completedOrders.map(order => (
                        <div
                            key={`done-${order.orderId}`}
                            className="order-rating-card"
                            style={{ borderColor: '#C5DFD0', background: '#F7FBF8' }}
                        >
                            <div className="order-rating-card__success">
                                <CheckCircle2 size={32} color="#2e7d32" aria-hidden="true" />
                                <h4>+1 Free Spin added to your account!</h4>
                                <p style={{ overflowWrap: 'anywhere', marginBottom: '1rem' }}>
                                    Order #{order.orderId} rated — thank you for sharing your feedback.
                                </p>
                                <button
                                    type="button"
                                    className="btn btn-primary"
                                    onClick={() => navigate('/spin-and-win')}
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: '0.45rem',
                                        padding: '0.65rem 1.5rem',
                                        fontSize: 'var(--font-size-sm)'
                                    }}
                                >
                                    <Sparkles size={15} aria-hidden="true" />
                                    <span>Spin the Wheel Now</span>
                                </button>
                            </div>
                        </div>
                    ))}

                    {reviewBacklog.map(order => (
                        <OrderRatingCard
                            key={order.orderId}
                            order={order}
                            authUser={authUser}
                            showOrderMeta
                            onCompleted={handleCompleted}
                        />
                    ))}

                    {!hasPending && !hasCompletedHere && (
                        <section className="order-rating-card" style={{ textAlign: 'center', padding: '2.5rem 1.5rem' }}>
                            <h2 style={{ fontFamily: 'var(--font-heading)', fontSize: '1.35rem', margin: '0 0 0.5rem', color: 'var(--color-text)' }}>
                                You&apos;re all caught up
                            </h2>
                            <p style={{ color: 'var(--color-text-light)', fontSize: 'var(--font-size-sm)', margin: '0 0 1.4rem', lineHeight: 1.55 }}>
                                You have no pending order ratings right now. New confirmed orders will appear here until you claim their free spin.
                            </p>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', justifyContent: 'center' }}>
                                <Link to="/spin-and-win" className="btn btn-primary" style={{ textDecoration: 'none' }}>
                                    Go to Spin &amp; Win
                                </Link>
                                <Link to="/shop" className="btn btn-outline" style={{ textDecoration: 'none' }}>
                                    Explore Collection
                                </Link>
                            </div>
                        </section>
                    )}
                </div>
            )}
        </main>
    );
}
