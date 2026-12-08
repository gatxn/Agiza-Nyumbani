/**
 * Main Application Orchestrator & View Router
 * Multi-Vendor Marketplace Platform
 */

import { store } from './state.js';
import { t, setLanguage, applyDocumentLanguage, LANGUAGES } from './i18n.js';
import { restoreSession, isAuthenticated, isAdmin, logout } from './auth.js';
import { api } from './api.js';
import { renderLandingPage } from './views/landing.js';
import { renderStorefront } from './views/storefront.js';
import { renderUserHub } from './views/user-hub.js';
import { renderAdminPortal } from './views/admin-portal.js';
import { renderDeliveryPortal } from './views/delivery-portal.js';
import { openCartDrawer, showCartDrawer, hideCartDrawer, showCheckoutModal, hideCheckoutModal, resumeHostedPayment } from './views/cart-checkout.js';
import { openAuthModal } from './views/auth-modal.js';
import { openProductModal, showProductModal, hideProductModal } from './views/product-modal.js';
import { formatMoney } from './currency.js';
import { initRouter, navigate, replace } from './router.js';

// Inline event handlers in rendered templates call these helpers directly.
// Expose them globally (they are module-scoped imports/declarations otherwise).
window.showToast = showToast;
window.openAuthModal = openAuthModal;

// Google Sign-In runtime configuration (public client id only).
// The client id is fetched from the backend (read from .env server-side) and is
// a public OAuth identifier. The client SECRET never reaches the browser.
let googleClientId = '';
let googleScriptPromise = null;

export function getGoogleClientId() {
  return googleClientId;
}

function loadGoogleConfig() {
  fetch('/api/config', { cache: 'no-store' })
    .then(res => (res.ok ? res.json() : {}))
    .then(cfg => {
      googleClientId = String(cfg.googleClientId || '').trim();
      if (googleClientId) {
        loadGoogleScript().then(() => {
          document.dispatchEvent(new CustomEvent('googleauth:ready'));
        }).catch(() => { /* GIS unavailable; button stays hidden */ });
      }
    })
    .catch(() => { googleClientId = ''; });
}

function loadGoogleScript() {
  if (googleScriptPromise) return googleScriptPromise;
  if (typeof window.google !== 'undefined' && window.google.accounts) {
    googleScriptPromise = Promise.resolve();
    return googleScriptPromise;
  }
  googleScriptPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      googleScriptPromise = null;
      reject(new Error('Failed to load Google Identity Services'));
    };
    document.head.appendChild(s);
  });
  return googleScriptPromise;
}

// Initialize App
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  applyDocumentLanguage(store.get('language') || 'en');
  loadGoogleConfig();

  renderAppStructure();
  renderHeader();
  renderFooter();

  // Subscribe to state changes
  store.subscribe('activeView', () => {
    renderHeader();
    renderActiveView();
  });

  store.subscribe('currentUser', () => {
    renderHeader();
    renderActiveView();
  });

  store.subscribe('session', () => {
    renderHeader();
    renderActiveView();
  });

  store.subscribe('cart', () => {
    renderHeader();
  });

  store.subscribe('theme', (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
  });

  store.subscribe('language', (lang) => {
    applyDocumentLanguage(lang);
    renderHeader();
    renderFooter();
    renderActiveView();
  });

  // Sync URL-driven overlays (product modal / cart drawer / checkout) with the
  // current route on pushState, popstate and direct URL access.
  window.addEventListener('routechange', (e) => {
    const { route, viewChanged } = e.detail;

    if (route.view && !viewChanged) {
      renderActiveView();
    }

    if (route.productId) {
      const p = (store.get('products') || []).find(x => x.id === route.productId);
      if (p) showProductModal(p);
    } else {
      hideProductModal();
    }

    if (route.overlay === 'cart') {
      showCartDrawer();
    } else {
      hideCartDrawer();
    }

    if (route.overlay === 'checkout') {
      if ((store.get('cart') || []).length > 0) showCheckoutModal();
    } else {
      hideCheckoutModal();
    }

    if (route.authModal) {
      openAuthModal(route.authModal);
    }
  });

  // Client-side routing: restore the view from the current URL and enable
  // Back/Forward support via history.pushState / popstate. The store must be
  // hydrated from the backend first so the active view has data to render.
  initApp();
});

