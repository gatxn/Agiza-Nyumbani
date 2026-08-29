/**
 * Interactive Service Booking Wizard Modal
 * Multi-Vendor Marketplace Platform
 */

import { store } from '../state.js';
import { t, weekdayLabels } from '../i18n.js';
import { showToast } from '../app.js';
import { formatMoney } from '../currency.js';
import { api, ApiError } from '../api.js';

let bookingService = null;
let currentStep = 1; // 1: Date & Time, 2: Requirements & Confirmation, 3: Success
let selectedDate = null;
let selectedSlot = null;
let lastBooking = null;
let currentMonth = new Date().getMonth();
let currentYear = new Date().getFullYear();

export function openBookingModal(serviceProduct) {
  bookingService = serviceProduct;
  currentStep = 1;

  // Default selected date to tomorrow
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  selectedDate = formatDateYMD(tomorrow);
  selectedSlot = (serviceProduct.availability_slots && serviceProduct.availability_slots[0]) || '10:00 AM';
  currentMonth = tomorrow.getMonth();
  currentYear = tomorrow.getFullYear();

  let modalBackdrop = document.getElementById('modal-booking-wizard');
  if (!modalBackdrop) {
    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'modal-booking-wizard';
    modalBackdrop.className = 'modal-backdrop';
    document.body.appendChild(modalBackdrop);
  }

  renderBookingWizard(modalBackdrop);
  modalBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
}

export function closeBookingModal() {
  const modalBackdrop = document.getElementById('modal-booking-wizard');
  if (modalBackdrop) {
    modalBackdrop.classList.remove('active');
    document.body.style.overflow = '';
  }
}

