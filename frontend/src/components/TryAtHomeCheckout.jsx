import { useEffect, useState } from 'react';
import { apiClient } from '../utils/apiClient';
import './tryAtHome.css';

const termsVersion = 'try-at-home-v1';
const variantKey = ({ productId, colour, size }) => JSON.stringify([productId, colour, size]);
const lineKey = ({ productId, size }) => JSON.stringify([productId, size]);
const money = paise => (paise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });

export function useTryAtHomeCheckout({ uid, activeAddress, cart, canDeliver }) {
    const [loaded, setLoaded] = useState(null);
    const [check, setCheck] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const address = activeAddress && {
        addressLine: activeAddress.addressLine,
        city: activeAddress.city,
        state: activeAddress.state,
        zipCode: activeAddress.zipCode
    };
    const addressKey = JSON.stringify(address);

    useEffect(() => {
        if (!uid) return;
        let current = true;
        (async () => {
            try {
                const settings = await apiClient.get('/api/try-at-home/settings');
                if (!settings.enabled) return;
                const [catalog, draft] = await Promise.all([
                    apiClient.get('/api/try-at-home/catalog'),
                    apiClient.get('/api/try-at-home/checkout')
                ]);
                if (current) setLoaded({ uid, settings, catalog, draft });
            } catch {
                // Ordinary checkout is available when Try at Home cannot be loaded.
            }
        })();
        return () => { current = false; };
    }, [uid]);

    const data = loaded?.uid === uid ? loaded : null;
    if (!data) return null;

    const { catalog, settings, draft } = data;
    const productIDs = new Set(catalog.map(variant => variant.productId));
    const lines = Array.from(new Map(cart
        .filter(item => productIDs.has(String(item.id)) && !item.isPreorder)
        .map(item => ({ productId: String(item.id), size: item.size || '', name: item.name }))
        .map(line => [lineKey(line), line])).values());
    const maximum = Math.min(settings.maxItems, lines.length * 2);
    const selected = draft.items || [];
    const eligible = canDeliver && check?.key === addressKey && check?.uid === uid && check?.eligible;
    const validLines = selected.every(item => lines.some(line => lineKey(line) === lineKey(item.mainLine)));
    const canSubmit = Boolean(draft.orderId || (eligible && validLines && selected.length <= maximum && draft.terms === termsVersion && !busy));

    async function checkAddress() {
        if (!address || !canDeliver) return;
        setBusy(true);
        setError('');
        setCheck(null);
        try {
            const reply = await apiClient.post('/api/try-at-home/eligibility', address);
            setCheck({ uid, key: addressKey, eligible: reply.eligible });
            if (!reply.eligible) setError('Try at Home is available within 15 km of Kajaguda Lake.');
        } catch (err) {
            setError(err.message || 'Could not verify this address for Try at Home.');
        } finally {
            setBusy(false);
        }
    }

    async function save(items, terms = '') {
        setBusy(true);
        setError('');
        try {
            const next = await apiClient.put('/api/try-at-home/checkout', {
                id: draft.id,
                version: draft.version,
                terms,
                items: items.map(({ mainLine, variant }) => ({ mainLine, variant })),
                lines: lines.map(({ productId, size }) => ({ productId, size }))
            });
            setLoaded(current => current?.uid === uid ? { ...current, draft: next } : current);
        } catch (err) {
            setError(err.message || 'Could not save Try at Home selections.');
            if (err.status === 409) {
                try {
                    const latest = await apiClient.get('/api/try-at-home/checkout');
                    setLoaded(current => current?.uid === uid ? { ...current, draft: latest } : current);
                } catch {
                    setError('Could not reload Try at Home selections. Refresh checkout and try again.');
                }
            }
        } finally {
            setBusy(false);
        }
    }

    return { address, busy, canDeliver, canSubmit, catalog, checkAddress, draft, eligible, error, lines, maximum, save, selected };
}

