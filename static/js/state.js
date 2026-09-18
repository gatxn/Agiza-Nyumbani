/**
 * Central Reactive State Store (API-backed cache)
 * Multi-Vendor Marketplace Platform
 *
 * Domain data (products, orders, bookings, users, cart, notifications) is no
 * longer persisted to localStorage — the backend is the single source of truth
 * and is hydrated on boot via `hydrate()`. Only lightweight UI preferences are
 * kept locally so the app restores theme/language/view choices between visits.
 */

import { api, ApiError } from './api.js';

const UI_STORAGE_KEY = 'marketplace_ui_v1';

class Store {
  constructor() {
    this.subscribers = new Map();
    // Keys persisted locally (UI prefs only — never domain data).
    this.uiKeys = new Set([
      'activeView', 'theme', 'language', 'searchQuery', 'selectedCategory',
      'filters', 'sort', 'viewMode', 'hubMode',
    ]);
    this.state = {
      categories: [],
      products: [],
      vendors: [],
      config: {},
      notifications: [],
      unreadNotifications: 0,
      currentUser: null,
      session: null,
      cart: [],
      cartSubtotal: 0,
      orders: [],
      bookings: [],
      reviews: [],
      activeView: 'landing',
      theme: 'light',
      language: 'en',
      searchQuery: '',
      selectedCategory: 'all',
      filters: {
        category: 'all',
        minPrice: 0,
        maxPrice: 5000000,
        rating: 0,
        type: 'all',
        inStockOnly: false,
        vendorId: 'all',
      },
      sort: 'relevance',
      viewMode: 'grid',
      hubMode: 'CUSTOMER',
    };
    this.loadUiPrefs();
  }

  loadUiPrefs() {
    try {
      const raw = localStorage.getItem(UI_STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        this.uiKeys.forEach(k => {
          if (saved[k] !== undefined) this.state[k] = saved[k];
        });
      }
    } catch (e) { /* ignore corrupted prefs */ }
    this.state.activeView = 'landing';
  }

