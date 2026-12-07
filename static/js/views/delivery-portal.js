/**
 * Delivery Driver Portal
 * Multi-Vendor Marketplace Platform
 *
 * Driver is a fully separate account type (role='DRIVER') from
 * Customer/Vendor — see the delivery-platform plan. This view is the driver's
 * entire app: registration, approval-pending screen, online/offline toggle,
 * the self-claim pool, the active delivery, history and settings. All data
 * comes from the /api/delivery/* endpoints — nothing fabricated locally.
 */

import { store } from '../state.js';
import { showToast } from '../app.js';
import { t } from '../i18n.js';
import { formatMoney } from '../currency.js';
import { api } from '../api.js';
import { registerDriver } from '../auth.js';
import { openOtpVerificationModal } from './auth-modal.js';
import { getCurrentPosition } from '../geolocation.js';
import { initPasswordToggles } from '../password-toggle.js';
import { openPromptDialog, attachModalA11y, setButtonLoading } from '../ui-helpers.js';

const ACTIVE_STATUSES = ['assigned', 'picked_up', 'in_transit'];

let activeDriverTab = 'available'; // 'available' | 'active' | 'history' | 'settings'
let driverData = { profile: null, available: [], deliveries: [], stats: null };
let driverDataLoaded = false;
let driverContainer = null;
let driverLocationPingTimer = null;

// Keeps current_lat/current_lng fresh while the driver is online, so the
// nearest-driver matcher (server-side, at checkout) has an up-to-date
// position — same idea as the plan's "ping every 30-60s while online", just
// implemented as a recursive setTimeout (not setInterval) so a slow location
// fetch never causes overlapping ticks. Self-terminates once the portal is
// no longer on screen (container detached) or the driver goes offline,
// mirroring the same cleanup pattern landing.js uses for its hero slideshow.
function ensureDriverLocationPing(container, isOnline) {
  if (!isOnline) {
    if (driverLocationPingTimer) {
      clearTimeout(driverLocationPingTimer);
      driverLocationPingTimer = null;
    }
    return;
  }
  if (driverLocationPingTimer) return; // already running

  const scheduleNext = () => {
    const delay = 30000 + Math.random() * 30000; // 30-60s, staggered
    driverLocationPingTimer = setTimeout(async () => {
      if (!container.isConnected || !driverData.profile?.is_online) {
        driverLocationPingTimer = null;
        return;
      }
      try {
        const coords = await getCurrentPosition();
        await api.delivery.updateProfile({ current_lat: coords.lat, current_lng: coords.lng });
      } catch (err) {
        // Best-effort background ping — a momentary GPS/permission blip
        // shouldn't interrupt the driver with a toast. The online toggle
        // and the manual "Update Location" button already surface errors.
      }
      scheduleNext();
    }, delay);
  };
  scheduleNext();
}

// Router hook: apply a tab from the URL (e.g. /driver?tab=history).
window.marketplaceSetDriverTab = (tab) => {
  activeDriverTab = tab;
};

async function refreshDriverData() {
  const [profRes, availRes, histRes] = await Promise.all([
    api.delivery.profile(),
    api.delivery.available(),
    api.delivery.history(),
  ]);
  driverData.profile = profRes.profile || null;
  driverData.available = availRes.deliveries || [];
  driverData.deliveries = histRes.deliveries || [];
  try {
    driverData.stats = await api.delivery.stats();
  } catch (e) {
    driverData.stats = null;
  }
  return driverData;
}

export async function renderDeliveryPortal(container) {
  const user = store.get('currentUser');
  if (!user) return;
  driverContainer = container;

  const driverStatus = user.driver_status || 'PENDING';
  if (driverStatus !== 'APPROVED') {
    renderDriverDenied(container, driverStatus, user);
    return;
  }

  if (!driverDataLoaded) {
    container.innerHTML = `
      <div class="dashboard-layout">
        <div style="text-align: center; padding: var(--space-12) var(--space-4); font-size: var(--text-xs); color: var(--text-muted);">
          ${t('customer.loading')}
        </div>
      </div>
    `;
    try {
      await refreshDriverData();
      driverDataLoaded = true;
    } catch (err) {
      driverDataLoaded = false;
      showToast(t('toast.connectionError'), err.detail || err.message || '', 'error');
    }
    if (!container.isConnected) return;
  }

  renderDeliveryPortalBody(container, user);
}