export default function TryAtHomeCheckout({ state }) {
    const [assignedLine, setAssignedLine] = useState('');
    if (!state) return null;
    const { address, busy, canDeliver, catalog, checkAddress, draft, eligible, error, lines, maximum, save, selected } = state;
    if (!maximum && !selected.length && !draft.orderId) return null;
    const activeLine = lines.find(line => lineKey(line) === assignedLine) || lines[0];
    const lineFull = selected.filter(item => lineKey(item.mainLine) === lineKey(activeLine || {})).length >= 2;
    const availableGroups = new Map();
    for (const item of catalog) {
        const group = JSON.stringify([item.productId, item.colour]);
        if (!availableGroups.has(group)) availableGroups.set(group, []);
        availableGroups.get(group).push(item);
    }

    return (
        <section className="try-at-home" aria-labelledby="try-at-home-title" data-testid="try-at-home-checkout">
            <h2 id="try-at-home-title">Try at Home</h2>
            {draft.orderId ? (
                <p>Your Try at Home checkout has already been submitted. Use the checkout button to resume it or view the order status.</p>
            ) : (
                <>
                    <p>Choose kurtis to try with your order. Pay a ₹79 service fee now and get ₹79 off once if you buy an item you tried. The fee is non-refundable.</p>
                    {!eligible && <button type="button" className="btn btn-outline" onClick={checkAddress} disabled={!address || !canDeliver || busy}>Check my delivery address</button>}
                    {!canDeliver && <p>Choose home delivery to use Try at Home.</p>}
                    {eligible && maximum > 0 && (
                        <>
                            <p aria-live="polite">{selected.length} of {maximum} selected · {Math.max(0, maximum - selected.length)} remaining</p>
                            {lines.length > 1 && (
                                <label>Apply selections to
                                    <select value={lineKey(activeLine)} onChange={event => setAssignedLine(event.target.value)}>
                                        {lines.map(line => <option key={lineKey(line)} value={lineKey(line)}>{line.name} {line.size}</option>)}
                                    </select>
                                </label>
                            )}
                            {lineFull && <p>This cart line already has two selections.</p>}
                            {selected.length >= maximum && <p>You’ve reached the Try at Home limit for this order.</p>}
                            <div className="try-at-home-catalog">
                                {[...availableGroups.values()].map(variants => {
                                    const item = variants[0];
                                    return (
                                        <article key={variantKey(item)} className="try-at-home-card">
                                            {item.imageUrl && <img src={item.imageUrl} alt="" loading="lazy" />}
                                            <div>
                                                <strong>{item.name}</strong>
                                                <p>{item.sku && <>{item.sku} · </>}{item.colour} · {money(item.pricePaise)}</p>
                                                <div className="try-at-home-sizes" aria-label={item.name + ' sizes'}>
                                                    {variants.map(variant => {
                                                        const alreadySelected = selected.some(choice => variantKey(choice.variant) === variantKey(variant));
                                                        const label = alreadySelected ? 'Selected' : variant.available < 1 ? 'Unavailable' : 'Add to Try at Home';
                                                        return <button key={variantKey(variant)} type="button"
                                                            aria-label={item.name + ', ' + variant.size + ' · ' + label}
                                                            disabled={busy || lineFull || selected.length >= maximum || alreadySelected || variant.available < 1}
                                                            onClick={() => save([...selected, {
                                                                mainLine: { productId: activeLine.productId, size: activeLine.size },
                                                                variant: { productId: variant.productId, colour: variant.colour, size: variant.size }
                                                            }])}>{variant.size}<span>{label}</span></button>;
                                                    })}
                                                </div>
                                            </div>
                                        </article>
                                    );
                                })}
                            </div>
                        </>
                    )}
                    {selected.length > 0 && (
                        <div className="try-at-home-summary">
                            <h3>Try at Home selections</h3>
                            <button type="button" className="btn btn-outline" disabled={busy} onClick={() => save([])}>Clear selections</button>
                            <ul>
                                {selected.map((choice, index) => (
                                    <li key={variantKey(choice.variant)}>
                                        <span>{catalog.find(item => variantKey(item) === variantKey(choice.variant))?.name || choice.variant.productId} · {choice.variant.colour} · {choice.variant.size} · {money(choice.pricePaise)}</span>
                                        <button type="button" disabled={busy} onClick={() => save(selected.filter((_, i) => i !== index))}>Remove</button>
                                    </li>
                                ))}
                            </ul>
                            <label className="try-at-home-consent">
                                <input type="checkbox" checked={draft.terms === termsVersion} disabled={!eligible || busy} onChange={event => save(selected, event.target.checked ? termsVersion : '')} />
                                <span>I agree to the ₹79 non-refundable fee. I have 48 hours after handover to buy or arrange return. One ₹79 deduction applies if I buy an item I tried.</span>
                            </label>
                        </div>
                    )}
                    {error && <p role="alert">{error}</p>}
                </>
            )}
        </section>
    );
}
