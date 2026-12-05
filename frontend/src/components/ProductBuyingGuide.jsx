import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, MapPin, RotateCcw, Store, Truck } from 'lucide-react';
import { API_BASE_URL } from '../data/config';
import SizeGuide from './SizeGuide';
import './ProductBuyingGuide.css';

export function ProductDeliverySection({ product, quantity }) {
    const [pin, setPin] = useState('');
    const [quote, setQuote] = useState({ state: 'idle' });

    async function checkDelivery(event) {
        event.preventDefault();
        const requestPin = pin.trim();
        if (!/^[1-9][0-9]{5}$/.test(requestPin)) {
            setQuote({ state: 'error', message: 'Enter a valid six-digit pincode.' });
            return;
        }
        setQuote({ state: 'loading' });
        try {
            const params = new URLSearchParams({
                pincode: requestPin, cart_size: String(quantity), net_paise: String(Math.round(product.price * quantity * 100)),
            });
            const response = await fetch(`${API_BASE_URL}/api/checkout/shipping-estimate?${params}`, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
            if (!response.ok) throw new Error();
            const result = await response.json();
            setQuote({
                state: 'done',
                serviceable: Boolean(result.serviceable),
                message: result.serviceable
                    ? `Delivery is available to ${requestPin}. Final charges are calculated at checkout.`
                    : `Delivery is currently unavailable to ${requestPin}. Check pickup options at checkout.`
            });
        } catch {
            setQuote({ state: 'error', message: 'Delivery could not be checked. Try again or check at checkout.' });
        }
    }

    return (
        <section className="buying-guide-delivery-section" aria-labelledby="product-delivery-heading">
            <h4 id="product-delivery-heading" className="buying-guide-section-title">Delivery, pickup and returns</h4>
            <div className="buying-guide-panel">
                {product.isPreorder && (
                    <div className="buying-guide__preorder-note">
                        Preorder item — fulfillment options and production timelines are confirmed at checkout.
                    </div>
                )}
                <form onSubmit={checkDelivery} className="buying-guide__delivery">
                    <label htmlFor="product-pincode" className="buying-guide__label">Delivery pincode</label>
                    <div className="buying-guide__pincode-bar">
                        <MapPin size={16} className="buying-guide__pin-icon" aria-hidden="true" />
                        <input
                            id="product-pincode"
                            type="text"
                            autoComplete="postal-code"
                            inputMode="numeric"
                            maxLength={6}
                            placeholder="Enter 6-digit pincode"
                            value={pin}
                            onChange={event => { setPin(event.target.value); setQuote({ state: 'idle' }); }}
                            disabled={quote.state === 'loading'}
                            required
                        />
                        <button
                            type="submit"
                            className="buying-guide__check-btn"
                            disabled={quote.state === 'loading'}
                        >
                            {quote.state === 'loading' ? 'Checking…' : 'Check delivery'}
                        </button>
                    </div>
                </form>

                {quote.message && (
                    <div
                        role="status"
                        className={`buying-guide__status ${quote.state === 'done' && quote.serviceable ? 'is-available' : 'is-warning'}`}
                    >
                        {quote.state === 'done' && quote.serviceable
                            ? <CheckCircle2 size={16} aria-hidden="true" />
                            : <AlertCircle size={16} aria-hidden="true" />}
                        <span>{quote.message}</span>
                    </div>
                )}

                <ul className="buying-guide__highlights">
                    <li>
                        <Truck size={17} aria-hidden="true" />
                        <div>
                            <strong>Standard &amp; Instant Delivery</strong>
                            <span>Nationwide delivery in 3–5 business days, or 2–4 hr instant courier in Hyderabad.</span>
                        </div>
                    </li>
                    <li>
                        <Store size={17} aria-hidden="true" />
                        <div>
                            <strong>Hyderabad Store Pickup</strong>
                            <span>Collect directly from our Khajaguda store at ₹0 shipping.</span>
                        </div>
                    </li>
                    <li>
                        <RotateCcw size={17} aria-hidden="true" />
                        <div>
                            <strong>Returns &amp; Cancellation Policy</strong>
                            <span><Link to="/refund-policy" className="buying-guide__policy-link">Read our returns and refund policy</Link></span>
                        </div>
                    </li>
                </ul>
            </div>
        </section>
    );
}

export default function ProductBuyingGuide({ product }) {
    const [openFit, setOpenFit] = useState(false);
    const rows = Object.entries(product.fit?.measurements || {}).filter(([size]) => product.sizes?.includes(size));
    const fit = product.fit || {};

    return (
        <div className="acc-item">
            <button
                type="button"
                className="acc-header"
                aria-expanded={openFit}
                onClick={() => setOpenFit(prev => !prev)}
            >
                <span>Size guide and fit</span>
                <span className={`acc-icon ${openFit ? 'open' : ''}`} aria-hidden="true">▼</span>
            </button>
            <div className="acc-content" style={{ maxHeight: openFit ? '2200px' : '0' }}>
                <div className="acc-content-inner buying-guide-panel">
                    {product.fabric && <p>Fabric: {product.fabric}</p>}
                    {fit.notes && <p>{fit.notes}</p>}
                    {fit.opacity && <p>Lining and opacity: {fit.opacity}</p>}
                    {(fit.modelHeightCm || fit.modelSize) && <p>Model {fit.modelHeightCm ? `is ${fit.modelHeightCm} cm tall` : ''}{fit.modelHeightCm && fit.modelSize ? ' and ' : ''}{fit.modelSize ? `wears size ${fit.modelSize}` : ''}.</p>}
                    {rows.length > 0 && <>
                        <p>Compare these garment measurements with a kurthi that fits you. Measure around the bust and hips and from shoulder to hem for length.</p>
                        <table className="buying-guide__table">
                            <caption>Garment measurements in cm</caption>
                            <thead><tr><th scope="col">Size</th><th scope="col">Bust</th><th scope="col">Hip</th><th scope="col">Length</th></tr></thead>
                            <tbody>{rows.map(([size, item]) => <tr key={size}>
                                <th scope="row">{size}</th><td>{item.bustCm || '—'}</td><td>{item.hipCm || '—'}</td><td>{item.lengthCm || '—'}</td>
                            </tr>)}</tbody>
                        </table>
                    </>}
                    <SizeGuide />
                </div>
            </div>
        </div>
    );
}
