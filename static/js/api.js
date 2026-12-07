/**
 * API client for the FastAPI backend. Every server interaction goes through
 * here. Sessions are server-side (HttpOnly cookie); this wrapper sends
 * credentials by default and normalizes failures into `ApiError` objects.
 *
 * The backend is the single source of truth: totals, authz, stock,
 * payment status and booking state are all computed server-side.
 */

export class ApiError extends Error {
  constructor(status, detail) {
    super(detail || `Request failed (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail || '';
  }
}

async function request(method, path, body, isFormData = false) {
  const opts = {
    method,
    credentials: 'same-origin',
    headers: {},
  };
  if (body !== undefined && !isFormData) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  } else if (isFormData) {
    opts.body = body;
  }

  let res;
  try {
    res = await fetch(path, opts);
  } catch (err) {
    throw new ApiError(0, 'Network error. Please check your connection.');
  }

  if (res.status === 204) return null;

  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    /* non-JSON response */
  }

  if (!res.ok) {
    const detail = (data && (data.detail || data.message)) || res.statusText || 'Request failed';
    throw new ApiError(res.status, typeof detail === 'string' ? detail : JSON.stringify(detail));
  }
  return data;
}

function qs(params) {
  const sp = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  });
  const s = sp.toString();
  return s ? `?${s}` : '';
}

const BASE = '/api';

export const api = {
  // Bootstrap + config -----------------------------------------------------
  bootstrap: () => request('GET', `${BASE}/bootstrap`),
  config: {
    get: () => request('GET', `${BASE}/config`),
  },

  // Auth -------------------------------------------------------------------
  auth: {
    register: (data) => request('POST', `${BASE}/auth/register`, data),
    verifyOtp: (email, code) => request('POST', `${BASE}/auth/verify-otp`, { email, code }),
    resendOtp: (email) => request('POST', `${BASE}/auth/resend-otp`, { email }),
    forgotPassword: (email) => request('POST', `${BASE}/auth/forgot-password`, { email }),
    resetPassword: (data) => request('POST', `${BASE}/auth/reset-password`, data),
    login: (data) => request('POST', `${BASE}/auth/login`, data),
    logout: () => request('POST', `${BASE}/auth/logout`),
    google: (credential) => request('POST', `${BASE}/auth/google`, { credential }),
    me: () => request('GET', `${BASE}/auth/me`),
    updateProfile: (data) => request('PATCH', `${BASE}/auth/profile`, data),
  },

  // Catalog ----------------------------------------------------------------
  catalog: {
    list: () => request('GET', `${BASE}/catalog`),
    productDetail: (productId) => request('GET', `${BASE}/catalog/products/${productId}`),
    addReview: (productId, data) => request('POST', `${BASE}/catalog/products/${productId}/reviews`, data),
    search: (params) => request('GET', `${BASE}/catalog/search${qs(params)}`),
  },

  // Cart -------------------------------------------------------------------
  cart: {
    get: () => request('GET', `${BASE}/cart`),
    addItem: (productId, quantity = 1) => request('POST', `${BASE}/cart/items`, { product_id: productId, quantity }),
    updateItem: (productId, quantity) => request('PATCH', `${BASE}/cart/items/${productId}`, { quantity }),
    removeItem: (productId) => request('DELETE', `${BASE}/cart/items/${productId}`),
    clear: () => request('DELETE', `${BASE}/cart`),
  },

  // Checkout ---------------------------------------------------------------
  checkout: {
    summary: () => request('GET', `${BASE}/checkout/summary`),
    placeOrder: (data) => request('POST', `${BASE}/checkout`, data),
  },

  // Online payments (mobile money) -------------------------------------------
  payments: {
    intent: (intentId) => request('GET', `${BASE}/payments/intents/${encodeURIComponent(intentId)}`),
    cancelIntent: (intentId) => request('POST', `${BASE}/payments/intents/${encodeURIComponent(intentId)}/cancel`),
  },

  // Orders (customer) ------------------------------------------------------
  orders: {
    list: () => request('GET', `${BASE}/orders`),
    detail: (orderId) => request('GET', `${BASE}/orders/${orderId}`),
    cancel: (orderId) => request('POST', `${BASE}/orders/${orderId}/cancel`),
  },

  // Bookings (customer) ----------------------------------------------------
  bookings: {
    list: () => request('GET', `${BASE}/bookings`),
    create: (data) => request('POST', `${BASE}/bookings`, data),
    cancel: (bookingId) => request('POST', `${BASE}/bookings/${bookingId}/cancel`),
    pay: (bookingId, data) => request('POST', `${BASE}/bookings/${bookingId}/pay`, data || {}),
  },

  // Vendor hub -------------------------------------------------------------
  vendor: {
    application: () => request('GET', `${BASE}/vendor/application`),
    apply: (data) => request('POST', `${BASE}/vendor/apply`, data),
    profile: () => request('GET', `${BASE}/vendor/profile`),
    updateProfile: (data) => request('PUT', `${BASE}/vendor/profile`, data),
    products: () => request('GET', `${BASE}/vendor/products`),
    createProduct: (data) => request('POST', `${BASE}/vendor/products`, data),
    updateProduct: (productId, data) => request('PUT', `${BASE}/vendor/products/${productId}`, data),
    deleteProduct: (productId) => request('DELETE', `${BASE}/vendor/products/${productId}`),
    importProducts: (file) => {
      const fd = new FormData();
      fd.append('file', file);
      return request('POST', `${BASE}/vendor/products/import`, fd, true);
    },
    bookings: () => request('GET', `${BASE}/vendor/bookings`),
    updateBooking: (bookingId, data) => request('PATCH', `${BASE}/vendor/bookings/${bookingId}`, data),
    rescheduleBooking: (bookingId, newDate, newSlot) =>
      request('POST', `${BASE}/vendor/bookings/${bookingId}/reschedule${qs({ new_date: newDate, new_slot: newSlot })}`),
    orders: () => request('GET', `${BASE}/vendor/orders`),
    updateOrder: (orderId, status) => request('PATCH', `${BASE}/vendor/orders/${orderId}`, { status }),
    stats: () => request('GET', `${BASE}/vendor/stats`),
  },

  // Admin portal -----------------------------------------------------------
  admin: {
    dashboard: () => request('GET', `${BASE}/admin/dashboard`),
    users: () => request('GET', `${BASE}/admin/users`),
    updateUser: (userId, data) => request('PATCH', `${BASE}/admin/users/${userId}`, data),
    vendors: () => request('GET', `${BASE}/admin/vendors`),
    reviewVendor: (userId, data) => request('POST', `${BASE}/admin/vendors/${userId}/review`, data),
    drivers: () => request('GET', `${BASE}/admin/drivers`),
    reviewDriver: (userId, data) => request('POST', `${BASE}/admin/drivers/${userId}/review`, data),
    deliveries: () => request('GET', `${BASE}/admin/deliveries`),
    reassignDelivery: (deliveryId, driverId) =>
      request('POST', `${BASE}/admin/deliveries/${deliveryId}/reassign${qs({ driver_id: driverId })}`),
    payments: () => request('GET', `${BASE}/admin/payments`),
    orders: () => request('GET', `${BASE}/admin/orders`),
    revenue: () => request('GET', `${BASE}/admin/revenue`),
    categories: () => request('GET', `${BASE}/admin/categories`),
    createCategory: (data) => request('POST', `${BASE}/admin/categories`, data),
    updateCategory: (categoryId, data) => request('PATCH', `${BASE}/admin/categories/${categoryId}`, data),
    deleteCategory: (categoryId) => request('DELETE', `${BASE}/admin/categories/${categoryId}`),
  },

  // Delivery driver hub ------------------------------------------------------
  delivery: {
    register: (data) => request('POST', `${BASE}/delivery/register`, data),
    application: () => request('GET', `${BASE}/delivery/application`),
    profile: () => request('GET', `${BASE}/delivery/profile`),
    updateProfile: (data) => request('PATCH', `${BASE}/delivery/profile`, data),
    available: () => request('GET', `${BASE}/delivery/available`),
    claim: (deliveryId) => request('POST', `${BASE}/delivery/${deliveryId}/claim`),
    updateStatus: (deliveryId, data) => request('PATCH', `${BASE}/delivery/${deliveryId}/status`, data),
    history: () => request('GET', `${BASE}/delivery/history`),
    stats: () => request('GET', `${BASE}/delivery/stats`),
  },

  // Notifications ----------------------------------------------------------
  notifications: {
    list: () => request('GET', `${BASE}/notifications`),
    unreadCount: () => request('GET', `${BASE}/notifications/unread-count`),
    markRead: (ids) => request('PATCH', `${BASE}/notifications/read`, { ids }),
    markAllRead: () => request('POST', `${BASE}/notifications/mark-all-read`),
  },
};

export const API_BASE = BASE;