function renderDeliveryPortalBody(container, user) {
  const profile = driverData.profile || {};
  const stats = driverData.stats || {};
  const available = driverData.available;
  const allDeliveries = driverData.deliveries;
  const activeDelivery = allDeliveries.find(d => ACTIVE_STATUSES.includes(d.status)) || null;
  const pastDeliveries = allDeliveries.filter(d => !ACTIVE_STATUSES.includes(d.status));
  const isOnline = !!profile.is_online;
  ensureDriverLocationPing(container, isOnline);

  container.innerHTML = `
    <div class="dashboard-layout">
      <!-- Driver Profile Banner -->
      <div class="dashboard-banner">
        <div class="flex items-center gap-4">
          <div style="width: 56px; height: 56px; border-radius: var(--radius-lg); background: var(--primary); color: var(--on-primary); display: flex; align-items: center; justify-content: center; box-shadow: var(--shadow-sm);">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="6" width="15" height="12" rx="2"></rect><path d="M16 10h3.5a1 1 0 0 1 .9.55L22 14v4a1 1 0 0 1-1 1h-2"></path><circle cx="6" cy="18.5" r="2.5"></circle><circle cx="17.5" cy="18.5" r="2.5"></circle></svg>
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h1 style="font-size: var(--text-2xl); font-weight: var(--font-extrabold); color: var(--text-main);">
                ${escapeHtml(user?.first_name || '')} ${escapeHtml(user?.last_name || '')}
              </h1>
              <span class="badge badge-success">${t('driver.verifiedDriver')}</span>
            </div>
            <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">
              ${escapeHtml(vehicleLabel(profile.vehicle_type))} ${profile.license_plate ? '• ' + escapeHtml(profile.license_plate) : ''} • ★ ${(profile.rating ?? 5).toFixed(1)}
            </div>
          </div>
        </div>

        <div class="flex items-center gap-3">
          <span style="font-size: var(--text-xs); color: var(--text-muted);">
            ${isOnline ? t('driver.onlineStatus') : t('driver.offlineStatus')}
          </span>
          <button class="btn ${isOnline ? 'btn-outline' : 'btn-primary'} btn-sm" id="btn-driver-online-toggle" style="${isOnline ? 'color: var(--danger); border-color: var(--danger);' : ''}">
            ${isOnline ? t('driver.goOffline') : t('driver.goOnline')}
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
            <span class="kpi-label">${t('driver.earnings')}</span>
            <span class="kpi-val">${formatMoney(stats.earnings || 0)}</span>
            <span class="kpi-trend positive">${t('driver.totalDeliveries')}: ${stats.totalDeliveries || 0}</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-icon-wrap primary">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="6" width="15" height="12" rx="2"></rect><path d="M16 10h3.5a1 1 0 0 1 .9.55L22 14v4a1 1 0 0 1-1 1h-2"></path><circle cx="6" cy="18.5" r="2.5"></circle><circle cx="17.5" cy="18.5" r="2.5"></circle></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('driver.activeDelivery')}</span>
            <span class="kpi-val">${activeDelivery ? 1 : 0}</span>
            <span class="kpi-trend ${activeDelivery ? 'warning' : 'neutral'}">
              ${activeDelivery ? escapeHtml(activeDelivery.order_number || '') : t('driver.none')}
            </span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-icon-wrap info">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('driver.availablePool')}</span>
            <span class="kpi-val">${available.length}</span>
            <span class="kpi-trend ${available.length > 0 ? 'warning' : 'neutral'}">
              ${available.length > 0 ? t('driver.availableTab') : t('driver.noAvailable')}
            </span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-icon-wrap ${isOnline ? 'success' : 'warning'}">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('common.status')}</span>
            <span class="kpi-val">${isOnline ? t('driver.online') : t('driver.offline')}</span>
            <span class="kpi-trend neutral">★ ${(stats.rating ?? profile.rating ?? 5).toFixed(1)}</span>
          </div>
        </div>
      </div>

      <!-- Navigation Tabs -->
      <div class="tab-list">
        <button class="tab-btn ${activeDriverTab === 'available' ? 'active' : ''}" data-dtab="available">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
          ${t('driver.availableTab')} (${available.length})
        </button>
        <button class="tab-btn ${activeDriverTab === 'active' ? 'active' : ''}" data-dtab="active">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="6" width="15" height="12" rx="2"></rect><path d="M16 10h3.5a1 1 0 0 1 .9.55L22 14v4a1 1 0 0 1-1 1h-2"></path><circle cx="6" cy="18.5" r="2.5"></circle><circle cx="17.5" cy="18.5" r="2.5"></circle></svg>
          ${t('driver.activeTab')} ${activeDelivery ? '(1)' : ''}
        </button>
        <button class="tab-btn ${activeDriverTab === 'history' ? 'active' : ''}" data-dtab="history">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
          ${t('driver.historyTab')} (${pastDeliveries.length})
        </button>
        <button class="tab-btn ${activeDriverTab === 'settings' ? 'active' : ''}" data-dtab="settings">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
          ${t('driver.settingsTab')}
        </button>
      </div>

      <!-- Tab Content Area -->
      <div>
        ${activeDriverTab === 'available' ? renderAvailableTab(available) : ''}
        ${activeDriverTab === 'active' ? renderActiveTab(activeDelivery) : ''}
        ${activeDriverTab === 'history' ? renderHistoryTab(pastDeliveries, profile) : ''}
        ${activeDriverTab === 'settings' ? renderSettingsTab(profile) : ''}
      </div>
    </div>
  `;

  attachDeliveryPortalEvents(container);
}

