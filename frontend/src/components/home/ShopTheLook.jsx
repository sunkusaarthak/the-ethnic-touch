import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, ArrowRight, Sparkles, X, ShoppingBag } from 'lucide-react';
import { getOptimizedImageUrl } from '../../utils/imageHelper';

const ShopTheLook = ({ lookbookConfig, productsGlobal = [] }) => {
    const tag = lookbookConfig?.tag || 'How To Wear It';
    const title = lookbookConfig?.title || 'Office & Casual Cotton Looks';
    const desc = lookbookConfig?.desc || 'Bright, comfortable kurtis made from breathable cotton that keep you feeling fresh throughout busy days.';

    const candidates = productsGlobal.filter(product => product.id && product.imageUrl);
    const selected = (lookbookConfig?.hotspots || []).map(spot =>
        candidates.find(product => String(product.id) === String(spot.product_id ?? spot.productId))
    ).filter(Boolean);
    const curatedLooks = [...new Set([...selected, ...candidates])].slice(0, 2).map(product => ({
        ...product, image: getOptimizedImageUrl(product.imageUrl),
        link: `/product/${encodeURIComponent(product.id)}/kurti`
    }));
    const [activeId, setActiveId] = useState(null);
    const [showPopover, setShowPopover] = useState(true);
    const activeLook = curatedLooks.find(item => item.id === activeId) || curatedLooks[0];
    if (!activeLook) return null;

    return (
        <section className="lookbook-section" id="shop-the-look-section" aria-label="Curated Lookbook">
            <div className="lookbook-container">
                {/* Left: Editorial Photo for Current Look with its exact Hotspot Pin */}
                <div className="lookbook-photo-wrap">
                    <img 
                        src={activeLook.image} 
                        alt={`Editorial Lookbook - ${activeLook?.name || title}`} 
                        className="lookbook-cover-img"
                        loading="lazy" 
                        decoding="async"
                    />

                    {/* Single Accurate Hotspot Pin on the active kurti */}
                    {activeLook && (
                        <button
                            className="hotspot-pin active"
                            style={{ top: '55%', left: '51%' }}
                            onClick={() => setShowPopover(prev => !prev)}
                            aria-label={`View ${activeLook.name}`}
                        >
                            <Plus size={16} />
                        </button>
                    )}

                    {/* Floating Bottom Card Preview for Active Kurti */}
                    {activeLook && showPopover && (
                        <div className="hotspot-popover" role="dialog" aria-label={`Preview ${activeLook.name}`}>
                            <div className="popover-content-left">
                                <img 
                                    src={activeLook.image} 
                                    alt={activeLook.name} 
                                    className="popover-img" 
                                />
                                <div className="popover-info">
                                    <h4 title={activeLook.name}>{activeLook.name}</h4>
                                    <div className="popover-price">₹{Number(activeLook.price).toLocaleString('en-IN')}</div>
                                    <span className="popover-meta">
                                        {[activeLook.fabric, activeLook.category].filter(Boolean).join(' · ')}
                                    </span>
                                </div>
                            </div>

                            <div className="popover-actions">
                                <Link to={activeLook.link} className="btn-popover-shop">
                                    <ShoppingBag size={14} /> Shop
                                </Link>
                                <button 
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setShowPopover(false);
                                    }}
                                    className="popover-close-btn"
                                    aria-label="Dismiss preview"
                                >
                                    <X size={16} />
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                {/* Right: Lookbook Story & Curated Switcher */}
                <div className="lookbook-details">
                    <span className="lookbook-tag">
                        <Sparkles size={13} style={{ display: 'inline', marginRight: '5px' }} />
                        {tag}
                    </span>
                    <h2 className="lookbook-title">{title}</h2>
                    <p className="lookbook-desc">{desc}</p>

                    <div className="lookbook-items-list">
                        {curatedLooks.map(item => {
                            const isCurrent = activeLook && activeLook.id === item.id;
                            return (
                                <div 
                                    key={item.id} 
                                    className={`lookbook-item-row ${isCurrent ? 'active' : ''}`}
                                    onClick={() => {
                                        setActiveId(item.id);
                                        setShowPopover(true);
                                    }}
                                    tabIndex={0}
                                    role="button"
                                    aria-label={`Select ${item.name}`}
                                >
                                    <img src={item.image} alt={item.name} />
                                    <div className="lookbook-item-meta">
                                        <h5>{item.name}</h5>
                                        <span>{[item.fabric, item.category].filter(Boolean).join(' · ')}</span>
                                    </div>
                                    <div className="lookbook-item-price-col">
                                        <div className="lookbook-item-price">₹{Number(item.price).toLocaleString('en-IN')}</div>
                                        <span className="lookbook-item-view-link">
                                            {isCurrent ? 'Showing Look ✓' : 'Switch Look →'}
                                        </span>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    <Link to="/shop" className="btn-hero-primary">
                        Shop The Collection
                        <ArrowRight size={16} />
                    </Link>
                </div>
            </div>
        </section>
    );
};

export default ShopTheLook;
