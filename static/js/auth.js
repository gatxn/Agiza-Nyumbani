/**
 * Authentication Service (server-side)
 * Agiza Nyumbani Multi-Vendor Marketplace
 *
 * All authentication is delegated to the FastAPI backend: PBKDF2 hashing,
 * session cookies (HttpOnly), login rate limiting, and Google ID-token
 * verification all happen server-side. The frontend never hashes passwords,
 * never reads credential data, and never fabricates sessions.
 */

import { store } from './state.js';
import { api, ApiError } from './api.js';

const RESERVED_PREFIX = /^admin\/?/i;

/** Restore the session that bootstrap hydrated (no-op wrapper). */
export function restoreSession() {
  return store.get('currentUser') || null;
}

export function getSession() {
  const user = store.get('currentUser');
  return user ? { role: user.role, user_id: user.id } : null;
}

export function isAuthenticated() {
  return !!store.get('currentUser');
}

export function isAdmin() {
  const user = store.get('currentUser');
  return !!user && user.role === 'ADMIN';
}

export function isUser() {
  const user = store.get('currentUser');
  return !!user && user.role !== 'ADMIN';
}

/** Route guard. `role` must be 'ADMIN' or 'USER'. */
export function requireRole(role) {
  if (role === 'ADMIN') return isAdmin();
  if (role === 'USER') return isUser();
  return false;
}

// ---- Registration ----------------------------------------------------------

const PHONE_RE = /^\+?[0-9 ()-]{6,20}$/;
const INVALID_USERNAME_CHARS = /[ <>:"'\/\\|?*]/;

/**
 * Extract the failing field name from a FastAPI 422 detail payload.
 * FastAPI returns a JSON array like:
 *   [{"loc": ["body", "last_name"], "msg": "String should have at least 1 character", ...}]
 */
function registration422Field(detail) {
  try {
    const arr = JSON.parse(detail);
    if (Array.isArray(arr) && arr.length && arr[0].loc) {
      return String(arr[0].loc[arr[0].loc.length - 1]);
    }
  } catch (e) {
    /* detail was not JSON */
  }
  return '';
}

export async function registerUser({ fullName, email, phone, username, password, confirmPassword }) {
  const fullNameTrim = (fullName || '').trim();
  const emailTrim = (email || '').trim();
  const phoneTrim = (phone || '').trim();
  const usernameTrim = (username || '').trim();

  if (!fullNameTrim) throw new Error('ERR_FULLNAME_REQUIRED');
  if (!emailTrim) throw new Error('ERR_EMAIL_REQUIRED');
  if (!phoneTrim) throw new Error('ERR_PHONE_REQUIRED');
  if (!usernameTrim) throw new Error('ERR_USERNAME_REQUIRED');
  if (!password) throw new Error('ERR_PASSWORD_REQUIRED');

  if (!/^\S+@\S+\.\S+$/.test(emailTrim)) throw new Error('ERR_INVALID_EMAIL');
  if (!PHONE_RE.test(phoneTrim)) throw new Error('ERR_INVALID_PHONE');
  if (usernameTrim.length < 3) throw new Error('ERR_USERNAME_TOO_SHORT');
  if (INVALID_USERNAME_CHARS.test(usernameTrim)) throw new Error('ERR_USERNAME_INVALID');
  if (RESERVED_PREFIX.test(usernameTrim)) throw new Error('ERR_RESERVED_USERNAME');
  if (password.length < 8) throw new Error('ERR_WEAK_PASSWORD');
  if (confirmPassword !== undefined && password !== confirmPassword) {
    throw new Error('ERR_PASSWORD_MISMATCH');
  }

  const nameParts = fullNameTrim.split(/\s+/);
  if (nameParts.length < 2) {
    // Backend requires both first_name and last_name; a single-word name
    // would be rejected with a 422. Surface it as a clear, specific error
    // instead of a generic "Missing Information" toast.
    throw new Error('ERR_FULLNAME_TWO_PARTS');
  }

  try {
    const res = await api.auth.register({
      first_name: nameParts[0],
      last_name: nameParts.slice(1).join(' '),
      username: usernameTrim,
      email: emailTrim.toLowerCase(),
      password,
      phone: phoneTrim,
    });
    // No session yet — registration now requires email OTP verification
    // before the account is usable. The caller (auth-modal) shows the OTP
    // entry step next; store.currentUser is only set once verifyOtp succeeds.
    return { pendingVerification: true, email: res.email };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 409) {
        const detail = String(e.detail || '').toLowerCase();
        if (detail.includes('email')) throw new Error('ERR_EMAIL_TAKEN');
        if (detail.includes('username')) throw new Error('ERR_USERNAME_TAKEN');
      }
      if (e.status === 422) {
        const field = registration422Field(e.detail);
        if (field === 'email') throw new Error('ERR_INVALID_EMAIL');
        if (field === 'phone') throw new Error('ERR_INVALID_PHONE');
        if (field === 'username') throw new Error('ERR_USERNAME_INVALID');
        if (field === 'password') throw new Error('ERR_WEAK_PASSWORD');
        if (field === 'first_name' || field === 'last_name') throw new Error('ERR_FULLNAME_TWO_PARTS');
      }
      throw new Error('ERR_REGISTRATION_FAILED');
    }
    throw new Error('ERR_REGISTRATION_FAILED');
  }
}

