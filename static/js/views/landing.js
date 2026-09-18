/**
 * Fast-Loading Landing Page & Business Showcase View
 * Multi-Vendor Marketplace Platform
 */

import { store, getVendorStatus } from '../state.js';
import { t } from '../i18n.js';
import { openProductModal } from './product-modal.js';
import { openBookingModal } from './booking-modal.js';
import { openAuthModal } from './auth-modal.js';
import { showToast } from '../app.js';
import { formatMoney } from '../currency.js';
import { navigate } from '../router.js';
import { api } from '../api.js';
import { categoryCarouselHtml, initCategoryCarousel } from './category-carousel.js';

let businessFilter = 'all'; // 'all' | 'goods' | 'services'

// Hero background slideshow — photos live outside /static, served from /images.
const HERO_SLIDESHOW_IMAGES = [
  '3166662233441836.jpg',
  '46724914879398466.jpg',
  '69524387997477369.jpg',
  'Circular Foods Are The Absolute Best Foods And This Is Proof.jpg',
  'Jack Daniels Burgers.jpg',
  'This item is unavailable - Etsy.jpg',
  'Um dia de salão, passe para o lado! 🫧 Afinal….jpg',
  'de Dior Homme __.jpg',
  '🎧 Maris SonicStorm™ — Sound You Can Feel Before You\'re Born.jpg',
];
let heroSlideshowTimer = null;

