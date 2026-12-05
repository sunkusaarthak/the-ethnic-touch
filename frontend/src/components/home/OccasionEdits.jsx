import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { API_BASE_URL } from '../../data/config';
import ImageWithSkeleton from '../ImageWithSkeleton';

const edits = [
    { title: 'Office Cotton', description: 'Breathable cotton for workdays.', matches: /work|office/, cotton: true },
    { title: 'Weekend Prints', description: 'Easy printed kurtis for slow weekends.', matches: /casual|weekend|daily|everyday/, print: true },
];

export default function OccasionEdits({ products = [], showDrop = true }) {
    const [drop, setDrop] = useState(null);
    useEffect(() => {
        if (!showDrop) return;
        const controller = new AbortController();
        fetch(`${API_BASE_URL}/api/drops`, { signal: controller.signal })
            .then(res => res.ok ? res.json() : [])
            .then(drops => setDrop(drops[0] || null))
            .catch(() => {});
        return () => controller.abort();
    }, [showDrop]);

    const cards = edits.flatMap(edit => {
        const eligible = products.filter(p => (p.isPreorder || (p.stock > 0 && (!Object.keys(p.sizesStock || {}).length || Object.values(p.sizesStock).some(stock => stock > 0)))) && edit.matches.test((p.occasion || '').toLowerCase()) &&
            (!edit.cotton || /cotton/i.test(p.fabric || '')) && (!edit.print || /print/i.test(p.pattern || p.name || '')));
        if (eligible.length < 2) return [];
        const filters = new URLSearchParams({ occasions: [...new Set(eligible.map(p => p.occasion))].join(',') });
        if (edit.cotton) filters.set('fabric', [...new Set(eligible.map(p => p.fabric))].join(','));
        if (edit.print && eligible.every(p => p.pattern)) filters.set('patterns', [...new Set(eligible.map(p => p.pattern))].join(','));
        return [{ ...edit, product: eligible[0], filters }];
    });

    if (!cards.length && !(showDrop && drop)) return null;
    return <section className="showcase-section occasion-edits" aria-label="Shop by occasion">
        {cards.length > 0 && <>
            <header className="showcase-header">
                <h2 className="showcase-title">Find a kurthi for your plans</h2>
            </header>
            <div className="occasion-edits-grid">{cards.map(({ title, description, product, filters }) =>
                <Link key={title} className="lookbook-item-row occasion-edit-card" to={`/shop?${filters}`}>
                    <div className="occasion-edit-photo">
                        <ImageWithSkeleton src={product.imageUrl} alt="" />
                    </div>
                    <div className="occasion-edit-copy">
                        <h3>{title}</h3>
                        <p>{description}</p>
                    </div>
                    <ArrowRight className="occasion-edit-arrow" size={18} aria-hidden="true" />
                </Link>)}</div>
        </>}
        {showDrop && drop && <div className="occasion-drop">
            <Link className="showcase-tab-btn" to={`/drop/${encodeURIComponent(drop.slug)}`}>
                {drop.title} <ArrowRight size={15} aria-hidden="true" />
            </Link>
        </div>}
    </section>;
}
