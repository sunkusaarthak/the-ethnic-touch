import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Cookie, X } from 'lucide-react';
import { useCookieChoice, saveCookieChoice } from '../utils/cookieChoice';
import PromotionalEmailPreference from './PromotionalEmailPreference';
import './StorePreferences.css';

const visitKey = 'store-visit-count';
const inactivity = 30 * 60 * 1000;
const excludedRoute = /^\/(auth|complete-profile|checkout|checkout-success|admin)(\/|$)/;
const accountSetupRoute = /^\/(auth|complete-profile)(\/|$)/;
const browseRoute = /^\/(?:$|shop(?:\/|$)|product(?:\/|$)|wishlist(?:\/|$)|drop(?:\/|$))/;

function recordVisit(path, uid) {
    const now = Date.now();
    try {
        const previous = JSON.parse(localStorage.getItem(visitKey)) || {};
        const newVisit = !previous.last || now - previous.last >= inactivity;
        const visit = {
            count: (previous.count || 0) + Number(newVisit),
            last: now,
            skipped: accountSetupRoute.test(path) || (!newVisit && previous.skipped === true),
        };
        localStorage.setItem(visitKey, JSON.stringify(visit));
        return Boolean(uid && visit.count >= 3 && !visit.skipped && !localStorage.getItem('store-offer-choice:' + uid));
    } catch {
        return false;
    }
}

export default function StorePreferences({ user }) {
    const { pathname } = useLocation();
    const choice = useCookieChoice();
    const [settings, setSettings] = useState(false);
    const [eligibleUser, setEligibleUser] = useState(null);
    const shownUsers = useRef(new Set());
    const uid = user?.emailVerified ? user.uid : null;
    const browsing = browseRoute.test(pathname);

    useEffect(() => {
        const open = () => setSettings(true);
        window.addEventListener('store-cookie-settings', open);
        return () => window.removeEventListener('store-cookie-settings', open);
    }, []);

    useEffect(() => {
        if (choice !== 'optional') return;
        const update = () => {
            if (document.visibilityState !== 'hidden') {
                const eligible = recordVisit(pathname, uid);
                setEligibleUser(previous => {
                    if (eligible && !shownUsers.current.has(uid)) return uid;
                    return previous === uid && shownUsers.current.has(uid) && browsing ? uid : null;
                });
            }
        };
        update();
        document.addEventListener('visibilitychange', update);
        return () => document.removeEventListener('visibilitychange', update);
    }, [choice, pathname, uid, browsing]);

    function select(choice) {
        saveCookieChoice(choice);
        setSettings(false);
    }

    const rememberOffer = useCallback(() => {
        shownUsers.current.add(uid);
        try { localStorage.setItem('store-offer-choice:' + uid, 'seen'); } catch { /* Remember it for this page. */ }
    }, [uid]);

    if (excludedRoute.test(pathname) && !settings) return null;
    if (settings || (!choice && browsing)) return <aside className="store-preferences cookie-preferences" aria-labelledby="cookie-heading">
        <div className="cookie-preferences__header">
            <span className="cookie-preferences__icon"><Cookie size={19} strokeWidth={1.6} aria-hidden="true" /></span>
            <h2 id="cookie-heading">Cookie preferences</h2>
            {settings && choice && <button type="button" className="cookie-preferences__close"
                aria-label="Close cookie settings" onClick={() => setSettings(false)}><X size={18} aria-hidden="true" /></button>}
        </div>
        <p>Essential cookies keep sign-in and your bag working. Optional cookies enable Instagram reels and help us time occasional prompts.</p>
        <div className="store-preferences__actions cookie-preferences__actions">
            <button type="button" aria-pressed={choice === 'essential'} onClick={() => select('essential')}>Essential only</button>
            <button type="button" aria-pressed={choice === 'optional'} onClick={() => select('optional')}>Allow optional cookies</button>
        </div>
        <Link className="cookie-preferences__privacy" to="/privacy-policy" onClick={() => setSettings(false)}>Privacy policy</Link>
    </aside>;

    if (choice === 'optional' && browsing && uid && eligibleUser === uid) {
        return <PromotionalEmailPreference key={uid} user={user}
            onShown={rememberOffer} onDismiss={() => setEligibleUser(null)} prompt />;
    }
    return null;
}