function renderAvailableTab(available) {
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('driver.availableTab')}</h3>
        <span style="font-size: var(--text-xs); color: var(--text-muted);">${available.length}</span>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('driver.order')}</th>
              <th>${t('driver.dropoffTo')}</th>
              <th style="text-align: right;">${t('driver.deliveryFee')}</th>
              <th style="text-align: right;">${t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            ${available.length === 0 ? `
              <tr>
                <td colspan="4" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  ${t('driver.noAvailable')}
                </td>
              </tr>
            ` : available.map(d => `
              <tr>
                <td style="font-weight: bold; font-size: var(--text-xs);">${escapeHtml(d.order_number || '')}</td>
                <td style="font-size: var(--text-xs); color: var(--text-muted);">
                  ${escapeHtml(d.shipping_recipient || '')}<br>
                  <span style="font-size: 11px;">${escapeHtml((d.shipping_street || '') + ', ' + (d.shipping_city || ''))}</span>
                </td>
                <td style="text-align: right; font-weight: bold; color: var(--primary);">${formatMoney(d.delivery_fee || 0)}</td>
                <td style="text-align: right;">
                  <button class="btn btn-primary btn-sm" onclick="window.marketplaceDriverClaim('${d.id}')">${t('driver.claimDelivery')}</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderActiveTab(delivery) {
  if (!delivery) {
    return `
      <div class="card" style="text-align: center; padding: var(--space-12) var(--space-6);">
        <div style="font-size: 40px; margin-bottom: var(--space-2);">🛵</div>
        <h3 style="font-size: var(--text-lg); font-weight: var(--font-bold); color: var(--text-main);">${t('driver.noActiveDelivery')}</h3>
        <p style="font-size: var(--text-xs); color: var(--text-muted);">${t('driver.noActiveDeliveryDesc')}</p>
      </div>
    `;
  }

  const statusLabel = {
    assigned: t('customer.driverAssigned'),
    picked_up: t('customer.pickedUp'),
    in_transit: t('customer.outForDelivery'),
  }[delivery.status] || delivery.status;

  return `
    <div class="card" style="max-width: 640px;">
      <div class="flex items-center justify-between" style="margin-bottom: var(--space-3);">
        <h3 class="card-title" style="font-size: var(--text-base);">${escapeHtml(delivery.order_number || '')}</h3>
        <span class="badge badge-primary">${escapeHtml(statusLabel)}</span>
      </div>

      <div style="background: var(--bg-subtle); padding: var(--space-3); border-radius: var(--radius-md); font-size: var(--text-xs); margin-bottom: var(--space-4);">
        <div class="flex justify-between" style="margin-bottom: 4px;">
          <span style="color: var(--text-muted);">${t('driver.pickupFrom')}:</span>
          <strong>${coordText(delivery.pickup_lat, delivery.pickup_lng)}</strong>
        </div>
        <div class="flex justify-between" style="margin-bottom: 4px;">
          <span style="color: var(--text-muted);">${t('driver.dropoffTo')}:</span>
          <strong>${coordText(delivery.dropoff_lat, delivery.dropoff_lng)}</strong>
        </div>
        <div class="flex justify-between">
          <span style="color: var(--text-muted);">${t('driver.deliveryFee')}:</span>
          <strong style="color: var(--primary);">${formatMoney(delivery.delivery_fee || 0)}</strong>
        </div>
      </div>

      <div class="flex gap-2 flex-wrap">
        ${delivery.status === 'assigned' ? `
          <button class="btn btn-primary btn-sm" onclick="window.marketplaceDriverAdvanceStatus('${delivery.id}', 'picked_up')">${t('driver.markPickedUp')}</button>
        ` : delivery.status === 'picked_up' ? `
          <button class="btn btn-primary btn-sm" onclick="window.marketplaceDriverAdvanceStatus('${delivery.id}', 'in_transit')">${t('driver.markInTransit')}</button>
        ` : `
          <button class="btn btn-success btn-sm" onclick="window.marketplaceDriverAdvanceStatus('${delivery.id}', 'delivered')">${t('driver.markDelivered')}</button>
        `}
        <button class="btn btn-outline btn-sm" style="color: var(--danger); border-color: var(--danger);" onclick="window.marketplaceDriverReportFailed('${delivery.id}')">${t('driver.reportFailed')}</button>
      </div>
    </div>
  `;
}

function renderHistoryTab(deliveries, profile) {
  const commission = profile.commission_rate ?? 0.10;
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('driver.historyTab')}</h3>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('driver.order')}</th>
              <th>${t('common.status')}</th>
              <th style="text-align: right;">${t('driver.deliveryFee')}</th>
              <th style="text-align: right;">${t('driver.earnings')}</th>
            </tr>
          </thead>
          <tbody>
            ${deliveries.length === 0 ? `
              <tr>
                <td colspan="4" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  ${t('driver.noHistory')}
                </td>
              </tr>
            ` : deliveries.map(d => `
              <tr>
                <td style="font-weight: bold; font-size: var(--text-xs);">${escapeHtml(d.order_number || '')}</td>
                <td>
                  <span class="badge ${d.status === 'delivered' ? 'badge-success' : d.status === 'failed' ? 'badge-danger' : 'badge-neutral'}">
                    ${(d.status || '').toUpperCase()}
                  </span>
                </td>
                <td style="text-align: right;">${formatMoney(d.delivery_fee || 0)}</td>
                <td style="text-align: right; font-weight: bold; color: var(--primary);">
                  ${d.status === 'delivered' ? formatMoney((d.delivery_fee || 0) * (1 - commission)) : '—'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderSettingsTab(profile) {
  const hasLocation = profile.current_lat != null && profile.current_lng != null;
  return `
    <div class="card" style="max-width: 640px;">
      <h3 style="font-size: var(--text-lg); font-weight: var(--font-bold); color: var(--text-main); margin-bottom: var(--space-4);">
        ${t('driver.vehicleDetails')}
      </h3>

      <form onsubmit="event.preventDefault(); window.marketplaceSaveDriverSettings();">
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-4);">
          <div class="form-group">
            <label class="form-label">${t('driver.vehicleType')}</label>
            <select class="form-select" id="dset-vehicle">
              <option value="bike" ${profile.vehicle_type === 'bike' ? 'selected' : ''}>${t('driver.vehicleBike')}</option>
              <option value="motorcycle" ${profile.vehicle_type === 'motorcycle' ? 'selected' : ''}>${t('driver.vehicleMotorcycle')}</option>
              <option value="car" ${profile.vehicle_type === 'car' ? 'selected' : ''}>${t('driver.vehicleCar')}</option>
              <option value="van" ${profile.vehicle_type === 'van' ? 'selected' : ''}>${t('driver.vehicleVan')}</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">${t('driver.licensePlate')}</label>
            <input type="text" class="form-input" id="dset-plate" value="${escapeHtml(profile.license_plate || '')}">
          </div>
        </div>

        <div class="form-group">
          <label class="form-label">${t('driver.licenseNumber')}</label>
          <input type="text" class="form-input" id="dset-license" value="${escapeHtml(profile.license_number || '')}">
        </div>

        <div class="card" style="background: var(--bg-subtle); padding: var(--space-4); margin-bottom: var(--space-4);">
          <div style="font-size: var(--text-xs); font-weight: bold; margin-bottom: var(--space-3);">${t('driver.payoutDetails')}</div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3);">
            <div class="form-group">
              <label class="form-label">${t('vendor.bankName')}</label>
              <input type="text" class="form-input" id="dset-bank" value="${escapeHtml(profile.bank_name || '')}">
            </div>
            <div class="form-group">
              <label class="form-label">${t('vendor.bankAccount')}</label>
              <input type="text" class="form-input" id="dset-acct" value="${escapeHtml(profile.bank_account || '')}">
            </div>
          </div>
        </div>

        <div class="card" style="background: var(--bg-subtle); padding: var(--space-4); margin-bottom: var(--space-4);">
          <div class="flex justify-between items-center" style="font-size: var(--text-xs);">
            <div>
              <strong>${t('driver.currentLocation')}:</strong>
              <div style="color: var(--text-muted);" id="dset-location-text">
                ${hasLocation ? coordText(profile.current_lat, profile.current_lng) : t('driver.notSetYet')}
              </div>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-driver-update-location">${t('vendor.useMyLocation')}</button>
          </div>
        </div>

        <div class="flex justify-end gap-3">
          <button type="submit" class="btn btn-primary">${t('driver.saveSettings')}</button>
        </div>
      </form>
    </div>
  `;
}

function renderDriverDenied(container, status, user) {
  let title = t('driver.pendingTitle');
  let message = t('driver.pendingMsg');
  let cardStyle = 'background: var(--warning-subtle); border-color: var(--warning);';
  if (status === 'REJECTED') {
    title = t('driver.rejectedTitle');
    message = user?.driver_profile?.rejection_feedback ? user.driver_profile.rejection_feedback : t('driver.rejectedMsg');
    cardStyle = 'background: var(--danger-subtle); border-color: var(--danger);';
  } else if (status === 'SUSPENDED') {
    title = t('driver.suspendedTitle');
    message = t('driver.suspendedMsg');
    cardStyle = 'background: var(--danger-subtle); border-color: var(--danger);';
  }

  container.innerHTML = `
    <div class="dashboard-layout" style="padding-top: var(--space-6);">
      <div class="card" style="${cardStyle} padding: var(--space-6); text-align: center;">
        <h3 style="font-size: var(--text-lg); font-weight: var(--font-bold); color: var(--text-main); margin-bottom: var(--space-2);">${escapeHtml(title)}</h3>
        <p style="font-size: var(--text-xs); color: var(--text-muted); max-width: 520px; margin: 0 auto var(--space-4);">${escapeHtml(message)}</p>
        <button class="btn btn-primary btn-sm" onclick="window.marketplaceNavigateHome();">${t('common.home')}</button>
      </div>
    </div>
  `;
}

function attachDeliveryPortalEvents(container) {
  const tabBtns = container.querySelectorAll('.tab-btn');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      activeDriverTab = btn.dataset.dtab;
      window.marketplaceNavigate('/driver?tab=' + activeDriverTab);
    });
  });

  const btnToggleOnline = container.querySelector('#btn-driver-online-toggle');
  if (btnToggleOnline) {
    btnToggleOnline.addEventListener('click', async () => {
      const profile = driverData.profile || {};
      const goingOnline = !profile.is_online;
      setButtonLoading(btnToggleOnline, true, goingOnline ? t('common.locating') : t('common.saving'));
      try {
        if (goingOnline) {
          const coords = await getCurrentPosition();
          await api.delivery.updateProfile({ is_online: true, current_lat: coords.lat, current_lng: coords.lng });
        } else {
          await api.delivery.updateProfile({ is_online: false });
        }
        await refreshDriverData();
        renderDeliveryPortal(container);
      } catch (err) {
        showToast(t('toast.locationFailed'), err.message || err.detail || '', 'error');
        setButtonLoading(btnToggleOnline, false);
      }
    });
  }

  const btnUpdateLocation = container.querySelector('#btn-driver-update-location');
  if (btnUpdateLocation) {
    btnUpdateLocation.addEventListener('click', async () => {
      setButtonLoading(btnUpdateLocation, true, t('common.locating'));
      try {
        const coords = await getCurrentPosition();
        await api.delivery.updateProfile({ current_lat: coords.lat, current_lng: coords.lng });
        showToast(t('toast.locationCaptured'), t('toast.locationCapturedMsg'), 'success');
        await refreshDriverData();
        renderDeliveryPortal(container);
      } catch (err) {
        showToast(t('toast.locationFailed'), err.message || '', 'error');
        setButtonLoading(btnUpdateLocation, false);
      }
    });
  }

  window.marketplaceDriverClaim = async (deliveryId) => {
    try {
      await api.delivery.claim(deliveryId);
      showToast(t('toast.deliveryClaimed'), t('toast.deliveryClaimedMsg'), 'success');
      await refreshDriverData();
      renderDeliveryPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceDriverAdvanceStatus = async (deliveryId, status) => {
    try {
      await api.delivery.updateStatus(deliveryId, { status });
      showToast(t('toast.deliveryStatusUpdated'), t('toast.deliveryStatusUpdatedMsg'), 'success');
      await refreshDriverData();
      renderDeliveryPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceDriverReportFailed = async (deliveryId) => {
    const result = await openPromptDialog({
      title: t('driver.reportFailedTitle'),
      fields: [{ id: 'reason', label: t('driver.failedReasonPrompt') }],
      confirmLabel: t('driver.reportFailed'),
      danger: true,
    });
    const reason = result?.reason;
    if (!reason) return;
    try {
      await api.delivery.updateStatus(deliveryId, { status: 'failed', failure_reason: reason });
      showToast(t('toast.deliveryStatusUpdated'), t('toast.deliveryStatusUpdatedMsg'), 'info');
      await refreshDriverData();
      renderDeliveryPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceSaveDriverSettings = async () => {
    const payload = {
      vehicle_type: document.getElementById('dset-vehicle')?.value,
      license_plate: document.getElementById('dset-plate')?.value.trim() || null,
      license_number: document.getElementById('dset-license')?.value.trim() || null,
      bank_name: document.getElementById('dset-bank')?.value.trim() || null,
      bank_account: document.getElementById('dset-acct')?.value.trim() || null,
    };
    try {
      await api.delivery.updateProfile(payload);
      showToast(t('toast.settingsSaved'), t('toast.driverSettingsSavedMsg'), 'success');
      await refreshDriverData();
      renderDeliveryPortal(container);
    } catch (err) {
      showToast(t('toast.saveFailed'), err.detail || err.message || '', 'error');
    }
  };
}

function vehicleLabel(type) {
  return { bike: t('driver.vehicleBike'), motorcycle: t('driver.vehicleMotorcycle'), car: t('driver.vehicleCar'), van: t('driver.vehicleVan') }[type] || '';
}

function coordText(lat, lng) {
  if (lat == null || lng == null) return t('driver.notSetYet');
  return `${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)}`;
}

// ---------------------------------------------------------------------------
// Driver registration modal (separate account type — not part of the unified
// auth-modal.js signup form). Reuses that file's OTP entry step instead of
// duplicating it.
// ---------------------------------------------------------------------------

let driverRegisterA11yCleanup = null;

function closeDriverRegisterModal() {
  const modalBackdrop = document.getElementById('modal-driver-register');
  if (modalBackdrop) {
    modalBackdrop.classList.remove('active');
    if (!document.querySelector('.modal-backdrop.active, .drawer-backdrop.active')) {
      document.body.style.overflow = '';
    }
  }
  if (driverRegisterA11yCleanup) { driverRegisterA11yCleanup(); driverRegisterA11yCleanup = null; }
}

window.marketplaceOpenDriverRegister = () => {
  const triggerEl = document.activeElement;
  let modalBackdrop = document.getElementById('modal-driver-register');
  if (!modalBackdrop) {
    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'modal-driver-register';
    modalBackdrop.className = 'modal-backdrop';
    document.body.appendChild(modalBackdrop);
  }

  modalBackdrop.innerHTML = `
    <div class="modal-content" style="max-width: 560px;">
      <div class="modal-header">
        <div>
          <h2 class="modal-title" style="font-size: var(--text-lg);">${t('driver.registerTitle')}</h2>
          <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">${t('driver.registerDesc')}</div>
        </div>
        <button class="modal-close" id="btn-close-driver-register" title="${t('common.close')}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
      <div class="modal-body">
        <form id="form-driver-register" onsubmit="event.preventDefault(); window.marketplaceSubmitDriverRegister();">
          <div class="form-group">
            <label class="form-label">${t('auth.fullName')}</label>
            <input type="text" class="form-input" id="dreg-full-name" placeholder="Dave Driver" required autofocus autocomplete="name">
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3);">
            <div class="form-group">
              <label class="form-label">${t('common.email')}</label>
              <input type="email" class="form-input" id="dreg-email" placeholder="name@domain.com" required autocomplete="email">
            </div>
            <div class="form-group">
              <label class="form-label">${t('auth.phoneNumber')}</label>
              <input type="tel" class="form-input" id="dreg-phone" placeholder="+255 7XX XXX XXX" required autocomplete="tel">
            </div>
          </div>

          <div class="form-group">
            <label class="form-label">${t('auth.username')}</label>
            <input type="text" class="form-input" id="dreg-username" placeholder="dave_driver" required autocomplete="username">
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3);">
            <div class="form-group">
              <label class="form-label">${t('common.password')}</label>
              <input type="password" class="form-input" id="dreg-password" placeholder="••••••••" minlength="8" required autocomplete="new-password">
            </div>
            <div class="form-group">
              <label class="form-label">${t('auth.confirmPassword')}</label>
              <input type="password" class="form-input" id="dreg-confirm-password" placeholder="••••••••" minlength="8" required autocomplete="new-password">
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3);">
            <div class="form-group">
              <label class="form-label">${t('driver.vehicleType')}</label>
              <select class="form-select" id="dreg-vehicle">
                <option value="bike">${t('driver.vehicleBike')}</option>
                <option value="motorcycle" selected>${t('driver.vehicleMotorcycle')}</option>
                <option value="car">${t('driver.vehicleCar')}</option>
                <option value="van">${t('driver.vehicleVan')}</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">${t('driver.licensePlate')}</label>
              <input type="text" class="form-input" id="dreg-plate" placeholder="T123ABC">
            </div>
          </div>

          <div class="form-group">
            <label class="form-label">${t('driver.licenseNumber')}</label>
            <input type="text" class="form-input" id="dreg-license" placeholder="LIC-00000" required>
          </div>

          <div class="form-group">
            <label class="form-label">${t('driver.idDocument')}</label>
            <input type="text" class="form-input" id="dreg-id-doc" placeholder="${t('driver.idDocumentPlaceholder')}" required>
          </div>

          <div class="flex items-center gap-2" style="margin-bottom: var(--space-4);">
            <input type="checkbox" id="dreg-terms" required checked>
            <label for="dreg-terms" style="font-size: var(--text-xs); color: var(--text-muted);">${t('driver.terms')}</label>
          </div>

          <button type="submit" class="btn btn-primary" id="btn-dreg-submit" style="width: 100%;">${t('driver.submitApplication')}</button>
        </form>
      </div>
    </div>
  `;

  modalBackdrop.querySelector('#btn-close-driver-register').addEventListener('click', closeDriverRegisterModal);
  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) closeDriverRegisterModal();
  });
  initPasswordToggles(modalBackdrop);

  window.marketplaceSubmitDriverRegister = async () => {
    const btn = document.getElementById('btn-dreg-submit');
    const fields = {
      fullName: document.getElementById('dreg-full-name')?.value.trim() || '',
      email: document.getElementById('dreg-email')?.value.trim() || '',
      phone: document.getElementById('dreg-phone')?.value.trim() || '',
      username: document.getElementById('dreg-username')?.value.trim() || '',
      password: document.getElementById('dreg-password')?.value || '',
      confirmPassword: document.getElementById('dreg-confirm-password')?.value || '',
      vehicleType: document.getElementById('dreg-vehicle')?.value || 'motorcycle',
      licensePlate: document.getElementById('dreg-plate')?.value.trim() || '',
      licenseNumber: document.getElementById('dreg-license')?.value.trim() || '',
      idDocument: document.getElementById('dreg-id-doc')?.value.trim() || '',
    };

    setButtonLoading(btn, true, t('auth.creatingAccount'));

    try {
      const result = await registerDriver(fields);
      closeDriverRegisterModal();
      openOtpVerificationModal(result.email);
      showToast(t('toast.otpSent'), t('toast.otpSentMsg', { email: result.email }), 'info');
    } catch (err) {
      const map = {
        ERR_MISSING_FIELDS: ['toast.missingFields', 'toast.missingFieldsMsg'],
        ERR_FULLNAME_REQUIRED: ['toast.requiredFullName', 'toast.requiredFullNameMsg'],
        ERR_EMAIL_REQUIRED: ['toast.requiredEmail', 'toast.requiredEmailMsg'],
        ERR_PHONE_REQUIRED: ['toast.requiredPhone', 'toast.requiredPhoneMsg'],
        ERR_USERNAME_REQUIRED: ['toast.requiredUsername', 'toast.requiredUsernameMsg'],
        ERR_PASSWORD_REQUIRED: ['toast.requiredPassword', 'toast.requiredPasswordMsg'],
        ERR_DRIVER_LICENSE_REQUIRED: ['toast.missingFields', 'toast.missingFieldsMsg'],
        ERR_DRIVER_ID_REQUIRED: ['toast.missingFields', 'toast.missingFieldsMsg'],
        ERR_INVALID_EMAIL: ['toast.invalidEmail', 'toast.invalidEmailMsg'],
        ERR_INVALID_PHONE: ['toast.invalidPhone', 'toast.invalidPhoneMsg'],
        ERR_USERNAME_TOO_SHORT: ['toast.usernameTooShort', 'toast.usernameTooShortMsg'],
        ERR_USERNAME_INVALID: ['toast.usernameInvalid', 'toast.usernameInvalidMsg'],
        ERR_WEAK_PASSWORD: ['toast.weakPassword', 'toast.weakPasswordMsg'],
        ERR_PASSWORD_MISMATCH: ['toast.passwordMismatch', 'toast.passwordMismatchMsg'],
        ERR_FULLNAME_TWO_PARTS: ['toast.fullNameTwoParts', 'toast.fullNameTwoPartsMsg'],
        ERR_RESERVED_USERNAME: ['toast.reservedUsername', 'toast.reservedUsernameMsg'],
        ERR_EMAIL_TAKEN: ['toast.emailTaken', 'toast.emailTakenMsg'],
        ERR_USERNAME_TAKEN: ['toast.usernameTaken', 'toast.usernameTakenMsg'],
        ERR_REGISTRATION_FAILED: ['toast.registrationFailed', 'toast.registrationFailedMsg'],
      };
      const [titleKey, msgKey] = map[err.message] || ['toast.registrationFailed', 'toast.registrationFailedMsg'];
      showToast(t(titleKey), t(msgKey), 'error');
      setButtonLoading(btn, false);
    }
  };

  modalBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
  driverRegisterA11yCleanup = attachModalA11y(modalBackdrop, { closeFn: closeDriverRegisterModal, triggerEl });
};

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}
