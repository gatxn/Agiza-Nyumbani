/**
 * Cart Slide-Over & Multi-Step Checkout / Invoice Receipt Component
 * Multi-Vendor Marketplace Platform
 *
 * Totals are always computed server-side (/api/checkout/summary + /api/checkout).
 * Payment runs through the configured gateway (sandbox by default and clearly
 * labelled). Multi-vendor carts split into one order per vendor.
 */

import { store } from '../state.js';
import { t } from '../i18n.js';
import { showToast } from '../app.js';
import { formatMoney } from '../currency.js';
import { navigate } from '../router.js';
import { api, ApiError } from '../api.js';
import { getCurrentPosition } from '../geolocation.js';

let checkoutStep = 1; // 1: Address, 2: Payment, 3: Review, 4: Receipt
let lastSummary = null; // server-validated totals
let appliedPromoCode = '';
let checkoutAddress = {};
let checkoutDropoff = null; // { lat, lng } | null — optional precise delivery pin
let checkoutPayment = 'card';
let lastReceipt = null;
let pushedCartRoute = false;
let pushedCheckoutRoute = false;

function cfg() {
  return store.get('config') || {};
}

// Cart Drawer
export function openCartDrawer() {
  if (location.pathname !== '/cart') {
    history.pushState({}, '', '/cart');
    pushedCartRoute = true;
  } else {
    pushedCartRoute = false;
  }
  showCartDrawer();
}

// Quiet open: used by the router (popstate / direct /cart URL) - DOM only.
export function showCartDrawer() {
  let drawerBackdrop = document.getElementById('drawer-cart');
  if (!drawerBackdrop) {
    drawerBackdrop = document.createElement('div');
    drawerBackdrop.id = 'drawer-cart';
    drawerBackdrop.className = 'drawer-backdrop';
    document.body.appendChild(drawerBackdrop);
  }

  renderCartDrawer(drawerBackdrop);
  drawerBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
}

export function closeCartDrawer() {
  hideCartDrawer();
  if (pushedCartRoute && location.pathname === '/cart') {
    pushedCartRoute = false;
    history.back();
  }
}

// DOM-only close: used by the router when the URL leaves the /cart route.
export function hideCartDrawer() {
  const drawerBackdrop = document.getElementById('drawer-cart');
  if (drawerBackdrop) {
    drawerBackdrop.classList.remove('active');
    if (!document.querySelector('.modal-backdrop.active, .drawer-backdrop.active')) {
      document.body.style.overflow = '';
    }
  }
}

function drawerEstimate() {
  const cart = store.get('cart') || [];
  const subtotal = cart.reduce((sum, item) => sum + (item.product.price * item.quantity), 0);
  const tax = subtotal * (cfg().taxRate || 0.05);
  const threshold = cfg().freeShippingThreshold || 500000;
  const shipping = subtotal > 0 && subtotal <= threshold ? (cfg().shippingFee || 25000) : 0;
  const discount = (lastSummary && lastSummary.totals && lastSummary.totals.discount_amount) || 0;
  const total = Math.max(0, subtotal + tax + shipping - discount);
  return { subtotal, tax, shipping, discount, total };
}

