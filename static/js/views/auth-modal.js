/**
 * Unified Authentication & Registration Modal (RBAC: USER / ADMIN)
 * Agiza Nyumbani Multi-Vendor Marketplace
 *
 * One login interface. The auth service determines the account type from the
 * trusted user store — the frontend never selects a role.
 */

import { store } from '../state.js';
import { t } from '../i18n.js';
import { showToast, getGoogleClientId } from '../app.js';
import { authenticate, forgotPassword, registerUser, resendOtp, resetPassword, signInWithGoogle, verifyOtp } from '../auth.js';
import { initPasswordToggles } from '../password-toggle.js';
import { attachModalA11y, setButtonLoading } from '../ui-helpers.js';

let authTab = 'login'; // 'login' | 'signup'
let googleInitializedClientId = ''; // GIS initialized once per client id

// Set to an email address whenever the modal should show the OTP entry step
// instead of the login/signup tabs (fresh registration, or a login attempt
// against a not-yet-verified account). Cleared on success or modal close.
let otpPendingEmail = null;
let otpResendCooldownUntil = 0; // epoch ms; 0 = resend is available now
let otpCooldownTimer = null;
let authModalA11yCleanup = null;
let authModalTriggerEl = null;

// Forgot-password mini-flow state. resetCodeSent gates step 1 (enter email)
// vs step 2 (enter code + new password). Cleared on success or modal close.
let showForgotPassword = false;
let resetCodeSent = false;
let resetEmail = '';

// When a guest starts from the hero "Become a Vendor" button, this flag keeps
// the intent so a successful authentication continues to the vendor
// application. It is cleared on success and whenever the modal is dismissed.
function consumeVendorIntent() {
  const go = window.marketplaceVendorIntent === true;
  window.marketplaceVendorIntent = false;
  return go;
}

export function openAuthModal(initialTab = 'login') {
  authTab = initialTab === 'signup' ? 'signup' : 'login';
  otpPendingEmail = null;
  authModalTriggerEl = document.activeElement;

  let modalBackdrop = document.getElementById('modal-auth');
  if (!modalBackdrop) {
    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'modal-auth';
    modalBackdrop.className = 'modal-backdrop';
    document.body.appendChild(modalBackdrop);
  }

  renderAuthModal(modalBackdrop);
  modalBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
}

// Entry point for other registration flows (e.g. driver signup in
// delivery-portal.js) that need the same OTP entry step this modal already
// implements, instead of duplicating it.
export function openOtpVerificationModal(email) {
  otpPendingEmail = email;
  authModalTriggerEl = document.activeElement;

  let modalBackdrop = document.getElementById('modal-auth');
  if (!modalBackdrop) {
    modalBackdrop = document.createElement('div');
    modalBackdrop.id = 'modal-auth';
    modalBackdrop.className = 'modal-backdrop';
    document.body.appendChild(modalBackdrop);
  }

  renderAuthModal(modalBackdrop);
  modalBackdrop.classList.add('active');
  document.body.style.overflow = 'hidden';
}

export function closeAuthModal() {
  const modalBackdrop = document.getElementById('modal-auth');
  if (modalBackdrop) {
    modalBackdrop.classList.remove('active');
    document.body.style.overflow = '';
  }
  otpPendingEmail = null;
  showForgotPassword = false;
  resetCodeSent = false;
  resetEmail = '';
  if (otpCooldownTimer) {
    clearInterval(otpCooldownTimer);
    otpCooldownTimer = null;
  }
  if (authModalA11yCleanup) { authModalA11yCleanup(); authModalA11yCleanup = null; }
  authModalTriggerEl = null;
}

