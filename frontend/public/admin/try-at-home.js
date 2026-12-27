function tryAtHomeAdminRequest(resource, method = 'GET', payload) {
    return fetchJsonSafe('/api/admin/try-at-home/' + resource, {
        method, headers: { ...getAuthHeader(), 'Content-Type': 'application/json' },
        body: payload ? JSON.stringify(payload) : undefined
    });
}

function tryAtHomeNode(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
}

const tryAtHomeMoney = paise => paise == null ? 'Cost data needed' : (paise / 100).toLocaleString('en-IN', {
    style: 'currency', currency: 'INR'
});

function tryAtHomeAdminField(form, label, name, props = {}) {
    const wrapper = tryAtHomeNode('label', label);
    const input = Object.assign(document.createElement('input'), { name }, props);
    wrapper.append(input);
    form.append(wrapper);
    return input;
}

function tryAtHomeAdminSubmit(form, label, submit) {
    const button = tryAtHomeNode('button', label, 'btn-primary');
    button.type = 'submit';
    form.append(button);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const status = document.getElementById('tryAtHomeAdminMessage');
        status.textContent = '';
        button.disabled = true;
        try {
            await submit();
            await loadTryAtHomeAdmin();
            status.textContent = 'Saved.';
        } catch (err) {
            status.textContent = err.message;
        } finally {
            button.disabled = false;
        }
    });
}

function tryAtHomeAdminSetup(container, settings, variants) {
    const config = tryAtHomeNode('form', '', 'try-at-home-admin-form');
    const enabled = tryAtHomeAdminField(config, 'Accept new Try at Home orders', 'enabled', { type: 'checkbox', checked: settings.enabled });
    const maximum = tryAtHomeAdminField(config, 'Maximum selections per order', 'maximum', { type: 'number', min: 1, max: 4, required: true, value: settings.maxItems });
    tryAtHomeAdminSubmit(config, 'Save settings', () => tryAtHomeAdminRequest('settings', 'PUT', {
        enabled: enabled.checked, maxItems: Number(maximum.value)
    }));
    container.append(tryAtHomeNode('h3', 'Settings'), config);

    const variantForm = tryAtHomeNode('form', '', 'try-at-home-admin-form');
    const product = tryAtHomeAdminField(variantForm, 'Product ID', 'product', { required: true });
    const colour = tryAtHomeAdminField(variantForm, 'Colour', 'colour', { required: true });
    const size = tryAtHomeAdminField(variantForm, 'Size', 'size', { required: true });
    const count = tryAtHomeAdminField(variantForm, 'Units to transfer into Try at Home', 'transfer', { type: 'number', value: 0, required: true });
    const eligible = tryAtHomeAdminField(variantForm, 'Eligible', 'eligible', { type: 'checkbox', checked: true });
    tryAtHomeAdminSubmit(variantForm, 'Save variant', () => tryAtHomeAdminRequest('variants', 'PUT', {
        productId: product.value.trim(), colour: colour.value.trim(), size: size.value.trim(),
        transfer: Number(count.value), enabled: eligible.checked
    }));
    const available = tryAtHomeNode('ul');
    variants.forEach(variant => {
        const row = tryAtHomeNode('li', [variant.name, variant.colour, variant.size, variant.available + ' available', variant.enabled ? 'Enabled' : 'Disabled'].join(' · '));
        const edit = tryAtHomeNode('button', 'Edit', 'btn-secondary');
        edit.type = 'button';
        edit.addEventListener('click', () => {
            product.value = variant.productId;
            colour.value = variant.colour;
            size.value = variant.size;
            count.value = 0;
            eligible.checked = variant.enabled;
            count.focus();
        });
        row.append(' ', edit);
        available.append(row);
    });
    container.append(tryAtHomeNode('h3', 'Variant eligibility and stock'), variantForm,
        tryAtHomeNode('p', 'Use a negative transfer to move available units back into storefront stock.'), available);
}

