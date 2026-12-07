/**
 * Product & Service Detail Modal Component with Interactive Zoom & Reviews
 * Multi-Vendor Marketplace Platform
 */

import { store } from '../state.js';
import { openBookingModal } from './booking-modal.js';
import { showToast } from '../app.js';
import { t } from '../i18n.js';
import { formatMoney } from '../currency.js';
import { api, ApiError } from '../api.js';
import { attachModalA11y, setButtonLoading } from '../ui-helpers.js';

let activeProduct = null;
let currentImageIndex = 0;
let userRatingInput = 5;
let pushedProductRoute = false;
let detailReviews = [];
let detailVendor = null;
let productModalA11yCleanup = null;
let productModalTriggerEl = null;

// Public open: mirrors /products/:id into the browser history so Back/Forward
// navigates into/out of the detail overlay without fake entries.
export function openProductModal(product) {
  const target = '/products/' + encodeURIComponent(product.id);
  if (location.pathname !== target) {
    history.pushState({}, '', target);
    pushedProductRoute = true;
  } else {
    pushedProductRoute = false;
  }
  showProductModal(product);
}

// Quiet open: used by the router (popstate / initial URL) - DOM only, no push.
export function showProductModal(product) {
  activeProduct = product;
  currentImageIndex = 0;
  userRatingInput = 5;
  productModalTriggerEl = document.activeElement;

  let modalBackdrop = document.getElementById('modal-product-detail');
  if (!modalBackdrop) {
    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'modal-product-detail';
    modalBackdrop.className = 'modal-backdrop';
    document.body.appendChild(modalBackdrop);
  }

  renderModalContent(modalBackdrop);
  modalBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
  loadProductDetail(modalBackdrop);
}

// Fetch the server-side product detail (reviews + vendor info) and refresh the
// open modal when it arrives. Reviews are never read from localStorage.
async function loadProductDetail(container) {
  if (!activeProduct) return;
  try {
    const detail = await api.catalog.productDetail(activeProduct.id);
    if (!activeProduct || activeProduct.id !== detail.product.id) return;
    detailReviews = detail.reviews || [];
    detailVendor = detail.vendor || null;
    activeProduct = detail.product;
    if (container && container.classList.contains('active')) {
      renderModalContent(container);
    }
  } catch (err) {
    detailReviews = [];
    detailVendor = null;
  }
}

export function closeProductModal() {
  hideProductModal();
  if (pushedProductRoute && location.pathname.startsWith('/products/')) {
    pushedProductRoute = false;
    history.back();
  }
}

// DOM-only close: used by the router when the URL leaves the product route.
export function hideProductModal() {
  const modalBackdrop = document.getElementById('modal-product-detail');
  if (modalBackdrop) {
    modalBackdrop.classList.remove('active');
    if (!document.querySelector('.modal-backdrop.active, .drawer-backdrop.active')) {
      document.body.style.overflow = '';
    }
  }
  if (productModalA11yCleanup) { productModalA11yCleanup(); productModalA11yCleanup = null; }
}