/** Same shape/validation as registerUser, plus vehicle/license fields, but
 * creates a role='DRIVER' account via the dedicated delivery-hub endpoint. */
export async function registerDriver({ fullName, email, phone, username, password, confirmPassword, vehicleType, licensePlate, licenseNumber, idDocument }) {
  const fullNameTrim = (fullName || '').trim();
  const emailTrim = (email || '').trim();
  const phoneTrim = (phone || '').trim();
  const usernameTrim = (username || '').trim();
  const licenseNumberTrim = (licenseNumber || '').trim();
  const idDocumentTrim = (idDocument || '').trim();

  if (!fullNameTrim) throw new Error('ERR_FULLNAME_REQUIRED');
  if (!emailTrim) throw new Error('ERR_EMAIL_REQUIRED');
  if (!phoneTrim) throw new Error('ERR_PHONE_REQUIRED');
  if (!usernameTrim) throw new Error('ERR_USERNAME_REQUIRED');
  if (!password) throw new Error('ERR_PASSWORD_REQUIRED');
  if (!licenseNumberTrim) throw new Error('ERR_DRIVER_LICENSE_REQUIRED');
  if (!idDocumentTrim) throw new Error('ERR_DRIVER_ID_REQUIRED');

  if (!/^\S+@\S+\.\S+$/.test(emailTrim)) throw new Error('ERR_INVALID_EMAIL');
  if (!PHONE_RE.test(phoneTrim)) throw new Error('ERR_INVALID_PHONE');
  if (usernameTrim.length < 3) throw new Error('ERR_USERNAME_TOO_SHORT');
  if (INVALID_USERNAME_CHARS.test(usernameTrim)) throw new Error('ERR_USERNAME_INVALID');
  if (RESERVED_PREFIX.test(usernameTrim)) throw new Error('ERR_RESERVED_USERNAME');
  if (password.length < 8) throw new Error('ERR_WEAK_PASSWORD');
  if (confirmPassword !== undefined && password !== confirmPassword) {
    throw new Error('ERR_PASSWORD_MISMATCH');
  }

  const nameParts = fullNameTrim.split(/\s+/);
  if (nameParts.length < 2) throw new Error('ERR_FULLNAME_TWO_PARTS');

  try {
    const res = await api.delivery.register({
      first_name: nameParts[0],
      last_name: nameParts.slice(1).join(' '),
      username: usernameTrim,
      email: emailTrim.toLowerCase(),
      password,
      phone: phoneTrim,
      vehicle_type: vehicleType,
      license_plate: (licensePlate || '').trim(),
      license_number: licenseNumberTrim,
      id_document: idDocumentTrim,
    });
    return { pendingVerification: true, email: res.email };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 409) {
        const detail = String(e.detail || '').toLowerCase();
        if (detail.includes('email')) throw new Error('ERR_EMAIL_TAKEN');
        if (detail.includes('username')) throw new Error('ERR_USERNAME_TAKEN');
      }
      if (e.status === 422) {
        const field = registration422Field(e.detail);
        if (field === 'email') throw new Error('ERR_INVALID_EMAIL');
        if (field === 'phone') throw new Error('ERR_INVALID_PHONE');
        if (field === 'username') throw new Error('ERR_USERNAME_INVALID');
        if (field === 'password') throw new Error('ERR_WEAK_PASSWORD');
        if (field === 'first_name' || field === 'last_name') throw new Error('ERR_FULLNAME_TWO_PARTS');
      }
      throw new Error('ERR_REGISTRATION_FAILED');
    }
    throw new Error('ERR_REGISTRATION_FAILED');
  }
}

