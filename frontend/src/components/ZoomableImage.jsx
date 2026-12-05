import React, { useState, useEffect, useRef, useCallback } from 'react';
import ReactDOM from 'react-dom';
import { X, ZoomIn, ZoomOut, RotateCcw, ChevronLeft, ChevronRight } from 'lucide-react';
import ImageWithSkeleton from './ImageWithSkeleton';
import { getOptimizedImageUrl } from '../utils/imageHelper';

const MIN_SCALE = 1;
const MAX_SCALE = 4;

const clampScale = (value) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(value.toFixed(2))));

const ZoomableImage = ({
    src,
    zoomSrc,
    slides = [],
    initialIndex = 0,
    alt,
    className,
    style,
}) => {
    const resolvedSrc = getOptimizedImageUrl(src);
    const resolvedSlides = (slides && slides.length > 0 ? slides : [zoomSrc || resolvedSrc]).map(getOptimizedImageUrl);

    const [isHovered, setIsHovered] = useState(false);
    const [position, setPosition] = useState({ x: '50%', y: '50%' });
    const [isMobile, setIsMobile] = useState(false);

    const [lightboxOpen, setLightboxOpen] = useState(false);
    const [activeSlide, setActiveSlide] = useState(initialIndex);
    const [scale, setScale] = useState(1);
    const [offset, setOffset] = useState({ x: 0, y: 0 });
    const [isDragging, setIsDragging] = useState(false);

    const pointerDragRef = useRef({ active: false, startX: 0, startY: 0, originX: 0, originY: 0, moved: false });
    const touchRef = useRef({ mode: null, startDist: 0, startScale: 1, startX: 0, startY: 0, originX: 0, originY: 0, lastTap: 0 });
    const viewportRef = useRef(null);

    useEffect(() => {
        const checkMobile = () => setIsMobile(window.innerWidth <= 768);
        checkMobile();
        window.addEventListener('resize', checkMobile);
        return () => window.removeEventListener('resize', checkMobile);
    }, []);

    const resetTransform = useCallback(() => {
        setScale(1);
        setOffset({ x: 0, y: 0 });
    }, []);

    const openLightbox = () => {
        setActiveSlide(Math.min(Math.max(initialIndex, 0), resolvedSlides.length - 1));
        resetTransform();
        setLightboxOpen(true);
    };

    const closeLightbox = useCallback(() => {
        setLightboxOpen(false);
        resetTransform();
    }, [resetTransform]);

    const goToSlide = useCallback((delta) => {
        if (resolvedSlides.length <= 1) return;
        setActiveSlide(prev => (prev + delta + resolvedSlides.length) % resolvedSlides.length);
        resetTransform();
    }, [resolvedSlides.length, resetTransform]);

    useEffect(() => {
        if (!lightboxOpen) return;
        const onKeyDown = (e) => {
            if (e.key === 'Escape') closeLightbox();
            if (e.key === 'ArrowLeft') goToSlide(-1);
            if (e.key === 'ArrowRight') goToSlide(1);
            if (e.key === '+' || e.key === '=') setScale(s => clampScale(s + 0.4));
            if (e.key === '-') {
                setScale(s => {
                    const next = clampScale(s - 0.4);
                    if (next === 1) setOffset({ x: 0, y: 0 });
                    return next;
                });
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [lightboxOpen, closeLightbox, goToSlide]);

    const handleMouseMove = (e) => {
        if (isMobile) return;
        const { left, top, width, height } = e.currentTarget.getBoundingClientRect();
        const x = ((e.pageX - left - window.scrollX) / width) * 100;
        const y = ((e.pageY - top - window.scrollY) / height) * 100;
        setPosition({ x: `${x}%`, y: `${y}%` });
    };

    const handleWheel = (e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.25 : -0.25;
        setScale(prev => {
            const next = clampScale(prev + delta);
            if (next === 1) setOffset({ x: 0, y: 0 });
            return next;
        });
    };

    const handlePointerDown = (e) => {
        if (e.pointerType === 'touch' || scale <= 1) return;
        pointerDragRef.current = {
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            originX: offset.x,
            originY: offset.y,
            moved: false,
        };
        setIsDragging(true);
        e.currentTarget.setPointerCapture?.(e.pointerId);
    };

    const handlePointerMove = (e) => {
        const drag = pointerDragRef.current;
        if (!drag.active) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
        setOffset({ x: drag.originX + dx, y: drag.originY + dy });
    };

    const handlePointerUp = () => {
        pointerDragRef.current.active = false;
        setIsDragging(false);
    };

    const handleDoubleClick = (e) => {
        if (pointerDragRef.current.moved) return;
        if (scale > 1.05) {
            resetTransform();
            return;
        }
        const rect = viewportRef.current?.getBoundingClientRect();
        if (rect) {
            const dx = (rect.left + rect.width / 2 - e.clientX) * 0.6;
            const dy = (rect.top + rect.height / 2 - e.clientY) * 0.6;
            setOffset({ x: dx, y: dy });
        }
        setScale(2.2);
    };

    const getTouchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const handleTouchStart = (e) => {
        if (e.touches.length === 2) {
            touchRef.current = {
                ...touchRef.current,
                mode: 'pinch',
                startDist: getTouchDist(e.touches[0], e.touches[1]),
                startScale: scale,
            };
        } else if (e.touches.length === 1) {
            const now = Date.now();
            if (now - touchRef.current.lastTap < 280) {
                touchRef.current.lastTap = 0;
                if (scale > 1.05) {
                    resetTransform();
                } else {
                    setScale(2.2);
                }
                return;
            }
            touchRef.current = {
                ...touchRef.current,
                mode: scale > 1 ? 'pan' : null,
                lastTap: now,
                startX: e.touches[0].clientX,
                startY: e.touches[0].clientY,
                originX: offset.x,
                originY: offset.y,
            };
        }
    };

    const handleTouchMove = (e) => {
        if (touchRef.current.mode === 'pinch' && e.touches.length === 2) {
            const dist = getTouchDist(e.touches[0], e.touches[1]);
            if (touchRef.current.startDist > 0) {
                const next = clampScale(touchRef.current.startScale * (dist / touchRef.current.startDist));
                setScale(next);
                if (next === 1) setOffset({ x: 0, y: 0 });
            }
        } else if (touchRef.current.mode === 'pan' && e.touches.length === 1 && scale > 1) {
            const dx = e.touches[0].clientX - touchRef.current.startX;
            const dy = e.touches[0].clientY - touchRef.current.startY;
            setOffset({ x: touchRef.current.originX + dx, y: touchRef.current.originY + dy });
        }
    };

    const handleTouchEnd = (e) => {
        if (e.touches.length === 0) {
            touchRef.current.mode = null;
        }
    };

    const activeZoomSrc = resolvedSlides[activeSlide] || getOptimizedImageUrl(zoomSrc || resolvedSrc);

    return (
        <>
            <div
                className={className}
                style={{ ...style, position: 'relative', overflow: 'hidden', cursor: 'zoom-in' }}
                onMouseMove={handleMouseMove}
                onMouseEnter={() => { if (!isMobile) setIsHovered(true); }}
                onMouseLeave={() => { if (!isMobile) setIsHovered(false); }}
                onClick={openLightbox}
                role="button"
                tabIndex={0}
                aria-label={`Open full zoom view for ${alt || 'product image'}`}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openLightbox();
                    }
                }}
            >
                <ImageWithSkeleton
                    src={src}
                    alt={alt}
                    style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'contain',
                        opacity: isHovered && !isMobile ? 0 : 1,
                        transition: 'opacity 0.2s',
                    }}
                />

                {isHovered && !isMobile && (
                    <div
                        style={{
                            position: 'absolute',
                            inset: 0,
                            backgroundImage: `url(${resolvedSlides[initialIndex] || resolvedSrc})`,
                            backgroundPosition: `${position.x} ${position.y}`,
                            backgroundSize: '250%',
                            backgroundRepeat: 'no-repeat',
                            pointerEvents: 'none',
                        }}
                    />
                )}

                {!lightboxOpen && (
                    <div
                        aria-hidden="true"
                        style={{
                            position: 'absolute',
                            bottom: '14px',
                            right: '14px',
                            width: '36px',
                            height: '36px',
                            backgroundColor: 'rgba(255, 255, 255, 0.94)',
                            border: '1px solid rgba(143, 94, 54, 0.25)',
                            borderRadius: '50%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            boxShadow: '0 2px 10px rgba(0,0,0,0.14)',
                            pointerEvents: 'none',
                            zIndex: 2,
                            color: '#4A4540',
                        }}
                    >
                        <ZoomIn size={17} />
                    </div>
                )}
            </div>

            {lightboxOpen && ReactDOM.createPortal(
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Product image zoom viewer"
                    style={{
                        position: 'fixed',
                        inset: 0,
                        backgroundColor: 'rgba(24, 21, 18, 0.94)',
                        zIndex: 9999999,
                        display: 'flex',
                        flexDirection: 'column',
                        touchAction: 'none',
                        userSelect: 'none',
                    }}
                >
                    <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.75rem',
                        padding: '0.75rem 1rem',
                        color: '#FFF',
                        borderBottom: '1px solid rgba(255,255,255,0.12)',
                    }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                            <button
                                type="button"
                                aria-label="Zoom out"
                                onClick={() => {
                                    setScale(s => {
                                        const next = clampScale(s - 0.5);
                                        if (next === 1) setOffset({ x: 0, y: 0 });
                                        return next;
                                    });
                                }}
                                disabled={scale <= MIN_SCALE}
                                style={{
                                    width: '40px',
                                    height: '40px',
                                    borderRadius: '50%',
                                    border: '1px solid rgba(255,255,255,0.28)',
                                    background: 'rgba(255,255,255,0.1)',
                                    color: '#FFF',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: scale <= MIN_SCALE ? 'not-allowed' : 'pointer',
                                    opacity: scale <= MIN_SCALE ? 0.45 : 1,
                                }}
                            >
                                <ZoomOut size={18} />
                            </button>
                            <span style={{ minWidth: '48px', textAlign: 'center', fontSize: '0.85rem', fontWeight: 600 }}>
                                {Math.round(scale * 100)}%
                            </span>
                            <button
                                type="button"
                                aria-label="Zoom in"
                                onClick={() => setScale(s => clampScale(s + 0.5))}
                                disabled={scale >= MAX_SCALE}
                                style={{
                                    width: '40px',
                                    height: '40px',
                                    borderRadius: '50%',
                                    border: '1px solid rgba(255,255,255,0.28)',
                                    background: 'rgba(255,255,255,0.1)',
                                    color: '#FFF',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: scale >= MAX_SCALE ? 'not-allowed' : 'pointer',
                                    opacity: scale >= MAX_SCALE ? 0.45 : 1,
                                }}
                            >
                                <ZoomIn size={18} />
                            </button>
                            <button
                                type="button"
                                aria-label="Reset zoom"
                                onClick={resetTransform}
                                style={{
                                    height: '40px',
                                    padding: '0 0.8rem',
                                    borderRadius: '999px',
                                    border: '1px solid rgba(255,255,255,0.28)',
                                    background: 'rgba(255,255,255,0.1)',
                                    color: '#FFF',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '0.35rem',
                                    fontSize: '0.8rem',
                                    cursor: 'pointer',
                                }}
                            >
                                <RotateCcw size={14} />
                                <span>Reset</span>
                            </button>
                        </div>

                        <button
                            type="button"
                            onClick={closeLightbox}
                            aria-label="Close zoom viewer"
                            style={{
                                width: '44px',
                                height: '44px',
                                borderRadius: '50%',
                                border: '1px solid rgba(255,255,255,0.35)',
                                background: '#1E1A17',
                                color: '#FFF',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                            }}
                        >
                            <X size={20} />
                        </button>
                    </div>

                    <div
                        ref={viewportRef}
                        onWheel={handleWheel}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerUp}
                        onDoubleClick={handleDoubleClick}
                        onTouchStart={handleTouchStart}
                        onTouchMove={handleTouchMove}
                        onTouchEnd={handleTouchEnd}
                        style={{
                            position: 'relative',
                            flex: 1,
                            overflow: 'hidden',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'zoom-in',
                        }}
                    >
                        <img
                            src={activeZoomSrc}
                            alt={alt}
                            draggable={false}
                            style={{
                                maxWidth: '94vw',
                                maxHeight: '78vh',
                                objectFit: 'contain',
                                transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
                                transformOrigin: 'center center',
                                transition: isDragging || touchRef.current.mode ? 'none' : 'transform 0.16s ease-out',
                                borderRadius: '4px',
                            }}
                        />

                        {resolvedSlides.length > 1 && (
                            <>
                                <button
                                    type="button"
                                    aria-label="Previous zoomed image"
                                    onClick={(e) => { e.stopPropagation(); goToSlide(-1); }}
                                    style={{
                                        position: 'absolute',
                                        left: '14px',
                                        top: '50%',
                                        transform: 'translateY(-50%)',
                                        width: '44px',
                                        height: '44px',
                                        borderRadius: '50%',
                                        border: '1px solid rgba(255,255,255,0.3)',
                                        background: 'rgba(24,21,18,0.75)',
                                        color: '#FFF',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        cursor: 'pointer',
                                    }}
                                >
                                    <ChevronLeft size={22} />
                                </button>
                                <button
                                    type="button"
                                    aria-label="Next zoomed image"
                                    onClick={(e) => { e.stopPropagation(); goToSlide(1); }}
                                    style={{
                                        position: 'absolute',
                                        right: '14px',
                                        top: '50%',
                                        transform: 'translateY(-50%)',
                                        width: '44px',
                                        height: '44px',
                                        borderRadius: '50%',
                                        border: '1px solid rgba(255,255,255,0.3)',
                                        background: 'rgba(24,21,18,0.75)',
                                        color: '#FFF',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        cursor: 'pointer',
                                    }}
                                >
                                    <ChevronRight size={22} />
                                </button>
                            </>
                        )}
                    </div>

                    <div style={{
                        textAlign: 'center',
                        padding: '0.6rem 1rem 0.9rem',
                        color: 'rgba(255,255,255,0.8)',
                        fontSize: '0.8rem',
                    }}>
                        {isMobile ? 'Pinch or double-tap to zoom · Drag to pan' : 'Scroll wheel or double-click to zoom · Drag to pan'}
                        {resolvedSlides.length > 1 ? ` · ${activeSlide + 1} / ${resolvedSlides.length}` : ''}
                    </div>
                </div>,
                document.body
            )}
        </>
    );
};

export default ZoomableImage;