  saveState() {
    try {
      const toPersist = {};
      this.uiKeys.forEach(k => { toPersist[k] = this.state[k]; });
      localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(toPersist));
    } catch (e) { /* storage unavailable */ }
  }

  /** Populate the cache from a server response (e.g. GET /api/bootstrap). */
  hydrate(payload) {
    const data = payload || {};
    this.state.categories = data.categories || [];
    this.state.vendors = data.vendors || [];
    this.state.products = data.products || [];
    this.state.config = data.config || {};
    this.state.notifications = data.notifications || [];
    this.state.unreadNotifications = data.unreadNotifications || 0;

    if (data.user) {
      this.state.currentUser = data.user;
      this.state.session = { role: data.user.role };
      if (data.user.current_mode) this.state.hubMode = data.user.current_mode;
    } else {
      this.state.currentUser = null;
      this.state.session = null;
    }

    if (data.cart) this.setCartFromServer(data.cart);
    this.emit('hydrated', this.state);
  }

  get(key) {
    return this.state[key];
  }

  set(key, value, silent = false) {
    this.state[key] = value;
    this.saveState();
    if (!silent) {
      this.emit(key, value);
      this.emit('*', this.state);
    }
    return value;
  }

  update(key, updaterFn) {
    return this.set(key, updaterFn(this.state[key]));
  }

  subscribe(event, callback) {
    if (!this.subscribers.has(event)) {
      this.subscribers.set(event, new Set());
    }
    this.subscribers.get(event).add(callback);
    return () => this.subscribers.get(event).delete(callback);
  }

  emit(event, data) {
    if (this.subscribers.has(event)) {
      this.subscribers.get(event).forEach(cb => {
        try {
          cb(data);
        } catch (err) {
          console.error(`Error in subscriber for event ${event}:`, err);
        }
      });
    }
  }

  // --- Cart (server-backed) ----------------------------------------------
  /** Convert flat server cart rows into { product, quantity } for existing views. */
  setCartFromServer(summary) {
    const items = (summary && summary.items) || [];
    const cart = items.map(it => ({
      product: {
        id: it.product_id,
        name: it.name,
        price: it.price,
        discount_pct: it.discount_pct || 0,
        unit_price: it.unit_price ?? it.price,
        type: it.type,
        images: it.images || [],
        vendor_id: it.vendor_id,
        vendor_name: it.vendor_name,
        category_name: it.category_name,
        stock_quantity: it.stock_quantity,
      },
      quantity: it.quantity,
    }));
    this.state.cart = cart;
    this.state.cartSubtotal = (summary && summary.subtotal) || 0;
    this.emit('cart', cart);
    this.emit('cart_updated', cart);
    return cart;
  }

  async refreshCart() {
    try {
      const summary = await api.cart.get();
      this.setCartFromServer(summary);
    } catch (e) {
      this.setCartFromServer({ items: [], count: 0, subtotal: 0 });
    }
  }

  async addToCart(product, quantity = 1) {
    if (!this.state.currentUser) {
      if (window.showToast) {
        window.showToast('Sign in required', 'Please sign in to add items to your cart.', 'info');
      }
      if (window.openAuthModal) window.openAuthModal('login');
      return false;
    }
    try {
      const summary = await api.cart.addItem(product.id, quantity);
      this.setCartFromServer(summary);
      return true;
    } catch (e) {
      if (window.showToast) {
        window.showToast('Could not add to cart', e.detail || e.message, 'error');
      }
      return false;
    }
  }

  async updateCartQty(productId, quantity) {
    const summary = quantity <= 0
      ? await api.cart.removeItem(productId)
      : await api.cart.updateItem(productId, quantity);
    this.setCartFromServer(summary);
  }

  async removeFromCart(productId) {
    const summary = await api.cart.removeItem(productId);
    this.setCartFromServer(summary);
  }

  async clearCart() {
    try {
      await api.cart.clear();
    } catch (e) { /* cart may already be empty */ }
    this.setCartFromServer({ items: [], count: 0, subtotal: 0 });
  }

  // --- Mode & profile (server-backed) --------------------------------------
  async setMode(mode) {
    const modeKey = mode === 'VENDOR' ? 'VENDOR' : 'CUSTOMER';
    const user = this.state.currentUser;
    if (!user) return;
    if (modeKey === 'VENDOR' && !isApprovedVendor(user)) return;
    if (user.current_mode === modeKey) {
      this.set('hubMode', modeKey);
      this.emit('mode_switched', modeKey);
      return;
    }
    try {
      const res = await api.auth.updateProfile({ current_mode: modeKey });
      this.set('currentUser', res.user);
      this.set('hubMode', modeKey);
      this.emit('mode_switched', modeKey);
    } catch (e) {
      if (window.showToast) {
        window.showToast('Unable to switch mode', e.detail || e.message, 'error');
      }
    }
  }

  async updateCurrentUser(patch) {
    const user = this.state.currentUser;
    if (!user) return;
    try {
      const res = await api.auth.updateProfile(patch);
      this.set('currentUser', res.user);
    } catch (e) {
      if (window.showToast) {
        window.showToast('Unable to save profile', e.detail || e.message, 'error');
      }
    }
  }
}

export const store = new Store();

// ---- Vendor status helpers ------------------------------------------------
// `vendor_status` lives on the trusted server payload and is the single
// source of truth for whether a user may access the Vendor Hub.

export function getVendorStatus(user) {
  if (!user) return 'NOT_VENDOR';
  if (user.vendor_status) return user.vendor_status;
  const profile = user.vendor_profile;
  if (!profile) return 'NOT_VENDOR';
  const status = profile.approval_status;
  if (status === 'approved') return 'APPROVED';
  if (status === 'pending') return 'PENDING';
  if (status === 'rejected') return 'REJECTED';
  if (status === 'suspended') return 'SUSPENDED';
  return 'NOT_VENDOR';
}

export function isApprovedVendor(user) {
  return getVendorStatus(user) === 'APPROVED';
}

// Inline event handlers in rendered templates reference `store` directly.
// ES module bindings are not visible to inline handlers, so expose it globally.
window.store = store;
export { ApiError };