async function initApp() {
  try {
    const data = await api.bootstrap();
    store.hydrate(data);
  } catch (err) {
    console.error('Bootstrap failed:', err);
    store.hydrate({
      config: {}, categories: [], vendors: [], products: [],
      user: null, cart: { items: [], count: 0, subtotal: 0 }, unreadNotifications: 0,
    });
    showToast(t('toast.connectionError'), err.detail || err.message || 'Unable to load data.', 'error');
  }
  restoreSession();
  initRouter();

  // Coming back from Pesapal's payment page.
  const params = new URLSearchParams(location.search);
  const intentId = params.get('payment_intent');
  if (intentId) {
    history.replaceState({}, '', location.pathname);
    resumeHostedPayment(intentId);
  }
}

// Theme Management
function initTheme() {
  const currentTheme = store.get('theme') || 'light';
  document.documentElement.setAttribute('data-theme', currentTheme);
}

function toggleTheme() {
  const current = store.get('theme') || 'light';
  const next = current === 'light' ? 'dark' : 'light';
  store.set('theme', next);
  showToast(t('toast.themeChanged'), t('toast.themeSwitched', { theme: t(`toast.${next}`) }), 'info');
}

function toggleLanguage() {
  const current = store.get('language') || 'en';
  const next = current === 'en' ? 'sw' : 'en';
  setLanguage(next);
  showToast(t('toast.languageChanged'), t('toast.languageChangedMsg', { language: LANGUAGES[next].label }), 'info');
}

// Return the user to the Landing Page, closing any open modal/drawer via route.
function navigateHome() {
  navigate('/');
}
// Expose for inline onclick handlers in header/footer markup
window.marketplaceNavigateHome = navigateHome;

// App DOM Shell
function renderAppStructure() {
  const app = document.getElementById('app');
  app.innerHTML = `
    <a href="#main-view-container" class="skip-link">${t('common.skipToContent')}</a>

    <!-- Global Sticky Header -->
    <header class="site-header" id="site-header"></header>

    <!-- Main View Container (Defaults to Landing Page) -->
    <main class="container" id="main-view-container" tabindex="-1" style="flex: 1; outline: none;"></main>

    <!-- Global Footer -->
    <footer id="site-footer" style="background: var(--bg-surface); border-top: 1px solid var(--border-color); padding: var(--space-8) var(--space-6); margin-top: auto;"></footer>

    <!-- Toast Notification Container -->
    <div class="toast-container" id="toast-container"></div>
  `;
}

// Global Header Component
let cartWasVisible = false; // tracks cart visibility transitions for the appear animation