function renderCartDrawer(container) {
  const cart = store.get('cart') || [];
  const { subtotal, tax, shipping, discount, total } = drawerEstimate();

  container.innerHTML = `
    <div class="drawer-container">
      <div class="drawer-header">
        <div class="flex items-center gap-2">
          <h2 style="font-size: var(--text-lg); font-weight: var(--font-bold); color: var(--text-main);">${t('cart.shoppingCart')}</h2>
          <span class="badge badge-primary">${cart.reduce((s, i) => s + i.quantity, 0)} ${t('common.items')}</span>
        </div>
        <button class="modal-close" id="btn-close-cart" title="${t('cart.shoppingCart')}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>

      <div class="drawer-body">
        ${cart.length === 0 ? `
          <div style="text-align: center; padding: var(--space-12) var(--space-4);">
            <div style="font-size: 48px; margin-bottom: var(--space-3); color: var(--text-subtle);">🛒</div>
            <h3 style="font-size: var(--text-base); font-weight: var(--font-bold); color: var(--text-main); margin-bottom: var(--space-1);">${t('cart.emptyCart')}</h3>
            <p style="font-size: var(--text-xs); color: var(--text-muted); margin-bottom: var(--space-4);">${t('cart.emptyCartDesc')}</p>
            <button class="btn btn-primary btn-sm" id="btn-cart-browse">${t('cart.startShopping')}</button>
          </div>
        ` : `
          <div class="cart-items-list">
            ${cart.map(item => `
              <div class="cart-item-row">
                <img class="cart-item-thumb" src="${item.product.images[0]}" alt="${escapeHtml(item.product.name)}">
                <div class="cart-item-info">
                  <div>
                    <h4 style="font-size: var(--text-xs); font-weight: var(--font-bold); color: var(--text-main); line-height: 1.3;">
                      ${escapeHtml(item.product.name)}
                    </h4>
                    <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
                      ${escapeHtml(item.product.vendor_name)}
                    </div>
                  </div>

                  <div class="flex items-center justify-between" style="margin-top: var(--space-2);">
                    <div class="cart-qty-stepper">
                      <button class="qty-btn" onclick="window.marketplaceUpdateCartQty('${item.product.id}', ${item.quantity - 1})">-</button>
                      <span class="qty-val">${item.quantity}</span>
                      <button class="qty-btn" onclick="window.marketplaceUpdateCartQty('${item.product.id}', ${item.quantity + 1})">+</button>
                    </div>
                    <div style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">
                      ${formatMoney(item.product.price * item.quantity)}
                    </div>
                  </div>
                </div>
              </div>
            `).join('')}
          </div>

          <!-- Promo Code Box (validated server-side) -->
          <div style="margin-top: var(--space-6); background: var(--bg-subtle); padding: var(--space-3); border-radius: var(--radius-md); border: 1px solid var(--border-color);">
            <div style="font-size: var(--text-xs); font-weight: var(--font-bold); color: var(--text-muted); margin-bottom: var(--space-1);">${t('cart.promoCode')}</div>
            <div class="flex gap-2">
              <input type="text" class="form-input form-input-sm" id="cart-promo-input" placeholder="${t('cart.promoPlaceholder')}" value="${appliedPromoCode}" style="text-transform: uppercase;">
              <button class="btn btn-secondary btn-sm" id="btn-apply-promo">${t('common.apply')}</button>
            </div>
            ${discount > 0 ? `
              <div style="font-size: 11px; color: var(--success); margin-top: 4px; font-weight: var(--font-semibold);">
                ✓ ${t('cart.couponApplied', { code: appliedPromoCode, pct: Math.round((discount / subtotal) * 100) })}
              </div>
            ` : ''}
          </div>

          <!-- Financial Breakdown (estimate; final totals are server-computed) -->
          <div class="cart-financial-summary" style="margin-top: var(--space-6);">
            <div class="summary-row">
              <span>${t('common.subtotal')}</span>
              <span>${formatMoney(subtotal)}</span>
            </div>
            <div class="summary-row">
              <span>${t('cart.estTax')}</span>
              <span>${formatMoney(tax)}</span>
            </div>
            <div class="summary-row">
              <span>${t('common.shipping')}</span>
              <span>${shipping === 0 ? `<strong style="color:var(--success);">${t('common.free')}</strong>` : formatMoney(shipping)}</span>
            </div>
            ${discount > 0 ? `
              <div class="summary-row" style="color: var(--success);">
                <span>${t('common.discount')} (${appliedPromoCode})</span>
                <span>-${formatMoney(discount)}</span>
              </div>
            ` : ''}
            <div class="summary-row total-row">
              <span>${t('common.total')}</span>
              <span>${formatMoney(total)}</span>
            </div>
            <div style="font-size: 11px; color: var(--text-muted); margin-top: 4px;">${t('cart.totalsEstimate')}</div>
          </div>
        `}
      </div>

      ${cart.length > 0 ? `
        <div class="drawer-footer">
          <button class="btn btn-primary" id="btn-drawer-checkout" style="width: 100%;">
            ${t('cart.proceedCheckout', { amount: formatMoney(total) })}
          </button>
        </div>
      ` : ''}
    </div>
  `;

  attachCartEvents(container);
}

