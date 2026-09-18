/**
 * Client-Side Router: URL <-> view state with full browser history support.
 * Agiza Nyumbani Multi-Vendor Marketplace
 *
 * Routes:
 *   /                        landing
 *   /products                storefront (query: category, q, vendor, sort, view, type, stock, min, max, rating)
 *   /categories/:slug        storefront scoped to a category
 *   /search?q=...            storefront scoped to a search query
 *   /products/:id            storefront + product detail modal
 *   /cart                    cart drawer overlay
 *   /checkout                checkout modal overlay
 *   /account                 user hub (customer activities)
 *   /account?hub=apply       user hub (vendor application)
 *   /vendor                  user hub (vendor business hub), query: tab
 *   /admin                   admin control center, query: tab
 *   /signin  /signup         landing page + auth modal
 *
 * The store stays the source of truth; the router only mirrors navigation into
 * history.pushState/replaceState and applies URL state on popstate/initial load.
 */

import { store } from './state.js';

const VALID_TABS = {
  vendor: new Set(['catalog', 'bookings', 'orders', 'settings']),
  admin: new Set(['vendors', 'payments', 'users', 'categories', 'drivers', 'deliveries']),
  driver: new Set(['available', 'active', 'history', 'settings']),
  customer: new Set(['orders', 'bookings', 'profile'])
};

let syncTimer = null;

function parseQuery(search) {
  const params = new URLSearchParams(search || '');
  const out = {};
  for (const [key, value] of params.entries()) out[key] = value;
  return out;
}

export function parseRoute(path) {
  const full = path || location.pathname + location.search;
  const [pathname, search] = full.split('?');
  const query = parseQuery(search);
  const parts = pathname.replace(/\/+$/, '').split('/').filter(Boolean);

  if (parts.length === 0 || parts[0] === 'index.html') {
    return { name: 'home', view: 'landing' };
  }
  if (parts[0] === 'products' && parts.length === 2) {
    return { name: 'product', view: 'storefront', productId: parts[1], query };
  }
  if (parts[0] === 'products') {
    return { name: 'products', view: 'storefront', query };
  }
  if (parts[0] === 'categories' && parts[1]) {
    let slug = parts[1];
    try { slug = decodeURIComponent(parts[1]); } catch (e) { /* keep raw */ }
    return { name: 'category', view: 'storefront', categorySlug: slug, query: Object.assign({}, query, { category: slug }) };
  }
  if (parts[0] === 'search') {
    return { name: 'search', view: 'storefront', query };
  }
  if (parts[0] === 'cart') {
    return { name: 'cart', overlay: 'cart' };
  }
  if (parts[0] === 'checkout') {
    return { name: 'checkout', overlay: 'checkout' };
  }
  if (parts[0] === 'account') {
    const tab = VALID_TABS.customer.has(query.tab) ? query.tab : 'orders';
    return { name: 'account', view: 'user-hub', hubMode: query.hub === 'apply' ? 'apply' : 'customer', tab };
  }
  if (parts[0] === 'vendor') {
    const tab = VALID_TABS.vendor.has(query.tab) ? query.tab : 'catalog';
    return { name: 'vendor', view: 'user-hub', hubMode: 'vendor', tab };
  }
  if (parts[0] === 'admin') {
    const tab = VALID_TABS.admin.has(query.tab) ? query.tab : 'vendors';
    return { name: 'admin', view: 'admin-portal', tab };
  }
  if (parts[0] === 'driver') {
    const tab = VALID_TABS.driver.has(query.tab) ? query.tab : 'available';
    return { name: 'driver', view: 'delivery-portal', tab };
  }
  if (parts[0] === 'signin') {
    return { name: 'signin', view: 'landing', authModal: 'login' };
  }
  if (parts[0] === 'signup') {
    return { name: 'signup', view: 'landing', authModal: 'signup' };
  }
  return { name: 'home', view: 'landing' };
}