// ---- Email OTP verification --------------------------------------------------

export async function verifyOtp(email, code) {
  try {
    const res = await api.auth.verifyOtp(email, code);
    store.set('currentUser', res.user);
    store.set('session', { role: res.user.role });
    return res.user;
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 404) throw new Error('ERR_OTP_ACCOUNT_NOT_FOUND');
      if (e.status === 429) throw new Error('ERR_OTP_RATE_LIMITED');
      throw new Error('ERR_OTP_INVALID');
    }
    throw new Error('ERR_OTP_INVALID');
  }
}

export async function resendOtp(email) {
  try {
    await api.auth.resendOtp(email);
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) throw new Error('ERR_OTP_RATE_LIMITED');
    throw new Error('ERR_OTP_RESEND_FAILED');
  }
}

// ---- Password reset ----------------------------------------------------------
// The backend always returns the same generic {ok:true} for forgotPassword,
// whether or not the email exists — never branch UI flow on its outcome.

export async function forgotPassword(email) {
  try {
    await api.auth.forgotPassword((email || '').trim().toLowerCase());
  } catch (e) {
    throw new Error('ERR_RESET_REQUEST_FAILED'); // network/5xx only
  }
}

export async function resetPassword(email, code, newPassword) {
  if (!/^[0-9]{6}$/.test(code)) throw new Error('ERR_OTP_INVALID_FORMAT');
  if (!newPassword || newPassword.length < 8) throw new Error('ERR_WEAK_PASSWORD');
  try {
    await api.auth.resetPassword({ email: (email || '').trim().toLowerCase(), code, new_password: newPassword });
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) throw new Error('ERR_OTP_RATE_LIMITED');
    throw new Error('ERR_RESET_INVALID_CODE');
  }
}

// ---- Authentication ----------------------------------------------------------

export async function authenticate(identifier, password, remember = false) {
  if (!identifier || !password) throw new Error('ERR_MISSING_FIELDS');
  try {
    const res = await api.auth.login({
      email_or_username: identifier.trim(),
      password,
      remember: !!remember,
    });
    store.set('currentUser', res.user);
    store.set('session', { role: res.user.role });
    return res.user;
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 429) throw new Error('ERR_LOCKED');
      if (e.status === 403) {
        const detail = String(e.detail || '').toLowerCase();
        if (detail.includes('verify')) throw new Error('ERR_EMAIL_NOT_VERIFIED');
        throw new Error('ERR_ACCOUNT_DISABLED');
      }
      if (e.status === 401) throw new Error('ERR_INVALID_CREDENTIALS');
    }
    throw new Error('ERR_INVALID_CREDENTIALS');
  }
}

// ---- Google Sign-In ---------------------------------------------------------
// The ID token (JWT) is verified server-side against Google's published keys.
// The client only forwards the credential it received from Google Identity
// Services. No client-side JWT verification or account linking is performed.

export async function signInWithGoogle(credential) {
  if (!credential) throw new Error('ERR_GOOGLE_VERIFY_FAILED');
  try {
    const res = await api.auth.google(credential);
    store.set('currentUser', res.user);
    store.set('session', { role: res.user.role });
    return { user: res.user, action: res.user.created_at ? 'created' : 'login' };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 503) throw new Error('ERR_GOOGLE_UNAVAILABLE');
      if (e.status === 401) throw new Error('ERR_GOOGLE_VERIFY_FAILED');
    }
    throw new Error('ERR_GOOGLE_VERIFY_FAILED');
  }
}

// ---- Logout -------------------------------------------------------------------

export async function logout() {
  try {
    await api.auth.logout();
  } catch (e) { /* session may already be gone */ }
  store.set('currentUser', null);
  store.set('session', null);
  store.setCartFromServer({ items: [], count: 0, subtotal: 0 });
  if (window.marketplaceNavigate) {
    window.marketplaceNavigate('/');
  } else {
    store.set('activeView', 'landing');
  }
}