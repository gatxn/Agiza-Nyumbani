/**
 * Vendor Business & Listing Management Portal
 * Multi-Vendor Marketplace Platform
 *
 * Every dataset (products, bookings, orders, stats) is fetched from the
 * server and scoped to the authenticated vendor. All mutations go through
 * the API — no fabricated ids, no `usr-2` data merges, no local writes.
 */

import { store, getVendorStatus } from '../state.js';
import { showToast } from '../app.js';
import { t } from '../i18n.js';
import { formatMoney } from '../currency.js';
import { api } from '../api.js';
import { CATEGORY_FEATHER_ICONS, CATEGORY_FALLBACK_ICON } from './category-carousel.js';
import { openConfirmDialog, openPromptDialog, attachModalA11y, setButtonLoading } from '../ui-helpers.js';
import { getCurrentPosition } from '../geolocation.js';

let activeVendorTab = 'catalog'; // 'catalog' | 'bookings' | 'orders' | 'settings'
let editingProduct = null;

// Listing modal working state — reset each time openListingModal() opens.
let listingImages = [];     // data: URI strings (no upload backend — see resizeListingImageToDataUrl)
let listingAvailDays = [];  // e.g. ['Monday', 'Tuesday', ...]
let listingAvailSlots = []; // e.g. ['09:00 AM', '02:00 PM', ...]
let listingModalA11yCleanup = null;
let csvModalA11yCleanup = null;
const LISTING_MAX_PHOTOS = 8; // matches server/schemas.py ProductIn.images max_length
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// Major banks and mobile money providers operating in Tanzania (TZS is this
// platform's currency) — an "Other" option with a free-text fallback covers
// anything not listed rather than trapping the vendor.
const TZ_BANKS = [
  'CRDB Bank', 'NMB Bank', 'NBC (National Bank of Commerce)', 'Exim Bank Tanzania',
  'Stanbic Bank Tanzania', 'Standard Chartered Tanzania', 'Absa Bank Tanzania',
  'Diamond Trust Bank (DTB)', 'Equity Bank Tanzania', 'KCB Bank Tanzania',
  'I&M Bank Tanzania', 'Bank of Africa Tanzania', 'Akiba Commercial Bank',
  'Azania Bank', 'Mkombozi Commercial Bank', 'Amana Bank', 'Mwanga Hakika Bank',
  'Tanzania Postal Bank (TPB Bank)', 'Ecobank Tanzania', 'Bank of Baroda Tanzania',
  'Citibank Tanzania', 'UBA Tanzania', 'Access Bank Tanzania', 'Guaranty Trust Bank (GTBank) Tanzania',
];

const TZ_MOBILE_MONEY = [
  'M-Pesa (Vodacom)', 'Tigo Pesa (Mixx by Yas)', 'Airtel Money', 'HaloPesa (Halotel)', 'T-Pesa (TTCL)',
];

const PAYOUT_OTHER_VALUE = '__other__';

// Renders a <select> of common options plus a free-text fallback field that
// only appears when "Other" is chosen — used for both the bank and mobile
// money provider pickers, in both the apply form and the settings form.
function renderPayoutSelect(id, label, options, currentValue) {
  const isKnown = currentValue && options.includes(currentValue);
  const isOther = !!currentValue && !isKnown;
  return `
    <div class="form-group">
      <label class="form-label">${label}</label>
      <select class="form-select" id="${id}-select">
        <option value="">${t('vendor.selectOption')}</option>
        ${options.map(o => `<option value="${escapeHtml(o)}" ${currentValue === o ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}
        <option value="${PAYOUT_OTHER_VALUE}" ${isOther ? 'selected' : ''}>${t('vendor.otherOption')}</option>
      </select>
      <input type="text" class="form-input" id="${id}-other" placeholder="${t('vendor.otherOptionPlaceholder')}"
             value="${isOther ? escapeHtml(currentValue) : ''}" style="margin-top: var(--space-2); display: ${isOther ? 'block' : 'none'};">
    </div>
  `;
}

function wirePayoutSelect(container, id) {
  const select = container.querySelector(`#${id}-select`);
  const other = container.querySelector(`#${id}-other`);
  if (!select || !other) return;
  select.addEventListener('change', () => {
    other.style.display = select.value === PAYOUT_OTHER_VALUE ? 'block' : 'none';
  });
}

function readPayoutSelectValue(id) {
  const select = document.getElementById(`${id}-select`);
  if (!select) return '';
  if (select.value === PAYOUT_OTHER_VALUE) {
    return document.getElementById(`${id}-other`)?.value.trim() || '';
  }
  return select.value;
}

// Same universal-format + size validation used for profile photos (see
// customer-portal.js), resized larger here since these are catalog/showcase
// images rather than a small avatar. No upload/storage backend exists, so
// the compressed image is stored directly on the product row as a data: URI.
const LISTING_ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const LISTING_MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB
const LISTING_IMAGE_MAX_DIMENSION = 1000;

function resizeListingImageToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!LISTING_ALLOWED_IMAGE_TYPES.has(file.type) || file.size > LISTING_MAX_UPLOAD_BYTES) {
      reject(new Error('ERR_INVALID_IMAGE'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('ERR_INVALID_IMAGE'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('ERR_INVALID_IMAGE'));
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > LISTING_IMAGE_MAX_DIMENSION) {
          height = Math.round(height * (LISTING_IMAGE_MAX_DIMENSION / width));
          width = LISTING_IMAGE_MAX_DIMENSION;
        } else if (height > LISTING_IMAGE_MAX_DIMENSION) {
          width = Math.round(width * (LISTING_IMAGE_MAX_DIMENSION / height));
          height = LISTING_IMAGE_MAX_DIMENSION;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

let vendorData = { products: [], bookings: [], orders: [], stats: null };
let vendorDataLoaded = false;
let vendorContainer = null;

// Category names for a vendor profile, falling back to the legacy single string.
function vendorHubCategories(profile) {
  if (!profile) return [];
  if (Array.isArray(profile.business_categories) && profile.business_categories.length) {
    return profile.business_categories;
  }
  return profile.business_category ? [profile.business_category] : [];
}

// Router hook: apply a tab from the URL (e.g. /vendor?tab=orders).
window.marketplaceSetVendorTab = (tab) => {
  activeVendorTab = tab;
};

async function refreshVendorData() {
  const [prodRes, bookRes, ordRes] = await Promise.all([
    api.vendor.products(),
    api.vendor.bookings(),
    api.vendor.orders(),
  ]);
  vendorData.products = prodRes.products || [];
  vendorData.bookings = bookRes.bookings || [];
  vendorData.orders = ordRes.orders || [];
  try {
    vendorData.stats = (await api.vendor.stats()) || null;
  } catch (e) {
    vendorData.stats = null;
  }
  return vendorData;
}

export async function renderVendorPortal(container) {
  const user = store.get('currentUser');
  if (!user) return;

  // Access control: the Vendor Business Hub is only available to APPROVED
  // vendors. Pending, rejected, suspended or non-vendor users are denied.
  const vendorStatus = getVendorStatus(user);
  if (vendorStatus !== 'APPROVED') {
    renderVendorDenied(container, vendorStatus, user);
    return;
  }

  vendorContainer = container;

  if (!vendorDataLoaded) {
    container.innerHTML = `
      <div class="dashboard-layout">
        <div style="text-align: center; padding: var(--space-12) var(--space-4); font-size: var(--text-xs); color: var(--text-muted);">
          ${t('customer.loading')}
        </div>
      </div>
    `;
    try {
      await refreshVendorData();
      vendorDataLoaded = true;
    } catch (err) {
      vendorDataLoaded = false;
      if (window.showToast) {
        showToast(t('toast.connectionError'), err.detail || err.message || '', 'error');
      }
    }
    if (!container.isConnected) return;
  }

  renderVendorPortalBody(container, user);
}

function renderVendorPortalBody(container, user) {
  const vendorProducts = vendorData.products;
  const vendorBookings = vendorData.bookings;
  const vendorOrders = vendorData.orders;
  const stats = vendorData.stats;

  // KPI calculations (real data only; trends are honest counts).
  const totalRevenue = stats && typeof stats.revenue === 'number'
    ? stats.revenue
    : vendorOrders.reduce((sum, o) => sum + (o.order_status !== 'cancelled' ? (o.total_amount || 0) : 0), 0);
  const lowStockCount = vendorProducts.filter(p => p.type === 'product' && (p.stock_quantity || 0) <= 5).length;
  const pendingOrderCount = vendorOrders.filter(o => o.order_status === 'processing').length;
  const pendingBookingCount = vendorBookings.filter(b => b.status === 'pending').length;

  container.innerHTML = `
    <div class="dashboard-layout">
      <!-- Vendor Profile Banner -->
      <div class="dashboard-banner">
        <div class="flex items-center gap-4">
          <div style="width: 56px; height: 56px; border-radius: var(--radius-lg); background: var(--primary); color: var(--on-primary); display: flex; align-items: center; justify-content: center; box-shadow: var(--shadow-sm);">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l1-5h16l1 5"></path><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"></path><path d="M4 9v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9"></path></svg>
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h1 style="font-size: var(--text-2xl); font-weight: var(--font-extrabold); color: var(--text-main);">
                ${escapeHtml(user?.vendor_profile?.business_name || '')}
              </h1>
              <span class="badge badge-success">${t('vendor.verifiedVendor')}</span>
            </div>
            <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">
              ${t('vendor.businessCategory')}: <strong>${vendorHubCategories(user?.vendor_profile).map(c => escapeHtml(c)).join(', ')}</strong> • ${t('vendor.commissionRate')}: ${((user?.vendor_profile?.commission_rate ?? 0.10) * 100).toFixed(0)}%
            </div>
          </div>
        </div>

        <div class="flex items-center gap-3">
          <button class="btn btn-secondary btn-sm" id="btn-vendor-export-csv" title="${t('vendor.exportCsv')}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
            ${t('vendor.exportCsv')}
          </button>
          <button class="btn btn-secondary btn-sm" id="btn-vendor-import-csv" title="${t('vendor.importCsv')}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
            ${t('vendor.importCsv')}
          </button>
          <button class="btn btn-primary btn-sm" id="btn-add-new-listing">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            ${t('vendor.addListing')}
          </button>
        </div>
      </div>

      <!-- KPI Metrics Grid -->
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-icon-wrap success">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('vendor.grossRevenue')}</span>
            <span class="kpi-val">${formatMoney(totalRevenue)}</span>
            <span class="kpi-trend positive">${pendingOrderCount} ${t('vendor.pendingOrders')}</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-icon-wrap primary">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="3" width="15" height="13"></rect><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon><circle cx="5.5" cy="18.5" r="2.5"></circle><circle cx="18.5" cy="18.5" r="2.5"></circle></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('vendor.productOrders')}</span>
            <span class="kpi-val">${vendorOrders.length}</span>
            <span class="kpi-trend ${pendingOrderCount > 0 ? 'warning' : 'neutral'}">
              ${pendingOrderCount > 0 ? `${pendingOrderCount} ${t('vendor.pendingOrders')}` : t('vendor.allProcessed')}
            </span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-icon-wrap info">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('vendor.bookedAppointments')}</span>
            <span class="kpi-val">${vendorBookings.length}</span>
            <span class="kpi-trend ${pendingBookingCount > 0 ? 'warning' : 'neutral'}">
              ${pendingBookingCount > 0 ? `${pendingBookingCount} ${t('vendor.pendingBookings')}` : t('vendor.noPendingBookings')}
            </span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-icon-wrap ${lowStockCount > 0 ? 'warning' : 'info'}">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('vendor.catalogItems')}</span>
            <span class="kpi-val">${vendorProducts.length}</span>
            <span class="kpi-trend ${lowStockCount > 0 ? 'warning' : 'neutral'}">
              ${lowStockCount > 0 ? t('vendor.lowStockAlerts', { count: lowStockCount }) : t('vendor.allInStock')}
            </span>
          </div>
        </div>
      </div>

      <!-- Navigation Tabs -->
      <div class="tab-list">
        <button class="tab-btn ${activeVendorTab === 'catalog' ? 'active' : ''}" data-vtab="catalog">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>
          ${t('vendor.catalogTab')} (${vendorProducts.length})
        </button>
        <button class="tab-btn ${activeVendorTab === 'bookings' ? 'active' : ''}" data-vtab="bookings">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
          ${t('vendor.bookingsTab')} (${vendorBookings.length})
        </button>
        <button class="tab-btn ${activeVendorTab === 'orders' ? 'active' : ''}" data-vtab="orders">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="3" width="15" height="13"></rect><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon><circle cx="5.5" cy="18.5" r="2.5"></circle><circle cx="18.5" cy="18.5" r="2.5"></circle></svg>
          ${t('vendor.ordersTab')} (${vendorOrders.length})
        </button>
        <button class="tab-btn ${activeVendorTab === 'settings' ? 'active' : ''}" data-vtab="settings">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
          ${t('vendor.settingsTab')}
        </button>
      </div>

      <!-- Tab Content Area -->
      <div>
        ${activeVendorTab === 'catalog' ? renderVendorCatalogTab(vendorProducts) : ''}
        ${activeVendorTab === 'bookings' ? renderVendorBookingsTab(vendorBookings) : ''}
        ${activeVendorTab === 'orders' ? renderVendorOrdersTab(vendorOrders) : ''}
        ${activeVendorTab === 'settings' ? renderVendorSettingsTab(user) : ''}
      </div>
    </div>
  `;

  attachVendorPortalEvents(container);
}

function renderVendorCatalogTab(products) {
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('vendor.activeListings')}</h3>
        <div style="font-size: var(--text-xs); color: var(--text-muted);">
          ${t('vendor.totalItems', { count: products.length })}
        </div>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('vendor.listing')}</th>
              <th>${t('common.type')}</th>
              <th>${t('common.category')}</th>
              <th style="text-align: right;">${t('common.price')}</th>
              <th style="text-align: center;">${t('vendor.stockAvailability')}</th>
              <th>${t('common.status')}</th>
              <th style="text-align: right;">${t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            ${products.length === 0 ? `
              <tr>
                <td colspan="7" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  <div style="margin-bottom: var(--space-3);">${t('vendor.noListings')}</div>
                  <button type="button" class="btn btn-primary btn-sm" id="btn-add-listing-empty">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                    ${t('vendor.addListing')}
                  </button>
                </td>
              </tr>
            ` : products.map(p => `
              <tr>
                <td>
                  <div class="flex items-center gap-3">
                    <img src="${(p.images && p.images[0]) || ''}" style="width: 42px; height: 42px; border-radius: var(--radius-sm); object-fit: cover;" alt="">
                    <div>
                      <strong style="font-size: var(--text-xs); color: var(--text-main);">${escapeHtml(p.name)}</strong>
                      <div style="font-size: 11px; color: var(--text-muted);">★ ${(p.rating || 0).toFixed(1)} (${p.reviews_count || 0} ${t('common.reviews')})</div>
                    </div>
                  </div>
                </td>
                <td>
                  <span class="badge ${p.type === 'service' ? 'badge-info' : 'badge-primary'}">
                    ${p.type === 'service' ? t('common.service') : t('common.product')}
                  </span>
                </td>
                <td style="font-size: var(--text-xs); color: var(--text-muted);">${escapeHtml(p.category_name || '')}</td>
                <td style="text-align: right; font-weight: bold;">
                  ${p.discount_pct > 0 ? `
                    <div style="font-size: 11px; color: var(--text-subtle); text-decoration: line-through; font-weight: normal;">${formatMoney(p.price)}</div>
                    <div style="color: var(--danger);">${formatMoney(p.discounted_price)}${p.pricing_type === 'hourly' ? t('common.perHour') : ''} <span class="badge badge-danger" style="font-size: 9px; padding: 1px 5px;">-${p.discount_pct}%</span></div>
                  ` : `${formatMoney(p.price)}${p.pricing_type === 'hourly' ? t('common.perHour') : ''}`}
                </td>
                <td style="text-align: center;">
                  ${p.type === 'service' ? `
                    <span style="font-size: var(--text-xs);">${t('vendor.minSlots', { count: p.duration_minutes || 60 })}</span>
                  ` : `
                    <span class="badge ${(p.stock_quantity || 0) < 10 ? 'badge-warning' : 'badge-success'}">
                      ${t('vendor.inStockCount', { count: p.stock_quantity || 0 })}
                    </span>
                  `}
                </td>
                <td>
                  <span class="badge ${p.status === 'active' ? 'badge-success' : 'badge-neutral'}">${(p.status || '').toUpperCase()}</span>
                </td>
                <td style="text-align: right;">
                  <div class="flex justify-end gap-1">
                    <button class="btn btn-secondary btn-sm" onclick="window.marketplaceEditListing('${p.id}')">${t('common.edit')}</button>
                    <button class="btn btn-outline btn-sm" style="color: var(--danger); border-color: var(--danger);" onclick="window.marketplaceDeleteListing('${p.id}')">${t('common.delete')}</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderVendorBookingsTab(bookings) {
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('vendor.clientSchedule')}</h3>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('vendor.ref')}</th>
              <th>${t('vendor.clientName')}</th>
              <th>${t('common.service')}</th>
              <th>${t('vendor.dateSlot')}</th>
              <th>${t('vendor.requirements')}</th>
              <th>${t('common.status')}</th>
              <th style="text-align: right;">${t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            ${bookings.length === 0 ? `
              <tr>
                <td colspan="7" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  ${t('vendor.noBookings')}
                </td>
              </tr>
            ` : bookings.map(b => `
              <tr>
                <td style="font-weight: bold; font-size: var(--text-xs);">${escapeHtml(b.booking_number)}</td>
                <td>
                  <strong style="font-size: var(--text-xs);">${escapeHtml(b.customer_name || '')}</strong>
                  <div style="font-size: 11px; color: var(--text-muted);">${escapeHtml(b.customer_phone || '')}</div>
                </td>
                <td style="font-size: var(--text-xs);">${escapeHtml(b.service_name || '')}</td>
                <td>
                  <div style="font-size: var(--text-xs); font-weight: bold;">📅 ${escapeHtml(b.booking_date || '')}</div>
                  <div style="font-size: 11px; color: var(--primary);">⏰ ${escapeHtml(b.time_slot || '')}</div>
                </td>
                <td style="font-size: 11px; color: var(--text-muted); max-width: 200px;">
                  ${escapeHtml(b.special_requirements || t('vendor.noSpecialNotes'))}
                </td>
                <td>
                  <span class="badge ${b.status === 'confirmed' ? 'badge-success' : b.status === 'pending' ? 'badge-warning' : b.status === 'declined' ? 'badge-danger' : 'badge-neutral'}">
                    ${(b.status || '').toUpperCase()}
                  </span>
                </td>
                <td style="text-align: right;">
                  <div class="flex justify-end gap-1">
                    ${b.status === 'pending' ? `
                      <button class="btn btn-success btn-sm" onclick="window.marketplaceVendorBookingAction('${b.id}', 'confirmed')">${t('common.accept')}</button>
                      <button class="btn btn-danger btn-sm" onclick="window.marketplaceVendorDeclineBooking('${b.id}')">${t('common.decline')}</button>
                    ` : `
                      <button class="btn btn-secondary btn-sm" onclick="window.marketplaceVendorRescheduleBooking('${b.id}')">${t('common.reschedule')}</button>
                    `}
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderVendorOrdersTab(orders) {
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('vendor.customerOrders')}</h3>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('vendor.orderId')}</th>
              <th>${t('common.customer')}</th>
              <th>${t('common.items')}</th>
              <th style="text-align: right;">${t('common.total')}</th>
              <th>${t('vendor.fulfillmentStatus')}</th>
              <th style="text-align: right;">${t('vendor.updateStatus')}</th>
            </tr>
          </thead>
          <tbody>
            ${orders.length === 0 ? `
              <tr>
                <td colspan="6" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  ${t('vendor.noOrders')}
                </td>
              </tr>
            ` : orders.map(o => `
              <tr>
                <td style="font-weight: bold; font-size: var(--text-xs);">${escapeHtml(o.order_number)}</td>
                <td>
                  <div style="font-size: var(--text-xs); font-weight: bold;">${escapeHtml(o.customer_name || '')}</div>
                  <div style="font-size: 11px; color: var(--text-muted);">${escapeHtml((o.shipping_city || '') + (o.shipping_state ? ', ' + o.shipping_state : ''))}</div>
                </td>
                <td>
                  <div style="font-size: var(--text-xs);">
                    ${(o.items || []).map(i => `${i.quantity}x ${escapeHtml(i.name)}`).join(', ')}
                  </div>
                </td>
                <td style="text-align: right; font-weight: bold; color: var(--primary);">
                  ${formatMoney(o.total_amount)}
                </td>
                <td>
                  <span class="badge ${o.order_status === 'delivered' ? 'badge-success' : o.order_status === 'shipped' ? 'badge-info' : o.order_status === 'cancelled' ? 'badge-danger' : 'badge-primary'}">
                    ${(o.order_status || '').toUpperCase()}
                  </span>
                </td>
                <td style="text-align: right;">
                  ${o.order_status === 'cancelled' ? `
                    <span style="font-size: 11px; color: var(--text-muted);">${t('vendor.closed')}</span>
                  ` : `
                    <select class="form-select form-input-sm" style="width: auto; display: inline-block;" onchange="window.marketplaceUpdateOrderStatus('${o.id}', this.value)">
                      <option value="processing" ${o.order_status === 'processing' ? 'selected' : ''}>${t('common.processing')}</option>
                      <option value="shipped" ${o.order_status === 'shipped' ? 'selected' : ''}>${t('common.shipped')}</option>
                      <option value="delivered" ${o.order_status === 'delivered' ? 'selected' : ''}>${t('common.delivered')}</option>
                    </select>
                  `}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderVendorSettingsTab(user) {
  const profile = user?.vendor_profile || {};
  const categories = (store.get('categories') || []).filter(c => c.slug !== 'all');
  const profileCats = profile.business_categories && profile.business_categories.length
    ? profile.business_categories
    : (profile.business_category ? [profile.business_category] : []);
  return `
    <div class="card" style="max-width: 720px;">
      <h3 style="font-size: var(--text-lg); font-weight: var(--font-bold); color: var(--text-main); margin-bottom: var(--space-4);">
        ${t('vendor.storefrontSettings')}
      </h3>

      <form onsubmit="event.preventDefault(); window.marketplaceSaveVendorSettings();">
        <div class="form-group">
          <label class="form-label">${t('vendor.businessName')}</label>
          <input type="text" class="form-input" id="vset-name" value="${escapeHtml(profile.business_name || '')}">
        </div>

        <div class="form-group">
          <label class="form-label">${t('vendor.businessDescription')}</label>
          <textarea class="form-textarea" id="vset-desc">${escapeHtml(profile.business_description || '')}</textarea>
        </div>

        <div class="form-group">
            <label class="form-label">${t('vendor.operatingAddress')}</label>
            <input type="text" class="form-input" id="vset-address" value="${escapeHtml(profile.business_address || '')}">
          </div>

        <div class="form-group">
            <label class="form-label">${t('vendor.businessCategory')} <span class="form-label-hint">(${t('vendor.selectCategories')})</span></label>
            <div class="vendor-cat-grid">
              ${categories.map(c => `
                <label class="vendor-cat-option">
                  <input type="checkbox" class="vset-cat-cb" value="${escapeHtml(c.name)}" ${profileCats.includes(c.name) ? 'checked' : ''}>
                  <span class="vendor-cat-option-inner">
                    <span class="vendor-cat-option-icon">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CATEGORY_FEATHER_ICONS[c.icon] || CATEGORY_FALLBACK_ICON}</svg>
                    </span>
                    ${escapeHtml(c.name)}
                  </span>
                </label>`).join('')}
            </div>
            <div class="form-error" id="vset-cat-error" style="display: none;">${t('vendor.selectCategoryRequired')}</div>
          </div>

        <div class="card" style="background: var(--bg-subtle); padding: var(--space-4); margin-bottom: var(--space-4);">
          <div class="flex justify-between items-center" style="font-size: var(--text-xs);">
            <div>
              <strong>${t('vendor.legalPermit')} <span class="form-label-hint">(${t('common.optional')})</span>:</strong>
              <div style="color: var(--text-muted);">${profile.legal_permit ? escapeHtml(profile.legal_permit) : t('driver.notSetYet')}</div>
            </div>
            <span class="badge ${profile.approval_status === 'approved' ? 'badge-success' : 'badge-warning'}">
              ${profile.approval_status === 'approved' ? t('vendor.verifiedPermit') : t('vendor.pendingVerification')}
            </span>
          </div>
        </div>

        <div class="card" style="background: var(--bg-subtle); padding: var(--space-4); margin-bottom: var(--space-4);">
          <div style="font-size: var(--text-xs); font-weight: bold;">${t('vendor.payoutDetails')} <span class="form-label-hint">(${t('common.optional')})</span></div>
          <div style="font-size: 11px; color: var(--text-muted); margin-bottom: var(--space-3);">${t('vendor.payoutHint')}</div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); margin-bottom: var(--space-3);">
            ${renderPayoutSelect('vset-bank', t('vendor.bankName'), TZ_BANKS, profile.bank_name)}
            <div class="form-group">
              <label class="form-label">${t('vendor.bankAccount')}</label>
              <input type="text" class="form-input" id="vset-acct" value="${escapeHtml(profile.bank_account || '')}" placeholder="Account number">
            </div>
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3);">
            ${renderPayoutSelect('vset-momo-provider', t('vendor.mobileMoneyProvider'), TZ_MOBILE_MONEY, profile.mobile_money_provider)}
            <div class="form-group">
              <label class="form-label">${t('vendor.mobileMoneyNumber')}</label>
              <input type="tel" class="form-input" id="vset-momo-number" value="${escapeHtml(profile.mobile_money_number || '')}" placeholder="+255 7XX XXX XXX">
            </div>
          </div>
        </div>

        <div class="card" style="background: var(--bg-subtle); padding: var(--space-4); margin-bottom: var(--space-4);">
          <div class="flex justify-between items-center" style="font-size: var(--text-xs);">
            <div>
              <strong>${t('vendor.pickupPoint')}:</strong>
              <div style="color: var(--text-muted); max-width: 340px;">${t('vendor.pickupPointDesc')}</div>
              <div id="vset-pickup-text" style="color: var(--text-main); font-weight: bold; margin-top: 4px;">
                ${profile.pickup_lat != null && profile.pickup_lng != null
                  ? `${Number(profile.pickup_lat).toFixed(4)}, ${Number(profile.pickup_lng).toFixed(4)}`
                  : t('driver.notSetYet')}
              </div>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-vendor-use-location">${t('vendor.useMyLocation')}</button>
          </div>
          <input type="hidden" id="vset-pickup-lat" value="${profile.pickup_lat ?? ''}">
          <input type="hidden" id="vset-pickup-lng" value="${profile.pickup_lng ?? ''}">
        </div>

        <div class="flex justify-end gap-3">
          <button type="submit" class="btn btn-primary">${t('vendor.saveBusinessSettings')}</button>
        </div>
      </form>
    </div>
  `;
}

export function renderVendorOnboarding(container) {
  const user = store.get('currentUser');
  const categories = (store.get('categories') || []).filter(c => c.slug !== 'all');
  container.innerHTML = `
    <div class="dashboard-layout" style="padding-top: var(--space-6);">
      <div class="dashboard-banner">
        <div class="flex items-center gap-4">
          <div style="width: 56px; height: 56px; border-radius: var(--radius-lg); background: var(--primary); color: var(--on-primary); display: flex; align-items: center; justify-content: center; box-shadow: var(--shadow-sm);">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l1-5h16l1 5"></path><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"></path><path d="M4 9v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9"></path></svg>
          </div>
          <div>
            <h1 style="font-size: var(--text-xl); font-weight: var(--font-extrabold); color: var(--text-main);">${t('vendor.applyTitle')}</h1>
            <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">${t('vendor.applyDesc')}</div>
          </div>
        </div>
      </div>

      <div class="card" style="max-width: 680px;">
        <form id="form-vendor-apply" onsubmit="event.preventDefault(); window.marketplaceSubmitVendorApplication();">
          <div class="form-group">
            <label class="form-label">${t('vendor.businessName')}</label>
            <input type="text" class="form-input" id="vapply-bname" placeholder="e.g. Apex Tech Solutions" required>
          </div>

          <div class="form-group">
            <label class="form-label">${t('vendor.businessDescription')}</label>
            <textarea class="form-textarea" id="vapply-desc" minlength="10" placeholder="Describe your business, services and product range..." required></textarea>
          </div>

          <div class="form-group">
            <label class="form-label">${t('vendor.businessCategory')} <span class="form-label-hint">(${t('vendor.selectCategories')})</span></label>
            <div class="vendor-cat-grid">
              ${categories.map(c => `
                <label class="vendor-cat-option">
                  <input type="checkbox" class="vapply-cat-cb" value="${escapeHtml(c.name)}">
                  <span class="vendor-cat-option-inner">
                    <span class="vendor-cat-option-icon">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CATEGORY_FEATHER_ICONS[c.icon] || CATEGORY_FALLBACK_ICON}</svg>
                    </span>
                    ${escapeHtml(c.name)}
                  </span>
                </label>`).join('')}
            </div>
            <div class="form-error" id="vapply-cat-error" style="display: none;">${t('vendor.selectCategoryRequired')}</div>
          </div>

          <div class="form-group">
            <label class="form-label">${t('auth.phoneNumber')}</label>
            <input type="tel" class="form-input" id="vapply-phone" value="${escapeHtml(user?.phone || '')}" placeholder="+255 7XX XXX XXX" required>
          </div>

          <div class="form-group">
            <label class="form-label">${t('vendor.operatingAddress')}</label>
            <input type="text" class="form-input" id="vapply-address" placeholder="100 Industrial Parkway, Dar es Salaam" required>
          </div>

          <div class="form-group">
            <label class="form-label">${t('vendor.legalPermit')} <span class="form-label-hint">(${t('common.optional')})</span></label>
            <input type="text" class="form-input" id="vapply-permit" placeholder="License / permit reference number">
          </div>

          <div class="card" style="background: var(--bg-subtle); padding: var(--space-4); margin-bottom: var(--space-4);">
            <div style="font-size: var(--text-xs); font-weight: bold;">${t('vendor.payoutDetails')} <span class="form-label-hint">(${t('common.optional')})</span></div>
            <div style="font-size: 11px; color: var(--text-muted); margin-bottom: var(--space-3);">${t('vendor.payoutHint')}</div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3); margin-bottom: var(--space-3);">
              ${renderPayoutSelect('vapply-bank', t('vendor.bankName'), TZ_BANKS, null)}
              <div class="form-group">
                <label class="form-label">${t('vendor.bankAccount')}</label>
                <input type="text" class="form-input" id="vapply-acct" placeholder="Account number">
              </div>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3);">
              ${renderPayoutSelect('vapply-momo-provider', t('vendor.mobileMoneyProvider'), TZ_MOBILE_MONEY, null)}
              <div class="form-group">
                <label class="form-label">${t('vendor.mobileMoneyNumber')}</label>
                <input type="tel" class="form-input" id="vapply-momo-number" placeholder="+255 7XX XXX XXX">
              </div>
            </div>
          </div>

          <div class="flex items-center gap-2" style="margin-bottom: var(--space-4);">
            <input type="checkbox" id="vapply-terms" required checked>
            <label for="vapply-terms" style="font-size: var(--text-xs); color: var(--text-muted);">
              ${t('vendor.terms')}
            </label>
          </div>

          <button type="submit" class="btn btn-primary" id="btn-vapply-submit" style="width: 100%;">
            ${t('vendor.submitApplication')}
          </button>
        </form>
      </div>
    </div>
  `;

  window.marketplaceSubmitVendorApplication = async () => {
    const bname = document.getElementById('vapply-bname').value.trim();
    const desc = document.getElementById('vapply-desc').value.trim();
    const address = document.getElementById('vapply-address').value.trim();
    const permit = document.getElementById('vapply-permit').value.trim();
    const bank = readPayoutSelectValue('vapply-bank');
    const acct = document.getElementById('vapply-acct').value.trim();
    const momoProvider = readPayoutSelectValue('vapply-momo-provider');
    const momoNumber = document.getElementById('vapply-momo-number').value.trim();
    const catBoxes = Array.from(document.querySelectorAll('.vapply-cat-cb:checked'));
    const cats = catBoxes.map(cb => cb.value);

    if (!bname || desc.length < 10 || !address) {
      showToast(t('toast.missingFields'), t('toast.missingFieldsMsg'), 'error');
      return;
    }

    if (!cats.length) {
      const err = document.getElementById('vapply-cat-error');
      if (err) err.style.display = 'block';
      showToast(t('toast.missingFields'), t('vendor.selectCategoryRequired'), 'error');
      return;
    }

    const btnSubmit = document.getElementById('btn-vapply-submit');
    setButtonLoading(btnSubmit, true, t('common.submitting'));

    try {
      await api.vendor.apply({
        business_name: bname,
        business_description: desc,
        business_address: address,
        business_category: cats[0],
        business_categories: cats,
        legal_permit: permit || null,
        bank_name: bank || null,
        bank_routing: null,
        bank_account: acct || null,
        mobile_money_provider: momoProvider || null,
        mobile_money_number: momoNumber || null,
        hours_mon_fri: '09:00 AM - 06:00 PM',
        hours_sat: '10:00 AM - 04:00 PM',
        hours_sun: null,
      });
      // Refresh the trusted user payload so the hub reflects PENDING status.
      try {
        const me = await api.auth.me();
        if (me && me.user) store.set('currentUser', me.user);
      } catch (e) { /* fall through — hub still usable */ }
      showToast(t('toast.vendorApplication'), t('toast.vendorApplicationMsg'), 'success');
      if (window.marketplaceSwitchHubMode) {
        window.marketplaceSwitchHubMode('customer');
      }
    } catch (err) {
      setButtonLoading(btnSubmit, false);
      showToast(t('toast.applicationFailed'), err.detail || err.message || '', 'error');
    }
  };

  document.querySelectorAll('.vapply-cat-cb').forEach(cb => {
    cb.addEventListener('change', () => {
      const err = document.getElementById('vapply-cat-error');
      if (err) err.style.display = 'none';
    });
  });

  wirePayoutSelect(container, 'vapply-bank');
  wirePayoutSelect(container, 'vapply-momo-provider');
}

/**
 * Vendor Hub access-denied screen. Shown when a non-approved user attempts to
 * open the Vendor Hub. NO vendor business functionality is rendered here.
 */
function renderVendorDenied(container, status, user) {
  // A plain customer has no application yet -> show the registration form.
  if (status === 'NOT_VENDOR') {
    renderVendorOnboarding(container);
    return;
  }

  let title = t('userHub.vendorHubUnavailable');
  let message = t('userHub.vendorHubUnavailable');
  let cardStyle = 'background: var(--warning-subtle); border-color: var(--warning);';
  if (status === 'PENDING') {
    title = t('userHub.vendorPendingTitle');
    message = t('userHub.vendorPendingMsg');
  } else if (status === 'REJECTED') {
    title = t('userHub.vendorRejectedTitle');
    message = user?.vendor_profile?.rejection_feedback ? `${user.vendor_profile.rejection_feedback}` : t('userHub.vendorRejectedMsg');
    cardStyle = 'background: var(--danger-subtle); border-color: var(--danger);';
  } else if (status === 'SUSPENDED') {
    title = t('userHub.vendorSuspendedTitle');
    message = t('userHub.vendorSuspendedMsg');
    cardStyle = 'background: var(--danger-subtle); border-color: var(--danger);';
  }

  container.innerHTML = `
    <div class="dashboard-layout" style="padding-top: var(--space-6);">
      <div class="card" style="${cardStyle} padding: var(--space-6); text-align: center;">
        <h3 style="font-size: var(--text-lg); font-weight: var(--font-bold); color: var(--text-main); margin-bottom: var(--space-2);">${escapeHtml(title)}</h3>
        <p style="font-size: var(--text-xs); color: var(--text-muted); max-width: 520px; margin: 0 auto var(--space-4);">${escapeHtml(message)}</p>
        <button class="btn btn-primary btn-sm" id="btn-vendor-denied-back">${t('userHub.backToCustomer')}</button>
      </div>
    </div>
  `;

  const btnBack = container.querySelector('#btn-vendor-denied-back');
  if (btnBack) {
    btnBack.addEventListener('click', () => {
      if (window.marketplaceSwitchHubMode) window.marketplaceSwitchHubMode('customer');
    });
  }
}

function attachVendorPortalEvents(container) {
  const tabBtns = container.querySelectorAll('.tab-btn');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      activeVendorTab = btn.dataset.vtab;
      window.marketplaceNavigate('/vendor?tab=' + activeVendorTab);
    });
  });

  // Global Listing Modal Trigger (header button, and the one inside the
  // empty-catalog state so a brand-new vendor doesn't have to scroll up).
  const btnAddListing = container.querySelector('#btn-add-new-listing');
  const btnAddListingEmpty = container.querySelector('#btn-add-listing-empty');
  [btnAddListing, btnAddListingEmpty].forEach(btn => {
    if (!btn) return;
    btn.addEventListener('click', () => {
      editingProduct = null;
      openListingModal(null);
    });
  });

  // CSV Export (of the vendor's own listings)
  const btnExportCsv = container.querySelector('#btn-vendor-export-csv');
  if (btnExportCsv) {
    btnExportCsv.addEventListener('click', () => {
      const prods = vendorData.products;
      let csv = 'ID,Name,Type,Category,Price,PricingType,Stock,DurationMinutes,Status\n';
      prods.forEach(p => {
        csv += `"${p.id}","${(p.name || '').replace(/"/g, '""')}","${p.type}","${(p.category_name || '').replace(/"/g, '""')}",${p.price},"${p.pricing_type}",${p.stock_quantity},${p.duration_minutes || 0},"${p.status}"\n`;
      });
      const blob = new Blob([csv], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `catalog_export_${Date.now()}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(t('toast.csvExport'), t('toast.csvExportMsg', { count: prods.length }), 'success');
    });
  }

  // CSV Import Modal
  const btnImportCsv = container.querySelector('#btn-vendor-import-csv');
  if (btnImportCsv) {
    btnImportCsv.addEventListener('click', openCsvImportModal);
  }

  // Global window callbacks
  window.marketplaceEditListing = (productId) => {
    const p = vendorData.products.find(item => item.id === productId);
    if (p) openListingModal(p);
  };

  window.marketplaceDeleteListing = async (productId) => {
    const ok = await openConfirmDialog({
      title: t('vendor.deleteListingTitle'),
      message: t('vendor.deleteConfirm'),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.vendor.deleteProduct(productId);
      showToast(t('toast.listingRemoved'), t('toast.listingRemovedMsg'), 'info');
      await refreshVendorData();
      renderVendorPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceVendorBookingAction = async (bookingId, status) => {
    try {
      await api.vendor.updateBooking(bookingId, { status });
      showToast(t('toast.bookingConfirmed'), t('toast.bookingConfirmedMsg'), 'success');
      await refreshVendorData();
      renderVendorPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceVendorDeclineBooking = async (bookingId) => {
    const result = await openPromptDialog({
      title: t('vendor.declineBookingTitle'),
      fields: [{ id: 'reason', label: t('vendor.declinePrompt'), defaultValue: 'Schedule conflict with existing on-site service.' }],
    });
    const reason = result?.reason;
    if (!reason) return;
    try {
      await api.vendor.updateBooking(bookingId, { status: 'declined', decline_reason: reason });
      showToast(t('toast.bookingDeclined'), t('toast.bookingDeclinedMsg'), 'info');
      await refreshVendorData();
      renderVendorPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceVendorRescheduleBooking = async (bookingId) => {
    const result = await openPromptDialog({
      title: t('vendor.rescheduleTitle'),
      fields: [
        { id: 'newDate', label: t('vendor.rescheduleDatePrompt'), placeholder: 'YYYY-MM-DD' },
        { id: 'newSlot', label: t('vendor.rescheduleSlotPrompt'), placeholder: '02:00 PM' },
      ],
    });
    const newDate = result?.newDate;
    const newSlot = result?.newSlot;
    if (!newDate || !newSlot) return;
    try {
      await api.vendor.rescheduleBooking(bookingId, newDate.trim(), newSlot.trim());
      showToast(t('toast.rescheduled'), t('toast.rescheduledMsg'), 'success');
      await refreshVendorData();
      renderVendorPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceUpdateOrderStatus = async (orderId, newStatus) => {
    try {
      await api.vendor.updateOrder(orderId, newStatus);
      showToast(t('toast.orderUpdated'), t('toast.orderUpdatedMsg', { status: newStatus }), 'success');
      await refreshVendorData();
      renderVendorPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceSaveVendorSettings = async () => {
    const user = store.get('currentUser');
    const profile = user?.vendor_profile || {};
    const catBoxes = Array.from(document.querySelectorAll('.vset-cat-cb:checked'));
    const cats = catBoxes.map(cb => cb.value);
    if (!cats.length) {
      const err = document.getElementById('vset-cat-error');
      if (err) err.style.display = 'block';
      showToast(t('toast.saveFailed'), t('vendor.selectCategoryRequired'), 'error');
      return;
    }
    const pickupLat = parseFloat(document.getElementById('vset-pickup-lat')?.value);
    const pickupLng = parseFloat(document.getElementById('vset-pickup-lng')?.value);
    const payload = {
      business_name: document.getElementById('vset-name')?.value.trim() || profile.business_name || '',
      business_description: document.getElementById('vset-desc')?.value.trim() || profile.business_description || '',
      business_address: document.getElementById('vset-address')?.value.trim() || profile.business_address || '',
      business_category: cats[0],
      business_categories: cats,
      legal_permit: profile.legal_permit || null,
      bank_name: readPayoutSelectValue('vset-bank') || null,
      bank_routing: profile.bank_routing || null,
      bank_account: document.getElementById('vset-acct')?.value.trim() || null,
      mobile_money_provider: readPayoutSelectValue('vset-momo-provider') || null,
      mobile_money_number: document.getElementById('vset-momo-number')?.value.trim() || null,
      hours_mon_fri: profile.hours_mon_fri || null,
      hours_sat: profile.hours_sat || null,
      hours_sun: profile.hours_sun || null,
      pickup_lat: Number.isFinite(pickupLat) ? pickupLat : null,
      pickup_lng: Number.isFinite(pickupLng) ? pickupLng : null,
    };
    try {
      const res = await api.vendor.updateProfile(payload);
      if (res && res.profile) {
        store.set('currentUser', { ...user, vendor_profile: { ...user.vendor_profile, ...res.profile } });
      }
      showToast(t('toast.settingsSaved'), t('toast.settingsSavedMsg'), 'success');
    } catch (err) {
      showToast(t('toast.saveFailed'), err.detail || err.message || '', 'error');
    }
  };

  document.querySelectorAll('.vset-cat-cb').forEach(cb => {
    cb.addEventListener('change', () => {
      const err = document.getElementById('vset-cat-error');
      if (err) err.style.display = 'none';
    });
  });

  wirePayoutSelect(container, 'vset-bank');
  wirePayoutSelect(container, 'vset-momo-provider');

  const btnUseLocation = container.querySelector('#btn-vendor-use-location');
  if (btnUseLocation) {
    btnUseLocation.addEventListener('click', async () => {
      setButtonLoading(btnUseLocation, true, t('common.locating'));
      try {
        const coords = await getCurrentPosition();
        document.getElementById('vset-pickup-lat').value = coords.lat;
        document.getElementById('vset-pickup-lng').value = coords.lng;
        const textEl = document.getElementById('vset-pickup-text');
        if (textEl) textEl.textContent = `${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}`;
        showToast(t('toast.locationCaptured'), t('vendor.pickupPointCaptured'), 'success');
      } catch (err) {
        showToast(t('toast.locationFailed'), err.message || '', 'error');
      } finally {
        setButtonLoading(btnUseLocation, false);
      }
    });
  }
}

// Listing Creation / Edit Modal
// Product-only: named spec rows (Brand, Color, Weight, ...). Only used to
// seed the initial render with the product's existing specs — after that,
// rows are added/removed as real DOM nodes (see wireListingAddSpecButton),
// and read straight from the DOM at submit time.
let listingSpecEntries = [];

function renderListingPhotosGridInner() {
  const thumbs = listingImages.map((src, i) => `
    <div style="position: relative; width: 84px; height: 84px; flex-shrink: 0;">
      <img src="${src}" style="width: 100%; height: 100%; object-fit: cover; border-radius: var(--radius-md); border: 1px solid var(--border-color);">
      <button type="button" class="listing-photo-remove" data-idx="${i}" title="${t('common.delete')}"
              style="position: absolute; top: -6px; right: -6px; width: 20px; height: 20px; border-radius: 50%; background: var(--danger); color: #fff; border: none; cursor: pointer; font-size: 12px; line-height: 1; padding: 0;">✕</button>
    </div>
  `).join('');
  const addTile = listingImages.length < LISTING_MAX_PHOTOS ? `
    <button type="button" id="btn-add-listing-photos" style="width: 84px; height: 84px; flex-shrink: 0; border-radius: var(--radius-md); border: 2px dashed var(--border-color); background: var(--bg-subtle); color: var(--text-muted); cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; font-size: 11px; gap: 2px;">
      <span style="font-size: 20px; line-height: 1;">+</span>
      ${t('vendor.addPhotos')}
    </button>
  ` : '';
  return thumbs + addTile;
}

function renderListingPhotosSection() {
  return `
    <div class="form-group">
      <label class="form-label">${t('vendor.photos')}</label>
      <div style="font-size: 11px; color: var(--text-muted); margin-bottom: var(--space-2);">${t('vendor.photosHint')}</div>
      <div id="list-photos-grid" class="flex gap-2 flex-wrap">${renderListingPhotosGridInner()}</div>
      <input type="file" id="list-photos-input" accept="image/png,image/jpeg,image/webp" multiple style="display: none;">
    </div>
  `;
}

function listingSpecRowHtml(key, value) {
  return `
    <div class="flex gap-2" style="margin-bottom: var(--space-2);" data-spec-row>
      <input type="text" class="form-input listing-spec-key" value="${escapeHtml(key)}" placeholder="${t('vendor.specNamePlaceholder')}">
      <input type="text" class="form-input listing-spec-value" value="${escapeHtml(value)}" placeholder="${t('vendor.specValuePlaceholder')}">
      <button type="button" class="btn btn-outline btn-sm listing-spec-remove" style="color: var(--danger); border-color: var(--danger); flex-shrink: 0;">✕</button>
    </div>
  `;
}

// Initial render only — pre-fills each row with the product's actual saved
// spec values (unlike the photos/slots sections, this is never regenerated
// wholesale afterward, so typed-but-unsaved rows are never wiped out).
function renderListingSpecsRows() {
  if (!listingSpecEntries.length) {
    return `<div style="font-size: 11px; color: var(--text-muted); margin-bottom: var(--space-2);" id="list-specs-empty">${t('vendor.noSpecsYet')}</div>`;
  }
  return listingSpecEntries.map(([k, v]) => listingSpecRowHtml(k, v)).join('');
}

function renderListingProductSection(product) {
  return `
    <div id="list-product-section">
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-4);">
        <div class="form-group">
          <label class="form-label">${t('vendor.stockQuantity')}</label>
          <input type="number" class="form-input" id="list-stock" value="${product?.stock_quantity ?? 25}" min="0">
        </div>
        <div class="form-group">
          <label class="form-label">${t('vendor.unit')}</label>
          <input type="text" class="form-input" id="list-unit" value="${escapeHtml(product?.unit || '')}" placeholder="${t('vendor.unitPlaceholder')}">
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">${t('vendor.specifications')}</label>
        <div id="list-specs-rows">${renderListingSpecsRows()}</div>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-add-spec">${t('vendor.addSpecification')}</button>
      </div>
    </div>
  `;
}

function renderListingAvailDayBoxes() {
  return WEEKDAYS.map(d => `
    <label class="filter-checkbox-label" style="font-size: var(--text-xs); margin-right: var(--space-3); margin-bottom: 4px;">
      <input type="checkbox" class="listing-avail-day" value="${d}" ${listingAvailDays.includes(d) ? 'checked' : ''}>
      ${d}
    </label>
  `).join('');
}

function renderListingSlotChips() {
  return listingAvailSlots.length ? listingAvailSlots.map((s, i) => `
    <span class="business-cat-pill" style="display: inline-flex; align-items: center; gap: 6px; margin: 2px;">
      ${escapeHtml(s)}
      <span class="listing-slot-remove" data-idx="${i}" style="cursor: pointer; font-weight: bold;">✕</span>
    </span>
  `).join('') : `<div style="font-size: 11px; color: var(--text-muted);">${t('vendor.noSlotsYet')}</div>`;
}

function renderListingServiceSection(product) {
  return `
    <div id="list-service-section">
      <div class="form-group">
        <label class="form-label">${t('vendor.durationMinutes')}</label>
        <input type="number" class="form-input" id="list-duration" value="${product?.duration_minutes || 60}" min="15" step="15">
      </div>
      <div class="form-group">
        <label class="form-label">${t('vendor.availabilityDays')}</label>
        <div id="list-avail-days" class="flex flex-wrap">${renderListingAvailDayBoxes()}</div>
      </div>
      <div class="form-group">
        <label class="form-label">${t('vendor.availabilityTimeSlots')}</label>
        <div id="list-slots-chips" style="margin-bottom: var(--space-2);">${renderListingSlotChips()}</div>
        <div class="flex gap-2">
          <input type="text" class="form-input" id="list-slot-input" placeholder="${t('vendor.addSlotPlaceholder')}" style="flex: 1;">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-add-slot">${t('vendor.addSlot')}</button>
        </div>
      </div>
    </div>
  `;
}

function closeListingModal() {
  const modalBackdrop = document.getElementById('modal-listing-crud');
  if (modalBackdrop) {
    modalBackdrop.classList.remove('active');
    if (!document.querySelector('.modal-backdrop.active, .drawer-backdrop.active')) {
      document.body.style.overflow = '';
    }
  }
  if (listingModalA11yCleanup) { listingModalA11yCleanup(); listingModalA11yCleanup = null; }
}
window.marketplaceCloseListingModal = closeListingModal;

function openListingModal(product) {
  const triggerEl = document.activeElement;
  let modalBackdrop = document.getElementById('modal-listing-crud');
  if (!modalBackdrop) {
    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'modal-listing-crud';
    modalBackdrop.className = 'modal-backdrop';
    document.body.appendChild(modalBackdrop);
  }

  const isEdit = !!product;
  const categories = (store.get('categories') || []).filter(c => c.slug !== 'all');

  // Reset the modal's working state from the product being edited (or blank
  // defaults for a new listing).
  listingImages = product?.images ? [...product.images] : [];
  listingAvailDays = product?.availability_days?.length
    ? [...product.availability_days]
    : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  listingAvailSlots = product?.availability_slots?.length
    ? [...product.availability_slots]
    : ['09:00 AM', '11:00 AM', '02:00 PM', '04:00 PM'];
  listingSpecEntries = product?.specs ? Object.entries(product.specs) : [];

  modalBackdrop.innerHTML = `
    <div class="modal-content modal-lg">
      <div class="modal-header">
        <h2 class="modal-title" style="font-size: var(--text-lg);">${isEdit ? t('vendor.editListing') : t('vendor.newListing')}</h2>
        <button class="modal-close" onclick="window.marketplaceCloseListingModal();" title="Close">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>

      <div class="modal-body">
        <form id="form-listing" onsubmit="event.preventDefault(); window.marketplaceSaveListingForm('${product ? product.id : ''}');">
          <div style="display: grid; grid-template-columns: 2fr 1fr; gap: var(--space-4);">
            <div class="form-group">
              <label class="form-label">${t('vendor.listingTitle')}</label>
              <input type="text" class="form-input" id="list-title" value="${escapeHtml(product?.name || '')}" placeholder="e.g. UltraCore ANC Headphones" required>
            </div>
            <div class="form-group">
              <label class="form-label">${t('common.type')}</label>
              <select class="form-select" id="list-type">
                <option value="product" ${(product?.type || 'product') === 'product' ? 'selected' : ''}>${t('common.product')}</option>
                <option value="service" ${product?.type === 'service' ? 'selected' : ''}>${t('common.service')}</option>
              </select>
            </div>
          </div>

          <div class="form-group">
            <label class="form-label">${t('vendor.detailedDescription')}</label>
            <textarea class="form-textarea" id="list-desc" placeholder="${t('vendor.descPlaceholder')}" required>${escapeHtml(product?.description || '')}</textarea>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: var(--space-4);">
            <div class="form-group">
              <label class="form-label">${t('common.category')}</label>
              <select class="form-select" id="list-cat">
                ${categories.map(c => `
                  <option value="${c.id}" ${product?.category_id === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>
                `).join('')}
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">${t('common.price')}</label>
              <input type="number" step="0.01" class="form-input" id="list-price" value="${product?.price ?? ''}" placeholder="100000" required>
            </div>
            <div class="form-group">
              <label class="form-label">${t('vendor.discountPct')}</label>
              <input type="number" class="form-input" id="list-discount" value="${product?.discount_pct ?? 0}" min="0" max="90" placeholder="0">
              <div id="list-discount-preview" style="font-size: 11px; color: var(--success); margin-top: 4px; display: none;"></div>
            </div>
            <div class="form-group">
              <label class="form-label">${t('vendor.pricingModel')}</label>
              <select class="form-select" id="list-pricing-type">
                <option value="fixed" ${product?.pricing_type === 'fixed' ? 'selected' : ''}>${t('vendor.fixedPrice')}</option>
                <option value="hourly" ${product?.pricing_type === 'hourly' ? 'selected' : ''}>${t('vendor.hourlyRate')}</option>
              </select>
            </div>
          </div>

          <div class="card" style="background: var(--bg-subtle); padding: var(--space-4); margin-bottom: var(--space-4);">
            <div style="font-size: var(--text-xs); font-weight: bold; margin-bottom: var(--space-3);" id="list-product-section-title">${t('vendor.productDetails')}</div>
            ${renderListingProductSection(product)}
            <div style="font-size: var(--text-xs); font-weight: bold; margin-bottom: var(--space-3); display: none;" id="list-service-section-title">${t('vendor.serviceDetails')}</div>
            ${renderListingServiceSection(product)}
          </div>

          ${renderListingPhotosSection()}

          <div class="flex justify-end gap-3" style="margin-top: var(--space-4);">
            <button type="button" class="btn btn-secondary" onclick="window.marketplaceCloseListingModal();">${t('common.cancel')}</button>
            <button type="submit" class="btn btn-primary" id="btn-list-submit">${isEdit ? t('common.save') : t('common.publishListing')}</button>
          </div>
        </form>
      </div>
    </div>
  `;

  // Toggle Product Details vs Service Details based on the selected type.
  const typeSelect = modalBackdrop.querySelector('#list-type');
  const productSection = modalBackdrop.querySelector('#list-product-section');
  const serviceSection = modalBackdrop.querySelector('#list-service-section');
  const productTitle = modalBackdrop.querySelector('#list-product-section-title');
  const serviceTitle = modalBackdrop.querySelector('#list-service-section-title');
  const syncTypeSections = () => {
    const isService = typeSelect.value === 'service';
    productSection.style.display = isService ? 'none' : '';
    productTitle.style.display = isService ? 'none' : '';
    serviceSection.style.display = isService ? '' : 'none';
    serviceTitle.style.display = isService ? '' : 'none';
  };
  typeSelect.addEventListener('change', syncTypeSections);
  syncTypeSections();

  // Live "customers pay TZS X" preview as the vendor sets price/discount.
  const priceInput = modalBackdrop.querySelector('#list-price');
  const discountInput = modalBackdrop.querySelector('#list-discount');
  const discountPreview = modalBackdrop.querySelector('#list-discount-preview');
  const syncDiscountPreview = () => {
    const price = parseFloat(priceInput.value) || 0;
    const pct = Math.min(90, Math.max(0, parseInt(discountInput.value, 10) || 0));
    if (pct > 0 && price > 0) {
      const discounted = Math.round(price * (1 - pct / 100));
      discountPreview.textContent = t('vendor.discountPreview', { amount: formatMoney(discounted) });
      discountPreview.style.display = 'block';
    } else {
      discountPreview.style.display = 'none';
    }
  };
  priceInput.addEventListener('input', syncDiscountPreview);
  discountInput.addEventListener('input', syncDiscountPreview);
  syncDiscountPreview();

  // Specifications: add/remove rows (product-only). Appends/removes real DOM
  // nodes rather than regenerating the list, so existing typed values are
  // never wiped out by adding or removing an unrelated row.
  wireListingSpecRemoveButtons(modalBackdrop);
  modalBackdrop.querySelector('#btn-add-spec').addEventListener('click', () => {
    const rows = modalBackdrop.querySelector('#list-specs-rows');
    rows.querySelector('#list-specs-empty')?.remove();
    rows.insertAdjacentHTML('beforeend', listingSpecRowHtml('', ''));
    wireListingSpecRemoveButtons(modalBackdrop, rows.lastElementChild);
  });

  // Availability time slots: add/remove chips (service-only).
  modalBackdrop.querySelector('#btn-add-slot').addEventListener('click', () => {
    const input = modalBackdrop.querySelector('#list-slot-input');
    const val = input.value.trim();
    if (!val) return;
    listingAvailSlots.push(val);
    input.value = '';
    modalBackdrop.querySelector('#list-slots-chips').innerHTML = renderListingSlotChips();
    wireListingSlotRemoveButtons(modalBackdrop);
  });
  wireListingSlotRemoveButtons(modalBackdrop);

  // Photos: add (resize client-side, no upload backend) / remove.
  const photosInput = modalBackdrop.querySelector('#list-photos-input');
  modalBackdrop.addEventListener('click', (e) => {
    if (e.target.closest('#btn-add-listing-photos')) photosInput.click();
  });
  photosInput.addEventListener('change', async () => {
    const files = Array.from(photosInput.files || []);
    photosInput.value = '';
    for (const file of files) {
      if (listingImages.length >= LISTING_MAX_PHOTOS) {
        showToast(t('toast.tooManyPhotos'), t('toast.tooManyPhotosMsg'), 'error');
        break;
      }
      try {
        listingImages.push(await resizeListingImageToDataUrl(file));
      } catch (err) {
        showToast(t('toast.invalidImage'), t('toast.invalidImageMsg'), 'error');
      }
    }
    modalBackdrop.querySelector('#list-photos-grid').innerHTML = renderListingPhotosGridInner();
    wireListingPhotoRemoveButtons(modalBackdrop);
  });
  wireListingPhotoRemoveButtons(modalBackdrop);

  window.marketplaceSaveListingForm = async (existingId) => {
    const title = document.getElementById('list-title').value.trim();
    const type = document.getElementById('list-type').value;
    const desc = document.getElementById('list-desc').value.trim();
    const catId = document.getElementById('list-cat').value;
    const price = parseFloat(document.getElementById('list-price').value) || 0;
    const discountPct = Math.min(90, Math.max(0, parseInt(document.getElementById('list-discount')?.value, 10) || 0));
    const pricingType = document.getElementById('list-pricing-type').value;
    const stock = parseInt(document.getElementById('list-stock')?.value, 10) || 0;
    const unit = document.getElementById('list-unit')?.value.trim() || '';
    const duration = parseInt(document.getElementById('list-duration')?.value, 10) || 60;

    const specs = {};
    modalBackdrop.querySelectorAll('#list-specs-rows [data-spec-row]').forEach(row => {
      const k = row.querySelector('.listing-spec-key')?.value.trim();
      const v = row.querySelector('.listing-spec-value')?.value.trim();
      if (k && v) specs[k] = v;
    });

    const availDays = type === 'service'
      ? Array.from(modalBackdrop.querySelectorAll('.listing-avail-day:checked')).map(cb => cb.value)
      : [];

    const payload = {
      name: title,
      description: desc,
      category_id: catId,
      type,
      price,
      discount_pct: discountPct,
      pricing_type: pricingType,
      stock_quantity: type === 'product' ? stock : 99,
      unit: type === 'product' ? (unit || 'pieces') : 'sessions',
      duration_minutes: type === 'service' ? duration : 0,
      availability_days: type === 'service' ? availDays : [],
      availability_slots: type === 'service' ? listingAvailSlots : [],
      images: listingImages,
      specs: type === 'product' ? specs : {},
      status: 'active',
      is_featured: false,
    };

    const btnSubmit = document.getElementById('btn-list-submit');
    setButtonLoading(btnSubmit, true, t('common.saving'));

    try {
      if (existingId) {
        await api.vendor.updateProduct(existingId, payload);
        showToast(t('toast.listingSaved'), t('toast.listingUpdatedMsg'), 'success');
      } else {
        await api.vendor.createProduct(payload);
        showToast(t('toast.listingSaved'), t('toast.listingSavedMsg', { name: title }), 'success');
      }
      closeListingModal();
      await refreshVendorData();
      const container = vendorContainer;
      if (container) renderVendorPortal(container);
    } catch (err) {
      setButtonLoading(btnSubmit, false);
      showToast(t('toast.saveFailed'), err.detail || err.message || '', 'error');
    }
  };

  modalBackdrop.addEventListener('click', (e) => { if (e.target === modalBackdrop) closeListingModal(); });
  modalBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
  listingModalA11yCleanup = attachModalA11y(modalBackdrop, { closeFn: closeListingModal, triggerEl });
}

// Wires the remove (✕) button on either every existing spec row (initial
// render, no `onlyRow` arg) or just one freshly-appended row (`onlyRow`) —
// so a row's button is only ever wired once, regardless of how many other
// rows get added or removed later.
function wireListingSpecRemoveButtons(modalBackdrop, onlyRow) {
  const rows = onlyRow ? [onlyRow] : modalBackdrop.querySelectorAll('#list-specs-rows [data-spec-row]');
  rows.forEach(row => {
    row.querySelector('.listing-spec-remove')?.addEventListener('click', () => {
      row.remove();
      const container = modalBackdrop.querySelector('#list-specs-rows');
      if (!container.querySelector('[data-spec-row]')) {
        container.innerHTML = `<div style="font-size: 11px; color: var(--text-muted); margin-bottom: var(--space-2);" id="list-specs-empty">${t('vendor.noSpecsYet')}</div>`;
      }
    });
  });
}

function wireListingSlotRemoveButtons(scope) {
  scope.querySelectorAll('.listing-slot-remove').forEach(chip => {
    chip.addEventListener('click', () => {
      const idx = parseInt(chip.dataset.idx, 10);
      listingAvailSlots.splice(idx, 1);
      scope.querySelector('#list-slots-chips').innerHTML = renderListingSlotChips();
      wireListingSlotRemoveButtons(scope);
    });
  });
}

function wireListingPhotoRemoveButtons(scope) {
  scope.querySelectorAll('.listing-photo-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.dataset.idx, 10);
      listingImages.splice(idx, 1);
      scope.querySelector('#list-photos-grid').innerHTML = renderListingPhotosGridInner();
      wireListingPhotoRemoveButtons(scope);
    });
  });
}

function closeCsvImportModal() {
  const modalBackdrop = document.getElementById('modal-csv-import');
  if (modalBackdrop) {
    modalBackdrop.classList.remove('active');
    if (!document.querySelector('.modal-backdrop.active, .drawer-backdrop.active')) {
      document.body.style.overflow = '';
    }
  }
  if (csvModalA11yCleanup) { csvModalA11yCleanup(); csvModalA11yCleanup = null; }
}
window.marketplaceCloseCsvImportModal = closeCsvImportModal;

function openCsvImportModal() {
  const triggerEl = document.activeElement;
  let modalBackdrop = document.getElementById('modal-csv-import');
  if (!modalBackdrop) {
    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'modal-csv-import';
    modalBackdrop.className = 'modal-backdrop';
    document.body.appendChild(modalBackdrop);
  }

  modalBackdrop.innerHTML = `
    <div class="modal-content">
      <div class="modal-header">
        <h2 class="modal-title" style="font-size: var(--text-lg);">${t('vendor.bulkImport')}</h2>
        <button class="modal-close" onclick="window.marketplaceCloseCsvImportModal();" title="Close">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
      <div class="modal-body">
        <p style="font-size: var(--text-xs); color: var(--text-muted); margin-bottom: var(--space-3);">
          ${t('vendor.csvHint')}
        </p>
        <input type="file" class="form-input" id="csv-file-input" accept=".csv,text/csv" style="padding: var(--space-3);">
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="window.marketplaceCloseCsvImportModal();">${t('common.cancel')}</button>
        <button class="btn btn-primary" id="btn-run-csv-import">${t('vendor.importItems')}</button>
      </div>
    </div>
  `;

  modalBackdrop.querySelector('#btn-run-csv-import').addEventListener('click', async () => {
    const fileInput = document.getElementById('csv-file-input');
    const file = fileInput?.files?.[0];
    if (!file) {
      showToast(t('toast.csvEmpty'), t('toast.csvEmptyMsg'), 'error');
      return;
    }
    const btnRun = document.getElementById('btn-run-csv-import');
    setButtonLoading(btnRun, true, t('common.submitting'));
    try {
      const res = await api.vendor.importProducts(file);
      const created = (res && res.created) || 0;
      showToast(t('toast.csvImport'), t('toast.csvImportMsg', { count: created }), 'success');
      closeCsvImportModal();
      await refreshVendorData();
      const container = vendorContainer;
      if (container) renderVendorPortal(container);
    } catch (err) {
      setButtonLoading(btnRun, false);
      showToast(t('toast.saveFailed'), err.detail || err.message || '', 'error');
    }
  });

  modalBackdrop.addEventListener('click', (e) => { if (e.target === modalBackdrop) closeCsvImportModal(); });
  modalBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
  csvModalA11yCleanup = attachModalA11y(modalBackdrop, { closeFn: closeCsvImportModal, triggerEl });
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}