function renderHeader() {
  const header = document.getElementById('site-header');
  if (!header) return;

  const user = store.get('currentUser');
  const cart = store.get('cart') || [];
  const cartCount = cart.reduce((s, i) => s + i.quantity, 0);
  const cartVisible = cartCount > 0;
  const cartJustAppeared = cartVisible && !cartWasVisible;
  cartWasVisible = cartVisible;
  const activeView = store.get('activeView');
  const isAdmin = user?.role === 'ADMIN';
  const isDriver = user?.role === 'DRIVER';
  const isLoggedIn = !!user;
  const lang = store.get('language') || 'en';

  header.innerHTML = `
    <div class="container header-main">
      <!-- Brand Logo -->
      <a href="#" class="brand-logo" onclick="event.preventDefault(); window.marketplaceNavigateHome();">
        <div class="brand-icon-box">
          <img src="/images/954411346116475737.jpg" alt="Agiza Nyumbani logo">
        </div>
        <div class="brand-name">Agiza<span>Nyumbani</span></div>
      </a>

      <!-- Clean Navigation Links -->
      <nav class="flex items-center gap-2" style="font-size: var(--text-sm); font-weight: var(--font-semibold);">
        <button class="btn btn-ghost btn-sm ${activeView === 'landing' ? 'active' : ''}" onclick="window.marketplaceNavigateHome();">
          ${t('common.home')}
        </button>
      </nav>

      <!-- Global Search Auto-Suggest -->
      <div class="search-wrapper">
        <div class="search-input-group">
          <svg class="search-icon-left" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          <input type="text" class="search-input" id="global-search-input" placeholder="${escapeHtml(t('header.searchPlaceholder'))}" value="${escapeHtml(store.get('searchQuery') || '')}" autocomplete="off">
          <button class="search-clear-btn" id="search-clear" title="${t('header.clearSearch')}">✕</button>
        </div>
        <div class="suggest-dropdown" id="search-suggest-dropdown"></div>
      </div>

      <!-- Navigation & Action Controls -->
      <div class="header-actions">
        <!-- Language Toggle -->
        <button class="lang-toggle-btn" id="btn-lang-toggle" title="${t('common.language')}">
          <span class="lang-code ${lang === 'sw' ? 'active' : ''}">SW</span>
          <span class="lang-sep">|</span>
          <span class="lang-code ${lang === 'en' ? 'active' : ''}">EN</span>
        </button>

        <!-- Theme Toggle -->
        <button class="theme-toggle-btn" id="btn-theme-toggle" title="${t('header.toggleTheme')}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>
        </button>

        <!-- Cart Trigger (only visible while the cart is not empty) -->
        ${cartVisible ? `
          <button class="header-btn ${cartJustAppeared ? 'cart-enter' : ''}" id="btn-open-cart" title="${t('header.viewCart')}">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>
            <span class="cart-count-badge" id="cart-badge">${cartCount}</span>
          </button>
        ` : ''}

        <!-- User Authentication & Profile -->
        ${!isLoggedIn ? `
          <button class="btn btn-outline btn-sm" id="btn-auth-trigger">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"></path><polyline points="10 17 15 12 10 7"></polyline><line x1="15" y1="12" x2="3" y2="12"></line></svg>
            ${t('common.signIn')}
          </button>
          <button class="btn btn-primary btn-sm" id="btn-signup-trigger">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="20" y1="8" x2="20" y2="14"></line><line x1="23" y1="11" x2="17" y2="11"></line></svg>
            ${t('common.signUp')}
          </button>
        ` : isAdmin ? `
          <button class="header-btn" onclick="window.marketplaceNavigate('/admin');" style="background: var(--danger-subtle); color: var(--danger); border-color: var(--danger); font-weight: bold;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
            ${t('header.adminPanel')}
          </button>
          <button class="user-menu-btn" id="btn-auth-trigger" onclick="window.marketplaceNavigate('/admin');">
            <div class="user-avatar" style="background: var(--danger-subtle); color: var(--danger);">
              ${(user?.first_name || 'A')[0]}
            </div>
            <span class="user-name-text">${t('common.admin')}</span>
          </button>
        ` : isDriver ? `
          <button class="header-btn" onclick="window.marketplaceNavigate('/driver');" style="background: var(--primary-subtle); color: var(--primary); border-color: var(--primary);">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="6" width="15" height="12" rx="2"></rect><path d="M16 10h3.5a1 1 0 0 1 .9.55L22 14v4a1 1 0 0 1-1 1h-2"></path><circle cx="6" cy="18.5" r="2.5"></circle><circle cx="17.5" cy="18.5" r="2.5"></circle></svg>
            ${t('header.driverPortal')}
          </button>
          <button class="user-menu-btn" id="btn-auth-trigger" onclick="window.marketplaceNavigate('/driver');">
            <div class="user-avatar">
              ${(user?.first_name || 'D')[0]}
            </div>
            <span class="user-name-text">${escapeHtml(user?.first_name || t('common.driver'))}</span>
          </button>
        ` : `
          <button class="header-btn" onclick="window.marketplaceNavigate('/account');" ${['user-hub', 'customer-portal', 'vendor-portal'].includes(activeView) ? 'style="background: var(--primary-subtle); color: var(--primary); border-color: var(--primary);"' : ''}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
            ${t('header.myHub')}
          </button>
          <button class="user-menu-btn" id="btn-auth-trigger" onclick="window.marketplaceNavigate('/account?tab=profile');">
            <div class="user-avatar" style="overflow: hidden;">
              ${user?.profile_image
                ? `<img src="${escapeHtml(user.profile_image)}" alt="" style="width: 100%; height: 100%; object-fit: cover; border-radius: inherit;">`
                : (user?.first_name || 'U')[0]}
            </div>
            <span class="user-name-text">${escapeHtml(user?.first_name || 'Account')}</span>
          </button>
        `}

        ${isLoggedIn ? `
          <button class="btn btn-outline btn-sm" id="btn-signout" title="${t('common.signOut')}" style="border-color: var(--border-color);">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>
            ${t('common.signOut')}
          </button>
        ` : ''}
      </div>
    </div>
  `;

  attachHeaderEvents();
}

