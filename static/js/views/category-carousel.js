/**
 * Reusable Category Carousel Component
 * Infinite horizontal category taxonomy carousel shared by the landing page
 * and the Goods/Catalog (storefront) page. Cards are real category buttons
 * carrying the category's slug; the product list reacts to the selection.
 */

import { t } from '../i18n.js';

export const CATEGORY_FEATHER_ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2" ry="2"></rect><rect x="9" y="9" width="6" height="6"></rect><line x1="9" y1="1" x2="9" y2="4"></line><line x1="15" y1="1" x2="15" y2="4"></line><line x1="9" y1="20" x2="9" y2="23"></line><line x1="15" y1="20" x2="15" y2="23"></line><line x1="20" y1="9" x2="23" y2="9"></line><line x1="20" y1="14" x2="23" y2="14"></line><line x1="1" y1="9" x2="4" y2="9"></line><line x1="1" y1="14" x2="4" y2="14"></line>',
  tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path>',
  heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>',
  activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline>',
  'shopping-bag': '<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path><line x1="3" y1="6" x2="21" y2="6"></line><path d="M16 10a4 4 0 0 1-8 0"></path>',
  tag: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.83z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line>',
};
export const CATEGORY_FALLBACK_ICON = '<circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line>';

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}

function categoryCardHtml(cat, count, label, itemsKey) {
  const icon = CATEGORY_FEATHER_ICONS[cat.icon] || CATEGORY_FALLBACK_ICON;
  return `
    <button type="button" class="category-carousel-card" data-slug="${escapeHtml(cat.slug)}" aria-pressed="false" aria-label="${escapeHtml(label)}: ${escapeHtml(cat.name)}">
      <span class="category-carousel-icon">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>
      </span>
      <span class="category-carousel-name">${escapeHtml(cat.name)}</span>
      <span class="category-carousel-count">${count} ${t(itemsKey)}</span>
    </button>`;
}

/**
 * @param {Object} opts
 * @param {Array}  opts.categories   Real categories (slug/id/name/icon), excluding the 'all' pseudo-category.
 * @param {Array}  opts.products     Full catalog products (used only for honest item counts).
 * @param {boolean} [opts.showAll]   Prepend an "All Categories" card (catalog page).
 * @param {string} [opts.title]      Section title.
 * @param {string} [opts.description] Section description.
 * @param {string} [opts.label]      Section / card aria-label prefix.
 * @param {string} [opts.itemsKey]   i18n key for the "{count} items" suffix.
 * @returns {string} The section HTML.
 */
export function categoryCarouselHtml({
  categories = [],
  products = [],
  showAll = false,
  title = t('landing.exploreCategory'),
  description = t('landing.exploreCategoryDesc'),
  label = t('landing.exploreCategory'),
  itemsKey = 'landing.categoryItems',
}) {
  const base = showAll
    ? [{ id: 'all', slug: 'all', name: t('common.allCategories'), icon: 'grid' }, ...(categories || [])]
    : [...(categories || [])];
  const cards = base.map(cat => {
    const count = cat.slug === 'all'
      ? (products || []).length
      : (products || []).filter(p => p.category_id === cat.id).length;
    return categoryCardHtml(cat, count, label, itemsKey);
  }).join('');

  return `
    <section aria-roledescription="carousel" aria-label="${escapeHtml(label)}" class="category-carousel-section">
      <div class="section-header-row">
        <div>
          <h2 class="section-title">${escapeHtml(title)}</h2>
          <p class="section-desc">${escapeHtml(description)}</p>
        </div>
      </div>

      <div class="category-carousel">
        <div class="category-carousel-viewport" id="category-carousel-viewport">
          <div class="category-carousel-track">
            ${cards}
          </div>
        </div>
        <button type="button" class="category-carousel-arrow prev" aria-label="${escapeHtml(t('landing.prevCategories'))}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
        </button>
        <button type="button" class="category-carousel-arrow next" aria-label="${escapeHtml(t('landing.nextCategories'))}">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
        </button>
      </div>
    </section>`;
}

/**
 * Wire up the infinite-loop carousel inside `root`.
 * @param {HTMLElement} root
 * @param {Object} [opts]
 * @param {(slug: string) => void} [opts.onSelect]  Called with the clicked card's slug.
 * @param {string} [opts.initialSlug]  If set, the carousel starts scrolled to that card.
 */