function renderModalContent(container) {
  const p = activeProduct;
  if (!p) return;

  const isService = p.type === 'service';
  const reviews = detailReviews;
  const avgRating = p.rating || 5.0;
  const vendor = detailVendor;

  // Rating breakdown
  const ratingCounts = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  reviews.forEach(r => {
    const star = Math.min(5, Math.max(1, Math.round(r.rating)));
    ratingCounts[star] = (ratingCounts[star] || 0) + 1;
  });
  const totalRev = reviews.length || 1;

  container.innerHTML = `
    <div class="modal-content modal-xl">
      <div class="modal-header">
        <div class="flex items-center gap-2">
          <span class="badge ${isService ? 'badge-info' : 'badge-primary'}">
            ${isService ? t('product.bookableService') : t('product.physicalProduct')}
          </span>
          <span style="font-size: var(--text-xs); color: var(--text-muted);">${escapeHtml(p.category_name)}</span>
        </div>
        <button class="modal-close" id="btn-close-product-modal" title="${t('common.close')}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>

      <div class="modal-body">
        <div class="product-modal-grid">
          <!-- Gallery Column -->
          <div class="gallery-container">
            <div class="main-image-viewport" id="zoom-viewport">
              <img class="main-image-display" id="main-product-img" src="${p.images[currentImageIndex] || p.images[0]}" alt="${escapeHtml(p.name)}">
            </div>

            ${p.images.length > 1 ? `
              <div class="gallery-thumbnails">
                ${p.images.map((img, idx) => `
                  <button class="thumbnail-btn ${idx === currentImageIndex ? 'active' : ''}" data-idx="${idx}">
                    <img src="${img}" alt="Thumbnail ${idx + 1}">
                  </button>
                `).join('')}
              </div>
            ` : ''}

            <!-- Verified Vendor Highlight -->
            <div class="vendor-highlight-card" style="margin-top: var(--space-4);">
              <div class="flex items-center gap-3">
                <div style="width: 42px; height: 42px; border-radius: var(--radius-md); background: var(--primary-subtle); color: var(--primary); display: flex; align-items: center; justify-content: center; font-weight: bold;">
                  🏪
                </div>
                <div>
                  <div style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main); display: flex; align-items: center; gap: 4px;">
                    ${escapeHtml(p.vendor_name)}
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--success)" stroke-width="2.5"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
                  </div>
                  <div style="font-size: var(--text-xs); color: var(--text-muted);">
                    ${vendor?.business_address || t('product.certifiedVendor')} • ★ ${p.rating ? Number(p.rating).toFixed(1) : '—'}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Product Info Column -->
          <div class="modal-info-col">
            <h1 style="font-size: var(--text-2xl); font-weight: var(--font-extrabold); line-height: 1.25; color: var(--text-main);">
              ${escapeHtml(p.name)}
            </h1>

            <div class="flex items-center gap-3">
              <div class="star-rating">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                <strong style="font-size: var(--text-sm);">${avgRating.toFixed(1)}</strong>
              </div>
              <span style="font-size: var(--text-xs); color: var(--text-muted);">${t('product.reviewsCount', { count: p.reviews_count || reviews.length })}</span>
              <span style="color: var(--text-subtle);">•</span>
              <span class="badge ${p.stock_quantity > 0 ? 'badge-success' : 'badge-danger'}">
                ${p.stock_quantity > 0 ? (isService ? t('product.slotsAvailable') : t('product.inStock', { count: p.stock_quantity })) : t('product.outOfStock')}
              </span>
            </div>

            <div style="font-size: var(--text-3xl); font-weight: var(--font-extrabold); color: var(--text-main); margin: var(--space-2) 0;">
              ${formatMoney(p.price)}
              <span style="font-size: var(--text-sm); font-weight: var(--font-normal); color: var(--text-muted);">
                ${p.pricing_type === 'hourly' ? t('product.perHour') : ''}
              </span>
            </div>

            <p style="font-size: var(--text-sm); color: var(--text-muted); line-height: 1.6;">
              ${escapeHtml(p.description)}
            </p>

            <!-- Specifications Table -->
            ${p.specs ? `
              <div style="margin-top: var(--space-2);">
                <div style="font-size: var(--text-xs); font-weight: var(--font-bold); text-transform: uppercase; color: var(--text-muted); margin-bottom: var(--space-2);">
                  ${t('product.specifications')}
                </div>
                <div class="table-responsive">
                  <table class="table" style="font-size: var(--text-xs);">
                    <tbody>
                      ${Object.entries(p.specs).map(([k, v]) => `
                        <tr>
                          <td style="font-weight: var(--font-bold); width: 35%; color: var(--text-muted); background: var(--bg-subtle);">${escapeHtml(k)}</td>
                          <td>${escapeHtml(v)}</td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              </div>
            ` : ''}

            <!-- Purchase / Booking Action Row -->
            <div style="background: var(--bg-subtle); border-radius: var(--radius-lg); padding: var(--space-4); margin-top: var(--space-3); border: 1px solid var(--border-color);">
              ${isService ? `
                <div class="flex items-center justify-between gap-4">
                  <div>
                    <div style="font-size: var(--text-xs); color: var(--text-muted); font-weight: var(--font-semibold);">${t('product.sessionDuration')}</div>
                    <div style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('product.minuteAppointment', { count: p.duration_minutes || 60 })}</div>
                  </div>
                  <button class="btn btn-primary btn-lg" id="btn-modal-book-now">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line></svg>
                    ${t('product.bookAppointment')}
                  </button>
                </div>
              ` : `
                <div class="flex items-center justify-between gap-4 flex-wrap">
                  <div class="flex items-center gap-3">
                    <span style="font-size: var(--text-xs); font-weight: var(--font-bold); color: var(--text-muted);">${t('product.quantity')}</span>
                    <div class="cart-qty-stepper">
                      <button class="qty-btn" id="modal-qty-minus">-</button>
                      <span class="qty-val" id="modal-qty-val">1</span>
                      <button class="qty-btn" id="modal-qty-plus">+</button>
                    </div>
                  </div>
                  <button class="btn btn-primary btn-lg" id="btn-modal-add-cart">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>
                    ${t('product.addToCart', { amount: formatMoney(p.price) })}
                  </button>
                </div>
              `}
            </div>
          </div>
        </div>

        <!-- Customer Reviews Section -->
        <section class="reviews-section">
          <h2 style="font-size: var(--text-lg); font-weight: var(--font-bold); margin-bottom: var(--space-4); color: var(--text-main);">
            ${t('product.customerReviews')}
          </h2>

          <div class="reviews-summary">
            <div class="rating-big-box">
              <div class="rating-big-num">${avgRating.toFixed(1)}</div>
              <div class="star-rating" style="margin: 4px 0;">
                ${[1, 2, 3, 4, 5].map(i => `
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="${i <= Math.round(avgRating) ? 'currentColor' : 'var(--border-color)'}"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                `).join('')}
              </div>
              <div style="font-size: var(--text-xs); color: var(--text-muted);">${t('product.reviewsCount', { count: reviews.length })}</div>
            </div>

            <div class="rating-breakdown-bars">
              ${[5, 4, 3, 2, 1].map(star => {
                const count = ratingCounts[star] || 0;
                const pct = Math.round((count / totalRev) * 100);
                return `
                  <div class="rating-bar-row">
                    <span style="width: 32px;">${star} ★</span>
                    <div class="rating-progress-track">
                      <div class="rating-progress-fill" style="width: ${pct}%;"></div>
                    </div>
                    <span style="width: 36px; text-align: right;">${pct}%</span>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <!-- Write Review Form -->
          <div class="card" style="margin-bottom: var(--space-6); background: var(--bg-subtle);">
            <h3 style="font-size: var(--text-sm); font-weight: var(--font-bold); margin-bottom: var(--space-3); color: var(--text-main);">
              ${t('product.writeReview')}
            </h3>
            <div class="flex items-center gap-2" style="margin-bottom: var(--space-3);">
              <span style="font-size: var(--text-xs); color: var(--text-muted); font-weight: var(--font-semibold);">${t('product.yourRating')}</span>
              <div class="flex gap-1" id="review-star-selector">
                ${[1, 2, 3, 4, 5].map(star => `
                  <button type="button" class="btn-ghost" data-star="${star}" style="padding: 2px; color: var(--warning); cursor: pointer; background: transparent; border: none;">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="${star <= userRatingInput ? 'currentColor' : 'var(--border-color)'}"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                  </button>
                `).join('')}
              </div>
            </div>
            <textarea class="form-textarea" id="review-comment-input" placeholder="${t('product.reviewPlaceholder')}"></textarea>
            <div class="flex justify-between items-center" style="margin-top: var(--space-3);">
              <span style="font-size: var(--text-xs); color: var(--text-subtle);">${t('product.postingAs')} <strong>${store.get('currentUser')?.first_name || t('common.customer')}</strong></span>
              <button class="btn btn-primary btn-sm" id="btn-submit-review">${t('product.submitReview')}</button>
            </div>
          </div>

          <!-- Review List -->
          <div class="reviews-list">
            ${reviews.length === 0 ? `
              <p style="font-size: var(--text-xs); color: var(--text-muted); font-style: italic;">${t('product.noReviews')}</p>
            ` : reviews.map(r => `
              <div class="review-card">
                <div class="flex items-center justify-between" style="margin-bottom: var(--space-2);">
                  <div class="flex items-center gap-2">
                    <div style="width: 28px; height: 28px; border-radius: 50%; background: var(--primary-subtle); color: var(--primary); display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: bold;">
                      ${(r.customer_name || 'C')[0]}
                    </div>
                    <span style="font-size: var(--text-xs); font-weight: var(--font-bold); color: var(--text-main);">${escapeHtml(r.customer_name)}</span>
                    ${r.verified ? `<span class="badge badge-success" style="font-size: 10px; padding: 1px 6px;">${t('product.verifiedBuyer')}</span>` : ''}
                  </div>
                  <div class="star-rating">
                    ${[1, 2, 3, 4, 5].map(i => `
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="${i <= r.rating ? 'currentColor' : 'var(--border-color)'}"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                    `).join('')}
                  </div>
                </div>
                <p style="font-size: var(--text-xs); color: var(--text-main); line-height: 1.5;">${escapeHtml(r.comment)}</p>
                <div style="font-size: 10px; color: var(--text-subtle); margin-top: 6px;">
                  ${t('product.reviewedOn', { date: new Date(r.created_at || Date.now()).toLocaleDateString() })}
                </div>
              </div>
            `).join('')}
          </div>
        </section>
      </div>
    </div>
  `;

  attachModalEvents(container, p);
}

function attachModalEvents(container, product) {
  if (productModalA11yCleanup) productModalA11yCleanup();
  productModalA11yCleanup = attachModalA11y(container, { closeFn: closeProductModal, triggerEl: productModalTriggerEl });

  // Close buttons
  const btnClose = container.querySelector('#btn-close-product-modal');
  if (btnClose) btnClose.addEventListener('click', closeProductModal);
  container.addEventListener('click', (e) => {
    if (e.target === container) closeProductModal();
  });

  // Thumbnail Switcher
  const thumbBtns = container.querySelectorAll('.thumbnail-btn');
  const mainImg = container.querySelector('#main-product-img');
  thumbBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.idx, 10);
      currentImageIndex = idx;
      thumbBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (mainImg) mainImg.src = product.images[idx];
    });
  });

  // Interactive Image Zoom Hover
  const viewport = container.querySelector('#zoom-viewport');
  if (viewport && mainImg) {
    viewport.addEventListener('mousemove', (e) => {
      const rect = viewport.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * 100;
      const y = ((e.clientY - rect.top) / rect.height) * 100;
      mainImg.style.transformOrigin = `${x}% ${y}%`;
      mainImg.style.transform = 'scale(1.8)';
    });
    viewport.addEventListener('mouseleave', () => {
      mainImg.style.transformOrigin = 'center center';
      mainImg.style.transform = 'scale(1)';
    });
  }

  // Quantity Stepper (for products)
  let qty = 1;
  const qtyMinus = container.querySelector('#modal-qty-minus');
  const qtyPlus = container.querySelector('#modal-qty-plus');
  const qtyVal = container.querySelector('#modal-qty-val');
  const btnAddCart = container.querySelector('#btn-modal-add-cart');

  if (qtyMinus && qtyPlus && qtyVal && btnAddCart) {
    qtyMinus.addEventListener('click', () => {
      if (qty > 1) {
        qty--;
        qtyVal.textContent = qty;
        btnAddCart.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg> ${t('product.addToCart', { amount: formatMoney(product.price * qty) })}`;
      }
    });
    qtyPlus.addEventListener('click', () => {
      if (qty < product.stock_quantity) {
        qty++;
        qtyVal.textContent = qty;
        btnAddCart.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg> ${t('product.addToCart', { amount: formatMoney(product.price * qty) })}`;
      }
    });
    btnAddCart.addEventListener('click', async () => {
      const ok = await store.addToCart(product, qty);
      if (ok) {
        showToast(t('toast.addedToCart'), t('toast.addedToCartMsg', { name: product.name }), 'success');
        closeProductModal();
      }
    });
  }

  // Booking Trigger (for services)
  const btnBook = container.querySelector('#btn-modal-book-now');
  if (btnBook) {
    btnBook.addEventListener('click', () => {
      closeProductModal();
      openBookingModal(product);
    });
  }

  // Review Star Selector
  const starBtns = container.querySelectorAll('#review-star-selector button');
  starBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      userRatingInput = parseInt(btn.dataset.star, 10);
      starBtns.forEach(b => {
        const star = parseInt(b.dataset.star, 10);
        const svg = b.querySelector('svg');
        if (svg) svg.setAttribute('fill', star <= userRatingInput ? 'currentColor' : 'var(--border-color)');
      });
    });
  });

  // Submit Review (stored server-side; "verified" is decided by the server)
  const btnSubmitRev = container.querySelector('#btn-submit-review');
  const reviewInput = container.querySelector('#review-comment-input');
  if (btnSubmitRev && reviewInput) {
    btnSubmitRev.addEventListener('click', async () => {
      const comment = reviewInput.value.trim();
      if (!comment) {
        showToast(t('toast.commentRequired'), t('toast.commentRequiredMsg'), 'error');
        return;
      }

      const user = store.get('currentUser');
      if (!user) {
        if (window.openAuthModal) window.openAuthModal('login');
        return;
      }

      const btn = btnSubmitRev;
      setButtonLoading(btn, true, t('product.submittingReview'));

      try {
        await api.catalog.addReview(product.id, { rating: userRatingInput, comment });
        showToast(t('toast.reviewSubmitted'), t('toast.reviewSubmittedMsg'), 'success');
        reviewInput.value = '';
        await loadProductDetail(container);
        renderModalContent(container);
      } catch (err) {
        showToast(t('toast.reviewFailed'), err.detail || err.message || '', 'error');
        setButtonLoading(btn, false);
      }
    });
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}