function renderAuthModal(container) {
  if (showForgotPassword) {
    container.innerHTML = `
      <div class="modal-content" style="max-width: 460px;">
        <div class="modal-header">
          <div>
            <h2 class="modal-title" style="font-size: var(--text-lg);">${t('auth.forgotPasswordTitle')}</h2>
            <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">
              ${resetCodeSent ? t('auth.resetCodeSentDesc', { email: resetEmail }) : t('auth.forgotPasswordDesc')}
            </div>
          </div>
          <button class="modal-close" id="btn-close-auth-modal" title="${t('common.close')}">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <div class="modal-body">
          ${resetCodeSent ? renderResetPasswordForm() : renderForgotPasswordRequestForm()}
        </div>
      </div>
    `;
    attachAuthEvents(container);
    return;
  }

  if (otpPendingEmail) {
    container.innerHTML = `
      <div class="modal-content" style="max-width: 460px;">
        <div class="modal-header">
          <div>
            <h2 class="modal-title" style="font-size: var(--text-lg);">${t('auth.verifyEmailTitle')}</h2>
            <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">
              ${t('auth.verifyEmailDesc', { email: otpPendingEmail })}
            </div>
          </div>
          <button class="modal-close" id="btn-close-auth-modal" title="${t('common.close')}">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <div class="modal-body">
          ${renderOtpForm()}
        </div>
      </div>
    `;
    attachAuthEvents(container);
    return;
  }

  container.innerHTML = `
    <div class="modal-content" style="max-width: 500px;">
      <div class="modal-header">
        <div>
          <h2 class="modal-title" style="font-size: var(--text-lg);">
            ${authTab === 'login' ? t('auth.unifiedSignIn') : t('auth.createAccountTitle')}
          </h2>
          <div style="font-size: var(--text-xs); color: var(--text-muted); margin-top: 2px;">
            ${authTab === 'login' ? t('auth.signInDesc') : t('auth.signUpDesc')}
          </div>
        </div>
        <button class="modal-close" id="btn-close-auth-modal" title="${t('common.close')}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>

      <div class="modal-body">
        <!-- Unified Mode Tabs (no role selection) -->
        <div class="tab-list" style="margin-bottom: var(--space-4);">
          <button class="tab-btn ${authTab === 'login' ? 'active' : ''}" data-atab="login">${t('common.signIn')}</button>
          <button class="tab-btn ${authTab === 'signup' ? 'active' : ''}" data-atab="signup">${t('auth.createAccount')}</button>
        </div>

        ${authTab === 'login' ? renderLoginForm() : renderSignupForm()}
      </div>
    </div>
  `;

  attachAuthEvents(container);
  mountGoogleButton();
}

function renderOtpForm() {
  return `
    <form id="form-auth-otp" onsubmit="event.preventDefault(); window.marketplaceSubmitOtp();">
      <div class="form-group">
        <label class="form-label">${t('auth.otpCodeLabel')}</label>
        <input type="text" class="form-input" id="otp-code" inputmode="numeric" pattern="[0-9]*" maxlength="6"
               placeholder="000000" autofocus autocomplete="one-time-code"
               style="letter-spacing: 8px; font-size: var(--text-xl); text-align: center; font-weight: bold;">
      </div>

      <button type="submit" class="btn btn-primary" id="btn-otp-submit" style="width: 100%; margin-bottom: var(--space-3);">
        ${t('auth.verifyCode')}
      </button>

      <p style="text-align: center; font-size: var(--text-xs); color: var(--text-muted);">
        ${t('auth.otpDidntGetIt')}
        <a href="#" id="btn-otp-resend" onclick="event.preventDefault(); window.marketplaceResendOtp();" style="font-weight: bold;">
          ${t('auth.otpResend')}
        </a>
      </p>
    </form>
  `;
}

function renderForgotPasswordRequestForm() {
  return `
    <form id="form-forgot-password" onsubmit="event.preventDefault(); window.marketplaceSubmitForgotPasswordRequest();">
      <div class="form-group">
        <label class="form-label">${t('auth.forgotPasswordEmailLabel')}</label>
        <input type="email" class="form-input" id="forgot-password-email" placeholder="name@domain.com" required autofocus autocomplete="email">
      </div>

      <button type="submit" class="btn btn-primary" id="btn-forgot-password-submit" style="width: 100%; margin-bottom: var(--space-3);">
        ${t('auth.forgotPasswordSubmit')}
      </button>

      <p style="text-align: center; font-size: var(--text-xs); color: var(--text-muted);">
        <a href="#" onclick="event.preventDefault(); window.marketplaceBackToLogin();" style="font-weight: bold;">
          ${t('auth.backToSignIn')}
        </a>
      </p>
    </form>
  `;
}

