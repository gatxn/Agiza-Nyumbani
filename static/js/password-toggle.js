/**
 * Password Visibility Toggle (client-side display only)
 * Agiza Nyumbani Multi-Vendor Marketplace
 *
 * Reusable helper that decorates every password input inside a container with
 * an eye toggle button. Passwords are never hashed, logged, or modified here:
 * the input's value is preserved exactly as typed and submitted through the
 * existing authentication flow.
 *
 * Usage:
 *   import { initPasswordToggles } from '../password-toggle.js';
 *   initPasswordToggles(container); // or initPasswordToggles() for document
 *
 * The toggle is a real <button type="button"> so it is focusable via Tab and
 * activated with Enter/Space without submitting the surrounding form.
 */

const ICON_EYE =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
const ICON_EYE_OFF =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"></path><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"></path><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>';

const LABEL_SHOW = 'Show password';
const LABEL_HIDE = 'Hide password';

function setToggleState(input, btn, visible) {
  input.type = visible ? 'text' : 'password';
  btn.setAttribute('aria-label', visible ? LABEL_HIDE : LABEL_SHOW);
  btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
  btn.title = visible ? LABEL_HIDE : LABEL_SHOW;
  btn.innerHTML = visible ? ICON_EYE_OFF : ICON_EYE;
}

function attachToggle(input) {
  if (input.dataset.passwordToggle === 'bound') return;
  input.dataset.passwordToggle = 'bound';

  const wrapper = document.createElement('div');
  wrapper.className = 'password-field';
  input.parentNode.insertBefore(wrapper, input);
  wrapper.appendChild(input);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'password-toggle';
  btn.setAttribute('aria-label', LABEL_SHOW);
  btn.setAttribute('aria-pressed', 'false');
  btn.title = LABEL_SHOW;
  if (input.id) btn.setAttribute('aria-controls', input.id);
  btn.innerHTML = ICON_EYE;

  btn.addEventListener('click', () => {
    const visible = input.type === 'text';
    const start = input.selectionStart;
    const end = input.selectionEnd;
    setToggleState(input, btn, !visible);
    // Preserve the caret position so typing can resume where the user left
    // off once they return to the field. Focus stays on the button so
    // keyboard users can toggle repeatedly without re-tabbing.
    try {
      input.setSelectionRange(start, end);
    } catch (e) {
      /* selection not available for this input type */
    }
  });

  wrapper.appendChild(btn);
}

/**
 * Wrap every password input inside `container` (defaults to the document)
 * with a show/hide eye toggle. Safe to call repeatedly: already-bound inputs
 * are skipped, so re-rendered views simply call this again after each render.
 */
export function initPasswordToggles(container = document) {
  const root = container instanceof Element ? container : document;
  const inputs = root.querySelectorAll('input[type="password"]');
  inputs.forEach(attachToggle);
}