function tryAtHomeMapsLink(item) {
    if (item.shippingLat != null && item.shippingLng != null) {
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.shippingLat + ',' + item.shippingLng)}`;
    }
    const q = [item.shippingAddress, item.shippingCity, item.shippingState, item.shippingZipCode].filter(Boolean).join(', ');
    return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : '';
}

function tryAtHomeRoutePlanner(container) {
    const section = tryAtHomeNode('section', '', 'try-at-home-admin-order no-print');
    const head = tryAtHomeNode('div', '', 'try-at-home-card-head');
    head.append(tryAtHomeNode('h3', 'Route & Bag Planner'));
    head.append(tryAtHomeNode('span', 'From Kajaguda Store', 'try-at-home-pill'));
    section.append(head);

    const form = tryAtHomeNode('form', '', 'try-at-home-admin-form');
    const countInput = tryAtHomeAdminField(form, 'Stops', 'count', { type: 'number', min: 1, max: 50, value: 5, required: true });
    countInput.style.width = '100px';
    countInput.style.minWidth = '100px';
    const submitBtn = tryAtHomeNode('button', 'Plan Route & Bag', 'btn-primary');
    submitBtn.type = 'submit';
    form.append(submitBtn);

    const output = tryAtHomeNode('div');
    output.style.marginTop = '0.85rem';
    form.addEventListener('submit', async event => {
        event.preventDefault();
        submitBtn.disabled = true;
        output.replaceChildren(tryAtHomeNode('p', 'Optimizing route…'));
        try {
            const plan = await tryAtHomeAdminRequest('route?count=' + encodeURIComponent(countInput.value || 5));
            output.replaceChildren();
            if (!plan.stops || !plan.stops.length) {
                output.append(tryAtHomeNode('p', 'No open Try at Home deliveries with GPS pins found.'));
            } else {
                const topRow = tryAtHomeNode('div', '', 'try-at-home-card-head');
                topRow.append(tryAtHomeNode('strong', `${plan.stopCount} stops · ${plan.totalDistanceKm} km`));
                if (plan.mapsRouteUrl) {
                    const routeLink = tryAtHomeNode('a', 'Open Route in Maps ↗', 'try-at-home-map-link');
                    routeLink.href = plan.mapsRouteUrl;
                    routeLink.target = '_blank';
                    routeLink.rel = 'noopener noreferrer';
                    routeLink.style.marginTop = '0';
                    topRow.append(routeLink);
                }
                output.append(topRow);

                output.append(tryAtHomeNode('div', 'Bag Packing Summary', 'try-at-home-meta-label'));
                const bagGrid = tryAtHomeNode('div', '', 'try-at-home-bag-grid');
                (plan.bagSummary || []).forEach(b => {
                    const colourText = b.colour && b.colour.toLowerCase() !== 'standard' ? ` · ${b.colour}` : '';
                    bagGrid.append(tryAtHomeNode('span', `${b.name} · ${b.size}${colourText} × ${b.count}`, 'try-at-home-bag-chip'));
                });
                output.append(bagGrid);

                output.append(tryAtHomeNode('div', 'Stop Order', 'try-at-home-meta-label'));
                const stopsList = tryAtHomeNode('ol', '', 'try-at-home-stop-list');
                plan.stops.forEach(s => {
                    const li = tryAtHomeNode('li', '', 'try-at-home-stop-card');
                    li.append(tryAtHomeNode('div', String(s.stopNumber), 'try-at-home-stop-num'));
                    const body = tryAtHomeNode('div');
                    body.style.flex = '1';
                    body.append(tryAtHomeNode('strong', `${s.customerName || s.checkoutId} (+${s.distanceFromPrevKm} km)`));
                    if (s.address) body.append(tryAtHomeNode('div', s.address, 'try-at-home-item-meta'));
                    const itemStr = (s.items || []).map(it => `${it.name} (${it.size}) × ${it.count}`).join(', ');
                    if (itemStr) body.append(tryAtHomeNode('div', itemStr, 'try-at-home-item-meta'));
                    const links = tryAtHomeNode('div');
                    links.style.display = 'flex';
                    links.style.gap = '0.45rem';
                    links.style.flexWrap = 'wrap';
                    if (s.phone) {
                        const tel = tryAtHomeNode('a', s.phone, 'try-at-home-phone-link');
                        tel.href = `tel:${s.phone}`;
                        links.append(tel);
                    }
                    if (s.mapsUrl) {
                        const mapA = tryAtHomeNode('a', 'Maps ↗', 'try-at-home-map-link');
                        mapA.href = s.mapsUrl;
                        mapA.target = '_blank';
                        mapA.rel = 'noopener noreferrer';
                        links.append(mapA);
                    }
                    body.append(links);
                    li.append(body);
                    stopsList.append(li);
                });
                output.append(stopsList);
            }
            if ((plan.missingCoordinates || []).length) {
                const warn = tryAtHomeNode('p', `Missing GPS: ${plan.missingCoordinates.join(', ')}`);
                warn.style.fontSize = '0.78rem';
                warn.style.color = '#92400E';
                warn.style.marginTop = '0.6rem';
                output.append(warn);
            }
        } catch (err) {
            output.replaceChildren(tryAtHomeNode('p', err.message));
        } finally {
            submitBtn.disabled = false;
        }
    });

    section.append(form, output);
    container.append(section);
}

function tryAtHomeAdminQueue(container, items, isAdmin, filter) {
    const groups = new Map();
    items.forEach(item => {
        const key = item.orderId || item.checkoutId || 'unknown';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    });
    const toolbar = tryAtHomeNode('div', '', 'try-at-home-toolbar no-print');
    toolbar.append(tryAtHomeNode('h3', 'Deliveries & Packing'));
    const packing = tryAtHomeNode('button', 'Print packing list', 'btn-secondary no-print');
    packing.type = 'button';
    packing.disabled = !filter || !items.length;
    packing.addEventListener('click', () => {
        document.body.classList.add('printing-try-at-home');
        try { window.print(); } finally { document.body.classList.remove('printing-try-at-home'); }
    });
    toolbar.append(packing);
    container.append(toolbar);
    if (!items.length) container.append(tryAtHomeNode('p', 'No Try at Home items found.'));

    const printable = tryAtHomeNode('div', '', 'try-at-home-packing');
    for (const [groupId, selections] of groups) {
        const first = selections[0];
        const isStandalone = first.requestType === 'STANDALONE' || !first.orderId;
        const panel = tryAtHomeNode('article', '', 'try-at-home-admin-order');

        const head = tryAtHomeNode('div', '', 'try-at-home-card-head');
        head.append(tryAtHomeNode('h4', `#${groupId}`));
        const badges = tryAtHomeNode('div', '', 'try-at-home-badges');
        if (isStandalone) {
            badges.append(tryAtHomeNode('span', 'Free Ticket', 'try-at-home-pill is-free'));
            if (first.ticketRefunded) badges.append(tryAtHomeNode('span', 'Ticket Refunded', 'try-at-home-pill is-refunded'));
            else if (first.ticketId) badges.append(tryAtHomeNode('span', `Ticket #${first.ticketId}`, 'try-at-home-pill'));
        }
        if (first.checkoutStatus) {
            badges.append(tryAtHomeNode('span', first.checkoutStatus, 'try-at-home-pill'));
        }
        head.append(badges);
        panel.append(head);

        if (isStandalone) {
            const metaGrid = tryAtHomeNode('div', '', 'try-at-home-meta-grid');
            const custCol = tryAtHomeNode('div');
            custCol.append(tryAtHomeNode('div', 'Customer', 'try-at-home-meta-label'));
            custCol.append(tryAtHomeNode('strong', first.shippingName || '—'));
            if (first.customerEmail) custCol.append(tryAtHomeNode('div', first.customerEmail));
            if (first.shippingPhone) {
                const phoneLink = tryAtHomeNode('a', first.shippingPhone, 'try-at-home-phone-link');
                phoneLink.href = `tel:${first.shippingPhone}`;
                custCol.append(phoneLink);
            }

            const addrCol = tryAtHomeNode('div');
            addrCol.append(tryAtHomeNode('div', 'Location', 'try-at-home-meta-label'));
            const addrParts = [first.shippingAddress, first.shippingCity, first.shippingState, first.shippingZipCode].filter(Boolean).join(', ');
            if (addrParts) addrCol.append(tryAtHomeNode('div', addrParts));
            if (first.shippingLat != null && first.shippingLng != null) {
                const coordsEl = tryAtHomeNode('div', `${Number(first.shippingLat).toFixed(5)}, ${Number(first.shippingLng).toFixed(5)}`);
                coordsEl.style.fontSize = '0.74rem';
                coordsEl.style.color = '#8C8278';
                addrCol.append(coordsEl);
            }
            const mapsHref = tryAtHomeMapsLink(first);
            if (mapsHref) {
                const mapBtn = tryAtHomeNode('a', 'Open in Maps ↗', 'try-at-home-map-link no-print');
                mapBtn.href = mapsHref;
                mapBtn.target = '_blank';
                mapBtn.rel = 'noopener noreferrer';
                addrCol.append(mapBtn);
            }
            metaGrid.append(custCol, addrCol);
            panel.append(metaGrid);
        } else {
            const orderLink = tryAtHomeNode('button', 'Open main order', 'btn-secondary no-print');
            orderLink.type = 'button';
            orderLink.style.marginBottom = '0.75rem';
            orderLink.addEventListener('click', () => openOrderInScanner(groupId));
            panel.append(orderLink);
        }

        const list = tryAtHomeNode('ul', '', 'try-at-home-items-list');
        const allCancelled = selections.every(item => item.status === 'CANCELLED');
        for (const item of selections) {
            const row = tryAtHomeNode('li', '', 'try-at-home-item-card');
            if (!['RESERVED', 'PREPARED', 'DISPATCHED'].includes(item.status)) row.classList.add('no-print');

            const itemTop = tryAtHomeNode('div', '', 'try-at-home-item-top');
            if (item.imageUrl) {
                const img = document.createElement('img');
                img.src = item.imageUrl;
                img.alt = '';
                img.className = 'try-at-home-item-thumb';
                itemTop.append(img);
            }
            const itemMain = tryAtHomeNode('div', '', 'try-at-home-item-main');
            itemMain.append(tryAtHomeNode('strong', item.name));
            const colourText = item.colour && item.colour.toLowerCase() !== 'standard' ? `${item.colour} · ` : '';
            itemMain.append(tryAtHomeNode('div', [
                `${colourText}Size ${item.size}`,
                tryAtHomeMoney(item.pricePaise),
                item.saleOrderId && 'Sale ' + item.saleOrderId,
                item.condition
            ].filter(Boolean).join(' · '), 'try-at-home-item-meta'));
            itemTop.append(itemMain);
            itemTop.append(tryAtHomeNode('span', item.status.replaceAll('_', ' '), 'try-at-home-pill'));
            row.append(itemTop);

            const actions = ({
                RESERVED: [['prepare', 'Verify and pack'], ['cancel', isStandalone ? 'Cancel & release ticket' : 'Release reservation']],
                PREPARED: [['dispatch', 'Dispatch packed order'], ['cancel', isStandalone ? 'Cancel & release ticket' : 'Release reservation']],
                DISPATCHED: [['handover', 'Confirm handover'], ['return', 'Return inspected'], ['damage', 'Record damage'], ['missing', 'Record missing']],
                DELIVERED_FOR_TRY_ON: [['decline', 'Customer declined'], ['return', 'Return inspected'], ['damage', 'Record damage'], ['missing', 'Record missing']],
                NOT_PURCHASED: [['return', 'Return inspected'], ['damage', 'Record damage'], ['missing', 'Record missing']],
                EXPIRED: [['return', 'Return inspected'], ['damage', 'Record damage'], ['missing', 'Record missing']],
                PURCHASE_PENDING: item.paymentStatus === 'refunded' ? [['return', 'Return inspected']] : [],
                CANCELLED: !isStandalone && allCancelled && item.id === selections[0].id ?
                    [['dispatch', 'Dispatch main order'], ['handover', 'Confirm main order handover']] : []
            })[item.status] || [];
            const permitted = isAdmin ? [...actions, ['cost', 'Record costs']] :
                actions.filter(([action]) => ['prepare', 'dispatch', 'handover', 'decline'].includes(action));
            if (permitted.length) {
                const form = tryAtHomeNode('form', '', 'try-at-home-admin-form no-print');
                form.style.marginTop = '0.8rem';
                const label = tryAtHomeNode('label', 'Action');
                const action = document.createElement('select');
                for (const [id, title] of permitted) action.add(new Option(title, id));
                label.append(action);
                form.append(label);
                const condition = tryAtHomeAdminField(form, 'Note (Optional)', 'condition', { maxLength: 1000, placeholder: 'Optional note or reason' });
                condition.style.minWidth = '200px';
                const costs = {};
                const recordBtn = tryAtHomeNode('button', 'Update', 'btn-primary');
                recordBtn.type = 'submit';
                form.append(recordBtn);

                const inlineMsg = tryAtHomeNode('p', '');
                inlineMsg.style.width = '100%';
                inlineMsg.style.margin = '0.25rem 0 0';
                inlineMsg.style.fontSize = '0.8rem';
                form.append(inlineMsg);

                if (isAdmin) {
                    const details = document.createElement('details');
                    details.className = 'try-at-home-costs-details';
                    const summary = document.createElement('summary');
                    summary.textContent = 'Optional cost fields';
                    details.append(summary);
                    const costGrid = tryAtHomeNode('div', '', 'try-at-home-costs-grid');
                    for (const [key, lbl] of [['unitCostPaise', 'Unit cost (₹)'], ['handlingCostPaise', 'Handling cost (₹)'], ['deliveryCostPaise', 'Delivery cost (₹)']]) {
                        const w = tryAtHomeNode('label', lbl);
                        const inp = Object.assign(document.createElement('input'), { name: key, type: 'number', min: 0, step: 0.01, placeholder: '0' });
                        costs[key] = inp;
                        w.append(inp);
                        costGrid.append(w);
                    }
                    details.append(costGrid);
                    form.append(details);
                }

                form.addEventListener('submit', async event => {
                    event.preventDefault();
                    const status = document.getElementById('tryAtHomeAdminMessage');
                    status.textContent = '';
                    inlineMsg.textContent = '';
                    recordBtn.disabled = true;
                    try {
                        const values = Object.fromEntries(Object.entries(costs)
                            .filter(([, input]) => input.value !== '')
                            .map(([key, input]) => [key, Math.round(Number(input.value) * 100)]));
                        await tryAtHomeAdminRequest('items', 'POST', { itemId: item.id, action: action.value, condition: condition.value.trim(), ...values });
                        await loadTryAtHomeAdmin();
                        status.textContent = 'Status updated.';
                    } catch (err) {
                        inlineMsg.style.color = '#9B1C1C';
                        inlineMsg.textContent = err.message;
                        status.textContent = err.message;
                    } finally {
                        recordBtn.disabled = false;
                    }
                });
                row.append(form);
            }
            list.append(row);
        }
        panel.append(list);
        printable.append(panel);
    }
    container.append(printable);
}

