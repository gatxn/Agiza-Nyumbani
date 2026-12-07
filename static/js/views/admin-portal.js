/**
 * Administrator Control Center & Payment Oversight Portal
 * Multi-Vendor Marketplace Platform
 *
 * All KPIs, vendor queues, user accounts, payments and categories come from
 * the live admin API. No fabricated numbers, no local-only writes — every
 * action (approve/reject/suspend, user toggle, category CRUD) is a server call.
 */

import { store } from '../state.js';
import { showToast } from '../app.js';
import { t } from '../i18n.js';
import { formatMoney } from '../currency.js';
import { api } from '../api.js';
import { openPromptDialog, attachModalA11y } from '../ui-helpers.js';

let activeAdminTab = 'vendors'; // 'vendors' | 'payments' | 'users' | 'categories' | 'drivers' | 'deliveries'

let adminData = { dashboard: null, users: [], vendors: [], payments: [], categories: [], drivers: [], deliveries: [] };
let adminDataLoaded = false;

// Router hook: apply a tab from the URL (e.g. /admin?tab=users).
window.marketplaceSetAdminTab = (tab) => {
  activeAdminTab = tab;
};

async function refreshAdminData() {
  const [dashRes, usersRes, vendorsRes, paymentsRes, catsRes, driversRes, deliveriesRes] = await Promise.all([
    api.admin.dashboard(),
    api.admin.users(),
    api.admin.vendors(),
    api.admin.payments(),
    api.admin.categories(),
    api.admin.drivers(),
    api.admin.deliveries(),
  ]);
  adminData.dashboard = dashRes || {};
  adminData.users = usersRes.users || [];
  adminData.vendors = vendorsRes.vendors || [];
  adminData.payments = paymentsRes.payments || [];
  adminData.categories = catsRes.categories || [];
  adminData.drivers = driversRes.drivers || [];
  adminData.deliveries = deliveriesRes.deliveries || [];
  return adminData;
}

export async function renderAdminPortal(container) {
  if (!adminDataLoaded) {
    container.innerHTML = `
      <div class="dashboard-layout">
        <div style="text-align: center; padding: var(--space-12) var(--space-4); font-size: var(--text-xs); color: var(--text-muted);">
          ${t('customer.loading')}
        </div>
      </div>
    `;
    try {
      await refreshAdminData();
      adminDataLoaded = true;
    } catch (err) {
      adminDataLoaded = false;
      if (window.showToast) {
        showToast(t('toast.connectionError'), err.detail || err.message || '', 'error');
      }
    }
    if (!container.isConnected) return;
  }

  renderAdminPortalBody(container);
}

