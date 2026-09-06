/**
 * Browser Geolocation helper — no paid maps/geocoding provider involved.
 * Wraps navigator.geolocation behind a small "Use my current location"
 * button used by vendor pickup-point capture, checkout dropoff capture,
 * and the driver portal's live location ping.
 */

/** Resolves { lat, lng } from the browser, or throws a user-facing message. */
export function getCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation is not supported by this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => {
        const messages = {
          1: 'Location permission was denied.',
          2: 'Location is currently unavailable.',
          3: 'Location request timed out.',
        };
        reject(new Error(messages[err.code] || 'Could not get your location.'));
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  });
}

/**
 * Wires a "Use my current location" button: on click, fetches the position
 * and calls onResolved({ lat, lng }), toggling a busy label meanwhile.
 * `button` and `label` (the text node to swap) come from the caller so this
 * stays presentation-agnostic across the three call sites.
 */
export function bindLocationButton(button, onResolved, { busyText, idleText, onError } = {}) {
  if (!button) return;
  button.addEventListener('click', async () => {
    const original = button.textContent;
    button.disabled = true;
    if (busyText) button.textContent = busyText;
    try {
      const coords = await getCurrentPosition();
      onResolved(coords);
      if (idleText) button.textContent = idleText;
    } catch (err) {
      if (onError) onError(err);
      button.textContent = original;
    } finally {
      button.disabled = false;
    }
  });
}