function renderResetPasswordForm() {
  return `
    <form id="form-reset-password" onsubmit="event.preventDefault(); window.marketplaceSubmitPasswordReset();">
      <div class="form-group">
        <label class="form-label">${t('auth.otpCodeLabel')}</label>
        <input type="text" class="form-input" id="reset-otp-code" inputmode="numeric" pattern="[0-9]*" maxlength="6"
               placeholder="000000" autofocus autocomplete="one-time-code"
               style="letter-spacing: 8px; font-size: var(--text-xl); text-align: center; font-weight: bold;">
      </div>

      <div class="form-group">
        <label class="form-label">${t('auth.resetNewPasswordLabel')}</label>
        <input type="password" class="form-input" id="reset-new-password" placeholder="••••••••" minlength="8" required autocomplete="new-password">
        <span class="form-hint">${t('auth.passwordMin')}</span>
      </div>
      <div class="form-group">
        <label class="form-label">${t('auth.resetConfirmPasswordLabel')}</label>
        <input type="password" class="form-input" id="reset-confirm-password" placeholder="••••••••" minlength="8" required autocomplete="new-password">
      </div>

      <button type="submit" class="btn btn-primary" id="btn-reset-password-submit" style="width: 100%; margin-bottom: var(--space-3);">
        ${t('auth.resetSubmit')}
      </button>

      <p style="text-align: center; font-size: var(--text-xs); color: var(--text-muted);">
        <a href="#" onclick="event.preventDefault(); window.marketplaceBackToLogin();" style="font-weight: bold;">
          ${t('auth.backToSignIn')}
        </a>
      </p>
    </form>
  `;
}

function renderLoginForm() {
  return `
    <form id="form-auth-login" onsubmit="event.preventDefault(); window.marketplaceSubmitLogin();">
      <div class="form-group">
        <label class="form-label">${t('auth.usernameOrEmail')}</label>
        <div class="input-with-icon">
          <input type="text" class="form-input" id="login-identifier" placeholder="${t('auth.loginPlaceholder')}" required autofocus autocomplete="username">
        </div>
      </div>

      <div class="form-group">
        <div class="flex justify-between items-center">
          <label class="form-label">${t('common.password')}</label>
          <a href="#" style="font-size: 11px;" onclick="event.preventDefault(); window.marketplaceForgotPassword();">${t('auth.forgotPassword')}</a>
        </div>
        <input type="password" class="form-input" id="login-password" placeholder="••••••••" required autocomplete="current-password">
      </div>

      <div class="flex items-center justify-between" style="margin-bottom: var(--space-4);">
        <label class="filter-checkbox-label" style="font-size: var(--text-xs);">
          <input type="checkbox" id="login-remember" checked>
          ${t('auth.rememberMe')}
        </label>
      </div>

      <button type="submit" class="btn btn-primary" id="btn-login-submit" style="width: 100%; margin-bottom: var(--space-4);">
        ${t('common.signIn')}
      </button>

      <div class="auth-divider" id="google-auth-divider">${t('auth.or')}</div>

      <div class="google-btn-container" id="google-signin-container">
        <div id="google-signin-button" style="width: 100%; display: flex; justify-content: center;"></div>
      </div>

      <p style="text-align: center; font-size: var(--text-xs); color: var(--text-muted);">
        ${t('auth.noAccount')}
        <a href="#" onclick="event.preventDefault(); window.marketplaceSwitchAuthTab('signup');" style="font-weight: bold;">
          ${t('auth.createAccount')}
        </a>
      </p>

      <p style="display: flex; align-items: center; justify-content: center; gap: 6px; font-size: 11px; color: var(--text-muted); margin-top: var(--space-4); padding-top: var(--space-3); border-top: 1px solid var(--border-color);">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg> ${t('auth.adminSupport')}
      </p>
    </form>
  `;
}