function renderBookingWizard(container) {
  const service = bookingService;
  if (!service) return;

  const slots = service.availability_slots && service.availability_slots.length
    ? service.availability_slots
    : ['09:00 AM', '11:00 AM', '02:00 PM', '04:00 PM'];
  const user = store.get('currentUser');

  container.innerHTML = `
    <div class="modal-content modal-lg">
      <div class="modal-header">
        <div>
          <h2 class="modal-title" style="font-size: var(--text-lg);">${t('booking.title')}</h2>
          <div style="font-size: var(--text-xs); color: var(--text-muted);">${escapeHtml(service.name)} • ${escapeHtml(service.vendor_name)}</div>
        </div>
        <button class="modal-close" id="btn-close-booking" title="${t('common.close')}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>

      <div class="modal-body">
        <!-- Stepper Indicator -->
        <div class="booking-stepper">
          <div class="step-item ${currentStep >= 1 ? 'active' : ''}">
            <div class="step-num">1</div>
            <span>${t('booking.stepDateTime')}</span>
          </div>
          <div class="step-item ${currentStep >= 2 ? 'active' : ''}">
            <div class="step-num">2</div>
            <span>${t('booking.stepRequirements')}</span>
          </div>
          <div class="step-item ${currentStep >= 3 ? 'active' : ''}">
            <div class="step-num">3</div>
            <span>${t('booking.stepConfirmed')}</span>
          </div>
        </div>

        ${currentStep === 1 ? `
          <!-- Step 1: Calendar & Time Slots -->
          <div style="display: grid; grid-template-columns: 1.2fr 1fr; gap: var(--space-6);">
            <!-- Interactive Calendar -->
            <div class="booking-calendar-wrapper">
              <div class="calendar-header-nav">
                <button class="btn btn-secondary btn-sm" id="cal-prev-month">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"></polyline></svg>
                </button>
                <strong style="font-size: var(--text-sm); color: var(--text-main);">
                  ${new Date(currentYear, currentMonth).toLocaleString(store.get('language') === 'sw' ? 'sw' : 'en', { month: 'long', year: 'numeric' })}
                </strong>
                <button class="btn btn-secondary btn-sm" id="cal-next-month">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"></polyline></svg>
                </button>
              </div>

              <div class="calendar-days-grid">
                ${weekdayLabels().map(d => `<div class="cal-weekday">${d}</div>`).join('')}
                ${renderCalendarDays(currentYear, currentMonth, selectedDate)}
              </div>
            </div>

            <!-- Time Slots & Service Summary -->
            <div class="flex flex-col justify-between">
              <div>
                <div style="font-size: var(--text-xs); font-weight: var(--font-bold); text-transform: uppercase; color: var(--text-muted); margin-bottom: var(--space-2);">
                  ${t('booking.availableSlots')}
                </div>
                <div class="time-slots-grid">
                  ${slots.map(slot => `
                    <button class="time-slot-btn ${slot === selectedSlot ? 'selected' : ''}" data-slot="${slot}">
                      ${slot}
                    </button>
                  `).join('')}
                </div>
              </div>

              <!-- Live Booking Info Card -->
              <div class="card" style="background: var(--bg-subtle); padding: var(--space-4); margin-top: var(--space-4);">
                <div class="flex justify-between items-center" style="font-size: var(--text-xs); margin-bottom: 6px;">
                  <span style="color: var(--text-muted);">${t('booking.duration')}</span>
                  <strong style="color: var(--text-main);">${t('booking.minuteAppointment', { count: service.duration_minutes || 60 })}</strong>
                </div>
                <div class="flex justify-between items-center" style="font-size: var(--text-xs); margin-bottom: 6px;">
                  <span style="color: var(--text-muted);">${t('booking.selectedSlot')}</span>
                  <strong style="color: var(--primary);">${selectedDate || t('booking.selectDate')} • ${selectedSlot || t('booking.selectSlot')}</strong>
                </div>
                <div class="flex justify-between items-center" style="font-size: var(--text-sm); font-weight: var(--font-extrabold); border-top: 1px solid var(--border-color); padding-top: 6px;">
                  <span>${t('booking.serviceFee')}</span>
                  <span style="color: var(--primary);">${formatMoney(service.price)}</span>
                </div>
              </div>
            </div>
          </div>
        ` : currentStep === 2 ? `
          <!-- Step 2: Requirements & Confirmation -->
          <div class="flex flex-col gap-4">
            <div class="card" style="background: var(--bg-subtle);">
              <div class="flex items-center gap-3">
                <img src="${service.images[0]}" style="width: 54px; height: 54px; border-radius: var(--radius-md); object-fit: cover;" alt="">
                <div>
                  <h4 style="font-size: var(--text-sm); font-weight: var(--font-bold); color: var(--text-main);">${escapeHtml(service.name)}</h4>
                  <div style="font-size: var(--text-xs); color: var(--text-muted);">${escapeHtml(service.vendor_name)} • ${service.duration_minutes || 60} ${t('common.minutes')}</div>
                  <div style="font-size: var(--text-xs); font-weight: var(--font-bold); color: var(--primary); margin-top: 2px;">
                    📅 ${selectedDate} • ⏰ ${selectedSlot}
                  </div>
                </div>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">${t('booking.clientContact')}</label>
              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3);">
                <input type="text" class="form-input" id="booking-client-name" value="${escapeHtml(user ? `${user.first_name || ''} ${user.last_name || ''}`.trim() : '')}" placeholder="${t('booking.fullName')}">
                <input type="text" class="form-input" id="booking-client-phone" value="${escapeHtml(user?.phone || '')}" placeholder="${t('common.phone')}">
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">${t('booking.specialNotes')}</label>
              <textarea class="form-textarea" id="booking-notes" placeholder="${t('booking.notesPlaceholder')}"></textarea>
              <span class="form-hint">${t('booking.notesHint')}</span>
            </div>

            <div class="form-group">
              <label class="form-label">${t('booking.paymentPreference')}</label>
              <div class="flex gap-4">
                <label class="filter-checkbox-label">
                  <input type="radio" name="booking-payment" value="pay_now" checked>
                  ${t('booking.payOnline', { amount: formatMoney(service.price) })}
                </label>
                <label class="filter-checkbox-label">
                  <input type="radio" name="booking-payment" value="pay_later">
                  ${t('booking.payAtVenue')}
                </label>
              </div>
            </div>
          </div>
        ` : `
          <!-- Step 3: Success Screen -->
          <div style="text-align: center; padding: var(--space-6) var(--space-4);">
            <div style="width: 64px; height: 64px; border-radius: 50%; background: var(--success-subtle); color: var(--success); display: inline-flex; align-items: center; justify-content: center; font-size: 30px; margin-bottom: var(--space-4);">
              ✓
            </div>
            <h3 style="font-size: var(--text-2xl); font-weight: var(--font-extrabold); color: var(--text-main); margin-bottom: var(--space-2);">
              ${t('booking.successTitle')}
            </h3>
            <p style="font-size: var(--text-sm); color: var(--text-muted); max-width: 480px; margin: 0 auto var(--space-6);">
              ${t('booking.successDesc', { vendor: escapeHtml(service.vendor_name) })}
            </p>

            <div class="card" style="max-width: 420px; margin: 0 auto var(--space-6); text-align: left; background: var(--bg-subtle);">
              <div class="flex justify-between" style="font-size: var(--text-xs); margin-bottom: 6px;">
                <span style="color: var(--text-muted);">${t('booking.bookingRef')}</span>
                <strong style="color: var(--text-main);">${lastBooking ? escapeHtml(lastBooking.booking_number) : '—'}</strong>
              </div>
              <div class="flex justify-between" style="font-size: var(--text-xs); margin-bottom: 6px;">
                <span style="color: var(--text-muted);">${t('booking.dateTime')}</span>
                <strong style="color: var(--primary);">${lastBooking ? escapeHtml(lastBooking.booking_date) : selectedDate} @ ${lastBooking ? escapeHtml(lastBooking.time_slot) : selectedSlot}</strong>
              </div>
              <div class="flex justify-between" style="font-size: var(--text-xs);">
                <span style="color: var(--text-muted);">${t('common.status')}:</span>
                <span class="badge badge-warning">${t('booking.pending')}</span>
              </div>
            </div>
          </div>
        `}
      </div>

      <div class="modal-footer">
        ${currentStep === 1 ? `
          <button class="btn btn-secondary" id="btn-cancel-booking">${t('common.cancel')}</button>
          <button class="btn btn-primary" id="btn-step1-next">${t('booking.continueDetails')}</button>
        ` : currentStep === 2 ? `
          <button class="btn btn-secondary" id="btn-step2-back">${t('common.back')}</button>
          <button class="btn btn-primary" id="btn-step2-confirm">${t('booking.confirmAppointment', { amount: formatMoney(service.price) })}</button>
        ` : `
          <button class="btn btn-primary" id="btn-step3-done">${t('booking.doneDashboard')}</button>
        `}
      </div>
    </div>
  `;

  attachBookingEvents(container, service);
}

