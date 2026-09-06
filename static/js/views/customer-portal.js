/**
 * Customer Account Portal & Order/Booking History Tracker
 * Multi-Vendor Marketplace Platform
 *
 * Orders and bookings are fetched from the server (scoped to the logged-in
 * user) and cached in the store for the invoice view. Cancellations and
 * profile saves call the API — nothing is fabricated locally.
 */

import { store } from '../state.js';
import { openReceiptModal } from './cart-checkout.js';
import { showToast } from '../app.js';
import { t } from '../i18n.js';
import { formatMoney } from '../currency.js';
import { api, ApiError } from '../api.js';

let activeCustomerTab = 'orders'; // 'orders' | 'bookings' | 'profile'
let customerDataLoaded = false;

export async function renderCustomerPortal(container) {
  if (!customerDataLoaded) {
    container.innerHTML = `
      <div class="dashboard-layout">
        <div style="text-align: center; padding: var(--space-12) var(--space-4); font-size: var(--text-xs); color: var(--text-muted);">
          ${t('customer.loading')}
        </div>
      </div>
    `;
    try {
      const [ordersRes, bookingsRes] = await Promise.all([api.orders.list(), api.bookings.list()]);
      store.set('orders', ordersRes.orders || []);
      store.set('bookings', bookingsRes.bookings || []);
      customerDataLoaded = true;
    } catch (err) {
      if (window.showToast) {
        showToast(t('toast.connectionError'), err.detail || err.message || '', 'error');
      }
    }
    if (!container.isConnected) return;
  }

  renderCustomerPortalBody(container);
}

function renderCustomerPortalBody(container) {
  const user = store.get('currentUser');
  const orders = store.get('orders') || [];
  const bookings = store.get('bookings') || [];

  container.innerHTML = `
    <div class="dashboard-layout">
      <!-- Navigation Tabs -->
      <div class="tab-list">
        <button class="tab-btn ${activeCustomerTab === 'orders' ? 'active' : ''}" data-tab="orders">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="3" width="15" height="13"></rect><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon><circle cx="5.5" cy="18.5" r="2.5"></circle><circle cx="18.5" cy="18.5" r="2.5"></circle></svg>
          ${t('customer.myOrders')} (${orders.length})
        </button>
        <button class="tab-btn ${activeCustomerTab === 'bookings' ? 'active' : ''}" data-tab="bookings">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
          ${t('customer.myAppointments')} (${bookings.length})
        </button>
        <button class="tab-btn ${activeCustomerTab === 'profile' ? 'active' : ''}" data-tab="profile">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
          ${t('customer.profileAddress')}
        </button>
      </div>

      <!-- Tab Content Area -->
      <div>
        ${activeCustomerTab === 'orders' ? renderOrdersTab(orders)
          : activeCustomerTab === 'bookings' ? renderBookingsTab(bookings)
          : renderProfileTab(user)}
      </div>
    </div>
  `;

  attachCustomerPortalEvents(container);
}