function renderSignupForm() {
  return `
    <form id="form-auth-signup" onsubmit="event.preventDefault(); window.marketplaceSubmitSignup();">
      <div class="google-btn-container" id="google-signin-container">
        <div id="google-signin-button" style="width: 100%; display: flex; justify-content: center;"></div>
      </div>

      <div class="auth-divider" id="google-auth-divider">${t('auth.or')}</div>

      <div class="form-group">
        <label class="form-label">${t('auth.fullName')}</label>
        <input type="text" class="form-input" id="signup-full-name" placeholder="Elena Vance" required autofocus autocomplete="name">
      </div>

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3);">
        <div class="form-group">
          <label class="form-label">${t('common.email')}</label>
          <input type="email" class="form-input" id="signup-email" placeholder="name@domain.com" required autocomplete="email">
        </div>
        <div class="form-group">
          <label class="form-label">${t('auth.phoneNumber')}</label>
          <input type="tel" class="form-input" id="signup-phone" placeholder="+255 7XX XXX XXX" required autocomplete="tel">
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">${t('auth.username')}</label>
        <input type="text" class="form-input" id="signup-username" placeholder="elena_vance" required autocomplete="username">
      </div>

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-3);">
        <div class="form-group">
          <label class="form-label">${t('common.password')}</label>
          <input type="password" class="form-input" id="signup-password" placeholder="••••••••" minlength="8" required autocomplete="new-password">
          <span class="form-hint">${t('auth.passwordMin')}</span>
        </div>
        <div class="form-group">
          <label class="form-label">${t('auth.confirmPassword')}</label>
          <input type="password" class="form-input" id="signup-confirm-password" placeholder="••••••••" minlength="8" required autocomplete="new-password">
        </div>
      </div>

      <button type="submit" class="btn btn-primary" id="btn-signup-submit" style="width: 100%; margin-bottom: var(--space-4);">
        ${t('auth.createAccount')}
      </button>

      <p style="text-align: center; font-size: var(--text-xs); color: var(--text-muted);">
        ${t('auth.alreadyAccount')}
        <a href="#" onclick="event.preventDefault(); window.marketplaceSwitchAuthTab('login');" style="font-weight: bold;">
          ${t('common.signIn')}
        </a>
      </p>

      <p style="text-align: center; font-size: 11px; color: var(--text-muted); margin-top: var(--space-3); padding-top: var(--space-3); border-top: 1px solid var(--border-color);">
        ${t('driver.applyLink')}
        <a href="#" onclick="event.preventDefault(); window.marketplaceOpenDriverRegisterFromSignup();" style="font-weight: bold;">
          ${t('driver.applyLinkAction')}
        </a>
      </p>
    </form>
  `;
}

// Inline onclick attributes run in global scope and cannot see module-private
// functions, so this must be attached to window (same convention as every
// other window.marketplaceXxx handler in this file).
window.marketplaceOpenDriverRegisterFromSignup = () => {
  closeAuthModal();
  if (window.marketplaceOpenDriverRegister) window.marketplaceOpenDriverRegister();
};