function attachCartEvents(container) {
  const btnClose = container.querySelector('#btn-close-cart');
  if (btnClose) btnClose.addEventListener('click', closeCartDrawer);

  container.addEventListener('click', (e) => {
    if (e.target === container) closeCartDrawer();
  });

  window.marketplaceUpdateCartQty = async (prodId, qty) => {
    try {
      await store.updateCartQty(prodId, qty);
      lastSummary = null;
    } catch (err) {
      if (window.showToast) {
        showToast(t('cart.updateFailed'), err.detail || err.message || '', 'error');
      }
    }
    renderCartDrawer(container);
  };

  const btnBrowse = container.querySelector('#btn-cart-browse');
  if (btnBrowse) {
    btnBrowse.addEventListener('click', () => {
      closeCartDrawer();
      navigate('/products');
    });
  }

  // Promo (validated server-side via checkout summary)
  const btnPromo = container.querySelector('#btn-apply-promo');
  const promoInput = container.querySelector('#cart-promo-input');
  if (btnPromo && promoInput) {
    btnPromo.addEventListener('click', async () => {
      const code = promoInput.value.trim().toUpperCase();
      if (!code) {
        appliedPromoCode = '';
        lastSummary = null;
        renderCartDrawer(container);
        return;
      }
      try {
        const summary = await api.checkout.summary(code);
        appliedPromoCode = code;
        lastSummary = summary;
        showToast(t('toast.promoApplied'), t('toast.promoValid'), 'success');
      } catch (err) {
        appliedPromoCode = '';
        lastSummary = null;
        showToast(t('toast.invalidCoupon'), t('toast.invalidCouponMsg'), 'error');
      }
      renderCartDrawer(container);
    });
  }

  // Proceed Checkout
  const btnCheckout = container.querySelector('#btn-drawer-checkout');
  if (btnCheckout) {
    btnCheckout.addEventListener('click', () => {
      if (location.pathname === '/cart') {
        history.replaceState({}, '', '/checkout');
        pushedCartRoute = false;
      }
      hideCartDrawer();
      showCheckoutModal();
    });
  }
}

// Checkout Modal
export function openCheckoutModal() {
  if (location.pathname !== '/checkout') {
    history.pushState({}, '', '/checkout');
    pushedCheckoutRoute = true;
  } else {
    pushedCheckoutRoute = false;
  }
  showCheckoutModal();
}

// Quiet open: used by the router (popstate / direct /checkout URL).
export function showCheckoutModal() {
  checkoutStep = 1;
  lastSummary = null;

  let modalBackdrop = document.getElementById('modal-checkout');
  if (!modalBackdrop) {
    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'modal-checkout';
    modalBackdrop.className = 'modal-backdrop';
    document.body.appendChild(modalBackdrop);
  }

  renderCheckoutModal(modalBackdrop);
  modalBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
}

export function closeCheckoutModal() {
  hideCheckoutModal();
  if (pushedCheckoutRoute && location.pathname === '/checkout') {
    pushedCheckoutRoute = false;
    history.back();
  }
}

// DOM-only close: used by the router when the URL leaves the /checkout route.
export function hideCheckoutModal() {
  const modalBackdrop = document.getElementById('modal-checkout');
  if (modalBackdrop) {
    modalBackdrop.classList.remove('active');
    if (!document.querySelector('.modal-backdrop.active, .drawer-backdrop.active')) {
      document.body.style.overflow = '';
    }
  }
}

