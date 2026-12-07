import React from 'react';
import { Star, CheckCircle2 } from 'lucide-react';

const PatronReviews = ({ reviews: backendReviews }) => {
    const reviews = backendReviews || [];
    if (!reviews.length) return null;

    return (
        <section className="testimonials-section" aria-label="Customer Reviews">
            <div className="testimonials-header">
                <span>Customer Reviews</span>
                <h2>Loved By Our Customers</h2>
            </div>

            <div className="testimonials-grid">
                {reviews.map(item => (
                    <div key={item.id} className="testimonial-card">
                        <div>
                            <div className="testimonial-stars">
                                {[...Array(item.rating || 5)].map((_, i) => (
                                    <Star key={i} size={16} fill="#E29578" color="#E29578" />
                                ))}
                            </div>
                            <p className="testimonial-quote">"{item.quote}"</p>
                        </div>

                        <div className="testimonial-author-row">
                            <div className="testimonial-avatar">
                                {item.initials || (item.author ? item.author.charAt(0) : 'P')}
                            </div>
                            <div className="testimonial-author-meta">
                                <h4>
                                    {item.author}
                                    <CheckCircle2 size={14} className="verified-icon" />
                                </h4>
                                <span>{item.location} &bull; Wore {item.productWorn || item.product_worn || 'Jaipur Kurti'}</span>
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        </section>
    );
};

export default PatronReviews;