async function loadTryAtHomeAdmin() {
    const content = document.getElementById('tryAtHomeAdminContent');
    const filter = document.getElementById('tryAtHomeOrderFilter').value.trim();
    const message = document.getElementById('tryAtHomeAdminMessage');
    const isAdmin = currentUserRole === 'admin';
    content.replaceChildren(tryAtHomeNode('p', 'Loading Try at Home…'));
    try {
        const query = '?orderId=' + encodeURIComponent(filter);
        const items = await tryAtHomeAdminRequest('items' + query);
        content.replaceChildren();
        tryAtHomeRoutePlanner(content);
        tryAtHomeAdminQueue(content, items, isAdmin, filter);
        if (!isAdmin) return;
        const [settings, variants, report, audit] = await Promise.all([
            tryAtHomeAdminRequest('settings'), tryAtHomeAdminRequest('variants'),
            tryAtHomeAdminRequest('reports'), tryAtHomeAdminRequest('audit' + query)
        ]);
        const options = tryAtHomeNode('section', '', 'no-print');
        tryAtHomeAdminSetup(options, settings, variants);
        options.append(tryAtHomeNode('h3', 'Try at Home performance'));
        const metrics = tryAtHomeNode('dl', '', 'try-at-home-admin-metrics');
        [
            ['Selections', report.selections], ['Orders', report.orders], ['Average selections', report.averageItems.toFixed(2)],
            ['Conversion rate', (100 * report.conversionRate).toFixed(1) + '%'], ['Units purchased', report.conversions],
            ['Merchandise revenue', tryAtHomeMoney(report.merchandisePaise)], ['Fee revenue', tryAtHomeMoney(report.feePaise)],
            ['Credits', tryAtHomeMoney(report.creditPaise)], ['Purchase refunds', tryAtHomeMoney(report.refundPaise)],
            ['Delivery costs', tryAtHomeMoney(report.deliveryPaise)], ['Handling costs', tryAtHomeMoney(report.handlingPaise)],
            ['Damaged', report.damaged], ['Missing', report.missing], ['Cancelled', report.cancelled], ['Expired', report.expired],
            ['Failed purchase payments', report.failedPayments], ['Contribution profit', tryAtHomeMoney(report.contributionPaise)]
        ].forEach(([label, value]) => metrics.append(tryAtHomeNode('dt', label), tryAtHomeNode('dd', String(value))));
        options.append(metrics, tryAtHomeNode('h3', filter ? 'Order audit' : 'Settings and inventory audit'));
        const activity = tryAtHomeNode('ul');
        audit.forEach(entry => activity.append(tryAtHomeNode('li', [
            new Date(entry.date).toLocaleString('en-IN'), entry.actor, entry.action.replaceAll('_', ' '),
            entry.itemId && 'Item ' + entry.itemId, JSON.stringify(entry.details)
        ].filter(Boolean).join(' · '))));
        options.append(activity);
        content.append(options);
    } catch (err) {
        message.textContent = err.message;
    }
}