function attachAuthEvents(container) {
  if (authModalA11yCleanup) authModalA11yCleanup();
  authModalA11yCleanup = attachModalA11y(container, { closeFn: closeAuthModal, triggerEl: authModalTriggerEl });

  const btnClose = container.querySelector('#btn-close-auth-modal');
  if (btnClose) {
    btnClose.addEventListener('click', () => {
      window.marketplaceVendorIntent = false;
      closeAuthModal();
    });
  }
  container.addEventListener('click', (e) => {
    if (e.target === container) {
      window.marketplaceVendorIntent = false;
      closeAuthModal();
    }
  });

  const tabBtns = container.querySelectorAll('.tab-btn');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      authTab = btn.dataset.atab;
      renderAuthModal(container);
    });
  });

  // Decorate every password input (login, signup, confirm) with an eye toggle.
  initPasswordToggles(container);

  // Tab switch helper used by inline links
  window.marketplaceSwitchAuthTab = (tab) => {
    authTab = tab === 'signup' ? 'signup' : 'login';
    renderAuthModal(container);
  };

  window.marketplaceForgotPassword = () => {
    showForgotPassword = true;
    resetCodeSent = false;
    renderAuthModal(container);
  };

  window.marketplaceBackToLogin = () => {
    showForgotPassword = false;
    resetCodeSent = false;
    resetEmail = '';
    authTab = 'login';
    renderAuthModal(container);
  };

  window.marketplaceSubmitForgotPasswordRequest = async () => {
    const email = document.getElementById('forgot-password-email')?.value.trim() || '';
    const btn = document.getElementById('btn-forgot-password-submit');
    if (!email) {
      showToast(t('toast.missingFields'), t('toast.missingFieldsMsg'), 'error');
      return;
    }
    setButtonLoading(btn, true, t('common.submitting'));
    try {
      await forgotPassword(email);
    } catch (e) {
      // Network/5xx only — the backend never reveals whether the email
      // exists, so the UI must always advance to the code-entry step below
      // regardless of outcome to preserve that guarantee.
    }
    resetEmail = email.toLowerCase();
    resetCodeSent = true;
    renderAuthModal(container);
    showToast(t('toast.resetCodeSent'), t('toast.resetCodeSentMsg'), 'info');
  };

  window.marketplaceSubmitPasswordReset = async () => {
    const code = (document.getElementById('reset-otp-code')?.value || '').trim();
    const newPassword = document.getElementById('reset-new-password')?.value || '';
    const confirmPassword = document.getElementById('reset-confirm-password')?.value || '';
    const btn = document.getElementById('btn-reset-password-submit');

    if (!/^[0-9]{6}$/.test(code)) {
      showToast(t('toast.otpInvalidFormat'), t('toast.otpInvalidFormatMsg'), 'error');
      return;
    }
    if (newPassword.length < 8) {
      showToast(t('toast.weakPassword'), t('toast.weakPasswordMsg'), 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      showToast(t('toast.passwordMismatch'), t('toast.passwordMismatchMsg'), 'error');
      return;
    }

    setButtonLoading(btn, true, t('common.submitting'));
    try {
      await resetPassword(resetEmail, code, newPassword);
      showForgotPassword = false;
      resetCodeSent = false;
      resetEmail = '';
      authTab = 'login';
      renderAuthModal(container);
      showToast(t('toast.passwordResetSuccess'), t('toast.passwordResetSuccessMsg'), 'success');
    } catch (err) {
      if (err.message === 'ERR_OTP_RATE_LIMITED') {
        showToast(t('toast.otpRateLimited'), t('toast.otpRateLimitedMsg'), 'error');
      } else {
        showToast(t('toast.resetInvalidCode'), t('toast.resetInvalidCodeMsg'), 'error');
      }
      setButtonLoading(btn, false);
    }
  };

  // Unified login: account type is resolved by the auth service
  window.marketplaceSubmitLogin = async () => {
    const identifier = document.getElementById('login-identifier')?.value.trim() || '';
    const password = document.getElementById('login-password')?.value || '';
    const remember = document.getElementById('login-remember')?.checked || false;
    const btn = document.getElementById('btn-login-submit');
    if (!identifier || !password) {
      showToast(t('toast.missingFields'), t('toast.missingFieldsMsg'), 'error');
      return;
    }

    setButtonLoading(btn, true, t('auth.signingIn'));

    try {
      const user = await authenticate(identifier, password, remember);
      closeAuthModal();
      if (user.role === 'ADMIN') {
        window.marketplaceNavigate('/admin');
        showToast(t('toast.adminVerified'), t('toast.adminVerifiedMsg'), 'success');
      } else if (user.role === 'DRIVER') {
        window.marketplaceNavigate('/driver');
        showToast(t('toast.signedIn'), t('toast.signedInMsg', { name: user.first_name || user.username }), 'success');
      } else if (consumeVendorIntent()) {
        window.marketplaceNavigate('/account?hub=apply');
        showToast(t('toast.signedIn'), t('toast.signedInMsg', { name: user.first_name || user.username }), 'success');
      } else {
        window.marketplaceNavigateHome();
        showToast(t('toast.signedIn'), t('toast.signedInMsg', { name: user.first_name || user.username }), 'success');
      }
    } catch (err) {
      if (err.message === 'ERR_LOCKED') {
        showToast(t('toast.accountLocked'), t('toast.accountLockedMsg'), 'error');
      } else if (err.message === 'ERR_EMAIL_NOT_VERIFIED') {
        showToast(t('toast.emailNotVerified'), t('toast.emailNotVerifiedMsg'), 'info');
        if (identifier.includes('@')) {
          otpPendingEmail = identifier.toLowerCase();
          renderAuthModal(container);
          return;
        }
      } else {
        showToast(t('toast.invalidCredentials'), t('toast.invalidCredentialsMsg'), 'error');
      }
      setButtonLoading(btn, false);
    }
  };

  // Unified registration (always creates role = USER)
  window.marketplaceSubmitSignup = async () => {
    const fullName = document.getElementById('signup-full-name')?.value.trim() || '';
    const email = document.getElementById('signup-email')?.value.trim() || '';
    const phone = document.getElementById('signup-phone')?.value.trim() || '';
    const username = document.getElementById('signup-username')?.value.trim() || '';
    const password = document.getElementById('signup-password')?.value || '';
    const confirmPassword = document.getElementById('signup-confirm-password')?.value || '';
    const btn = document.getElementById('btn-signup-submit');

    try {
      setButtonLoading(btn, true, t('auth.creatingAccount'));
      const result = await registerUser({ fullName, email, phone, username, password, confirmPassword });
      otpPendingEmail = result.email;
      renderAuthModal(container);
      showToast(t('toast.otpSent'), t('toast.otpSentMsg', { email: result.email }), 'info');
    } catch (err) {
      const code = err.message;
      const map = {
        ERR_MISSING_FIELDS: ['toast.missingFields', 'toast.missingFieldsMsg'],
        ERR_FULLNAME_REQUIRED: ['toast.requiredFullName', 'toast.requiredFullNameMsg'],
        ERR_EMAIL_REQUIRED: ['toast.requiredEmail', 'toast.requiredEmailMsg'],
        ERR_PHONE_REQUIRED: ['toast.requiredPhone', 'toast.requiredPhoneMsg'],
        ERR_USERNAME_REQUIRED: ['toast.requiredUsername', 'toast.requiredUsernameMsg'],
        ERR_PASSWORD_REQUIRED: ['toast.requiredPassword', 'toast.requiredPasswordMsg'],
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
        ERR_REGISTRATION_FAILED: ['toast.registrationFailed', 'toast.registrationFailedMsg']
      };
      const [titleKey, msgKey] = map[code] || ['toast.registrationFailed', 'toast.registrationFailedMsg'];
      showToast(t(titleKey), t(msgKey), 'error');
      setButtonLoading(btn, false);
    }
  };

  // Email OTP verification step (fresh registration, or a login attempt
  // against a not-yet-verified account).
  window.marketplaceSubmitOtp = async () => {
    const code = (document.getElementById('otp-code')?.value || '').trim();
    const btn = document.getElementById('btn-otp-submit');
    if (!/^[0-9]{6}$/.test(code)) {
      showToast(t('toast.otpInvalidFormat'), t('toast.otpInvalidFormatMsg'), 'error');
      return;
    }

    setButtonLoading(btn, true, t('auth.verifyingCode'));

    try {
      const user = await verifyOtp(otpPendingEmail, code);
      otpPendingEmail = null;
      closeAuthModal();
      if (user.role === 'DRIVER') {
        window.marketplaceNavigate('/driver');
      } else if (consumeVendorIntent()) {
        window.marketplaceNavigate('/account?hub=apply');
      } else {
        window.marketplaceNavigateHome();
      }
      showToast(t('toast.accountCreated'), t('toast.accountCreatedMsg', { name: user.first_name || user.username }), 'success');
    } catch (err) {
      const map = {
        ERR_OTP_ACCOUNT_NOT_FOUND: ['toast.otpAccountNotFound', 'toast.otpAccountNotFoundMsg'],
        ERR_OTP_RATE_LIMITED: ['toast.otpRateLimited', 'toast.otpRateLimitedMsg'],
        ERR_OTP_INVALID: ['toast.otpInvalid', 'toast.otpInvalidMsg'],
      };
      const [titleKey, msgKey] = map[err.message] || ['toast.otpInvalid', 'toast.otpInvalidMsg'];
      showToast(t(titleKey), t(msgKey), 'error');
      setButtonLoading(btn, false);
    }
  };

  window.marketplaceResendOtp = async () => {
    if (Date.now() < otpResendCooldownUntil) return;
    const link = document.getElementById('btn-otp-resend');
    try {
      await resendOtp(otpPendingEmail);
      showToast(t('toast.otpResent'), t('toast.otpResentMsg'), 'success');
      startOtpResendCooldown(link);
    } catch (err) {
      if (err.message === 'ERR_OTP_RATE_LIMITED') {
        showToast(t('toast.otpRateLimited'), t('toast.otpRateLimitedMsg'), 'error');
        startOtpResendCooldown(link);
      } else {
        showToast(t('toast.otpResendFailed'), t('toast.otpResendFailedMsg'), 'error');
      }
    }
  };

  // If we just switched into the OTP step, start it disabled to match the
  // backend's own resend cooldown (avoids an immediate guaranteed 429).
  if (otpPendingEmail && container.querySelector('#btn-otp-resend')) {
    startOtpResendCooldown(container.querySelector('#btn-otp-resend'));
  }
}