function renderAdminPortalBody(container) {
  const dash = adminData.dashboard || {};
  const pendingVendors = dash.pendingVendors || 0;
  const approvedVendors = dash.vendors || 0;
  const totalUsers = dash.users || 0;
  const products = dash.products || 0;
  const lowStock = dash.lowStock || 0;
  const orders = dash.orders || 0;

  const totalVolume = dash.revenue || 0;
  const totalCommission = Math.round((totalVolume * 0.10) * 100) / 100;

  container.innerHTML = `
    <div class="dashboard-layout">
      <!-- Admin Header Banner -->
      <div class="dashboard-banner">
        <div class="flex items-center gap-4">
          <div style="width: 56px; height: 56px; border-radius: var(--radius-lg); background: linear-gradient(135deg, hsl(240, 4%, 18%), hsl(240, 4%, 8%)); color: hsl(var(--primary-h), var(--primary-s), 76%); display: flex; align-items: center; justify-content: center; box-shadow: var(--shadow-sm);">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h1 style="font-size: var(--text-2xl); font-weight: var(--font-extrabold); color: var(--text-main);">
                ${t('admin.title')}
              </h1>
              <span class="badge badge-danger">${t('admin.superAdmin')}</span>
            </div>
            <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">
              ${t('admin.systemHealth')} <strong style="color: var(--success);">${t('admin.operational')}</strong> • ${t('admin.liveData')}
            </div>
          </div>
        </div>

        <div class="flex items-center gap-2">
          ${pendingVendors > 0 ? `
            <span class="badge badge-warning" style="padding: 6px 12px; font-size: var(--text-xs);">
              ⚠️ ${t('admin.pendingApplications', { count: pendingVendors })}
            </span>
          ` : ''}
        </div>
      </div>

      <!-- KPI Metrics (live dashboard aggregates) -->
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-icon-wrap success">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('admin.grossVolumeAll')}</span>
            <span class="kpi-val">${formatMoney(totalVolume)}</span>
            <span class="kpi-trend positive">${t('admin.totalOrders', { count: orders })}</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-icon-wrap primary">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('admin.netCommission')}</span>
            <span class="kpi-val">${formatMoney(totalCommission)}</span>
            <span class="kpi-trend positive">${t('admin.commissionDerived')}</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-icon-wrap info">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('admin.verifiedVendors')}</span>
            <span class="kpi-val">${approvedVendors}</span>
            <span class="kpi-trend ${pendingVendors > 0 ? 'warning' : 'neutral'}">
              ${pendingVendors > 0 ? t('admin.awaitingReview', { count: pendingVendors }) : t('admin.allReviewed')}
            </span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-icon-wrap warning">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="3" width="15" height="13"></rect><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon><circle cx="5.5" cy="18.5" r="2.5"></circle><circle cx="18.5" cy="18.5" r="2.5"></circle></svg>
          </div>
          <div class="kpi-info">
            <span class="kpi-label">${t('admin.totalUsers')}</span>
            <span class="kpi-val">${totalUsers}</span>
            <span class="kpi-trend ${lowStock > 0 ? 'warning' : 'neutral'}">
              ${t('admin.listingsLabel', { count: products })} • ${lowStock > 0 ? t('admin.lowStockLabel', { count: lowStock }) : t('admin.stockOk')}
            </span>
          </div>
        </div>
      </div>

      <!-- Navigation Tabs -->
      <div class="tab-list">
        <button class="tab-btn ${activeAdminTab === 'vendors' ? 'active' : ''}" data-atab="vendors">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><polyline points="16 11 18 13 22 9"></polyline></svg>
          ${t('admin.vendorApprovals')} (${t('admin.pendingCount', { count: pendingVendors })})
        </button>
        <button class="tab-btn ${activeAdminTab === 'payments' ? 'active' : ''}" data-atab="payments">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>
          ${t('admin.paymentDashboard')}
        </button>
        <button class="tab-btn ${activeAdminTab === 'users' ? 'active' : ''}" data-atab="users">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
          ${t('admin.userAccounts')} (${totalUsers})
        </button>
        <button class="tab-btn ${activeAdminTab === 'categories' ? 'active' : ''}" data-atab="categories">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>
          ${t('admin.categoryTaxonomy')} (${adminData.categories.length})
        </button>
        <button class="tab-btn ${activeAdminTab === 'drivers' ? 'active' : ''}" data-atab="drivers">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="6" width="15" height="12" rx="2"></rect><path d="M16 10h3.5a1 1 0 0 1 .9.55L22 14v4a1 1 0 0 1-1 1h-2"></path><circle cx="6" cy="18.5" r="2.5"></circle><circle cx="17.5" cy="18.5" r="2.5"></circle></svg>
          ${t('admin.driversTab')} (${adminData.drivers.filter(d => d.approval_status === 'pending').length})
        </button>
        <button class="tab-btn ${activeAdminTab === 'deliveries' ? 'active' : ''}" data-atab="deliveries">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
          ${t('admin.deliveriesTab')} (${adminData.deliveries.length})
        </button>
      </div>

      <!-- Tab Views -->
      <div>
        ${activeAdminTab === 'vendors' ? renderAdminVendorsTab(adminData.vendors) : ''}
        ${activeAdminTab === 'payments' ? renderAdminPaymentsTab(adminData.payments) : ''}
        ${activeAdminTab === 'users' ? renderAdminUsersTab(adminData.users) : ''}
        ${activeAdminTab === 'categories' ? renderAdminCategoriesTab(adminData.categories) : ''}
        ${activeAdminTab === 'drivers' ? renderAdminDriversTab(adminData.drivers) : ''}
        ${activeAdminTab === 'deliveries' ? renderAdminDeliveriesTab(adminData.deliveries) : ''}
      </div>
    </div>
  `;

  attachAdminPortalEvents(container);
}

