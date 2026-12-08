/**
 * Pay-for-a-booking modal (mobile money).
 *
 * The vendor confirms a booking, then the customer pays for it here. With
 * AzamPay the customer approves a prompt on their phone and the server marks the
 * booking paid only when the provider's verified callback arrives — this file
 * only mirrors that by polling /api/payments/intents/{id}. Polling carries on
 * if the customer closes the window, and a dropped connection is never treated
 * as a failed payment.
 */

import { store } from '../state.js';
import { t } from '../i18n.js';
import { showToast } from '../app.js';
import { formatMoney } from '../currency.js';
import { api } from '../api.js';
import { attachModalA11y, setButtonLoading } from '../ui-helpers.js';

const MNO_LABEL_KEYS = {
  Mpesa: 'cart.mnoMpesa', Tigo: 'cart.mnoTigo', Airtel: 'cart.mnoAirtel',
  Halopesa: 'cart.mnoHalopesa', Azampesa: 'cart.mnoAzampesa',
};

const FAILURE_KEYS = {
  expired: 'cart.failedExpired', cancelled: 'cart.failedCancelled', declined: 'cart.failedDeclined',
  gateway_rejected: 'cart.failedRejected', amount_mismatch: 'cart.failedMismatch',
};

let session = null; // { booking, view, form, pending, failure, onDone }
let pollTimer = null;
let countdownTimer = null;
let a11yCleanup = null;

function cfg() {
  return store.get('config') || {};
}

function mnoLabel(provider) {
  return MNO_LABEL_KEYS[provider] ? t(MNO_LABEL_KEYS[provider]) : provider;
}

// Mirrors server/payments.py normalize_msisdn: Tanzanian mobile numbers only.
function isValidTzMobile(raw) {
  const digits = String(raw || '').replace(/[\s\-().+]/g, '');
  if (!/^\d+$/.test(digits)) return false;
  let national = null;
  if (digits.startsWith('255') && digits.length === 12) national = digits.slice(3);
  else if (digits.startsWith('0') && digits.length === 10) national = digits.slice(1);
  else if (digits.length === 9) national = digits;
  return national !== null && /^[67]\d{8}$/.test(national);
}

function usesMobileMoney() {
  const methods = cfg().paymentMethods;
  return Array.isArray(methods) && methods.includes('mobile_money');
}

function usesPesapal() {
  const methods = cfg().paymentMethods;
  return Array.isArray(methods) && methods.includes('pesapal');
}

function formatCountdown(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function stopTimers() {
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
}

function getBackdrop() {
  let backdrop = document.getElementById('modal-booking-pay');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'modal-booking-pay';
    backdrop.className = 'modal-backdrop';
    document.body.appendChild(backdrop);
  }
  return backdrop;
}

function modalIsOpen() {
  const backdrop = document.getElementById('modal-booking-pay');
  return !!backdrop && backdrop.classList.contains('active');
}

export function openBookingPaymentModal(booking, { onDone } = {}) {
  stopTimers();
  const triggerEl = document.activeElement;
  const user = store.get('currentUser');
  session = {
    booking,
    view: 'form',
    form: { provider: '', number: user?.phone || '' },
    pending: null,
    failure: null,
    onDone: onDone || null,
  };
  const backdrop = getBackdrop();
  render(backdrop);
  backdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
  if (a11yCleanup) a11yCleanup();
  a11yCleanup = attachModalA11y(backdrop, { closeFn: closeModal, triggerEl });
}

function closeModal() {
  const backdrop = document.getElementById('modal-booking-pay');
  if (backdrop) {
    backdrop.classList.remove('active');
    if (!document.querySelector('.modal-backdrop.active, .drawer-backdrop.active')) {
      document.body.style.overflow = '';
    }
  }
  if (a11yCleanup) { a11yCleanup(); a11yCleanup = null; }
  // A payment that is still pending keeps being polled in the background;
  // anything else is finished, so drop the session.
  if (session && !(session.view === 'waiting' && session.pending)) {
    stopTimers();
    session = null;
  }
}

const CLOSE_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

function header(title) {
  return `
    <div class="modal-header">
      <h2 class="modal-title" style="font-size: var(--text-lg);">${title}</h2>
      <button class="modal-close" id="btn-bpay-close" title="${t('common.close')}" aria-label="${t('common.close')}">${CLOSE_ICON}</button>
    </div>`;
}

function bookingSummary(b) {
  return `
    <div style="background: var(--bg-subtle); padding: var(--space-3); border-radius: var(--radius-md); font-size: var(--text-xs); margin-bottom: var(--space-4);">
      <div style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main); margin-bottom: var(--space-1);">${escapeHtml(b.service_name)}</div>
      <div class="flex justify-between" style="margin-bottom: 4px;">
        <span style="color: var(--text-muted);">${t('customer.bookingDate')}:</span>
        <strong>${escapeHtml(b.booking_date)} · ${escapeHtml(b.time_slot)}</strong>
      </div>
      <div class="flex justify-between">
        <span style="color: var(--text-muted);">${t('customer.amount')}:</span>
        <strong style="color: var(--primary);">${formatMoney(b.amount)}</strong>
      </div>
    </div>`;
}

