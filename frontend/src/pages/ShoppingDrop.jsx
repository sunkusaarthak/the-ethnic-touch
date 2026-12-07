import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import ShoppingAlert from '../components/ShoppingAlert';
import ImageWithSkeleton from '../components/ImageWithSkeleton';
import ProductSkeletonGrid from '../components/ProductSkeletonGrid';
import { DropPageSkeleton } from '../components/LoadingSkeletons';
import { API_BASE_URL } from '../data/config';
import { saleProduct, useSale } from '../context/SaleContext';
import { createProductSlug } from '../utils/slugHelper';
import '../components/ProductBuyingGuide.css';

const launchFormat = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
});

export default function ShoppingDrop({ authUser }) {
    const { slug } = useParams();
    const [data, setData] = useState(null);
    const [now, setNow] = useState(0);
    const [error, setError] = useState('');
    const { sale } = useSale();

    useEffect(() => {
        const controller = new AbortController();
        setData(null);
        setError('');
        let offset = 0;
        async function load() {
            try {
                const response = await fetch(`${API_BASE_URL}/api/drops/${encodeURIComponent(slug)}`, { signal: controller.signal });
                if (response.status === 404) throw new Error('This drop is unavailable.');
                if (!response.ok) throw new Error('Could not load this drop. Refresh to try again.');
                const { drop, now: serverNow } = await response.json();
                offset = Date.parse(serverNow) - Date.now();
                if (!controller.signal.aborted) {
                    setNow(Date.now() + offset);
                    setData({ drop });
                }

            } catch (err) {
                if (!controller.signal.aborted) setError(err.message);
            }
        }
        load();
        const timer = setInterval(() => setNow(Date.now() + offset), 1000);
        return () => { controller.abort(); clearInterval(timer); };
    }, [slug]);

    const drop = data?.drop;
    const remaining = drop ? Math.ceil((Date.parse(drop.startsAt) - now) / 1000) : 0;
    const ended = drop && now >= Date.parse(drop.endsAt);
    const isLive = Boolean(drop && remaining <= 0 && !ended);
    const [products, setProducts] = useState(null);
    const [productError, setProductError] = useState('');
    useEffect(() => {
        setProducts(null);
        setProductError('');
        if (!isLive) return;
        const controller = new AbortController();
        const loadProducts = async () => {
            try {
                const results = await Promise.all(drop.productIds.map(async id => {
                    const result = await fetch(`${API_BASE_URL}/api/products/${encodeURIComponent(id)}`, { signal: controller.signal, cache: 'no-store' });
                    if (result.status === 404) return null;
                    if (!result.ok) throw new Error();
                    return result.json();
                }));
                if (!controller.signal.aborted) {
                    setProducts(results.filter(Boolean));
                    setProductError('');
                }
            } catch {
                if (!controller.signal.aborted) setProductError('Could not load the full drop. Refresh to try again.');
            }
        };
        loadProducts();
        return () => controller.abort();
    }, [drop, isLive]);
    const available = products?.filter(product => product.isPreorder || (Number(product.stock) > 0 &&
        (!Object.keys(product.sizesStock || {}).length || Object.values(product.sizesStock).some(stock => stock > 0))));

    return <main className="shopping-edit">
        <Link to="/shop" className="site-back-link">
            <ArrowLeft size={16} aria-hidden="true" /> Back to Shop
        </Link>
        {(error || productError) && <p role="alert">{error || productError}</p>}
        {!drop && !error && <DropPageSkeleton />}
        {drop && <>
            <h1>{drop.title}</h1>
            {remaining > 0 && <>
                <p>Opens {launchFormat.format(new Date(drop.startsAt))} IST</p>
                <p role="timer" aria-label="Time until launch">{Math.floor(remaining / 86400)}d {Math.floor((remaining % 86400) / 3600)}h {Math.floor((remaining % 3600) / 60)}m {remaining % 60}s</p>
                <ShoppingAlert key={drop.slug} authUser={authUser} drop={drop.slug} />
            </>}
            {ended && <p>This drop has ended. <Link to="/shop">Explore the current collection.</Link></p>}
            {isLive && !error && !productError && (!available ? (
                <div role="status" aria-label="Loading styles">
                    <span className="sr-only">Loading styles…</span>
                    <ProductSkeletonGrid count={4} />
                </div>
            ) : available.length === 0 ? <p>No styles from this drop are currently available.</p> :
                <div className="shopping-edit__grid">{available.map(raw => {
                    const product = saleProduct(raw, sale);
                    return <Link key={product.id} to={`/product/${encodeURIComponent(product.id)}/${createProductSlug(product.name)}`}>
                        <ImageWithSkeleton src={product.imageUrl} alt={product.name} />
                        <strong>{product.name}</strong>
                        <span>₹{product.price}{product.isPreorder ? ' · Preorder' : ''}</span>
                    </Link>;
                })}</div>)}
        </>}
    </main>;
}
