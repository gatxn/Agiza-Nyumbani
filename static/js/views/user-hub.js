/**
 * Unified Account Hub (Customer / Vendor capabilities of ONE account)
 * Agiza Nyumbani Multi-Vendor Marketplace
 *
 * One USER account. The user is always a Customer. Vendor Business becomes
 * available in the SAME account only after the vendor application is approved
 * (vendor_status = APPROVED). Until then only "Apply as Vendor" is shown.
 */

import { store, getVendorStatus, isApprovedVendor } from '../state.js';
import { t } from '../i18n.js';
import { renderCustomerPortal } from './customer-portal.js';
import { renderVendorPortal, renderVendorOnboarding } from './vendor-portal.js';
import { navigate } from '../router.js';

let hubMode = 'customer'; // 'customer' | 'vendor' | 'apply'
let hubContainer = null;

// Allow child views to switch the active capability of the same account.
window.marketplaceSwitchHubMode = async (mode) => {
  const user = store.get('currentUser');
  if (!user) return;
  if (mode === 'vendor') {
    // Vendor Hub is only available to approved vendors.
    if (!isApprovedVendor(user)) return;
    await store.setMode('VENDOR');
    navigate('/vendor');
  } else {
    await store.setMode('CUSTOMER');
    navigate(mode === 'apply' ? '/account?hub=apply' : '/account');
  }
};

// Open the vendor registration/application form (customers only).
window.marketplaceOpenVendorApplication = () => {
  navigate('/account?hub=apply');
};

export function renderUserHub(container, initialMode = null) {
  const user = store.get('currentUser');
  hubContainer = container;

  const vendorStatus = getVendorStatus(user);
  const isApproved = vendorStatus === 'APPROVED';

  if (initialMode === 'vendor' && isApproved) {
    hubMode = 'vendor';
  } else if (initialMode === 'apply' && (vendorStatus === 'NOT_VENDOR' || vendorStatus === 'REJECTED')) {
    hubMode = 'apply';
  } else if (initialMode === 'customer') {
    hubMode = 'customer';
  } else if (isApproved && user?.current_mode === 'VENDOR') {
    hubMode = 'vendor';
  } else {
    hubMode = 'customer';
  }

  // Account badge reflects the actual vendor status.
  let badgeKey = 'userHub.customerAccount';
  let badgeClass = 'badge-primary';
  if (isApproved) {
    badgeKey = 'userHub.verifiedVendorCustomer';
    badgeClass = 'badge-success';
  } else if (vendorStatus === 'PENDING') {
    badgeKey = 'userHub.pendingVendor';
    badgeClass = 'badge-warning';
  } else if (vendorStatus === 'REJECTED') {
    badgeKey = 'userHub.vendorRejected';
    badgeClass = 'badge-danger';
  } else if (vendorStatus === 'SUSPENDED') {
    badgeKey = 'userHub.vendorSuspended';
    badgeClass = 'badge-danger';
  }

  container.innerHTML = `
    <div class="dashboard-layout" style="padding-top: var(--space-6);">
      <!-- Unified Account Banner -->
      <div class="dashboard-banner" style="background: var(--bg-surface-raised); border-color: var(--border-color);">
        <div class="flex items-center gap-4">
          <div class="user-avatar" style="width: 52px; height: 52px; font-size: var(--text-base); overflow: hidden;">
            ${user?.profile_image
              ? `<img src="${escapeHtml(user.profile_image)}" alt="${escapeHtml(user.first_name || 'User')}" style="width: 100%; height: 100%; object-fit: cover; border-radius: inherit;">`
              : (user?.first_name || user?.username || 'U')[0].toUpperCase()}
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h1 style="font-size: var(--text-xl); font-weight: var(--font-extrabold); color: var(--text-main);">
                ${escapeHtml(user?.first_name || 'User')} ${escapeHtml(user?.last_name || '')}
              </h1>
              <span class="badge ${badgeClass}">${t(badgeKey)}</span>
            </div>
            <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">
              ${escapeHtml(user?.email || '')} • ${t('userHub.unifiedHub')}
            </div>
          </div>
        </div>

        <!-- Capability Actions (based on vendor status) -->
        <div class="flex items-center gap-2 flex-wrap">
          ${renderHubActions(vendorStatus, isApproved)}
        </div>

        <!-- Status Notices (pending / rejected / suspended) -->
        ${renderStatusNotice(vendorStatus, user)}
      </div>

      <!-- Main Hub Content Area -->
      <div id="hub-content-container"></div>
    </div>
  `;

  const hubContent = container.querySelector('#hub-content-container');
  if (hubMode === 'vendor') {
    renderVendorPortal(hubContent);
  } else if (hubMode === 'apply') {
    renderVendorOnboarding(hubContent);
  } else {
    renderCustomerPortal(hubContent);
  }

  attachHubEvents(container);
}

