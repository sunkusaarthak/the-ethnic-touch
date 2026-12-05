import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Gift } from 'lucide-react';
import { fetchWithAuth } from '../utils/apiClient';
import { getOptimizedImageUrl } from '../utils/imageHelper';
import './OrderRatingCard.css';

const FIT_OPTIONS = [
    { value: 'small', label: 'Runs small' },
    { value: 'true', label: 'True to size' },
    { value: 'large', label: 'Runs large' },
];

export default function OrderRatingCard({
    order,
    authUser,
    onCompleted,
    onDismiss,
    onSpinNow,
    dismissLabel = 'Maybe later',
    showOrderMeta = false,
}) {
    const items = Array.isArray(order?.items) ? order.items : [];
    const [selectedProductId, setSelectedProductId] = useState(items[0]?.productId || '');
    const [rating, setRating] = useState(5);
    const [comment, setComment] = useState('');
    const [fit, setFit] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [completedResult, setCompletedResult] = useState(null);

    if (!order || items.length === 0) return null;

    const activeProductId = items.some(it => it.productId === selectedProductId)
        ? selectedProductId
        : items[0].productId;

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!authUser?.emailVerified) {
            setError('Verify your email to claim your free spin.');
            return;
        }
        setSubmitting(true);
        setError('');
        try {
            const cleanComment = comment.trim().replace(/<[^>]*>?/gm, '').slice(0, 1000);
            const res = await fetchWithAuth(`/api/orders/${encodeURIComponent(order.orderId)}/review`, {
                method: 'POST',
                body: JSON.stringify({
                    productId: activeProductId,
                    rating,
                    comment: cleanComment,
                    fit,
                }),
            });
            const data = await res.json();
            setCompletedResult(data);
            onCompleted?.(order.orderId, data);
        } catch (err) {
            setError(err.message || 'Could not submit your rating. Please try again.');
        } finally {
            setSubmitting(false);
        }
    };

    if (completedResult) {
        return (
            <div className="order-rating-card">
                <div className="order-rating-card__success">
                    <CheckCircle2 size={32} color="#2e7d32" aria-hidden="true" />
                    <h4>+1 Free Spin added to your account!</h4>
                    <p>Thank you for sharing your feedback with The Ethnic Touch.</p>
                    {onSpinNow ? (
                        <button type="button" className="btn btn-primary" onClick={onSpinNow} style={{ padding: '0.6rem 1.5rem', fontSize: 'var(--font-size-sm)' }}>
                            Spin the Wheel Now &rarr;
                        </button>
                    ) : (
                        <Link to="/spin-and-win" className="btn btn-primary" style={{ padding: '0.6rem 1.5rem', fontSize: 'var(--font-size-sm)' }}>
                            Spin the Wheel Now &rarr;
                        </Link>
                    )}
                </div>
            </div>
        );
    }

    return (
        <div className="order-rating-card">
            <div className="order-rating-card__head">
                <div>
                    <h3 className="order-rating-card__title">Add a rating or review to earn a free spin</h3>
                    {showOrderMeta && (
                        <p style={{ margin: '0.25rem 0 0', fontSize: 'var(--font-size-xs)', color: 'var(--color-text-light)' }}>
                            Order #{order.orderId}
                        </p>
                    )}
                </div>
                <span className="order-rating-card__badge">
                    <Gift size={14} aria-hidden="true" /> 1 Free Spin
                </span>
            </div>

            <div className="order-rating-card__products">
                {items.map((item, idx) => {
                    const isSelected = item.productId === activeProductId;
                    return (
                        <button
                            key={`${item.productId}-${idx}`}
                            type="button"
                            className={`order-rating-card__product-chip ${isSelected ? 'active' : ''}`}
                            onClick={() => setSelectedProductId(item.productId)}
                        >
                            {item.imageUrl && (
                                <img src={getOptimizedImageUrl(item.imageUrl)} alt="" loading="lazy" />
                            )}
                            <span className="order-rating-card__product-meta">
                                <strong>{item.productName || 'Handcrafted Kurthi'}</strong>
                                {item.size && <span>Size {item.size}</span>}
                            </span>
                        </button>
                    );
                })}
            </div>

            <form onSubmit={handleSubmit}>
                {error && <div className="order-rating-card__error" role="alert">{error}</div>}

                <div className="order-rating-card__field">
                    <span className="order-rating-card__label">Rating</span>
                    <div className="review-star-rating" role="radiogroup" aria-label="Rating">
                        {[1, 2, 3, 4, 5].map(star => (
                            <button
                                key={star}
                                type="button"
                                onClick={() => setRating(star)}
                                className={`review-star-btn ${star <= rating ? 'active' : ''}`}
                                aria-label={`${star} ${star === 1 ? 'star' : 'stars'}`}
                                aria-pressed={rating === star}
                                style={{ background: 'none', border: 'none', padding: 0 }}
                            >
                                ★
                            </button>
                        ))}
                    </div>
                </div>

                <div className="order-rating-card__field">
                    <label htmlFor={`order-review-text-${order.orderId}`} className="order-rating-card__label">
                        Your Review
                    </label>
                    <textarea
                        id={`order-review-text-${order.orderId}`}
                        rows="3"
                        className="review-textarea"
                        placeholder="Share how the fabric, colour, or look felt for you..."
                        value={comment}
                        onChange={e => setComment(e.target.value)}
                    />
                </div>

                <div className="order-rating-card__field">
                    <span className="order-rating-card__label">How did it fit?</span>
                    <div className="fit-pill-group">
                        {FIT_OPTIONS.map(opt => (
                            <button
                                key={opt.value}
                                type="button"
                                className={`fit-pill ${fit === opt.value ? 'active' : ''}`}
                                onClick={() => setFit(prev => (prev === opt.value ? '' : opt.value))}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="order-rating-card__actions">
                    <button
                        type="submit"
                        className="btn btn-primary order-rating-card__submit"
                        disabled={submitting}
                    >
                        {submitting ? 'Claiming Free Spin…' : 'Submit & Claim Free Spin'}
                    </button>
                    {onDismiss && (
                        <button
                            type="button"
                            className="order-rating-card__later"
                            onClick={onDismiss}
                            disabled={submitting}
                        >
                            {dismissLabel}
                        </button>
                    )}
                </div>
            </form>
        </div>
    );
}