// Unlike the rest of the header/view content, the footer doesn't depend on
// activeView/currentUser/cart/theme — only on language — so it's only
// re-rendered from the language subscriber, not every store change.
function renderFooter() {
  const footer = document.getElementById('site-footer');
  if (!footer) return;

  footer.innerHTML = `
    <div class="container flex justify-between items-center flex-wrap gap-4" style="font-size: var(--text-xs); color: var(--text-muted);">
      <div class="flex items-center gap-3">
        <div style="width: 28px; height: 28px; border-radius: var(--radius-md); overflow: hidden; flex-shrink: 0;">
          <img src="/images/954411346116475737.jpg" alt="Agiza Nyumbani logo" style="width: 100%; height: 100%; object-fit: cover;">
        </div>
        <div>
          <strong>Agiza Nyumbani</strong> • ${t('footer.tagline')}
        </div>
      </div>
      <div class="flex gap-6">
        <a href="#" onclick="event.preventDefault(); window.marketplaceNavigateHome();">${t('common.home')}</a>
        <a href="#" onclick="event.preventDefault(); window.marketplaceNavigate('/products');">${t('footer.marketplaceCatalog')}</a>
        <a href="#" onclick="event.preventDefault(); openAuthModal('login');">${t('common.signIn')}</a>
        <a href="#" onclick="event.preventDefault(); openAuthModal('signup');">${t('common.signUp')}</a>
      </div>
      <div>
        ${t('footer.copyright')}
      </div>
    </div>
  `;
}

function attachHeaderEvents() {
  const header = document.getElementById('site-header');

  // Language Toggle
  const btnLang = header.querySelector('#btn-lang-toggle');
  if (btnLang) btnLang.addEventListener('click', toggleLanguage);

  // Theme Toggle
  const btnTheme = header.querySelector('#btn-theme-toggle');
  if (btnTheme) btnTheme.addEventListener('click', toggleTheme);

  // Cart Drawer
  const btnCart = header.querySelector('#btn-open-cart');
  if (btnCart) btnCart.addEventListener('click', openCartDrawer);

  // Auth Modal
  const btnAuth = header.querySelector('#btn-auth-trigger');
  if (btnAuth && !store.get('currentUser')) btnAuth.addEventListener('click', () => openAuthModal('login'));

  // Sign Up Modal
  const btnSignup = header.querySelector('#btn-signup-trigger');
  if (btnSignup && !store.get('currentUser')) btnSignup.addEventListener('click', () => openAuthModal('signup'));

  // Secure Logout
  const btnSignOut = header.querySelector('#btn-signout');
  if (btnSignOut) {
    btnSignOut.addEventListener('click', () => {
      logout();
      showToast(t('toast.signedOut'), t('toast.signedOutMsg'), 'info');
      navigateHome();
    });
  }

  // Live Auto-Suggest Search
  const searchInput = header.querySelector('#global-search-input');
  const suggestDropdown = header.querySelector('#search-suggest-dropdown');
  const searchClear = header.querySelector('#search-clear');

  if (searchInput && suggestDropdown && searchClear) {
    searchInput.addEventListener('input', (e) => {
      const query = e.target.value.trim().toLowerCase();
      searchClear.style.display = query ? 'block' : 'none';

      if (query.length < 2) {
        suggestDropdown.classList.remove('active');
        store.set('searchQuery', query);
        return;
      }

      const products = store.get('products') || [];
      const matches = products.filter(p => 
        p.name.toLowerCase().includes(query) ||
        p.description.toLowerCase().includes(query) ||
        p.vendor_name.toLowerCase().includes(query) ||
        p.category_name.toLowerCase().includes(query)
      ).slice(0, 6);

      if (matches.length > 0) {
        suggestDropdown.innerHTML = `
          <div class="suggest-header">${t('header.catalogMatches', { count: matches.length })}</div>
          ${matches.map(m => `
            <div class="suggest-item" data-id="${m.id}">
              <div class="suggest-item-left">
                <img class="suggest-thumb" src="${m.images[0]}" alt="">
                <div>
                  <div class="suggest-title">${escapeHtml(m.name)}</div>
                  <div class="suggest-sub">${escapeHtml(m.vendor_name)} • ${escapeHtml(m.category_name)}</div>
                </div>
              </div>
              <div class="suggest-price">${formatMoney(m.price)}${m.pricing_type === 'hourly' ? '/hr' : ''}</div>
            </div>
          `).join('')}
        `;
        suggestDropdown.classList.add('active');

        suggestDropdown.querySelectorAll('.suggest-item').forEach(item => {
          item.addEventListener('click', () => {
            const prod = products.find(p => p.id === item.dataset.id);
            if (prod) {
              suggestDropdown.classList.remove('active');
              openProductModal(prod);
            }
          });
        });
      } else {
        suggestDropdown.innerHTML = `
          <div style="padding: var(--space-4); font-size: var(--text-xs); color: var(--text-muted); text-align: center;">
            ${t('header.noMatches', { query: escapeHtml(query) })}
          </div>
        `;
        suggestDropdown.classList.add('active');
      }

      store.set('searchQuery', query);
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        suggestDropdown.classList.remove('active');
        const query = searchInput.value.trim();
        const cat = store.get('activeView') === 'storefront' ? store.get('selectedCategory') : null;
        const catPath = cat && cat !== 'all' ? '/categories/' + encodeURIComponent(cat) : null;
        if (query) {
          navigate(catPath ? catPath + '?q=' + encodeURIComponent(query) : '/search?q=' + encodeURIComponent(query));
        } else {
          navigate(catPath || '/products');
        }
      }
    });

    searchClear.addEventListener('click', () => {
      searchInput.value = '';
      searchClear.style.display = 'none';
      suggestDropdown.classList.remove('active');
      store.set('searchQuery', '');
    });

    document.addEventListener('click', (e) => {
      if (!header.querySelector('.search-wrapper')?.contains(e.target)) {
        suggestDropdown.classList.remove('active');
      }
    });
  }
}