function renderCheckoutModal(container) {
  const cart = store.get('cart') || [];
  const user = store.get('currentUser');
  const sandbox = !!cfg().sandboxMode;

  container.innerHTML = `
    <div class="modal-content modal-lg">
      <div class="modal-header">
        <h2 class="modal-title" style="font-size: var(--text-lg);">${t('cart.checkoutTitle')}</h2>
        <button class="modal-close" id="btn-close-checkout-modal" title="${t('common.close')}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>

      <div class="modal-body">
        <!-- Stepper -->
        <div class="booking-stepper">
          <div class="step-item ${checkoutStep >= 1 ? 'active' : ''}">
            <div class="step-num">1</div>
            <span>${t('cart.stepShipping')}</span>
          </div>
          <div class="step-item ${checkoutStep >= 2 ? 'active' : ''}">
            <div class="step-num">2</div>
            <span>${t('cart.stepPayment')}</span>
          </div>
          <div class="step-item ${checkoutStep >= 3 ? 'active' : ''}">
            <div class="step-num">3</div>
            <span>${t('cart.stepReviewPay')}</span>
          </div>
        </div>

        ${checkoutStep === 1 ? `
          <!-- Step 1: Address (pre-filled from the account profile) -->
          <div class="flex flex-col gap-4">
            <h3 style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('cart.deliveryDetails')}</h3>
            <div class="form-group">
              <label class="form-label">${t('cart.recipientName')}</label>
              <input type="text" class="form-input" id="chk-name" value="${escapeHtml(user ? `${user.first_name || ''} ${user.last_name || ''}`.trim() : '')}" placeholder="Recipient name">
            </div>
            <div class="form-group">
              <label class="form-label">${t('cart.streetAddress')}</label>
              <input type="text" class="form-input" id="chk-street" value="${escapeHtml(user?.address || '')}" placeholder="Street address">
            </div>
            <div style="display: grid; grid-template-columns: 2fr 1fr 1fr; gap: var(--space-3);">
              <div class="form-group">
                <label class="form-label">${t('common.city')}</label>
                <input type="text" class="form-input" id="chk-city" value="${escapeHtml(user?.city || '')}" placeholder="City">
              </div>
              <div class="form-group">
                <label class="form-label">${t('common.state')}</label>
                <input type="text" class="form-input" id="chk-state" value="${escapeHtml(user?.state || '')}" placeholder="State">
              </div>
              <div class="form-group">
                <label class="form-label">${t('cart.zipCode')}</label>
                <input type="text" class="form-input" id="chk-zip" value="${escapeHtml(user?.postal_code || '')}" placeholder="Postal">
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">${t('cart.phone')}</label>
              <input type="tel" class="form-input" id="chk-phone" value="${escapeHtml(user?.phone || '')}" placeholder="+255 7XX XXX XXX">
            </div>
            <label class="filter-checkbox-label" style="font-size: var(--text-xs);">
              <input type="checkbox" id="chk-save-address" checked>
              ${t('cart.saveAddress')}
            </label>

            <div class="card" style="background: var(--bg-subtle); padding: var(--space-3); display: flex; align-items: center; justify-content: space-between; gap: var(--space-3);">
              <div>
                <div style="font-size: var(--text-xs); font-weight: bold; color: var(--text-main);">${t('cart.dropoffLocation')}</div>
                <div style="font-size: 11px; color: var(--text-muted); max-width: 320px;">${t('cart.dropoffLocationDesc')}</div>
                <div id="chk-dropoff-text" style="font-size: 11px; color: var(--text-main); font-weight: bold; margin-top: 4px;">
                  ${checkoutDropoff ? `${checkoutDropoff.lat.toFixed(4)}, ${checkoutDropoff.lng.toFixed(4)}` : ''}
                </div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-chk-use-location">${t('vendor.useMyLocation')}</button>
            </div>
          </div>
        ` : checkoutStep === 2 ? `
          <!-- Step 2: Payment Method -->
          <div class="flex flex-col gap-4">
            <h3 style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('cart.selectPayment')}</h3>

            ${sandbox ? `
              <div class="sandbox-notice" style="background: var(--warning-subtle, #fff7e6); border: 1px solid var(--warning, #e6a700); color: var(--text-main); padding: var(--space-3); border-radius: var(--radius-md); font-size: var(--text-xs);">
                <strong>${t('cart.sandboxNotice')}</strong> ${t('cart.sandboxNoticeMsg')}
              </div>
            ` : ''}

            <div class="flex flex-col gap-3">
              <label class="card" style="display: flex; align-items: center; gap: var(--space-3); cursor: pointer; padding: var(--space-4);">
                <input type="radio" name="chk-payment" value="card" ${checkoutPayment === 'card' ? 'checked' : ''}>
                <div class="flex-1">
                  <div style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('cart.creditCard')}</div>
                  <div style="font-size: var(--text-xs); color: var(--text-muted);">${t('cart.creditCardDesc')}</div>
                </div>
                <div style="font-size: 24px;">💳</div>
              </label>

              <label class="card" style="display: flex; align-items: center; gap: var(--space-3); cursor: pointer; padding: var(--space-4);">
                <input type="radio" name="chk-payment" value="wallet" ${checkoutPayment === 'wallet' ? 'checked' : ''}>
                <div class="flex-1">
                  <div style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('cart.digitalWallet')}</div>
                  <div style="font-size: var(--text-xs); color: var(--text-muted);">${t('cart.digitalWalletDesc')}</div>
                </div>
                <div style="font-size: 24px;">📱</div>
              </label>

              <label class="card" style="display: flex; align-items: center; gap: var(--space-3); cursor: pointer; padding: var(--space-4);">
                <input type="radio" name="chk-payment" value="cash_delivery" ${checkoutPayment === 'cash_delivery' ? 'checked' : ''}>
                <div class="flex-1">
                  <div style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('cart.cashDelivery')}</div>
                  <div style="font-size: var(--text-xs); color: var(--text-muted);">${t('cart.cashDeliveryDesc')}</div>
                </div>
                <div style="font-size: 24px;">💵</div>
              </label>
            </div>
          </div>
        ` : `
          <!-- Step 3: Review & Pay (server totals) -->
          <div class="flex flex-col gap-4">
            <h3 style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('cart.orderReview')}</h3>

            <div id="checkout-review-body" style="text-align:center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-4);">
              ${t('cart.loadingTotals')}
            </div>
          </div>
        `}
      </div>

      <div class="modal-footer">
        ${checkoutStep === 1 ? `
          <button class="btn btn-secondary" id="btn-chk-cancel">${t('common.cancel')}</button>
          <button class="btn btn-primary" id="btn-chk-step1-next">${t('cart.continuePayment')}</button>
        ` : checkoutStep === 2 ? `
          <button class="btn btn-secondary" id="btn-chk-step2-back">${t('common.back')}</button>
          <button class="btn btn-primary" id="btn-chk-step2-next">${t('cart.reviewOrder')}</button>
        ` : `
          <button class="btn btn-secondary" id="btn-chk-step3-back">${t('common.back')}</button>
          <button class="btn btn-success" id="btn-chk-place-order">${t('cart.authorizeOrder', { amount: formatMoney(0) })}</button>
        `}
      </div>
    </div>
  `;

  attachCheckoutEvents(container);
}