function renderHubActions(vendorStatus, isApproved) {
  // Approved vendor -> Customer Activities / Vendor Business Hub toggle.
  if (isApproved) {
    return `
      <div class="flex items-center gap-2" style="background: var(--bg-subtle); padding: 4px; border-radius: var(--radius-full); border: 1px solid var(--border-color);">
        <button class="demo-pill ${hubMode === 'customer' ? 'active' : ''}" id="btn-hub-customer-mode" style="border: none;">
          ${t('userHub.customerActivities')}
        </button>
        <button class="demo-pill ${hubMode === 'vendor' ? 'active' : ''}" id="btn-hub-vendor-mode" style="border: none;">
          ${t('userHub.vendorBusinessHub')}
        </button>
      </div>`;
  }

  // Pending applicant -> customer activities + pending status (no Vendor Hub).
  if (vendorStatus === 'PENDING') {
    return `
      <span class="demo-pill active" style="border: none; pointer-events: none;">${t('userHub.customerActivities')}</span>
      <span class="badge badge-warning">${t('userHub.vendorPendingStatus')}</span>`;
  }

  // Rejected applicant -> customer activities + reapply.
  if (vendorStatus === 'REJECTED') {
    return `
      <span class="demo-pill active" style="border: none; pointer-events: none;">${t('userHub.customerActivities')}</span>
      <button class="btn btn-primary btn-sm" id="btn-hub-reapply-vendor">${t('userHub.reapplyAsVendor')}</button>`;
  }

  // Suspended vendor -> customer activities only.
  if (vendorStatus === 'SUSPENDED') {
    return `
      <span class="demo-pill active" style="border: none; pointer-events: none;">${t('userHub.customerActivities')}</span>`;
  }

  // NOT_VENDOR (plain customer) -> customer activities + apply as vendor.
  return `
    <span class="demo-pill active" style="border: none; pointer-events: none;">${t('userHub.customerActivities')}</span>
    <button class="btn btn-primary btn-sm" id="btn-hub-apply-vendor">${t('userHub.applyAsVendor')}</button>`;
}

function renderStatusNotice(vendorStatus, user) {
  if (vendorStatus === 'PENDING') {
    return `
      <div class="card" style="background: var(--warning-subtle); border-color: var(--warning); padding: var(--space-4); margin-top: var(--space-3); width: 100%;">
        <h4 style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('userHub.vendorPendingTitle')}</h4>
        <p style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">${t('userHub.vendorPendingMsg')}</p>
      </div>`;
  }
  if (vendorStatus === 'REJECTED') {
    const feedback = user?.vendor_profile?.rejection_feedback;
    return `
      <div class="card" style="background: var(--danger-subtle); border-color: var(--danger); padding: var(--space-4); margin-top: var(--space-3); width: 100%;">
        <h4 style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('userHub.vendorRejectedTitle')}</h4>
        <p style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">
          ${feedback ? escapeHtml(feedback) : t('userHub.vendorRejectedMsg')}
        </p>
      </div>`;
  }
  if (vendorStatus === 'SUSPENDED') {
    return `
      <div class="card" style="background: var(--danger-subtle); border-color: var(--danger); padding: var(--space-4); margin-top: var(--space-3); width: 100%;">
        <h4 style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${t('userHub.vendorSuspendedTitle')}</h4>
        <p style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">${t('userHub.vendorSuspendedMsg')}</p>
      </div>`;
  }
  return '';
}

function attachHubEvents(container) {
  const btnCust = container.querySelector('#btn-hub-customer-mode');
  const btnVend = container.querySelector('#btn-hub-vendor-mode');
  const btnApply = container.querySelector('#btn-hub-apply-vendor');
  const btnReapply = container.querySelector('#btn-hub-reapply-vendor');

  if (btnCust) {
    btnCust.addEventListener('click', async () => {
      await store.setMode('CUSTOMER');
      navigate('/account');
    });
  }

  if (btnVend) {
    btnVend.addEventListener('click', async () => {
      await store.setMode('VENDOR');
      navigate('/vendor');
    });
  }

  if (btnApply || btnReapply) {
    const openApply = () => navigate('/account?hub=apply');
    if (btnApply) btnApply.addEventListener('click', openApply);
    if (btnReapply) btnReapply.addEventListener('click', openApply);
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}