function render(container) {
  if (!session) return;
  const b = session.booking;

  if (session.view === 'waiting' && session.pending) {
    const p = session.pending;
    container.innerHTML = `
      <div class="modal-content" style="max-width: 480px;">
        ${header(t('cart.waitingTitle'))}
        <div class="modal-body" style="text-align: center;" aria-live="polite">
          <div class="pay-spinner" aria-hidden="true"></div>
          <p style="font-size: var(--text-sm); color: var(--text-main); margin: var(--space-4) 0 var(--space-2);">
            ${t('bookingPay.waitingBody', { amount: formatMoney(p.amount), phone: escapeHtml(p.phone), network: escapeHtml(mnoLabel(p.network)) })}
          </p>
          <p id="bpay-countdown" style="font-size: var(--text-xs); font-weight: var(--font-bold); color: var(--text-muted); margin: 0 0 var(--space-3);"></p>
          <p style="font-size: var(--text-xs); color: var(--text-muted); margin: 0;">${t('bookingPay.waitingClosed')}</p>
        </div>
        <div class="modal-footer" style="flex-wrap: wrap;">
          <button class="btn btn-secondary" id="btn-bpay-cancel">${t('cart.cancelPayment')}</button>
        </div>
      </div>`;
    updateCountdown();
  } else if (session.view === 'failed') {
    const message = t(FAILURE_KEYS[session.failure] || 'cart.failedDeclined');
    container.innerHTML = `
      <div class="modal-content" style="max-width: 480px;">
        ${header(t('cart.payFailedTitle'))}
        <div class="modal-body" style="text-align: center;" role="alert">
          <div style="font-size: 40px; margin-bottom: var(--space-3);" aria-hidden="true">⚠️</div>
          <p style="font-size: var(--text-sm); color: var(--text-main); margin: 0;">${message}</p>
        </div>
        <div class="modal-footer" style="flex-wrap: wrap;">
          <button class="btn btn-secondary" id="btn-bpay-close-footer">${t('bookingPay.close')}</button>
          <button class="btn btn-primary" id="btn-bpay-retry">${t('cart.tryAgain')}</button>
        </div>
      </div>`;
  } else {
    const mobile = usesMobileMoney();
    const providers = Array.isArray(cfg().mobileProviders) ? cfg().mobileProviders : [];
    container.innerHTML = `
      <div class="modal-content" style="max-width: 480px;">
        ${header(t('bookingPay.title'))}
        <div class="modal-body">
          ${bookingSummary(b)}
          ${mobile ? `
            <div class="form-group">
              <label class="form-label" for="bpay-mno">${t('cart.mobileNetwork')}</label>
              <select class="form-select" id="bpay-mno">
                <option value="">${t('cart.chooseNetwork')}</option>
                ${providers.map(p => `<option value="${escapeHtml(p)}" ${session.form.provider === p ? 'selected' : ''}>${escapeHtml(mnoLabel(p))}</option>`).join('')}
              </select>
            </div>
            <div class="form-group" style="margin-bottom: 0;">
              <label class="form-label" for="bpay-phone">${t('cart.mobileNumber')}</label>
              <input type="tel" class="form-input" id="bpay-phone" value="${escapeHtml(session.form.number)}" placeholder="0712 345 678" autocomplete="tel" inputmode="tel">
              <span class="form-hint">${t('cart.mobileNumberHint')}</span>
            </div>
          ` : `
            <p style="font-size: var(--text-xs); color: var(--text-muted); margin: 0;">${usesPesapal() ? t('cart.payNotePesapal') : t('bookingPay.sandboxNote')}</p>
          `}
        </div>
        <div class="modal-footer" style="flex-wrap: wrap;">
          <button class="btn btn-secondary" id="btn-bpay-close-footer">${t('bookingPay.close')}</button>
          <button class="btn btn-primary" id="btn-bpay-send">${t('bookingPay.sendRequest')}</button>
        </div>
      </div>`;
  }
  bind(container);
}

function bind(container) {
  container.querySelectorAll('#btn-bpay-close, #btn-bpay-close-footer').forEach(btn => {
    btn.addEventListener('click', closeModal);
  });
  container.onclick = (e) => { if (e.target === container) closeModal(); };

  const send = container.querySelector('#btn-bpay-send');
  if (send) send.addEventListener('click', () => submit(container, send));

  const retry = container.querySelector('#btn-bpay-retry');
  if (retry) {
    retry.addEventListener('click', () => {
      session.view = 'form';
      session.failure = null;
      render(container);
    });
  }

  const cancel = container.querySelector('#btn-bpay-cancel');
  if (cancel) cancel.addEventListener('click', () => cancelPayment(cancel));
}