async function loadCheckoutReview(container) {
  const body = container.querySelector('#checkout-review-body');
  if (!body) return;
  const placeBtn = container.querySelector('#btn-chk-place-order');
  try {
    const summary = await api.checkout.summary(appliedPromoCode || '');
    lastSummary = summary;
    const totals = summary.totals;

    if (placeBtn) {
      placeBtn.textContent = t('cart.authorizeOrder', { amount: formatMoney(totals.total_amount) });
    }

    body.innerHTML = `
      <div class="card" style="background: var(--bg-subtle); padding: var(--space-4);">
        <div style="font-size: var(--text-xs); font-weight: var(--font-bold); text-transform: uppercase; color: var(--text-muted); margin-bottom: var(--space-2);">
          ${t('cart.itemsCount', { count: summary.count })}
        </div>
        ${summary.items.map(i => `
          <div class="flex justify-between items-center" style="font-size: var(--text-xs); margin-bottom: 4px;">
            <span>${i.quantity}x ${escapeHtml(i.name)} <span style="color:var(--text-muted);">(${escapeHtml(i.vendor_name)})</span></span>
            <strong>${formatMoney(i.line_total)}</strong>
          </div>
        `).join('')}
      </div>

      <div class="cart-financial-summary">
        <div class="summary-row"><span>${t('common.subtotal')}:</span><span>${formatMoney(totals.subtotal)}</span></div>
        <div class="summary-row"><span>${t('cart.taxes')}:</span><span>${formatMoney(totals.tax_amount)}</span></div>
        <div class="summary-row"><span>${t('common.shipping')}:</span><span>${formatMoney(totals.shipping_fee)}</span></div>
        ${totals.discount_amount > 0 ? `<div class="summary-row" style="color:var(--success);"><span>${t('common.discount')}:</span><span>-${formatMoney(totals.discount_amount)}</span></div>` : ''}
        <div class="summary-row total-row"><span>${t('cart.totalAuthorized')}:</span><span style="color:var(--primary);">${formatMoney(totals.total_amount)}</span></div>
      </div>

      ${summary.by_vendor && Object.keys(summary.by_vendor).length > 1 ? `
        <div style="font-size: 11px; color: var(--text-muted); margin-top: var(--space-2);">
          ${t('cart.multiVendorNote')} (${Object.keys(summary.by_vendor).length} ${t('cart.vendors')})
        </div>
      ` : ''}
    `;
  } catch (err) {
    body.innerHTML = `
      <div style="font-size: var(--text-xs); color: var(--danger); padding: var(--space-3);">
        ${escapeHtml(err.detail || err.message || t('cart.loadingTotals'))}
      </div>
    `;
  }
}