function renderAdminVendorsTab(vendors) {
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('admin.vendorQueue')}</h3>
        <span style="font-size: var(--text-xs); color: var(--text-muted);">${t('admin.totalVendors', { count: vendors.length })}</span>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('admin.businessContact')}</th>
              <th>${t('common.category')}</th>
              <th>${t('admin.legalLicense')}</th>
              <th>${t('vendor.payoutDetails')}</th>
              <th>${t('common.status')}</th>
              <th style="text-align: right;">${t('admin.reviewAction')}</th>
            </tr>
          </thead>
          <tbody>
            ${vendors.length === 0 ? `
              <tr>
                <td colspan="6" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  ${t('admin.noVendors')}
                </td>
              </tr>
            ` : vendors.map(v => {
              const isApproved = v.approval_status === 'approved';
              const isPending = v.approval_status === 'pending';
              const isSuspended = v.approval_status === 'suspended';

              return `
                <tr>
                  <td>
                    <strong style="font-size: var(--text-xs); color: var(--text-main);">${escapeHtml(v.business_name || v.username)}</strong>
                    <div style="font-size: 11px; color: var(--text-muted);">${escapeHtml(v.email)}</div>
                    <div style="font-size: 10px; color: var(--text-subtle);">${escapeHtml(v.business_address || '')}</div>
                  </td>
                  <td style="font-size: var(--text-xs);">
                    ${adminCategories(v).map(c => `<span class="business-cat-pill" style="display:inline-block; margin: 1px 3px 1px 0;">${escapeHtml(c)}</span>`).join('') || t('admin.general')}
                  </td>
                  <td>
                    <button class="btn btn-secondary btn-sm" onclick="window.marketplaceViewPermitDoc('${v.id}')">
                      📄 ${escapeHtml(v.legal_permit || t('admin.permitMissing'))}
                    </button>
                  </td>
                  <td style="font-size: var(--text-xs); color: var(--text-muted);">
                    ${v.bank_name || v.bank_account ? `
                      ${escapeHtml(v.bank_name || t('admin.directDeposit'))}<br>
                      <span style="font-family: var(--font-mono); font-size: 11px;">${v.bank_account ? t('admin.acct') + ': ' + escapeHtml(v.bank_account) : ''}</span>
                    ` : v.mobile_money_provider || v.mobile_money_number ? `
                      ${escapeHtml(v.mobile_money_provider || t('vendor.mobileMoneyNumber'))}<br>
                      <span style="font-family: var(--font-mono); font-size: 11px;">${escapeHtml(v.mobile_money_number || '')}</span>
                    ` : t('driver.notSetYet')}
                  </td>
                  <td>
                    <span class="badge ${isApproved ? 'badge-success' : isPending ? 'badge-warning' : isSuspended ? 'badge-danger' : 'badge-neutral'}">
                      ${(v.approval_status || 'PENDING').toUpperCase()}
                    </span>
                  </td>
                  <td style="text-align: right;">
                    <div class="flex justify-end gap-1">
                      ${isPending ? `
                        <button class="btn btn-success btn-sm" onclick="window.marketplaceAdminApproveVendor('${v.id}')">${t('admin.approve')}</button>
                        <button class="btn btn-danger btn-sm" onclick="window.marketplaceAdminRejectVendor('${v.id}')">${t('admin.reject')}</button>
                      ` : `
                        <button class="btn btn-outline btn-sm" style="color: var(--danger); border-color: var(--danger);" onclick="window.marketplaceAdminSuspendVendor('${v.id}')">
                          ${isSuspended ? t('admin.reactivate') : t('admin.suspend')}
                        </button>
                      `}
                    </div>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderAdminDriversTab(drivers) {
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('admin.driverQueue')}</h3>
        <span style="font-size: var(--text-xs); color: var(--text-muted);">${t('admin.totalDrivers', { count: drivers.length })}</span>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('admin.driverContact')}</th>
              <th>${t('admin.vehicleLicense')}</th>
              <th>${t('common.status')}</th>
              <th style="text-align: right;">${t('admin.reviewAction')}</th>
            </tr>
          </thead>
          <tbody>
            ${drivers.length === 0 ? `
              <tr>
                <td colspan="4" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  ${t('admin.noDrivers')}
                </td>
              </tr>
            ` : drivers.map(d => {
              const isApproved = d.approval_status === 'approved';
              const isPending = d.approval_status === 'pending';
              const isSuspended = d.approval_status === 'suspended';
              return `
                <tr>
                  <td>
                    <strong style="font-size: var(--text-xs); color: var(--text-main);">${escapeHtml(d.username)}</strong>
                    <div style="font-size: 11px; color: var(--text-muted);">${escapeHtml(d.email)}</div>
                    <div style="font-size: 10px; color: var(--text-subtle);">${escapeHtml(d.phone || '')}</div>
                  </td>
                  <td style="font-size: var(--text-xs); color: var(--text-muted);">
                    ${escapeHtml(d.vehicle_type || '')} ${d.license_plate ? '• ' + escapeHtml(d.license_plate) : ''}<br>
                    <span style="font-size: 11px;">${escapeHtml(d.license_number || '')}</span>
                  </td>
                  <td>
                    <span class="badge ${isApproved ? 'badge-success' : isPending ? 'badge-warning' : isSuspended ? 'badge-danger' : 'badge-neutral'}">
                      ${(d.approval_status || 'PENDING').toUpperCase()}
                    </span>
                  </td>
                  <td style="text-align: right;">
                    <div class="flex justify-end gap-1">
                      ${isPending ? `
                        <button class="btn btn-success btn-sm" onclick="window.marketplaceAdminApproveDriver('${d.user_id}')">${t('admin.approve')}</button>
                        <button class="btn btn-danger btn-sm" onclick="window.marketplaceAdminRejectDriver('${d.user_id}')">${t('admin.reject')}</button>
                      ` : `
                        <button class="btn btn-outline btn-sm" style="color: var(--danger); border-color: var(--danger);" onclick="window.marketplaceAdminSuspendDriver('${d.user_id}')">
                          ${isSuspended ? t('admin.reactivate') : t('admin.suspend')}
                        </button>
                      `}
                    </div>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderAdminDeliveriesTab(deliveries) {
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('admin.deliveryOversight')}</h3>
        <span style="font-size: var(--text-xs); color: var(--text-muted);">${t('admin.totalDeliveries', { count: deliveries.length })}</span>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('admin.deliveryRef')}</th>
              <th>${t('common.vendor')}</th>
              <th>${t('admin.assignedDriver')}</th>
              <th style="text-align: right;">${t('driver.deliveryFee')}</th>
              <th>${t('common.status')}</th>
              <th style="text-align: right;">${t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            ${deliveries.length === 0 ? `
              <tr>
                <td colspan="6" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  ${t('admin.noDeliveries')}
                </td>
              </tr>
            ` : deliveries.map(d => `
              <tr>
                <td style="font-weight: bold; font-size: var(--text-xs);">${escapeHtml(d.order_number || '')}</td>
                <td style="font-size: var(--text-xs); color: var(--text-muted);">${escapeHtml(d.vendor_name || '')}</td>
                <td style="font-size: var(--text-xs);">${d.driver_username ? escapeHtml(d.driver_username) : t('admin.unassigned')}</td>
                <td style="text-align: right; font-weight: bold;">${formatMoney(d.delivery_fee || 0)}</td>
                <td>
                  <span class="badge ${d.status === 'delivered' ? 'badge-success' : d.status === 'failed' || d.status === 'cancelled' ? 'badge-danger' : d.status === 'pending_assignment' ? 'badge-warning' : 'badge-primary'}">
                    ${(d.status || '').toUpperCase().replace('_', ' ')}
                  </span>
                </td>
                <td style="text-align: right;">
                  ${['delivered', 'cancelled'].includes(d.status) ? `
                    <span style="font-size: 11px; color: var(--text-muted);">${t('vendor.closed')}</span>
                  ` : `
                    <button class="btn btn-secondary btn-sm" onclick="window.marketplaceAdminReassignDelivery('${d.id}')">${t('admin.reassign')}</button>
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

async function loadRevenueSeries() {
  const res = await api.admin.revenue();
  const map = (res && res.revenue) || {};
  const days = Object.keys(map).sort();
  return days.map(d => ({ date: d, total_volume: map[d] || 0 }));
}

function renderAdminPaymentsTab(payments) {
  const hasRevenueData = payments.length > 0;
  return `
    <div class="flex flex-col gap-6">
      <!-- Live Revenue Chart -->
      <div class="chart-card">
        <div class="flex justify-between items-center" style="margin-bottom: var(--space-4);">
          <div>
            <h3 style="font-size: var(--text-base); font-weight: var(--font-bold); color: var(--text-main);">${t('admin.dailyVolume')}</h3>
            <div style="font-size: var(--text-xs); color: var(--text-muted);">${t('admin.gmvTrend')}</div>
          </div>
          <span class="badge badge-success">${t('admin.liveData')}</span>
        </div>

        <div id="admin-revenue-chart">
          <div style="font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-8); text-align: center;">${t('customer.loading')}</div>
        </div>
      </div>

      <!-- Live Payment Ledger -->
      <div class="card">
        <div class="card-header">
          <h3 class="card-title" style="font-size: var(--text-base);">${t('admin.paymentLedger')}</h3>
        </div>

        <div class="table-responsive">
          <table class="table">
            <thead>
              <tr>
                <th>${t('admin.date')}</th>
                <th>${t('admin.reference')}</th>
                <th>${t('admin.method')}</th>
                <th style="text-align: right;">${t('admin.amount')}</th>
                <th>${t('admin.status')}</th>
              </tr>
            </thead>
            <tbody>
              ${payments.length === 0 ? `
                <tr>
                  <td colspan="5" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                    ${t('admin.noPayments')}
                  </td>
                </tr>
              ` : payments.map(p => `
                <tr>
                  <td><strong>📅 ${escapeHtml((p.created_at || '').slice(0, 10))}</strong></td>
                  <td style="font-size: var(--text-xs); font-weight: bold;">
                    ${escapeHtml(p.order_number || p.booking_id || p.id)}
                  </td>
                  <td style="font-size: var(--text-xs); text-transform: uppercase;">${escapeHtml(p.provider || 'sandbox')}</td>
                  <td style="text-align: right; font-weight: bold; color: var(--primary);">${formatMoney(p.amount)}</td>
                  <td>
                    <span class="badge ${p.status === 'paid' ? 'badge-success' : p.status === 'pending' ? 'badge-warning' : p.status === 'refunded' ? 'badge-info' : 'badge-danger'}">
                      ${(p.status || '').toUpperCase()}
                    </span>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderRevenueChart(el) {
  loadRevenueSeries()
    .then(days => {
      const chartHeight = 160;
      const chartWidth = 720;
      const series = days.length > 1 ? days : days.concat(days);
      const maxVol = Math.max(...series.map(p => p.total_volume), 1);
      const stepX = chartWidth / Math.max(series.length - 1, 1);
      const points = series.map((p, i) => {
        const x = i * stepX;
        const y = chartHeight - (p.total_volume / maxVol) * chartHeight;
        return `${x},${y}`;
      }).join(' ');

      el.innerHTML = `
        <svg class="chart-container-svg" viewBox="0 0 ${chartWidth} ${chartHeight + 40}" preserveAspectRatio="none">
          <line x1="0" y1="0" x2="${chartWidth}" y2="0" stroke="var(--border-subtle)" stroke-dasharray="4" />
          <line x1="0" y1="${chartHeight / 2}" x2="${chartWidth}" y2="${chartHeight / 2}" stroke="var(--border-subtle)" stroke-dasharray="4" />
          <line x1="0" y1="${chartHeight}" x2="${chartWidth}" y2="${chartHeight}" stroke="var(--border-color)" />
          <defs>
            <linearGradient id="chartGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.35" />
              <stop offset="100%" stop-color="var(--primary)" stop-opacity="0.0" />
            </linearGradient>
          </defs>
          <polygon points="0,${chartHeight} ${points} ${chartWidth},${chartHeight}" fill="url(#chartGradient)" />
          <polyline points="${points}" fill="none" stroke="var(--primary)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
          ${series.map((p, i) => {
            const x = i * stepX;
            const y = chartHeight - (p.total_volume / maxVol) * chartHeight;
            return `
              <circle cx="${x}" cy="${y}" r="4" fill="var(--bg-surface)" stroke="var(--primary)" stroke-width="2">
                <title>${escapeHtml(p.date)}: ${formatMoney(p.total_volume)}</title>
              </circle>
              <text x="${x}" y="${chartHeight + 25}" font-size="10" fill="var(--text-muted)" text-anchor="middle">
                ${escapeHtml((p.date || '').slice(5))}
              </text>
            `;
          }).join('')}
        </svg>
      `;
    })
    .catch(() => {
      el.innerHTML = `<div style="font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-8); text-align: center;">${t('admin.noRevenue')}</div>`;
    });
}

function renderAdminUsersTab(users) {
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('admin.allUsers')}</h3>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('common.user')}</th>
              <th>${t('common.email')}</th>
              <th>${t('admin.assignedRole')}</th>
              <th>${t('admin.vendorStatus')}</th>
              <th>${t('admin.accountStatus')}</th>
              <th style="text-align: right;">${t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            ${users.length === 0 ? `
              <tr>
                <td colspan="6" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  ${t('admin.noUsers')}
                </td>
              </tr>
            ` : users.map(u => {
              const roleLabel = u.role === 'ADMIN' ? 'ADMIN'
                : u.role === 'DRIVER' ? 'DRIVER'
                : u.vendor_status === 'APPROVED' ? 'VENDOR'
                : u.vendor_status === 'PENDING' ? 'PENDING VENDOR'
                : 'USER';
              const roleClass = u.role === 'ADMIN' ? 'badge-danger'
                : u.role === 'DRIVER' ? 'badge-success'
                : u.vendor_status === 'APPROVED' ? 'badge-primary'
                : u.vendor_status === 'PENDING' ? 'badge-warning'
                : 'badge-info';
              return `
                <tr>
                  <td>
                    <strong style="font-size: var(--text-xs); color: var(--text-main);">${escapeHtml(u.username)}</strong>
                    ${u.business_name ? `<div style="font-size: 11px; color: var(--text-muted);">${escapeHtml(u.business_name)}</div>` : ''}
                  </td>
                  <td style="font-size: var(--text-xs);">${escapeHtml(u.email)}</td>
                  <td><span class="badge ${roleClass}">${roleLabel}</span></td>
                  <td style="font-size: var(--text-xs); color: var(--text-muted);">${escapeHtml(u.vendor_status || '')}</td>
                  <td>
                    <span class="badge ${u.is_active ? 'badge-success' : 'badge-danger'}">
                      ${u.is_active ? t('common.active') : t('common.suspended')}
                    </span>
                  </td>
                  <td style="text-align: right;">
                    <button class="btn btn-secondary btn-sm" onclick="window.marketplaceToggleUserActive('${u.id}')">
                      ${u.is_active ? t('admin.suspendUser') : t('common.activate')}
                    </button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderAdminCategoriesTab(categories) {
  return `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title" style="font-size: var(--text-base);">${t('admin.platformCategories')}</h3>
        <button class="btn btn-primary btn-sm" id="btn-admin-add-category">+ ${t('common.newCategory')}</button>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>${t('admin.categoryName')}</th>
              <th>${t('admin.slug')}</th>
              <th>${t('admin.icon')}</th>
              <th>${t('admin.listingsCount')}</th>
              <th style="text-align: right;">${t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            ${categories.length === 0 ? `
              <tr>
                <td colspan="5" style="text-align: center; font-size: var(--text-xs); color: var(--text-muted); padding: var(--space-6);">
                  ${t('admin.noCategories')}
                </td>
              </tr>
            ` : categories.map(c => `
              <tr>
                <td><strong>${escapeHtml(c.name)}</strong></td>
                <td><code>${escapeHtml(c.slug)}</code></td>
                <td>${escapeHtml(c.icon)}</td>
                <td>${c.product_count || 0} ${t('common.items')}</td>
                <td style="text-align: right;">
                  <button class="btn btn-secondary btn-sm" onclick="window.marketplaceEditCategory('${c.id}')">${t('common.edit')}</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function attachAdminPortalEvents(container) {
  const tabBtns = container.querySelectorAll('.tab-btn');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      activeAdminTab = btn.dataset.atab;
      window.marketplaceNavigate('/admin?tab=' + activeAdminTab);
    });
  });

  // Load the revenue chart when the payments tab is rendered.
  const chartEl = container.querySelector('#admin-revenue-chart');
  if (chartEl) renderRevenueChart(chartEl);

  // Category creation modal trigger.
  const btnAddCategory = container.querySelector('#btn-admin-add-category');
  if (btnAddCategory) {
    btnAddCategory.addEventListener('click', () => {
      window.marketplaceAddCategoryModal();
    });
  }

  // Global Admin Callbacks (server-backed)
  window.marketplaceAdminApproveVendor = async (vendorId) => {
    try {
      await api.admin.reviewVendor(vendorId, { decision: 'approve' });
      showToast(t('toast.vendorApproved'), t('toast.vendorApprovedMsg'), 'success');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceAdminRejectVendor = async (vendorId) => {
    const result = await openPromptDialog({
      title: t('admin.rejectVendorTitle'),
      fields: [{ id: 'feedback', label: t('admin.rejectPrompt'), defaultValue: t('admin.rejectDefault') }],
      confirmLabel: t('admin.reject'),
    });
    const feedback = result?.feedback;
    if (!feedback) return;
    try {
      await api.admin.reviewVendor(vendorId, { decision: 'reject', feedback });
      showToast(t('toast.vendorRejected'), t('toast.vendorRejectedMsg'), 'info');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceAdminSuspendVendor = async (vendorId) => {
    const vendor = adminData.vendors.find(v => v.id === vendorId);
    const decision = vendor && vendor.approval_status === 'suspended' ? 'approve' : 'suspend';
    try {
      await api.admin.reviewVendor(vendorId, { decision });
      showToast(t('toast.vendorStatusUpdated'), t('toast.vendorStatusUpdatedMsg'), 'info');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceAdminApproveDriver = async (userId) => {
    try {
      await api.admin.reviewDriver(userId, { decision: 'approve' });
      showToast(t('toast.driverApproved'), t('toast.driverApprovedMsg'), 'success');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceAdminRejectDriver = async (userId) => {
    const result = await openPromptDialog({
      title: t('admin.rejectDriverTitle'),
      fields: [{ id: 'feedback', label: t('admin.rejectPrompt'), defaultValue: t('admin.rejectDefault') }],
      confirmLabel: t('admin.reject'),
    });
    const feedback = result?.feedback;
    if (!feedback) return;
    try {
      await api.admin.reviewDriver(userId, { decision: 'reject', feedback });
      showToast(t('toast.driverRejected'), t('toast.driverRejectedMsg'), 'info');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceAdminSuspendDriver = async (userId) => {
    const driver = adminData.drivers.find(d => d.user_id === userId);
    const decision = driver && driver.approval_status === 'suspended' ? 'approve' : 'suspend';
    try {
      await api.admin.reviewDriver(userId, { decision });
      showToast(t('toast.driverStatusUpdated'), t('toast.driverStatusUpdatedMsg'), 'info');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceAdminReassignDelivery = async (deliveryId) => {
    const result = await openPromptDialog({
      title: t('admin.reassignTitle'),
      fields: [{ id: 'driverId', label: t('admin.reassignPrompt') }],
      confirmLabel: t('admin.reassign'),
    });
    const driverId = result?.driverId;
    if (!driverId) return;
    try {
      await api.admin.reassignDelivery(deliveryId, driverId.trim());
      showToast(t('toast.deliveryStatusUpdated'), t('toast.deliveryStatusUpdatedMsg'), 'success');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceToggleUserActive = async (userId) => {
    const user = adminData.users.find(u => u.id === userId);
    if (!user) return;
    try {
      await api.admin.updateUser(userId, { is_active: !user.is_active });
      showToast(t('toast.userStatusUpdated'), t('toast.userStatusUpdatedMsg'), 'info');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.cancelFailed'), err.detail || err.message || '', 'error');
    }
  };

  let permitViewerA11yCleanup = null;

  window.marketplaceClosePermitViewer = () => {
    const modalBackdrop = document.getElementById('modal-permit-viewer');
    if (modalBackdrop) {
      modalBackdrop.classList.remove('active');
      if (!document.querySelector('.modal-backdrop.active, .drawer-backdrop.active')) {
        document.body.style.overflow = '';
      }
    }
    if (permitViewerA11yCleanup) { permitViewerA11yCleanup(); permitViewerA11yCleanup = null; }
  };

  window.marketplaceViewPermitDoc = (vendorId) => {
    const vendor = adminData.vendors.find(v => v.id === vendorId);
    if (!vendor) return;
    const triggerEl = document.activeElement;

    let modalBackdrop = document.getElementById('modal-permit-viewer');
    if (!modalBackdrop) {
      modalBackdrop = document.createElement('div');
      modalBackdrop.id = 'modal-permit-viewer';
      modalBackdrop.className = 'modal-backdrop';
      document.body.appendChild(modalBackdrop);
    }

    modalBackdrop.innerHTML = `
      <div class="modal-content">
        <div class="modal-header">
          <h2 class="modal-title" style="font-size: var(--text-lg);">${t('admin.permitVerification')}</h2>
          <button class="modal-close" onclick="window.marketplaceClosePermitViewer();" title="Close">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <div class="modal-body">
          <div class="card" style="background: var(--bg-subtle); padding: var(--space-6); text-align: center; border: 2px dashed var(--border-color);">
            <div style="font-size: 48px; margin-bottom: var(--space-2);">📜</div>
            <h3 style="font-size: var(--text-base); font-weight: var(--font-bold); color: var(--text-main);">
              ${escapeHtml(vendor.legal_permit || t('admin.permitMissing'))}
            </h3>
            <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 4px;">
              ${t('admin.uploadedBy')} <strong>${escapeHtml(vendor.business_name || vendor.username)}</strong>
            </div>
            <div style="font-size: var(--text-xs); color: var(--text-muted);">
              ${t('common.address')}: ${escapeHtml(vendor.business_address || '')}
            </div>
            <div style="margin-top: var(--space-4);">
              <span class="badge ${vendor.approval_status === 'approved' ? 'badge-success' : 'badge-warning'}">
                ${t('common.status')}: ${(vendor.approval_status || 'PENDING').toUpperCase()}
              </span>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="window.marketplaceClosePermitViewer();">${t('common.close')}</button>
          ${vendor.approval_status === 'pending' ? `
            <button class="btn btn-success" onclick="window.marketplaceAdminApproveVendor('${vendor.id}'); window.marketplaceClosePermitViewer();">
              ${t('admin.verifyApprove')}
            </button>
          ` : ''}
        </div>
      </div>
    `;

    modalBackdrop.addEventListener('click', (e) => { if (e.target === modalBackdrop) window.marketplaceClosePermitViewer(); });
    modalBackdrop.classList.add('active');
    document.body.style.overflow = 'hidden';
    permitViewerA11yCleanup = attachModalA11y(modalBackdrop, { closeFn: window.marketplaceClosePermitViewer, triggerEl });
  };

  window.marketplaceAddCategoryModal = async () => {
    const result = await openPromptDialog({
      title: t('admin.categoryCreateTitle'),
      fields: [{ id: 'name', label: t('admin.categoryPrompt'), defaultValue: t('admin.categoryDefault') }],
    });
    const name = result?.name;
    if (!name) return;
    const slug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    try {
      await api.admin.createCategory({ name, slug, icon: 'tag' });
      showToast(t('toast.categoryCreated'), t('toast.categoryCreatedMsg', { name }), 'success');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.saveFailed'), err.detail || err.message || '', 'error');
    }
  };

  window.marketplaceEditCategory = async (categoryId) => {
    const cat = adminData.categories.find(c => c.id === categoryId);
    if (!cat) return;
    const result = await openPromptDialog({
      title: t('admin.categoryEditTitle'),
      fields: [
        { id: 'name', label: t('admin.categoryPrompt'), defaultValue: cat.name },
        { id: 'icon', label: t('admin.categoryIcon'), defaultValue: cat.icon || 'tag' },
      ],
    });
    if (!result?.name) return;
    const name = result.name;
    const slug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    const icon = result.icon || 'tag';
    try {
      await api.admin.updateCategory(categoryId, { name, slug, icon });
      showToast(t('toast.categoryUpdated'), t('toast.categoryUpdatedMsg'), 'success');
      await refreshAdminData();
      renderAdminPortal(container);
    } catch (err) {
      showToast(t('toast.saveFailed'), err.detail || err.message || '', 'error');
    }
  };
}

function adminCategories(v) {
  if (!v) return [];
  if (Array.isArray(v.business_categories) && v.business_categories.length) {
    return v.business_categories;
  }
  return v.business_category ? [v.business_category] : [];
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}