function renderCalendarDays(year, month, selectedYMD) {
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let html = '';
  // Empty leading cells
  for (let i = 0; i < firstDay; i++) {
    html += `<div class="cal-day-cell disabled" style="opacity:0;"></div>`;
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const cellDate = new Date(year, month, d);
    cellDate.setHours(0, 0, 0, 0);
    const ymd = formatDateYMD(cellDate);
    const isPast = cellDate < today;
    const isToday = cellDate.getTime() === today.getTime();
    const isSelected = ymd === selectedYMD;

    html += `
      <div class="cal-day-cell ${isPast ? 'disabled' : ''} ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''}" data-ymd="${ymd}">
        ${d}
      </div>
    `;
  }

  return html;
}

function attachBookingEvents(container, service) {
  const btnClose = container.querySelector('#btn-close-booking');
  if (btnClose) btnClose.addEventListener('click', closeBookingModal);

  // Month navigation
  const btnPrevMonth = container.querySelector('#cal-prev-month');
  const btnNextMonth = container.querySelector('#cal-next-month');
  if (btnPrevMonth && btnNextMonth) {
    btnPrevMonth.addEventListener('click', () => {
      currentMonth--;
      if (currentMonth < 0) { currentMonth = 11; currentYear--; }
      renderBookingWizard(container);
    });
    btnNextMonth.addEventListener('click', () => {
      currentMonth++;
      if (currentMonth > 11) { currentMonth = 0; currentYear++; }
      renderBookingWizard(container);
    });
  }

  // Day Selection
  const dayCells = container.querySelectorAll('.cal-day-cell:not(.disabled)');
  dayCells.forEach(cell => {
    cell.addEventListener('click', () => {
      selectedDate = cell.dataset.ymd;
      dayCells.forEach(c => c.classList.remove('selected'));
      cell.classList.add('selected');
      renderBookingWizard(container);
    });
  });

  // Slot Selection
  const slotBtns = container.querySelectorAll('.time-slot-btn');
  slotBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      selectedSlot = btn.dataset.slot;
      slotBtns.forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      renderBookingWizard(container);
    });
  });

  // Step 1 -> Step 2
  const btnStep1Next = container.querySelector('#btn-step1-next');
  if (btnStep1Next) {
    btnStep1Next.addEventListener('click', () => {
      if (!selectedDate || !selectedSlot) {
        showToast(t('toast.selectionRequired'), t('toast.selectionRequiredMsg'), 'error');
        return;
      }
      currentStep = 2;
      renderBookingWizard(container);
    });
  }

  // Cancel
  const btnCancel = container.querySelector('#btn-cancel-booking');
  if (btnCancel) btnCancel.addEventListener('click', closeBookingModal);

  // Step 2 Back
  const btnStep2Back = container.querySelector('#btn-step2-back');
  if (btnStep2Back) {
    btnStep2Back.addEventListener('click', () => {
      currentStep = 1;
      renderBookingWizard(container);
    });
  }

  // Step 2 Confirm (creates a server-side booking; always starts as "pending")
  const btnStep2Confirm = container.querySelector('#btn-step2-confirm');
  if (btnStep2Confirm) {
    btnStep2Confirm.addEventListener('click', async () => {
      const user = store.get('currentUser');
      if (!user) {
        if (window.openAuthModal) window.openAuthModal('login');
        return;
      }

      const clientPhone = container.querySelector('#booking-client-phone')?.value.trim() || '';
      const notes = container.querySelector('#booking-notes')?.value.trim() || '';
      const paymentOption = container.querySelector('input[name="booking-payment"]:checked')?.value || 'pay_later';

      const btn = btnStep2Confirm;
      if (btn) {
        btn.disabled = true;
        btn.textContent = t('booking.submitting');
      }

      try {
        const res = await api.bookings.create({
          product_id: service.id,
          booking_date: selectedDate,
          time_slot: selectedSlot,
          customer_phone: clientPhone,
          special_requirements: notes,
          payment_option: paymentOption,
        });
        lastBooking = res.booking;
        showToast(t('toast.bookingPending'), t('toast.bookingPendingMsg', { bookingNumber: lastBooking.booking_number }), 'success');
        currentStep = 3;
        renderBookingWizard(container);
      } catch (err) {
        showToast(t('toast.bookingFailed'), err.detail || err.message || '', 'error');
        if (btn) {
          btn.disabled = false;
          btn.textContent = t('booking.confirmAppointment', { amount: formatMoney(service.price) });
        }
      }
    });
  }

  // Step 3 Done
  const btnStep3Done = container.querySelector('#btn-step3-done');
  if (btnStep3Done) {
    btnStep3Done.addEventListener('click', () => {
      closeBookingModal();
      window.marketplaceNavigate('/account');
    });
  }
}

function formatDateYMD(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}
