import React, { useState, useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import confetti from 'canvas-confetti';
import { Gift, X, ArrowLeft, Loader2, Star } from 'lucide-react';
import { auth, API_BASE_URL } from '../data/config';
import { formatError } from '../utils/errors';
import CopyButton from '../components/CopyButton';
import './SpinWheel.css';

const spinResults = [
    { label: 'Free Kurthi', color: '#D4A373' }, // index 0
    { label: '5% OFF', color: '#FAEDCD' },     // index 1
    { label: '10% OFF', color: '#E9EDC9' },    // index 2
    { label: 'Better Luck Next Time', color: '#FEFAE0' }, // index 3
];

// Each slice points to a server result. Repeating a slice only changes the animation.
const wheelResults = [0, 1, 0, 2, 0, 3];
const sliceWidth = 360 / wheelResults.length;
const wheelColors = wheelResults.map((resultIndex, sliceIndex) =>
    `${spinResults[resultIndex].color} ${sliceIndex * sliceWidth}deg ${(sliceIndex + 1) * sliceWidth}deg`
).join(', ');

const isFreeKurthiCoupon = coupon => coupon?.code?.startsWith('SPIN-FREEKURTHI-');

const SpinWheel = ({ reviewBacklog = [] }) => {
    const navigate = useNavigate();
    const [isSpinning, setIsSpinning] = useState(false);
    const [result, setResult] = useState(null);
    const [rotation, setRotation] = useState(0);
    const [showModal, setShowModal] = useState(false);
    const [error, setError] = useState('');
    const [freeRewards, setFreeRewards] = useState(null);
    const [rewardsError, setRewardsError] = useState(false);
    const dialogRef = useRef(null);
    const spinTimer = useRef(null);

    const [config, setConfig] = useState(null);
    const [profile, setProfile] = useState(null);
    const [loadingConfig, setLoadingConfig] = useState(true);
    const canSpin = !isSpinning && profile?.availableSpins > 0;

    useEffect(() => {
        // Fetch config
        fetch(`${API_BASE_URL}/api/config/spin-wheel`)
            .then(res => res.json())
            .then(data => {
                setConfig(data);
                setLoadingConfig(false);
            })
            .catch(err => {
                console.error(err);
                setLoadingConfig(false);
            });

        let accountRequest;
        const getAccountData = (path, token, signal) => fetch(`${API_BASE_URL}${path}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal
        }).then(response => {
            if (!response.ok) throw new Error('Could not load account details.');
            return response.json();
        });

        const unsubscribe = auth.onAuthStateChanged(async user => {
            accountRequest?.abort();
            const request = new AbortController();
            accountRequest = request;
            setFreeRewards(null);
            setRewardsError(false);
            setProfile(null);
            setShowModal(false);
            setError(user ? '' : 'Please log in to spin the wheel.');
            if (!user) return;

            try {
                const token = await user.getIdToken();
                if (request.signal.aborted) return;
                const [profileResult, couponResult] = await Promise.allSettled([
                    getAccountData('/api/profile/me', token, request.signal),
                    getAccountData('/api/profile/coupons', token, request.signal)
                ]);
                if (request.signal.aborted) return;
                if (profileResult.status === 'fulfilled') setProfile(profileResult.value);
                else setError('Could not load your spin balance. Refresh to try again.');
                if (couponResult.status === 'fulfilled' && Array.isArray(couponResult.value)) {
                    setFreeRewards(couponResult.value.filter(isFreeKurthiCoupon));
                } else {
                    setRewardsError(true);
                }
            } catch {
                if (!request.signal.aborted) setRewardsError(true);
            }
        });
        return () => {
            unsubscribe();
            accountRequest?.abort();
            clearTimeout(spinTimer.current);
        };
    }, []);

    useEffect(() => {
        if (showModal && !dialogRef.current?.open) dialogRef.current?.showModal();
    }, [showModal]);

    const handleSpin = async () => {
        if (isSpinning) return;
        const user = auth.currentUser;
        if (!user) {
            navigate('/auth', { state: { returnUrl: '/spin-and-win' } });
            return;
        }

        setIsSpinning(true);
        setError('');
        setResult(null);

        try {
            const token = await user.getIdToken();
            const res = await fetch(`${API_BASE_URL}/api/spin-wheel`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                }
            });

            if (!res.ok) {
                throw new Error('Failed to spin. Please try again later.');
            }

            const data = await res.json();
            const resultIndex = data.segmentIndex;
            if (!Number.isInteger(resultIndex) || !spinResults[resultIndex]) {
                throw new Error('The spin result could not be displayed.');
            }
            const matchingSlices = wheelResults.flatMap((value, sliceIndex) => value === resultIndex ? [sliceIndex] : []);
            const targetSlice = matchingSlices[Math.floor(Math.random() * matchingSlices.length)];
            const targetAngle = 360 - ((targetSlice + 0.5) * sliceWidth);
            // Keep the pointer away from the edge of the winning slice.
            const randomOffset = (Math.random() - 0.5) * (sliceWidth - 10);
            
            // Calculate absolute rotation so subsequent spins work correctly
            const currentSpins = Math.floor(rotation / 360);
            const baseRotation = (currentSpins + 5) * 360; // Add 5 full spins from current base
            
            const newRotation = baseRotation + targetAngle + randomOffset;
            setRotation(newRotation);

            // Wait for animation to finish (CSS transition is 4 seconds)
            spinTimer.current = setTimeout(() => {
                setIsSpinning(false);
                if (auth.currentUser?.uid !== user.uid) return;
                setResult(data);
                
                if (data.coupon) {
                    confetti({
                        particleCount: 150,
                        spread: 70,
                        origin: { y: 0.6 },
                        colors: ['#D4A373', '#FAEDCD', '#E9EDC9']
                    });
                }
                
                setProfile(current => current && {
                    ...current, availableSpins: Math.max(0, current.availableSpins - 1)
                });
                if (isFreeKurthiCoupon(data.coupon)) {
                    setFreeRewards(current => [data.coupon, ...(current || []).filter(coupon => coupon.code !== data.coupon.code)]);
                    setRewardsError(false);
                }

                setShowModal(true);
            }, 4000);

        } catch (err) {
            console.error(err);
            setError(formatError(err, 'An error occurred.'));
            setIsSpinning(false);
        }
    };

    return (
        <main className="spin-page">
            <div style={{width: '100%', maxWidth: '1200px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem'}}>
                <Link to="/" className="site-back-link" style={{ marginBottom: 0 }}>
                    <ArrowLeft size={16} aria-hidden="true" /> Back to Home
                </Link>
                {profile && (
                    <button
                        type="button"
                        className="spin-backlog-icon-btn"
                        onClick={() => navigate('/rate-orders')}
                        aria-label={reviewBacklog.length > 0 ? `Pending ratings for free spins (${reviewBacklog.length})` : 'Pending ratings for free spins'}
                        title={reviewBacklog.length > 0 ? `${reviewBacklog.length} order waiting for rating · Earn free spin` : 'Rate orders for free spins'}
                    >
                        <Star size={18} fill={reviewBacklog.length > 0 ? '#D4A373' : 'none'} aria-hidden="true" />
                        {reviewBacklog.length > 0 && (
                            <span className="spin-backlog-dot">{reviewBacklog.length}</span>
                        )}
                    </button>
                )}
            </div>

            <h1 style={{fontSize: '2.5rem', fontFamily: 'var(--font-heading)', color: 'var(--color-primary)', textAlign: 'center', marginBottom: '0.5rem'}}>Spin & Win!</h1>
            
            {loadingConfig ? (
                <div style={{textAlign: 'center', padding: '2rem'}}><Loader2 className="spinner" size={32} color="var(--color-primary)" /></div>
            ) : config && !config.enabled ? (
                <div style={{textAlign: 'center', padding: '3rem', backgroundColor: '#fff', borderRadius: '12px', boxShadow: '0 4px 15px rgba(0,0,0,0.05)', maxWidth: '500px', width: '100%', margin: '0 auto'}}>
                    <h2 style={{color: 'var(--color-text)', marginBottom: '1rem'}}>Currently Unavailable</h2>
                    <p style={{color: 'var(--color-text-light)'}}>The Spin & Win feature is taking a short break. Please check back later!</p>
                </div>
            ) : (
                <>
                    <p style={{color: 'var(--color-text-light)', textAlign: 'center', marginBottom: '1rem', maxWidth: '500px'}}>
                        Spin for a chance to win a free Kurthi or a discount.
                        The number and size of slices do not indicate the odds.
                    </p>
                    
                    {profile && (
                        <div style={{textAlign: 'center', marginBottom: '2.25rem', padding: '0.75rem 1.5rem', backgroundColor: '#FAEDCD', borderRadius: '50px', display: 'inline-block', fontWeight: 'bold', color: 'var(--color-primary)', border: '2px solid var(--color-primary)'}}>
                            Available Spins: {profile.availableSpins || 0}
                        </div>
                    )}

            {error && (
                <div style={{backgroundColor: '#ffebee', color: '#c62828', padding: '1rem', borderRadius: '8px', marginBottom: '2rem', display: 'flex', alignItems: 'center', gap: '1rem'}}>
                    <span>{error}</span>
                    {error.includes('log in') && (
                        <button onClick={() => navigate('/auth', { state: { returnUrl: '/spin-and-win' } })} style={{padding: '0.5rem 1rem', background: '#c62828', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer'}}>
                            Login Now
                        </button>
                    )}
                </div>
            )}

            <div className="spin-wheel-frame" aria-hidden="true">
                {/* The Pointer */}
                <div style={{
                    position: 'absolute',
                    top: '-20px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    width: '0',
                    height: '0',
                    borderLeft: '15px solid transparent',
                    borderRight: '15px solid transparent',
                    borderTop: '30px solid var(--color-primary)',
                    zIndex: 10,
                    filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.2))'
                }}></div>

                {/* The Wheel */}
                <div 
                    className="spin-wheel-disc"
                    style={{
                        width: '100%',
                        height: '100%',
                        borderRadius: '50%',
                        position: 'relative',
                        overflow: 'hidden',
                        transition: 'transform 4s cubic-bezier(0.17, 0.67, 0.12, 0.99)',
                        transform: `rotate(${rotation}deg)`,
                        boxShadow: '0 10px 30px rgba(0,0,0,0.15)',
                        border: '5px solid white',
                        background: 'conic-gradient(' + wheelColors + ')'
                    }}
                >
                    {wheelResults.map((resultIndex, index) => {
                        const segment = spinResults[resultIndex];
                        const angle = (index + 0.5) * sliceWidth;
                        return (
                            <div key={index} style={{
                                position: 'absolute',
                                top: '50%',
                                left: '50%',
                                transform: `translate(-50%, -50%) rotate(${angle}deg) translateY(-31cqw)`,
                                textAlign: 'center',
                                fontWeight: '700',
                                fontSize: 'clamp(0.68rem, 4cqw, 0.95rem)',
                                color: segment.color === '#D4A373' ? 'white' : 'var(--color-text)',
                                width: '29cqw',
                                textShadow: segment.color === '#D4A373' ? '0 1px 2px rgba(0,0,0,0.3)' : 'none',
                                lineHeight: '1.2'
                            }}>
                                <span className="spin-wheel-label" style={{ transform: `rotate(${-angle - rotation}deg)` }}>{segment.label}</span>
                            </div>
                        );
                    })}
                </div>
                
                {/* Center dot */}
                <div style={{
                    position: 'absolute',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    width: '30px',
                    height: '30px',
                    backgroundColor: 'white',
                    borderRadius: '50%',
                    boxShadow: '0 2px 5px rgba(0,0,0,0.2)',
                    zIndex: 5
                }}></div>
            </div>

            <button 
                onClick={handleSpin} 
                disabled={!canSpin}
                style={{
                    marginTop: '3rem',
                    padding: '1rem 3rem',
                    fontSize: '1.2rem',
                    fontWeight: '600',
                    backgroundColor: 'var(--color-primary)',
                    color: 'white',
                    border: 'none',
                    borderRadius: '50px',
                    cursor: canSpin ? 'pointer' : 'not-allowed',
                    boxShadow: '0 4px 15px rgba(212, 163, 115, 0.4)',
                    transition: 'transform 0.2s, box-shadow 0.2s',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    opacity: canSpin ? 1 : 0.7
                }}
            >
                {isSpinning ? (
                    <><Loader2 size={20} className="spinner" /> Spinning...</>
                ) : 'SPIN THE WHEEL'}
            </button>
            
            {profile && profile.availableSpins <= 0 && !error && !isSpinning && (
                <p style={{marginTop: '1rem', color: '#c62828', fontWeight: '500', textAlign: 'center'}}>
                    {reviewBacklog.length > 0 ? (
                        <>
                            You have 0 spins left.{' '}
                            <Link to="/rate-orders" style={{ color: '#8F5E36', textDecoration: 'underline', fontWeight: 600 }}>
                                Rate your orders to earn a free spin
                            </Link>
                            !
                        </>
                    ) : (
                        'You have 0 spins left. Place an order to earn more!'
                    )}
                </p>
            )}

            {(profile || freeRewards || rewardsError) && (
                <section className="spin-rewards" aria-labelledby="free-kurthi-rewards">
                    <h2 id="free-kurthi-rewards">My Free Kurthi Rewards</h2>
                    {rewardsError ? <p>Could not load your rewards. Refresh to try again.</p> :
                        !freeRewards ? <p role="status">Loading rewards…</p> :
                        freeRewards.length === 0 ? <p>You have no Free Kurthi coupons available.</p> :
                        <ul>
                            {freeRewards.map(coupon => (
                                <li key={coupon.code} className="spin-reward-code">
                                    <code>{coupon.code}</code>
                                    <CopyButton text={coupon.code} label="Copy code" />
                                </li>
                            ))}
                        </ul>
                    }
                </section>
            )}

            {showModal && result && (
                <dialog ref={dialogRef} className="spin-result" onClose={() => setShowModal(false)} aria-labelledby="spin-result-title">
                    <button type="button" className="spin-result-close" aria-label="Close result" onClick={() => dialogRef.current?.close()}>
                        <X size={22} aria-hidden="true" />
                    </button>
                    {result.coupon ? (
                        <>
                            <div className="spin-result-icon"><Gift size={32} aria-hidden="true" /></div>
                            <h2 id="spin-result-title">You won {spinResults[result.segmentIndex].label}!</h2>
                            <p>{result.coupon.code.includes('KURTHI')
                                ? 'Applies to one Kurthi in your cart.'
                                : 'Applies to your cart subtotal.'}</p>
                            <div className="spin-reward-code">
                                <code>{result.coupon.code}</code>
                                <CopyButton text={result.coupon.code} label="Copy code" />
                            </div>
                            <Link to="/shop" className="spin-result-cta">Shop now</Link>
                        </>
                    ) : (
                        <>
                            <h2 id="spin-result-title">Better luck next time</h2>
                            <p>Place an order to earn another spin.</p>
                            <button type="button" className="spin-result-cta" onClick={() => dialogRef.current?.close()}>Back to the wheel</button>
                        </>
                    )}
                </dialog>
            )}
            </>
            )}
        </main>
    );
};

export default SpinWheel;