function attachCheckoutEvents(container) {
  const btnClose = container.querySelector('#btn-close-checkout-modal');
  if (btnClose) btnClose.addEventListener('click', closeCheckoutModal);

  const btnCancel = container.querySelector('#btn-chk-cancel');
  if (btnCancel) btnCancel.addEventListener('click', closeCheckoutModal);

  const btnUseLocation = container.querySelector('#btn-chk-use-location');
  if (btnUseLocation) {
    btnUseLocation.addEventListener('click', async () => {
      btnUseLocation.disabled = true;
      try {
        checkoutDropoff = await getCurrentPosition();
        const textEl = document.getElementById('chk-dropoff-text');
        if (textEl) textEl.textContent = `${checkoutDropoff.lat.toFixed(4)}, ${checkoutDropoff.lng.toFixed(4)}`;
        showToast(t('toast.locationCaptured'), t('cart.dropoffCaptured'), 'success');
      } catch (err) {
        showToast(t('toast.locationFailed'), err.message || '', 'error');
      } finally {
        btnUseLocation.disabled = false;
      }
    });
  }

  const btnStep1Next = container.querySelector('#btn-chk-step1-next');
  if (btnStep1Next) {
    btnStep1Next.addEventListener('click', () => {
      const name = document.getElementById('chk-name')?.value.trim() || '';
      const street = document.getElementById('chk-street')?.value.trim() || '';
      const city = document.getElementById('chk-city')?.value.trim() || '';
      if (!name || !street || !city) {
        showToast(t('toast.missingFields'), t('cart.addressRequired'), 'error');
        return;
      }
      checkoutAddress = {
        shipping_recipient: name,
        shipping_street: street,
        shipping_city: city,
        shipping_state: document.getElementById('chk-state')?.value.trim() || '',
        shipping_postal: document.getElementById('chk-zip')?.value.trim() || '',
        shipping_phone: document.getElementById('chk-phone')?.value.trim() || '',
        save_address: document.getElementById('chk-save-address')?.checked || false,
      };
      checkoutStep = 2;
      renderCheckoutModal(container);
    });
  }

  const btnStep2Back = container.querySelector('#btn-chk-step2-back');
  if (btnStep2Back) {
    btnStep2Back.addEventListener('click', () => {
      checkoutStep = 1;
      renderCheckoutModal(container);
    });
  }

  const btnStep2Next = container.querySelector('#btn-chk-step2-next');
  if (btnStep2Next) {
    btnStep2Next.addEventListener('click', () => {
      const selected = container.querySelector('input[name="chk-payment"]:checked');
      checkoutPayment = selected ? selected.value : 'card';
      checkoutStep = 3;
      renderCheckoutModal(container);
      loadCheckoutReview(container);
    });
  }

  const btnStep3Back = container.querySelector('#btn-chk-step3-back');
  if (btnStep3Back) {
    btnStep3Back.addEventListener('click', () => {
      checkoutStep = 2;
      renderCheckoutModal(container);
    });
  }

  const btnPlaceOrder = container.querySelector('#btn-chk-place-order');
  if (btnPlaceOrder) {
    btnPlaceOrder.addEventListener('click', async () => {
      const btn = btnPlaceOrder;
      if (btn) {
        btn.disabled = true;
        btn.textContent = t('cart.placingOrder');
      }
      try {
        const res = await api.checkout.placeOrder({
          ...checkoutAddress,
          payment_method: checkoutPayment,
          promo_code: appliedPromoCode || null,
          dropoff_lat: checkoutDropoff?.lat ?? null,
          dropoff_lng: checkoutDropoff?.lng ?? null,
        });
        lastReceipt = res;
        lastSummary = null;
        appliedPromoCode = '';
        checkoutDropoff = null;
        store.setCartFromServer({ items: [], count: 0, subtotal: 0 });
        closeCheckoutModal();
        openReceiptModal(res);
      } catch (err) {
        showToast(t('toast.orderFailed'), err.detail || err.message || '', 'error');
        if (btn) {
          btn.disabled = false;
          btn.textContent = t('cart.authorizeOrder', { amount: formatMoney(0) });
        }
      }
    });
  }
}