// Render the Active View
function renderActiveView() {
  const container = document.getElementById('main-view-container');
  if (!container) return;

  const view = store.get('activeView') || 'landing';

  // Every route except landing gets the brand-yellow page backdrop (see
  // views.css `body.view-bg-tinted`) — a signed-out visitor on landing keeps
  // the dedicated hero/slideshow background instead, but a signed-in user
  // returning to landing gets the same solid backdrop as every other page
  // (landing.js also skips the marketing headline + slideshow for them).
  const NON_LANDING_VIEWS = ['admin-portal', 'user-hub', 'customer-portal', 'vendor-portal', 'storefront', 'delivery-portal'];
  const landingSignedIn = view === 'landing' && !!store.get('currentUser');
  document.body.classList.toggle('view-bg-tinted', NON_LANDING_VIEWS.includes(view) || landingSignedIn);

  // Protected route guards (server/state store is the source of truth)
  if (view === 'admin-portal') {
    if (!isAdmin()) {
      replace('/');
      showToast(t('toast.accessDenied'), t('toast.accessDeniedMsg'), 'error');
      return;
    }
    renderAdminPortal(container);
  } else if (view === 'delivery-portal') {
    const user = store.get('currentUser');
    if (!user) {
      replace('/');
      openAuthModal('login');
      return;
    }
    if (user.role !== 'DRIVER') {
      replace('/');
      showToast(t('toast.accessDenied'), t('toast.accessDeniedMsg'), 'error');
      return;
    }
    renderDeliveryPortal(container);
  } else if (view === 'user-hub' || view === 'customer-portal' || view === 'vendor-portal') {
    if (!isAuthenticated()) {
      replace('/');
      openAuthModal('login');
      return;
    }
    if (store.get('currentUser')?.role === 'DRIVER') {
      replace('/driver');
      return;
    }
    renderUserHub(container, store.get('hubMode'));
  } else if (view === 'landing') {
    renderLandingPage(container);
  } else if (view === 'storefront') {
    renderStorefront(container);
  } else {
    renderLandingPage(container);
  }
}

// Toast Notifications System
export function showToast(title, message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;

  const icon = type === 'success' ? '✓' : type === 'error' ? '✕' : 'ℹ';
  const iconColor = type === 'success' ? 'var(--success)' : type === 'error' ? 'var(--danger)' : 'var(--primary)';

  toast.innerHTML = `
    <div class="toast-icon" style="color: ${iconColor}; font-weight: bold; font-size: 16px;">
      ${icon}
    </div>
    <div class="toast-content">
      <div class="toast-title">${escapeHtml(title)}</div>
      <div class="toast-msg">${escapeHtml(message)}</div>
    </div>
    <button class="toast-close">✕</button>
  `;

  toast.querySelector('.toast-close').addEventListener('click', () => {
    toast.classList.add('toast-leave');
    setTimeout(() => toast.remove(), 200);
  });

  container.appendChild(toast);

  setTimeout(() => {
    if (toast.parentElement) {
      toast.classList.add('toast-leave');
      setTimeout(() => toast.remove(), 200);
    }
  }, 4000);
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}