export function initCategoryCarousel(root, { onSelect = null, initialSlug = null } = {}) {
  const viewport = root.querySelector('#category-carousel-viewport');
  const track = root.querySelector('.category-carousel-track');
  const prevBtn = root.querySelector('.category-carousel-arrow.prev');
  const nextBtn = root.querySelector('.category-carousel-arrow.next');
  if (!viewport || !track) return;

  const baseCards = Array.from(track.children);
  const n = baseCards.length;
  if (!n) return;

  // Three identical copies of the set make the loop seamless (no visible reset).
  const copy = baseCards.map(c => c.outerHTML).join('');
  track.innerHTML = copy + copy + copy;

  // Start on the copy the user actually sees, aligned with the active card.
  const basePos = baseCards.findIndex(c => c.dataset.slug === initialSlug);
  const startIdx = n + (basePos >= 0 ? basePos : 0);
  // Highlight the visible copy's card (the base copy is off-screen).
  if (basePos >= 0) {
    const card = track.children[startIdx];
    if (card) {
      card.classList.add('active');
      card.setAttribute('aria-pressed', 'true');
    }
  }
  let index = startIdx;
  let animId = null;
  let pointerId = null;
  let startX = 0;
  let lastX = 0;
  let lastT = 0;
  let velocity = 0;
  let didDrag = false;

  const step = () => {
    const first = track.firstElementChild;
    const gap = parseFloat(getComputedStyle(track).columnGap) || 0;
    return first.getBoundingClientRect().width + gap;
  };

  const applyTransform = () => {
    track.style.transform = `translate3d(${-(index * step())}px, 0, 0)`;
  };
  applyTransform();

  // Re-apply on viewport resize so responsive card sizes keep the position correct.
  const resizeObserver = new ResizeObserver(() => applyTransform());
  resizeObserver.observe(viewport);

  const stop = () => {
    if (animId !== null) {
      cancelAnimationFrame(animId);
      animId = null;
    }
  };

  // Keep the logical position inside the middle copy; content is periodic so
  // snapping a full copy width is pixel-identical and invisible.
  const normalizeIndex = () => {
    if (index >= 2 * n) index -= n;
    else if (index < n) index += n;
    applyTransform();
  };

  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

  const animateTo = (target, duration) => {
    stop();
    const from = index;
    const start = performance.now();
    const onFrame = (now) => {
      const t = Math.min((now - start) / duration, 1);
      index = from + (target - from) * easeOutCubic(t);
      applyTransform();
      if (t < 1) {
        animId = requestAnimationFrame(onFrame);
      } else {
        animId = null;
        normalizeIndex();
      }
    };
    animId = requestAnimationFrame(onFrame);
  };

  const moveBy = (dir) => {
    stop();
    normalizeIndex();
    let target = index + dir;
    target = Math.max(0, Math.min(3 * n - 1, target));
    animateTo(target, 420);
  };

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    stop();
    normalizeIndex();
    pointerId = e.pointerId;
    startX = e.clientX;
    lastX = e.clientX;
    lastT = performance.now();
    velocity = 0;
    didDrag = false;
    viewport.classList.add('dragging');
    try {
      viewport.setPointerCapture(e.pointerId);
    } catch (err) {
      /* synthetic events may not have a captured pointer */
    }
    e.preventDefault();
  };

  const onPointerMove = (e) => {
    if (e.pointerId !== pointerId) return;
    const now = performance.now();
    const dx = e.clientX - lastX;
    const dt = Math.max(1, now - lastT);
    velocity = dx / dt; // px per ms
    lastX = e.clientX;
    lastT = now;
    if (Math.abs(e.clientX - startX) > 6) didDrag = true;
    // Content follows the pointer (direct manipulation): dragging left moves
    // the track left, revealing the next category.
    index -= dx / step();
    // Seamless wrap mid-drag: snap exactly one set width onto identical content.
    if (index >= 2 * n) index -= n;
    else if (index <= 0) index += n;
    applyTransform();
  };

  const onPointerUp = (e) => {
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    viewport.classList.remove('dragging');
    if (didDrag) {
      // Momentum toward the flick direction, normalized back into the real copy.
      const momentumMs = Math.min(500, Math.abs(velocity) * 24);
      let target = index - velocity * 220 / step();
      target = ((target - n) % n + n) % n + n;
      animateTo(target, 280 + momentumMs * 0.35);
    }
  };

  const onClick = (e) => {
    if (didDrag) {
      didDrag = false;
      return;
    }
    const card = e.target.closest('.category-carousel-card');
    if (card && card.dataset.slug) {
      if (typeof onSelect === 'function') onSelect(card.dataset.slug);
    }
  };

  viewport.addEventListener('pointerdown', onPointerDown);
  viewport.addEventListener('pointermove', onPointerMove);
  viewport.addEventListener('pointerup', onPointerUp);
  viewport.addEventListener('pointercancel', onPointerUp);
  viewport.addEventListener('click', onClick);

  // Trackpad / mouse wheel horizontal scrolling.
  viewport.addEventListener('wheel', (e) => {
    const delta = e.deltaX !== 0 ? e.deltaX : (e.shiftKey ? e.deltaY : 0);
    if (delta === 0) return;
    e.preventDefault();
    stop();
    normalizeIndex();
    index += delta / step();
    if (index >= 2 * n) index -= n;
    else if (index <= 0) index += n;
    applyTransform();
  }, { passive: false });

  if (prevBtn) prevBtn.addEventListener('click', () => moveBy(-1));
  if (nextBtn) nextBtn.addEventListener('click', () => moveBy(1));

  root.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      moveBy(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      moveBy(1);
    }
  });
}