// Receipt Modal (handles one or more orders — one per vendor)
export function openReceiptModal(data) {
  const orders = (data && data.orders) ? data.orders : [];
  if (!orders.length) return;

  let modalBackdrop = document.getElementById('modal-receipt');
  if (!modalBackdrop) {
    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'modal-receipt';
    modalBackdrop.className = 'modal-backdrop';
    document.body.appendChild(modalBackdrop);
  }

  const sandbox = !!data.sandboxMode;

  modalBackdrop.innerHTML = `
    <div class="modal-content modal-lg">
      <div class="modal-header">
        <h2 class="modal-title" style="font-size: var(--text-lg);">${t('cart.taxInvoice')}</h2>
        <button class="modal-close" onclick="document.getElementById('modal-receipt').classList.remove('active'); document.body.style.overflow='';" title="${t('common.close')}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
      <div class="modal-body">
        ${sandbox ? `
          <div class="sandbox-notice" style="background: var(--warning-subtle, #fff7e6); border: 1px solid var(--warning, #e6a700); color: var(--text-main); padding: var(--space-3); border-radius: var(--radius-md); font-size: var(--text-xs); margin-bottom: var(--space-3);">
            <strong>${t('cart.sandboxNotice')}</strong> ${t('cart.sandboxNoticeMsg')}
          </div>
        ` : ''}
        ${orders.map(order => renderReceiptOrder(order)).join('')}
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="window.print();">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>
          ${t('cart.printInvoice')}
        </button>
        <button class="btn btn-primary" onclick="document.getElementById('modal-receipt').classList.remove('active'); document.body.style.overflow=''; window.marketplaceNavigate('/account');">
          ${t('cart.viewMyOrders')}
        </button>
      </div>
    </div>
  `;

  modalBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
}