function renderOrdersTab(orders) {
  if (orders.length === 0) {
    return `
      <div class="card" style="text-align: center; padding: var(--space-12) var(--space-6);">
        <div style="font-size: 40px; margin-bottom: var(--space-2);">📦</div>
        <h3 style="font-size: var(--text-lg); font-weight: var(--font-bold); color: var(--text-main);">${t('customer.noOrders')}</h3>
        <p style="font-size: var(--text-xs); color: var(--text-muted); margin-bottom: var(--space-4);">${t('customer.noOrdersDesc')}</p>
        <button class="btn btn-primary btn-sm" onclick="window.marketplaceNavigate('/products')">${t('customer.exploreProducts')}</button>
      </div>
    `;
  }

  return `
    <div class="flex flex-col gap-6">
      ${orders.map(o => {
        const isDelivered = o.order_status === 'delivered';
        const isProcessing = o.order_status === 'processing';
        const isShipped = o.order_status === 'shipped';
        const isCancelled = o.order_status === 'cancelled';

        return `
          <div class="card">
            <div class="card-header">
              <div>
                <div class="flex items-center gap-3">
                  <h3 class="card-title" style="font-size: var(--text-base);">${escapeHtml(o.order_number)}</h3>
                  <span class="badge ${isDelivered ? 'badge-success' : isProcessing ? 'badge-primary' : isShipped ? 'badge-info' : 'badge-danger'}">
                    ${(o.order_status || '').toUpperCase()}
                  </span>
                </div>
                <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">
                  ${t('customer.placedOn', { date: new Date(o.created_at).toLocaleDateString() })} • ${t('customer.vendor')}: <strong>${escapeHtml(o.vendor_name)}</strong>
                </div>
              </div>

              <div class="flex items-center gap-2">
                <button class="btn btn-secondary btn-sm" onclick="window.marketplaceViewInvoice('${o.id}')">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>
                  ${t('common.invoice')}
                </button>
                ${!isDelivered && !isCancelled ? `
                  <button class="btn btn-outline btn-sm" style="color: var(--danger); border-color: var(--danger);" onclick="window.marketplaceCancelOrder('${o.id}')">
                    ${t('customer.cancelOrder')}
                  </button>
                ` : ''}
              </div>
            </div>

            <!-- Tracking Timeline -->
            ${!isCancelled ? renderOrderTimeline(o, isProcessing, isShipped, isDelivered) : `
              <div style="background: var(--danger-subtle); padding: var(--space-3); border-radius: var(--radius-md); font-size: var(--text-xs); color: var(--danger); font-weight: var(--font-semibold); margin-bottom: var(--space-4);">
                ✕ ${t('customer.orderCancelledRefund')}
              </div>
            `}

            <!-- Items -->
            <div class="table-responsive">
              <table class="table" style="font-size: var(--text-xs);">
                <thead>
                  <tr>
                    <th>${t('customer.item')}</th>
                    <th style="text-align: center;">${t('customer.qty')}</th>
                    <th style="text-align: right;">${t('customer.unitPrice')}</th>
                    <th style="text-align: right;">${t('common.subtotal')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${(o.items || []).map(i => `
                    <tr>
                      <td>
                        <div class="flex items-center gap-2">
                          <img src="${i.thumb}" style="width: 32px; height: 32px; border-radius: 4px; object-fit: cover;" alt="">
                          <strong>${escapeHtml(i.name)}</strong>
                        </div>
                      </td>
                      <td style="text-align: center;">${i.quantity}</td>
                      <td style="text-align: right;">${formatMoney(i.price)}</td>
                      <td style="text-align: right; font-weight: bold;">${formatMoney(i.price * i.quantity)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>

            <div class="flex justify-between items-center" style="margin-top: var(--space-3); font-size: var(--text-sm);">
              <span style="color: var(--text-muted);">Payment via <strong>${(o.payment_method || '').toUpperCase()}</strong> (${o.payment_status})</span>
              <span style="font-weight: var(--font-extrabold); color: var(--text-main);">${t('common.total')}: <span style="color: var(--primary);">${formatMoney(o.total_amount)}</span></span>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

// Plots delivery-driver stages (assigned/picked_up/in_transit/delivered) when
// a delivery record exists for this order; otherwise falls back to the plain
// order_status timeline used before the delivery-driver role existed.
function renderOrderTimeline(o, isProcessing, isShipped, isDelivered) {
  const delivery = o.delivery;
  if (!delivery) {
    return `
      <div class="timeline-track">
        <div class="timeline-step completed">
          <div class="timeline-dot">✓</div>
          <div class="timeline-label">${t('customer.orderPlaced')}</div>
        </div>
        <div class="timeline-step ${isProcessing || isShipped || isDelivered ? (isProcessing ? 'current' : 'completed') : ''}">
          <div class="timeline-dot">${isShipped || isDelivered ? '✓' : '2'}</div>
          <div class="timeline-label">${t('common.processing')}</div>
        </div>
        <div class="timeline-step ${isShipped || isDelivered ? (isShipped ? 'current' : 'completed') : ''}">
          <div class="timeline-dot">${isDelivered ? '✓' : '3'}</div>
          <div class="timeline-label">${t('customer.inTransit')}</div>
        </div>
        <div class="timeline-step ${isDelivered ? 'completed' : ''}">
          <div class="timeline-dot">${isDelivered ? '✓' : '4'}</div>
          <div class="timeline-label">${t('common.delivered')}</div>
        </div>
      </div>
    `;
  }

  if (delivery.status === 'failed' || delivery.status === 'cancelled') {
    return `
      <div style="background: var(--danger-subtle); padding: var(--space-3); border-radius: var(--radius-md); font-size: var(--text-xs); color: var(--danger); font-weight: var(--font-semibold); margin-bottom: var(--space-4);">
        ✕ ${t('customer.deliveryFailed')}${delivery.failure_reason ? ': ' + escapeHtml(delivery.failure_reason) : ''}
      </div>
    `;
  }

  const stageIndex = { pending_assignment: 0, assigned: 1, picked_up: 2, in_transit: 3, delivered: 4 }[delivery.status] ?? 0;
  const driverName = [delivery.driver_first_name, delivery.driver_last_name].filter(Boolean).join(' ');

  return `
    <div class="timeline-track">
      <div class="timeline-step completed">
        <div class="timeline-dot">✓</div>
        <div class="timeline-label">${t('customer.orderPlaced')}</div>
      </div>
      <div class="timeline-step ${stageIndex > 1 ? 'completed' : stageIndex === 1 ? 'current' : ''}">
        <div class="timeline-dot">${stageIndex > 1 ? '✓' : '2'}</div>
        <div class="timeline-label">${stageIndex >= 1 ? t('customer.driverAssigned') : t('customer.awaitingDriver')}</div>
      </div>
      <div class="timeline-step ${stageIndex > 2 ? 'completed' : stageIndex === 2 ? 'current' : ''}">
        <div class="timeline-dot">${stageIndex > 2 ? '✓' : '3'}</div>
        <div class="timeline-label">${t('customer.pickedUp')}</div>
      </div>
      <div class="timeline-step ${stageIndex > 3 ? 'completed' : stageIndex === 3 ? 'current' : ''}">
        <div class="timeline-dot">${stageIndex > 3 ? '✓' : '4'}</div>
        <div class="timeline-label">${t('customer.outForDelivery')}</div>
      </div>
      <div class="timeline-step ${stageIndex >= 4 ? 'completed' : ''}">
        <div class="timeline-dot">${stageIndex >= 4 ? '✓' : '5'}</div>
        <div class="timeline-label">${t('common.delivered')}</div>
      </div>
    </div>
    ${driverName ? `
      <div style="font-size: 11px; color: var(--text-muted); margin-bottom: var(--space-3);">
        ${t('customer.yourDriver')}: <strong>${escapeHtml(driverName)}</strong>
      </div>
    ` : ''}
  `;
}

function renderBookingsTab(bookings) {
  if (bookings.length === 0) {
    return `
      <div class="card" style="text-align: center; padding: var(--space-12) var(--space-6);">
        <div style="font-size: 40px; margin-bottom: var(--space-2);">📅</div>
        <h3 style="font-size: var(--text-lg); font-weight: var(--font-bold); color: var(--text-main);">${t('customer.noAppointments')}</h3>
        <p style="font-size: var(--text-xs); color: var(--text-muted); margin-bottom: var(--space-4);">${t('customer.noAppointmentsDesc')}</p>
        <button class="btn btn-primary btn-sm" onclick="window.marketplaceNavigate('/products')">${t('customer.exploreServices')}</button>
      </div>
    `;
  }

  return `
    <div class="grid" style="grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: var(--space-6);">
      ${bookings.map(b => {
        const isConfirmed = b.status === 'confirmed';
        const isPending = b.status === 'pending';
        const isCancelled = b.status === 'cancelled';

        return `
          <div class="card">
            <div class="flex items-center justify-between" style="margin-bottom: var(--space-3);">
              <span class="badge ${isConfirmed ? 'badge-success' : isPending ? 'badge-warning' : 'badge-danger'}">
                ${(b.status || '').toUpperCase()}
              </span>
              <span style="font-size: var(--text-xs); color: var(--text-muted);">${escapeHtml(b.booking_number)}</span>
            </div>

            <h3 style="font-size: var(--text-base); font-weight: var(--font-bold); color: var(--text-main); margin-bottom: var(--space-1);">
              ${escapeHtml(b.service_name)}
            </h3>
            <div style="font-size: var(--text-xs); color: var(--text-muted); margin-bottom: var(--space-4);">
              ${t('customer.vendor')}: <strong>${escapeHtml(b.vendor_name)}</strong>
            </div>

            <div style="background: var(--bg-subtle); padding: var(--space-3); border-radius: var(--radius-md); font-size: var(--text-xs); margin-bottom: var(--space-4);">
              <div class="flex justify-between" style="margin-bottom: 4px;">
                <span style="color: var(--text-muted);">${t('customer.bookingDate')}:</span>
                <strong>📅 ${escapeHtml(b.booking_date)}</strong>
              </div>
              <div class="flex justify-between" style="margin-bottom: 4px;">
                <span style="color: var(--text-muted);">${t('customer.timeSlot')}:</span>
                <strong>⏰ ${escapeHtml(b.time_slot)} (${b.duration_minutes || 60} ${t('common.minutes')})</strong>
              </div>
              <div class="flex justify-between">
                <span style="color: var(--text-muted);">${t('customer.amount')}:</span>
                <strong style="color: var(--primary);">${formatMoney(b.amount)}</strong>
              </div>
            </div>

            ${b.special_requirements ? `
              <div style="font-size: 11px; color: var(--text-muted); margin-bottom: var(--space-4); font-style: italic;">
                "${escapeHtml(b.special_requirements)}"
              </div>
            ` : ''}

            ${!isCancelled ? `
              <div class="flex gap-2">
                <button class="btn btn-outline btn-sm flex-1" onclick="window.marketplaceCancelBooking('${b.id}')">
                  ${t('customer.cancelBooking')}
                </button>
              </div>
            ` : ''}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function renderProfileTab(user) {
  return `
    <div class="card" style="max-width: 680px;">
      <h3 style="font-size: var(--text-lg); font-weight: var(--font-bold); color: var(--text-main); margin-bottom: var(--space-4);">
        ${t('customer.personalInfo')}
      </h3>

      <form id="form-customer-profile" onsubmit="event.preventDefault(); window.marketplaceSaveCustomerProfile();">
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-4);">
          <div class="form-group">
            <label class="form-label">${t('customer.firstName')}</label>
            <input type="text" class="form-input" id="cust-first-name" value="${escapeHtml(user?.first_name || '')}" placeholder="${t('customer.firstName')}">
          </div>
          <div class="form-group">
            <label class="form-label">${t('customer.lastName')}</label>
            <input type="text" class="form-input" id="cust-last-name" value="${escapeHtml(user?.last_name || '')}" placeholder="${t('customer.lastName')}">
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-4);">
          <div class="form-group">
            <label class="form-label">${t('common.email')}</label>
            <input type="email" class="form-input" id="cust-email" value="${escapeHtml(user?.email || '')}" disabled>
            <span class="form-hint">${t('customer.verifiedEmail')}</span>
          </div>
          <div class="form-group">
            <label class="form-label">${t('common.phone')}</label>
            <input type="tel" class="form-input" id="cust-phone" value="${escapeHtml(user?.phone || '')}" placeholder="+255 7XX XXX XXX">
          </div>
        </div>

        <div class="form-group">
          <label class="form-label">${t('customer.primaryAddress')}</label>
          <input type="text" class="form-input" id="cust-address" value="${escapeHtml(user?.address || '')}" placeholder="${t('customer.streetPlaceholder')}">
        </div>

        <div style="display: grid; grid-template-columns: 2fr 1fr 1fr; gap: var(--space-4);">
          <div class="form-group">
            <label class="form-label">${t('common.city')}</label>
            <input type="text" class="form-input" id="cust-city" value="${escapeHtml(user?.city || '')}" placeholder="${t('common.city')}">
          </div>
          <div class="form-group">
            <label class="form-label">${t('common.state')}</label>
            <input type="text" class="form-input" id="cust-state" value="${escapeHtml(user?.state || '')}" placeholder="${t('common.state')}">
          </div>
          <div class="form-group">
            <label class="form-label">${t('cart.zipCode')}</label>
            <input type="text" class="form-input" id="cust-zip" value="${escapeHtml(user?.postal_code || '')}" placeholder="${t('cart.zipCode')}">
          </div>
        </div>

        <div class="flex justify-end gap-3" style="margin-top: var(--space-4);">
          <button type="submit" class="btn btn-primary">${t('customer.saveProfile')}</button>
        </div>
      </form>
    </div>
  `;
}

function attachCustomerPortalEvents(container) {
  // Tab Switching
  const tabBtns = container.querySelectorAll('.tab-btn');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      activeCustomerTab = btn.dataset.tab;
      renderCustomerPortal(container);
    });
  });

  // Global actions
  window.marketplaceViewInvoice = (orderId) => {
    const order = (store.get('orders') || []).find(o => o.id === orderId);
    if (order) openReceiptModal({ orders: [order] });
  };

  window.marketplaceCancelOrder = async (orderId) => {
    if (!confirm(t('customer.confirmCancelOrder'))) return;
    try {
      await api.orders.cancel(orderId);
      const ordersRes = await api.orders.list();
      store.set('orders', ordersRes.orders || []);
      showToast(t('toast.orderCancelled'), t('toast.orderCancelledMsg'), 'info');
      renderCustomerPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceCancelBooking = async (bookingId) => {
    if (!confirm(t('customer.confirmCancelBooking'))) return;
    try {
      await api.bookings.cancel(bookingId);
      const bookingsRes = await api.bookings.list();
      store.set('bookings', bookingsRes.bookings || []);
      showToast(t('toast.bookingCancelled'), t('toast.bookingCancelledMsg'), 'info');
      renderCustomerPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceSaveCustomerProfile = async () => {
    const user = store.get('currentUser');
    const payload = {
      first_name: document.getElementById('cust-first-name')?.value.trim() || user.first_name,
      last_name: document.getElementById('cust-last-name')?.value.trim() || user.last_name,
      phone: document.getElementById('cust-phone')?.value.trim() || '',
      address: document.getElementById('cust-address')?.value.trim() || '',
      city: document.getElementById('cust-city')?.value.trim() || '',
      state: document.getElementById('cust-state')?.value.trim() || '',
      postal_code: document.getElementById('cust-zip')?.value.trim() || '',
    };
    try {
      const res = await api.auth.updateProfile(payload);
      store.set('currentUser', res.user);
      showToast(t('toast.profileUpdated'), t('toast.profileUpdatedMsg'), 'success');
    } catch (err) {
      showToast(t('toast.saveFailed'), err.detail || err.message || '', 'error');
    }
  };
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}