const OTP_RESEND_COOLDOWN_SECONDS = 60;

function startOtpResendCooldown(link) {
  if (!link) return;
  otpResendCooldownUntil = Date.now() + OTP_RESEND_COOLDOWN_SECONDS * 1000;
  if (otpCooldownTimer) clearInterval(otpCooldownTimer);

  const tick = () => {
    const remaining = Math.ceil((otpResendCooldownUntil - Date.now()) / 1000);
    if (remaining <= 0) {
      clearInterval(otpCooldownTimer);
      otpCooldownTimer = null;
      link.textContent = t('auth.otpResend');
      link.style.pointerEvents = '';
      link.style.opacity = '';
    } else {
      link.textContent = t('auth.otpResendCooldown', { seconds: remaining });
      link.style.pointerEvents = 'none';
      link.style.opacity = '0.6';
    }
  };
  tick();
  otpCooldownTimer = setInterval(tick, 1000);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---- Google Sign-In (Continue with Google) --------------------------------
// Uses Google Identity Services (official Google button + OAuth 2.0/OIDC).
// The returned ID token is cryptographically verified (JWKS) in auth.js.

function mountGoogleButton() {
  const container = document.getElementById('google-signin-button');
  const divider = document.getElementById('google-auth-divider');
  const wrapper = document.getElementById('google-signin-container');
  const clientId = getGoogleClientId();
  const ready = !!clientId && typeof window.google !== 'undefined' && !!window.google.accounts?.id;

  if (!container) return;
  if (!ready) {
    if (divider) divider.style.display = 'none';
    if (wrapper) wrapper.style.display = 'none';
    return;
  }
  if (divider) divider.style.display = '';
  if (wrapper) wrapper.style.display = '';

  if (googleInitializedClientId !== clientId) {
    window.google.accounts.id.initialize({
      client_id: clientId,
      auto_select: false,
      ux_mode: 'popup',
      callback: handleGoogleCredential
    });
    googleInitializedClientId = clientId;
  }

  const width = Math.max(240, Math.min(container.clientWidth || 380, 400));
  window.google.accounts.id.renderButton(container, {
    theme: store.get('theme') === 'dark' ? 'filled_black' : 'outline',
    size: 'large',
    text: 'continue_with',
    shape: 'rectangular',
    logo_alignment: 'left',
    width
  });
}

async function handleGoogleCredential(response) {
  if (!response) return;
  // User closed the popup or denied consent: return cleanly to the Sign In form.
  if (!response.credential) {
    const code = response.error || '';
    if (code && !['popup_closed_by_user', 'access_denied', 'user_closed'].includes(code)) {
      showToast(t('toast.googleError'), t('toast.googleErrorMsg'), 'error');
    }
    return;
  }

  const clientId = getGoogleClientId();
  if (!clientId) {
    showToast(t('toast.googleUnavailable'), t('toast.googleUnavailableMsg'), 'error');
    return;
  }

  try {
    const result = await signInWithGoogle(response.credential);
    closeAuthModal();
    completeGoogleLogin(result.user);
  } catch (err) {
    const code = err.message;
    const map = {
      ERR_GOOGLE_DISABLED: ['toast.accountDisabled', 'toast.accountDisabledMsg'],
      ERR_GOOGLE_UNAVAILABLE: ['toast.googleUnavailable', 'toast.googleUnavailableMsg'],
      ERR_GOOGLE_VERIFY_FAILED: ['toast.googleError', 'toast.googleErrorMsg']
    };
    const [titleKey, msgKey] = map[code] || ['toast.googleError', 'toast.googleErrorMsg'];
    showToast(t(titleKey), t(msgKey), 'error');
  }
}

function completeGoogleLogin(user) {
  if (user.role === 'ADMIN') {
    window.marketplaceNavigate('/admin');
    showToast(t('toast.adminVerified'), t('toast.adminVerifiedMsg'), 'success');
  } else if (user.role === 'DRIVER') {
    window.marketplaceNavigate('/driver');
    showToast(t('toast.signedIn'), t('toast.signedInMsg', { name: user.first_name || user.username }), 'success');
  } else if (consumeVendorIntent()) {
    window.marketplaceNavigate('/account?hub=apply');
    showToast(t('toast.signedIn'), t('toast.signedInMsg', { name: user.first_name || user.username }), 'success');
  } else {
    window.marketplaceNavigateHome();
    showToast(t('toast.signedIn'), t('toast.signedInMsg', { name: user.first_name || user.username }), 'success');
  }
}

// Re-mount the Google button if the GIS script finishes loading while the
// modal is already open.
document.addEventListener('googleauth:ready', () => {
  if (document.getElementById('google-signin-button')) mountGoogleButton();
});