function renderReceiptOrder(order) {
  const paid = (order.payment && order.payment.status) || order.payment_status || 'pending';
  const paidFlag = paid === 'paid';
  const created = order.created_at ? new Date(order.created_at) : null;
  return `
    <div class="invoice-container" style="${order.payment ? '' : 'margin-top: var(--space-4);'}">
      <div class="invoice-header-row">
        <div>
          <h3 style="font-size: var(--text-lg); font-weight: var(--font-extrabold); color: var(--text-main);">${t('cart.marketplaceInvoice')}</h3>
          <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">${t('cart.orderRef')} <strong>${escapeHtml(order.order_number)}</strong></div>
          <div style="font-size: var(--text-xs); color: var(--text-muted);">${t('common.date')}: ${created ? created.toLocaleDateString() : '—'}</div>
        </div>
        <div style="text-align: right;">
          <span class="badge ${paidFlag ? 'badge-success' : 'badge-warning'}" style="font-size: var(--text-xs); padding: 4px 10px;">
            ${paidFlag ? t('cart.paymentCompleted') : t('cart.paymentPending')}
          </span>
          <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 4px;">${t('storefront.vendor')}: ${escapeHtml(order.vendor_name)}</div>
          ${order.payment && order.payment.reference ? `<div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">${t('cart.ref')} ${escapeHtml(order.payment.reference)}</div>` : ''}
        </div>
      </div>

      <div class="table-responsive" style="margin-bottom: var(--space-4);">
        <table class="table">
          <thead>
            <tr>
              <th>${t('cart.itemDescription')}</th>
              <th style="text-align: center;">${t('customer.qty')}</th>
              <th style="text-align: right;">${t('common.price')}</th>
              <th style="text-align: right;">${t('common.total')}</th>
            </tr>
          </thead>
          <tbody>
            ${(order.items || []).map(i => `
              <tr>
                <td>${escapeHtml(i.name)}</td>
                <td style="text-align: center;">${i.quantity}</td>
                <td style="text-align: right;">${formatMoney(i.price)}</td>
                <td style="text-align: right; font-weight: bold;">${formatMoney(i.price * i.quantity)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <div class="flex justify-between items-start">
        <div style="font-size: var(--text-xs); color: var(--text-muted); max-width: 240px;">
          <strong>${t('cart.deliveryAddress')}</strong><br>
          ${escapeHtml(order.shipping_recipient)}<br>
          ${escapeHtml(order.shipping_street)}<br>
          ${escapeHtml(order.shipping_city)}${order.shipping_state ? `, ${escapeHtml(order.shipping_state)}` : ''} ${escapeHtml(order.shipping_postal || '')}
        </div>

        <div class="cart-financial-summary" style="width: 240px;">
          <div class="summary-row"><span>${t('common.subtotal')}:</span><span>${formatMoney(order.subtotal)}</span></div>
          <div class="summary-row"><span>${t('cart.taxes')}:</span><span>${formatMoney(order.tax_amount)}</span></div>
          <div class="summary-row"><span>${t('common.shipping')}:</span><span>${formatMoney(order.shipping_fee)}</span></div>
          ${order.discount_amount > 0 ? `<div class="summary-row" style="color:var(--success);"><span>${t('common.discount')}:</span><span>-${formatMoney(order.discount_amount)}</span></div>` : ''}
          <div class="summary-row total-row"><span>${t('cart.totalPaid')}:</span><span style="color:var(--primary);">${formatMoney(order.total_amount)}</span></div>
        </div>
      </div>
    </div>
  `;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}