export function renderLandingPage(container) {
  const loggedIn = !!store.get('currentUser');
  const vendors = store.get('vendors') || [];
  const products = store.get('products') || [];
  const categories = (store.get('categories') || []).filter(c => c.slug !== 'all');
  const verifiedVendors = vendors;

  // Filter businesses
  const filteredVendors = verifiedVendors.filter(v => {
    const vProducts = products.filter(p => p.vendor_id === v.id);
    if (businessFilter === 'goods') return vProducts.some(p => p.type === 'product');
    if (businessFilter === 'services') return vProducts.some(p => p.type === 'service');
    return true;
  });

  const featuredItems = products.filter(p => p.is_featured || p.rating >= 4.8).slice(0, 4);

  const vendor = vendorActionSpec();

  // Honest stats from live catalog data.
  const servicesCount = products.filter(p => p.type === 'service').length;
  const rated = products.filter(p => p.rating && p.rating > 0);
  const avgRating = rated.length
    ? (rated.reduce((sum, p) => sum + p.rating, 0) / rated.length).toFixed(1)
    : '—';

  container.innerHTML = `
    <!-- Fast Hero Section -->
    <section class="landing-hero">
      ${loggedIn ? '' : `
        <div class="landing-hero-slideshow" id="hero-slideshow" aria-hidden="true">
          ${HERO_SLIDESHOW_IMAGES.map((file, i) => `
            <img class="hero-slide${i === 0 ? ' active' : ''}" src="/images/${encodeURIComponent(file)}?v=1" alt="" loading="eager" fetchpriority="${i === 0 ? 'high' : 'low'}">
          `).join('')}
        </div>
      `}
      <div class="landing-hero-decor" aria-hidden="true">
        <div class="hero-float-icon f1">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"></path><path d="M3 6h18"></path><path d="M16 10a4 4 0 0 1-8 0"></path></svg>
        </div>
        <div class="hero-float-icon f2">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8V21H3V8"></path><path d="M1 3h22v5H1z"></path><path d="M10 12h4"></path></svg>
        </div>
        <div class="hero-float-icon f3">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path></svg>
        </div>
        <div class="hero-float-icon f4">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
        </div>
      </div>
      <div class="landing-hero-grid">
        <div>
          <div class="landing-badge">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
            ${t('landing.badge')}
          </div>
          ${loggedIn ? '' : `
            <h1 class="landing-title">
              ${t('landing.title')} <span>${t('landing.titleHighlight')}</span>
            </h1>
            <p class="landing-subtitle">
              ${t('landing.subtitle')}
            </p>
          `}

          <div class="landing-cta-group">
            <button class="btn btn-primary btn-lg" id="btn-landing-explore">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
              ${t('landing.exploreCatalog')}
            </button>
            <button class="btn btn-secondary btn-lg" id="btn-landing-vendors">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
              ${t('landing.viewBusinesses')}
            </button>
          </div>

          <!-- Hero Search + Vendor Action -->
          <div class="hero-search-row" ${loggedIn ? 'style="width: 100%;"' : ''}>
            <div class="hero-search" ${loggedIn ? 'style="max-width: 100%; flex: 1 1 auto;"' : ''}>
              <button type="button" class="hero-search-icon-btn" id="btn-landing-hero-search" aria-label="${t('landing.searchAria')}" title="${t('landing.searchBtn')}">
                <svg class="hero-search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
              </button>
              <input type="text" id="landing-hero-search" placeholder="${escapeHtml(t('header.searchPlaceholder'))}" autocomplete="off" aria-label="${t('landing.searchAria')}">
              <span class="hero-search-divider"></span>
              <span class="hero-search-location">${t('landing.allLocations')}</span>
            </div>
            ${loggedIn ? '' : `
              <button type="button" class="btn btn-primary btn-lg hero-vendor-btn" id="btn-landing-vendor-action" aria-label="${escapeHtml(vendor.label)}">
                ${vendorSvg(vendor.icon)} ${vendor.label}
              </button>
            `}
          </div>

          ${loggedIn ? `
            <div style="text-align: center; margin-top: var(--space-2);">
              <button type="button" class="btn btn-primary btn-lg hero-vendor-btn" id="btn-landing-vendor-action" style="min-width: 320px;" aria-label="${escapeHtml(vendor.label)}">
                ${vendorSvg(vendor.icon)} ${vendor.label}
              </button>
            </div>
          ` : ''}
        </div>

        </div>

      ${loggedIn ? '' : `
        <!-- Fast Stats Bar -->
        <div class="landing-stats-bar">
          <div class="landing-stat-item">
            <div class="landing-stat-num">${verifiedVendors.length}</div>
            <div class="landing-stat-lbl">${t('landing.statPermits')}</div>
          </div>
          <div class="landing-stat-item">
            <div class="landing-stat-num">${avgRating}/5</div>
            <div class="landing-stat-lbl">${t('landing.statRating')}</div>
          </div>
          <div class="landing-stat-item">
            <div class="landing-stat-num">${servicesCount}</div>
            <div class="landing-stat-lbl">${t('landing.statBooking')}</div>
          </div>
          <div class="landing-stat-item">
            <div class="landing-stat-num">10%</div>
            <div class="landing-stat-lbl">${t('landing.statFee')}</div>
          </div>
        </div>
      `}
    </section>

    <!-- Category Taxonomy Infinite Carousel -->
    ${categoryCarouselHtml({
      categories,
      products,
      title: t('landing.exploreCategory'),
      description: t('landing.exploreCategoryDesc'),
      label: t('landing.exploreCategory')
    })}

    <!-- Business & Offerings Showcase -->
    <section class="business-showcase-section" id="section-businesses">
      <div class="section-header-row">
        <div>
          <h2 class="section-title">${t('landing.verifiedBusinesses')}</h2>
          <p class="section-desc">${t('landing.verifiedBusinessesDesc')}</p>
        </div>

        <!-- Filter Pills for Businesses -->
        <div class="flex gap-2">
          <button class="demo-pill ${businessFilter === 'all' ? 'active' : ''}" onclick="window.marketplaceSetBusinessFilter('all')">
            ${t('landing.allBusinesses')} (${verifiedVendors.length})
          </button>
          <button class="demo-pill ${businessFilter === 'goods' ? 'active' : ''}" onclick="window.marketplaceSetBusinessFilter('goods')">
            ${t('landing.goodsMerchants')}
          </button>
          <button class="demo-pill ${businessFilter === 'services' ? 'active' : ''}" onclick="window.marketplaceSetBusinessFilter('services')">
            ${t('landing.serviceProviders')}
          </button>
        </div>
      </div>

      <div class="business-cards-grid">
        ${filteredVendors.map(vendor => {
          const profile = vendor.vendor_profile || {};
          const vProducts = products.filter(p => p.vendor_id === vendor.id);
          const topOfferings = vProducts.slice(0, 3);
          const hasServices = vProducts.some(p => p.type === 'service');

          return `
            <div class="business-card">
              <div class="business-card-top">
                <div class="business-avatar">
                  ${escapeHtml((profile.business_name || 'B')[0])}
                </div>
                <div class="business-meta">
                  <div class="business-name">
                    ${escapeHtml(profile.business_name || vendor.username)}
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--success)" stroke-width="2.5"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
                  </div>
                  <div class="business-cat-pill-row">
                    ${vendorCategories(profile).map(c => `<span class="business-cat-pill">${escapeHtml(c)}</span>`).join('')}
                  </div>
                  <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px; display: flex; align-items: center; gap: 4px;">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
                    ${escapeHtml(profile.business_address)}
                  </div>
                </div>
              </div>

              <div class="business-card-body">
                <p class="business-description">
                  ${escapeHtml(profile.business_description)}
                </p>

                <!-- Top Offerings Preview -->
                <div>
                  <div style="font-size: 11px; font-weight: bold; text-transform: uppercase; color: var(--text-muted); margin-bottom: 6px;">
                    ${t('landing.popularOfferings')} (${t('landing.totalOfferings', { count: vProducts.length })})
                  </div>
                  <div class="business-offerings-preview">
                    ${topOfferings.map(item => `
                      <div class="offering-mini-item">
                        <span class="offering-mini-name" onclick="window.marketplaceOpenDetail('${item.id}')" style="cursor: pointer;" title="${escapeHtml(item.name)}">
                          ${escapeHtml(item.name)}
                        </span>
                        <span class="offering-mini-price">${formatMoney(item.price)}${item.pricing_type === 'hourly' ? t('common.perHour') : ''}</span>
                      </div>
                    `).join('')}
                  </div>
                </div>
              </div>

              <div class="business-card-footer">
                <div class="flex items-center gap-1" style="font-size: var(--text-xs);">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="color: var(--warning);"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                  <strong>${profile.rating ? profile.rating.toFixed(1) : '—'}</strong>
                  <span style="color: var(--text-muted);">(${profile.reviews_count || 0} ${t('common.reviews')})</span>
                </div>

                <div class="flex gap-2">
                  <button class="btn btn-secondary btn-sm" onclick="window.marketplaceFilterByVendor('${vendor.id}')">
                    ${t('header.exploreCatalog')}
                  </button>
                  ${hasServices ? `
                    <button class="btn btn-primary btn-sm" onclick="window.marketplaceQuickBookVendor('${vendor.id}')">
                      ${t('common.bookNow')}
                    </button>
                  ` : ''}
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </section>

    <!-- Featured Offerings Direct Access -->
    <section style="margin-bottom: var(--space-12);">
      <div class="section-header-row">
        <div>
          <h2 class="section-title">${t('landing.trendingTitle')}</h2>
          <p class="section-desc">${t('landing.trendingDesc')}</p>
        </div>
        <button class="btn btn-outline btn-sm" onclick="window.marketplaceNavigate('/products')">
          ${t('landing.viewAllListings', { count: products.length })}
        </button>
      </div>

      <div class="products-grid">
        ${featuredItems.map(p => `
          <div class="product-card" data-product-id="${p.id}">
            <div class="product-thumb-wrap" onclick="window.marketplaceOpenDetail('${p.id}')">
              <img class="product-thumb" src="${p.images[0]}" alt="${escapeHtml(p.name)}" loading="lazy">
              <div class="product-badge-overlay">
                <span class="badge ${p.type === 'service' ? 'badge-info' : 'badge-primary'}">
                  ${p.type === 'service' ? t('common.serviceAppointment') : t('common.physicalGood')}
                </span>
              </div>
              <button class="product-quick-view-btn" onclick="event.stopPropagation(); window.marketplaceOpenDetail('${p.id}')">
                ${t('common.quickView')}
              </button>
            </div>

            <div class="product-details">
              <div class="product-vendor-row">
                <span class="product-vendor-link">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
                  ${escapeHtml(p.vendor_name)}
                </span>
              </div>

              <h3 class="product-title" onclick="window.marketplaceOpenDetail('${p.id}')">
                ${escapeHtml(p.name)}
              </h3>

              <div class="product-rating-row">
                <div class="star-rating">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                  <strong>${(p.rating || 0).toFixed(1)}</strong>
                </div>
                <span class="star-rating-count">(${p.reviews_count || 0} ${t('common.reviews')})</span>
              </div>

              <div class="product-footer-row">
                <div class="product-price-box">
                  <div class="product-price">
                    ${formatMoney(p.price)}${p.pricing_type === 'hourly' ? `<span class="price-unit">${t('common.perHour')}</span>` : ''}
                  </div>
                </div>

                ${p.type === 'service' ? `
                  <button class="btn btn-primary btn-sm" onclick="event.stopPropagation(); window.marketplaceOpenBooking('${p.id}')">
                    ${t('common.bookNow')}
                  </button>
                ` : `
                  <button class="btn btn-outline btn-sm" onclick="event.stopPropagation(); window.marketplaceAddToCart('${p.id}')">
                    ${t('common.addToCart')}
                  </button>
                `}
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    </section>

    <!-- Trust & Platform Security Banner -->
    <section class="landing-trust-banner">
      <div class="trust-item">
        <div class="trust-icon-box">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
        </div>
        <div>
          <h4 class="trust-item-title">${t('landing.trustPermits')}</h4>
          <p class="trust-item-desc">${t('landing.trustPermitsDesc')}</p>
        </div>
      </div>

      <div class="trust-item">
        <div class="trust-icon-box" style="background: var(--primary-subtle); color: var(--primary);">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"></rect><line x1="1" y1="10" x2="23" y2="10"></line></svg>
        </div>
        <div>
          <h4 class="trust-item-title">${t('landing.trustPayments')}</h4>
          <p class="trust-item-desc">${t('landing.trustPaymentsDesc')}</p>
        </div>
      </div>

      <div class="trust-item">
        <div class="trust-icon-box" style="background: var(--warning-subtle); color: var(--warning);">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
        </div>
        <div>
          <h4 class="trust-item-title">${t('landing.trustAppointments')}</h4>
          <p class="trust-item-desc">${t('landing.trustAppointmentsDesc')}</p>
        </div>
      </div>
    </section>

    <!-- Vendor Onboarding Fast CTA -->
    <section class="vendor-cta-section">
      <h3 style="font-size: var(--text-2xl); font-weight: var(--font-extrabold); color: var(--text-main); margin-bottom: var(--space-2);">
        ${t('landing.vendorCtaTitle')}
      </h3>
      <p style="font-size: var(--text-sm); color: var(--text-muted); max-width: 600px; margin: 0 auto var(--space-5);">
        ${t('landing.vendorCtaDesc')}
      </p>
      <div class="flex justify-center gap-4">
        <button class="btn btn-primary" onclick="openAuthModal('signup')">
          ${t('landing.applyVendor')}
        </button>
        <button class="btn btn-secondary" onclick="openAuthModal('login')">
          ${t('landing.vendorSignIn')}
        </button>
      </div>
    </section>
  `;

  attachLandingEvents(container);
}

// ---- Category Infinite Circular Carousel ------------------------------------

const VENDOR_ACTION_ICONS = {
  briefcase: '<rect x="2" y="7" width="20" height="14" rx="2" ry="2"></rect><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"></path>',
  clock: '<circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>',
  'refresh-cw': '<polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>',
  layout: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="9" y1="21" x2="9" y2="9"></line>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle>',
};

function vendorSvg(name, size = 18) {
  const inner = VENDOR_ACTION_ICONS[name] || VENDOR_ACTION_ICONS.briefcase;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

function vendorActionSpec() {
  const user = store.get('currentUser');
  const status = getVendorStatus(user);
  if (!user) return { label: t('landing.becomeVendor'), icon: 'briefcase', destination: 'auth' };
  if (status === 'NOT_VENDOR') return { label: t('landing.becomeVendor'), icon: 'briefcase', destination: 'apply' };
  if (status === 'PENDING') return { label: t('landing.vendorPending'), icon: 'clock', destination: 'status' };
  if (status === 'REJECTED') return { label: t('landing.vendorRejectedApply'), icon: 'refresh-cw', destination: 'reapply' };
  if (status === 'APPROVED') return { label: t('landing.viewBusiness'), icon: 'layout', destination: 'hub' };
  return { label: t('landing.viewAccount'), icon: 'user', destination: 'account' };
}

async function handleLandingVendorAction() {
  let user = store.get('currentUser');

  // A claimed session is validated server-side so the action always reflects
  // the backend's authoritative vendor status. Expired or invalid sessions
  // fall back to the guest flow instead of erroring.
  if (user) {
    try {
      const me = await api.auth.me();
      if (me && me.user) {
        user = me.user;
        store.set('currentUser', user);
      } else {
        user = null;
        store.set('currentUser', null);
      }
    } catch (e) {
      user = null;
      store.set('currentUser', null);
    }
  }

  if (!user) {
    // Guest: sign in first, then continue straight to the vendor application.
    window.marketplaceVendorIntent = true;
    openAuthModal('login');
    return;
  }

  const status = getVendorStatus(user);
  if (status === 'NOT_VENDOR') { navigate('/account?hub=apply'); return; }
  if (status === 'PENDING') { navigate('/account'); return; }
  if (status === 'REJECTED') { navigate('/account?hub=apply'); return; }
  if (status === 'APPROVED') { navigate('/vendor'); return; }
  navigate('/account');
}

// Hero background slideshow: every 5s the active photo shakes briefly, then
// slides out while the next photo slides in.
function initHeroSlideshow(container) {
  if (heroSlideshowTimer) {
    clearInterval(heroSlideshowTimer);
    heroSlideshowTimer = null;
  }

  const slides = container.querySelectorAll('#hero-slideshow .hero-slide');
  if (slides.length < 2) return;

  let current = 0;
  heroSlideshowTimer = setInterval(() => {
    if (!slides[current].isConnected) {
      clearInterval(heroSlideshowTimer);
      heroSlideshowTimer = null;
      return;
    }

    const next = (current + 1) % slides.length;
    const currentEl = slides[current];
    const nextEl = slides[next];

    // Skip this tick rather than reveal a still-loading (blank) photo.
    if (!nextEl.complete || nextEl.naturalWidth === 0) return;

    currentEl.classList.add('shaking');

    setTimeout(() => {
      currentEl.classList.remove('shaking', 'active');
      currentEl.classList.add('leaving');
      nextEl.classList.add('entering', 'active');

      // setTimeout (not requestAnimationFrame) so this still fires promptly
      // even if the tab is backgrounded, where rAF callbacks can stall.
      setTimeout(() => nextEl.classList.remove('entering'), 20);

      setTimeout(() => currentEl.classList.remove('leaving'), 800);
    }, 450);

    current = next;
  }, 5000);
}

function attachLandingEvents(container) {
  initCategoryCarousel(container, {
    initialSlug: store.get('selectedCategory') || null,
    onSelect: (slug) => navigate('/categories/' + encodeURIComponent(slug))
  });
  initHeroSlideshow(container);
  // Hero CTAs
  const btnExplore = container.querySelector('#btn-landing-explore');
  if (btnExplore) {
    btnExplore.addEventListener('click', () => {
      navigate('/products');
    });
  }

  const btnVendors = container.querySelector('#btn-landing-vendors');
  if (btnVendors) {
    btnVendors.addEventListener('click', () => {
      container.querySelector('#section-businesses')?.scrollIntoView({ behavior: 'smooth' });
    });
  }

  // Hero Search
  const heroSearch = container.querySelector('#landing-hero-search');
  const heroSearchBtn = container.querySelector('#btn-landing-hero-search');
  const runHeroSearch = () => {
    const q = (heroSearch?.value || '').trim();
    navigate(q ? '/search?q=' + encodeURIComponent(q) : '/products');
  };
  if (heroSearchBtn) heroSearchBtn.addEventListener('click', runHeroSearch);
  if (heroSearch) {
    heroSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runHeroSearch();
    });
  }

  // Hero Vendor / Business Action (state-driven, backend-authoritative)
  const vendorActionBtn = container.querySelector('#btn-landing-vendor-action');
  if (vendorActionBtn) {
    vendorActionBtn.addEventListener('click', handleLandingVendorAction);
  }

  // Global window functions for cards
  window.marketplaceSelectCategory = (slug) => {
    navigate('/categories/' + encodeURIComponent(slug));
  };

  window.marketplaceSetBusinessFilter = (filter) => {
    businessFilter = filter;
    renderLandingPage(container);
  };

  window.marketplaceFilterByVendor = (vendorId) => {
    navigate('/products?vendor=' + encodeURIComponent(vendorId));
  };

  window.marketplaceQuickBookVendor = (vendorId) => {
    const products = store.get('products') || [];
    const service = products.find(p => p.vendor_id === vendorId && p.type === 'service');
    if (service) {
      openBookingModal(service);
    } else {
      window.marketplaceFilterByVendor(vendorId);
    }
  };

  window.marketplaceOpenDetail = (productId) => {
    const p = store.get('products').find(item => item.id === productId);
    if (p) openProductModal(p);
  };

  window.marketplaceOpenBooking = (productId) => {
    const p = store.get('products').find(item => item.id === productId);
    if (p) openBookingModal(p);
  };

  window.marketplaceAddToCart = async (productId) => {
    const p = store.get('products').find(item => item.id === productId);
    if (p) {
      const ok = await store.addToCart(p, 1);
      if (ok) showToast(t('toast.addedToCart'), t('toast.addedToCartMsg', { name: p.name }), 'success');
    }
  };
}

function vendorCategories(profile) {
  if (!profile) return [];
  if (Array.isArray(profile.business_categories) && profile.business_categories.length) {
    return profile.business_categories;
  }
  return profile.business_category ? [profile.business_category] : [];
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}