async function submit(container, btn) {
  const mobile = usesMobileMoney();
  let body = {};
  if (mobile) {
    const provider = container.querySelector('#bpay-mno')?.value || '';
    const number = container.querySelector('#bpay-phone')?.value.trim() || '';
    session.form = { provider, number };
    if (!provider) { showToast(t('toast.missingFields'), t('cart.errNetwork'), 'error'); return; }
    if (!isValidTzMobile(number)) { showToast(t('toast.missingFields'), t('cart.errPhone'), 'error'); return; }
    body = { mobile_provider: provider, mobile_number: number };
  }
  const booking = session.booking;
  setButtonLoading(btn, true, t('bookingPay.sending'));
  try {
    const res = await api.bookings.pay(booking.id, body);
    const pay = res.payment || {};
    if (pay.status === 'paid') { await finishPaid(); return; }
    if (pay.redirectUrl) {
      // Pesapal: pay on Pesapal's page; the return is handled in cart-checkout.js.
      setButtonLoading(btn, true, t('cart.redirectingToPesapal'));
      window.location.assign(pay.redirectUrl);
      return;
    }
    session.pending = {
      intentId: pay.intentId,
      network: pay.network,
      phone: pay.phone,
      amount: pay.amount,
      expiresInSeconds: pay.expiresInSeconds || 900,
      startedAt: Date.now(),
    };
    session.view = 'waiting';
    if (pay.resumed) showToast(t('cart.waitingTitle'), t('bookingPay.resumed'), 'info');
    render(container);
    startPolling();
  } catch (err) {
    showToast(t('cart.payFailedTitle'), err.detail || err.message || '', 'error');
    setButtonLoading(btn, false);
  }
}

async function cancelPayment(btn) {
  if (!session || !session.pending) return;
  setButtonLoading(btn, true, t('cart.cancellingPayment'));
  try {
    const res = await api.payments.cancelIntent(session.pending.intentId);
    if (res.intent.status === 'paid') await finishPaid();
    else await finishFailed(res.intent.failureReason || 'cancelled');
  } catch (err) {
    if (err.status === 409) {
      // The payment went through while we were cancelling. The poll will confirm it.
      showToast(t('cart.waitingTitle'), err.detail || '', 'info');
    } else {
      showToast(t('cart.payFailedTitle'), err.detail || err.message || '', 'error');
    }
    setButtonLoading(btn, false);
  }
}

async function refreshBookings() {
  try {
    const res = await api.bookings.list();
    store.set('bookings', res.bookings || []);
  } catch (e) { /* the list refreshes on the next visit */ }
}

async function finishPaid() {
  stopTimers();
  const onDone = session?.onDone;
  const wasOpen = modalIsOpen();
  session = null;
  await refreshBookings();
  if (wasOpen) closeModal();
  showToast(t('bookingPay.successTitle'), t('bookingPay.successMsg'), 'success');
  if (onDone) onDone();
}

async function finishFailed(reason) {
  stopTimers();
  if (!session) return;
  const onDone = session.onDone;
  session.pending = null;
  session.failure = reason || 'declined';
  await refreshBookings();
  const backdrop = document.getElementById('modal-booking-pay');
  if (backdrop && modalIsOpen()) {
    session.view = 'failed';
    render(backdrop);
  } else {
    session = null;
    showToast(t('cart.payFailedTitle'), t(FAILURE_KEYS[reason] || 'cart.failedDeclined'), 'error');
  }
  if (onDone) onDone();
}

function updateCountdown() {
  const el = document.getElementById('bpay-countdown');
  if (!el || !session || !session.pending) return;
  const left = session.pending.expiresInSeconds - (Date.now() - session.pending.startedAt) / 1000;
  el.textContent = t('cart.timeLeft', { time: formatCountdown(left) });
}

function startPolling() {
  stopTimers();
  if (!session || !session.pending) return;
  const intentId = session.pending.intentId;
  const giveUpAfter = (session.pending.expiresInSeconds + 120) * 1000;
  countdownTimer = setInterval(updateCountdown, 1000);

  const tick = async () => {
    if (!session || !session.pending || session.pending.intentId !== intentId) return;
    try {
      const res = await api.payments.intent(intentId);
      if (res.intent.status === 'paid') { await finishPaid(); return; }
      if (res.intent.status === 'failed') { await finishFailed(res.intent.failureReason); return; }
    } catch (err) {
      // A dropped connection must not look like a failed payment. Keep trying.
    }
    const elapsed = Date.now() - session.pending.startedAt;
    if (elapsed > giveUpAfter) {
      stopTimers();
      const wasOpen = modalIsOpen();
      session = null;
      if (wasOpen) closeModal();
      showToast(t('cart.waitingTitle'), t('bookingPay.stillWaiting'), 'info');
      return;
    }
    pollTimer = setTimeout(tick, elapsed < 120000 ? 3000 : 6000);
  };
  pollTimer = setTimeout(tick, 2500);
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}
