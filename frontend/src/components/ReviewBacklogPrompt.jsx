import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { X } from 'lucide-react';
import OrderRatingCard from './OrderRatingCard';
import './OrderRatingCard.css';

const EXCLUDED_PATHS = /^\/(auth|complete-profile|checkout|checkout-success|rate-orders|admin)(\/|$)/;

export default function ReviewBacklogPrompt({ authUser, reviewBacklog = [], onCompleted }) {
    const { pathname } = useLocation();
    const [activeOrder, setActiveOrder] = useState(null);

    const uid = authUser?.emailVerified ? authUser.uid : null;
    const newestPending = reviewBacklog[0] || null;

    useEffect(() => {
        if (!uid || !newestPending || EXCLUDED_PATHS.test(pathname)) {
            return;
        }
        try {
            const inlineSeenKey = `tet_seen_inline_rating_${newestPending.orderId}`;
            const promptedOnceKey = `tet_missed_prompt_shown_${uid}_${newestPending.orderId}`;
            if (sessionStorage.getItem(inlineSeenKey) === '1') {
                return;
            }
            if (localStorage.getItem(promptedOnceKey) === '1') {
                return;
            }
            setActiveOrder(newestPending);
        } catch {
            // Ignore storage errors when private mode blocks storage.
        }
    }, [uid, newestPending, pathname]);

    if (!activeOrder || !uid || EXCLUDED_PATHS.test(pathname)) {
        return null;
    }

    const markPromptHandled = (orderId) => {
        if (!uid || !orderId) return;
        try {
            localStorage.setItem(`tet_missed_prompt_shown_${uid}_${orderId}`, '1');
        } catch {
            // Ignore storage errors when private mode blocks storage.
        }
    };

    const close = () => {
        markPromptHandled(activeOrder.orderId);
        setActiveOrder(null);
    };

    return (
        <div className="review-prompt-backdrop" role="dialog" aria-modal="true" aria-label="Rate your order for a free spin">
            <div className="review-prompt-modal">
                <button
                    type="button"
                    className="review-prompt-close"
                    aria-label="Close rating prompt"
                    onClick={close}
                >
                    <X size={18} aria-hidden="true" />
                </button>
                <OrderRatingCard
                    order={activeOrder}
                    authUser={authUser}
                    showOrderMeta
                    dismissLabel="Later"
                    onDismiss={close}
                    onCompleted={(orderId, data) => {
                        markPromptHandled(orderId);
                        onCompleted?.(orderId, data);
                    }}
                />
            </div>
        </div>
    );
}
