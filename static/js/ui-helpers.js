/**
 * Shared UI primitives: button loading states, an accessible confirm/prompt
 * dialog (replaces native prompt()/confirm()), and modal accessibility
 * wiring (Escape-to-close, aria-modal, focus management). Reuses the
 * existing .modal-backdrop/.modal-content/.modal-header/body/footer chrome
 * from components.css — no new modal visual language.
 */

import { t } from './i18n.js';

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}

// ---------------------------------------------------------------------------
// Button loading state
// ---------------------------------------------------------------------------

/**
 * Toggles a button between its normal content and a spinner + loading
 * label, disabling it while loading. Safe to call repeatedly; the button's
 * original innerHTML is cached on first use and restored exactly.
 */
export function setButtonLoading(btn, loading, loadingText) {
  if (!btn) return;
  if (loading) {
    if (btn.dataset.originalHtml === undefined) btn.dataset.originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span>${escapeHtml(loadingText || t('common.loading'))}`;
  } else {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    if (btn.dataset.originalHtml !== undefined) {
      btn.innerHTML = btn.dataset.originalHtml;
      delete btn.dataset.originalHtml;
    }
  }
}

// ---------------------------------------------------------------------------
// Modal accessibility (Escape-to-close, aria-modal, focus management)
// ---------------------------------------------------------------------------

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Wires accessibility behavior onto an already-open modal/drawer backdrop:
 * - role="dialog" + aria-modal="true" on its .modal-content/.drawer-container
 * - Escape key closes it (via closeFn)
 * - focus moves into it on open, and restores to triggerEl on close
 * Returns a cleanup function; call it when the modal closes.
 */
export function attachModalA11y(backdropEl, { closeFn, triggerEl } = {}) {
  if (!backdropEl) return () => {};
  const panel = backdropEl.querySelector('.modal-content, .drawer-container');
  if (panel) {
    if (!panel.hasAttribute('role')) panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
  }

  const focusTarget = (panel && panel.querySelector(FOCUSABLE_SELECTOR)) || panel;
  if (focusTarget) {
    if (!focusTarget.hasAttribute('tabindex') && focusTarget === panel) focusTarget.setAttribute('tabindex', '-1');
    // Wait a tick so the caller's own render/animation has settled.
    setTimeout(() => { try { focusTarget.focus(); } catch (e) { /* not focusable */ } }, 0);
  }

  const onKeydown = (e) => {
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.stopPropagation();
      if (closeFn) closeFn();
    }
  };
  backdropEl.addEventListener('keydown', onKeydown);

  return () => {
    backdropEl.removeEventListener('keydown', onKeydown);
    if (triggerEl && typeof triggerEl.focus === 'function' && document.contains(triggerEl)) {
      try { triggerEl.focus(); } catch (e) { /* not focusable */ }
    }
  };
}

// ---------------------------------------------------------------------------
// Confirm / prompt dialog (replaces native confirm()/prompt())
// ---------------------------------------------------------------------------

let dialogResolve = null;
let dialogCleanup = null;
let dialogTriggerEl = null;

function ensureDialogBackdrop() {
  let el = document.getElementById('modal-confirm-dialog');
  if (!el) {
    el = document.createElement('div');
    el.id = 'modal-confirm-dialog';
    el.className = 'modal-backdrop';
    document.body.appendChild(el);
  }
  return el;
}

function closeDialog(result) {
  const el = document.getElementById('modal-confirm-dialog');
  if (el) {
    el.classList.remove('active');
    if (!document.querySelector('.modal-backdrop.active, .drawer-backdrop.active')) {
      document.body.style.overflow = '';
    }
  }
  if (dialogCleanup) { dialogCleanup(); dialogCleanup = null; }
  if (dialogResolve) { const resolve = dialogResolve; dialogResolve = null; resolve(result); }
}

function renderDialogChrome(backdrop, { title, danger, bodyHtml, confirmLabel, cancelLabel }) {
  backdrop.innerHTML = `
    <div class="modal-content" style="max-width: 440px;">
      <div class="modal-header">
        <div class="modal-title">${escapeHtml(title || '')}</div>
        <button class="modal-close" id="btn-dialog-close" aria-label="${escapeHtml(cancelLabel || t('common.close'))}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="btn-dialog-cancel">${escapeHtml(cancelLabel || t('common.cancel'))}</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="btn-dialog-confirm">${escapeHtml(confirmLabel || t('common.confirm'))}</button>
      </div>
    </div>
  `;
}

function openDialog(opts, onConfirm) {
  return new Promise((resolve) => {
    dialogResolve = resolve;
    dialogTriggerEl = document.activeElement;
    const backdrop = ensureDialogBackdrop();
    renderDialogChrome(backdrop, opts);

    const btnClose = backdrop.querySelector('#btn-dialog-close');
    const btnCancel = backdrop.querySelector('#btn-dialog-cancel');
    const btnConfirm = backdrop.querySelector('#btn-dialog-confirm');
    if (btnClose) btnClose.addEventListener('click', () => closeDialog(null));
    if (btnCancel) btnCancel.addEventListener('click', () => closeDialog(null));
    if (btnConfirm) btnConfirm.addEventListener('click', () => closeDialog(onConfirm(backdrop)));
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeDialog(null); });

    backdrop.classList.add('active');
    document.body.style.overflow = 'hidden';
    dialogCleanup = attachModalA11y(backdrop, { closeFn: () => closeDialog(null), triggerEl: dialogTriggerEl });
  });
}

/**
 * Replaces confirm(). Resolves true if the user confirms, false otherwise
 * (Cancel, close button, backdrop click, or Escape).
 */
export function openConfirmDialog({ title, message, confirmLabel, cancelLabel, danger = false } = {}) {
  const bodyHtml = `<p style="margin:0; color: var(--text-main);">${escapeHtml(message || '')}</p>`;
  return openDialog({ title, danger, bodyHtml, confirmLabel, cancelLabel }, () => true).then(r => r === true);
}

/**
 * Replaces prompt() — supports one or several labeled text fields in a
 * single dialog. Resolves an object of { [field.id]: value } on confirm,
 * or null on cancel/close/Escape (matching prompt()'s Cancel → null).
 */
export function openPromptDialog({ title, message, fields = [], confirmLabel, cancelLabel, danger = false } = {}) {
  const bodyHtml = `
    ${message ? `<p style="margin:0 0 var(--space-4); color: var(--text-main);">${escapeHtml(message)}</p>` : ''}
    ${fields.map(f => `
      <div class="form-group">
        <label class="form-label" for="dialog-field-${escapeHtml(f.id)}">${escapeHtml(f.label || '')}</label>
        <input type="${escapeHtml(f.type || 'text')}" class="form-input" id="dialog-field-${escapeHtml(f.id)}"
               value="${escapeHtml(f.defaultValue || '')}" placeholder="${escapeHtml(f.placeholder || '')}" autocomplete="off">
      </div>
    `).join('')}
  `;
  return openDialog({ title, danger, bodyHtml, confirmLabel, cancelLabel }, (backdrop) => {
    const values = {};
    fields.forEach(f => {
      const input = backdrop.querySelector(`#dialog-field-${f.id}`);
      values[f.id] = (input ? input.value : '').trim();
    });
    return values;
  });
}