function applyStorefrontQuery(query) {
  // Note: URLSearchParams already decodes query values; do not decode again.
  store.set('selectedCategory', query.category || 'all');
  store.set('searchQuery', query.q || '');
  store.set('filters', {
    type: query.type || 'all',
    vendorId: query.vendor || 'all',
    inStockOnly: query.stock === '1',
    rating: query.rating ? parseFloat(query.rating) || 0 : 0,
    minPrice: query.min ? parseFloat(query.min) || 0 : 0,
    maxPrice: query.max ? parseFloat(query.max) || 5000000 : 5000000
  });
  store.set('sort', query.sort || 'relevance');
  store.set('viewMode', query.view || 'grid');
}

export function buildProductsUrl() {
  const cat = store.get('selectedCategory') || 'all';
  const q = (store.get('searchQuery') || '').trim();
  const filters = store.get('filters') || {};
  const sort = store.get('sort') || 'relevance';
  const viewMode = store.get('viewMode') || 'grid';

  let path = '/products';
  if (cat && cat !== 'all') path = '/categories/' + encodeURIComponent(cat);

  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (filters.type && filters.type !== 'all') params.set('type', filters.type);
  if (filters.vendorId && filters.vendorId !== 'all') params.set('vendor', filters.vendorId);
  if (filters.rating && filters.rating > 0) params.set('rating', String(filters.rating));
  if (typeof filters.minPrice === 'number' && filters.minPrice > 0) params.set('min', String(filters.minPrice));
  if (typeof filters.maxPrice === 'number' && filters.maxPrice < 5000000) params.set('max', String(filters.maxPrice));
  if (filters.inStockOnly) params.set('stock', '1');
  if (sort !== 'relevance') params.set('sort', sort);
  if (viewMode !== 'grid') params.set('view', viewMode);

  const qs = params.toString();
  return qs ? path + '?' + qs : path;
}

function syncStorefrontUrl() {
  if (store.get('activeView') !== 'storefront') return;
  const current = parseRoute();
  if (current.name === 'product') return; // never clobber the product overlay URL
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    const url = buildProductsUrl();
    if (url !== location.pathname + location.search) {
      history.replaceState({}, '', url);
    }
  }, 250);
}

export function applyRoute(route = parseRoute()) {
  const currentView = store.get('activeView');
  const viewChanged = !!route.view && route.view !== currentView;

  if (route.name === 'products' || route.name === 'category' || route.name === 'search') {
    applyStorefrontQuery(route.query || {});
  } else if (route.name === 'account') {
    store.set('hubMode', route.hubMode || 'customer');
    if (window.marketplaceSetCustomerTab) window.marketplaceSetCustomerTab(route.tab);
  } else if (route.name === 'vendor') {
    store.set('hubMode', 'vendor');
    if (window.marketplaceSetVendorTab) window.marketplaceSetVendorTab(route.tab);
  } else if (route.name === 'admin') {
    if (window.marketplaceSetAdminTab) window.marketplaceSetAdminTab(route.tab);
  } else if (route.name === 'driver') {
    if (window.marketplaceSetDriverTab) window.marketplaceSetDriverTab(route.tab);
  }

  if (route.view) {
    store.set('activeView', route.view);
  }

  document.dispatchEvent(new CustomEvent('routechange', {
    detail: { route, viewChanged },
    bubbles: true
  }));
}

export function navigate(path) {
  const url = path && path.charAt(0) === '/' ? path : '/' + (path || '');
  if (location.pathname + location.search === url) {
    applyRoute(parseRoute(url));
    return;
  }
  history.pushState({}, '', url);
  applyRoute(parseRoute(url));
}

export function replace(path) {
  const url = path && path.charAt(0) === '/' ? path : '/' + (path || '');
  history.replaceState({}, '', url);
  applyRoute(parseRoute(url));
}

window.marketplaceNavigate = navigate;

export function initRouter() {
  const keys = ['filters', 'searchQuery', 'selectedCategory', 'sort', 'viewMode'];
  keys.forEach(key => store.subscribe(key, syncStorefrontUrl));

  window.addEventListener('popstate', () => {
    applyRoute(parseRoute());
  });

  applyRoute(parseRoute());
}