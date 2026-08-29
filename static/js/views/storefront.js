/**
 * Storefront View Component
 * Multi-Vendor Marketplace Platform
 */

import { store } from '../state.js';
import { t } from '../i18n.js';
import { openProductModal } from './product-modal.js';
import { openBookingModal } from './booking-modal.js';
import { showToast } from '../app.js';
import { formatMoney } from '../currency.js';
import { navigate, buildProductsUrl } from '../router.js';
import { categoryCarouselHtml, initCategoryCarousel } from './category-carousel.js';

export function renderStorefront(container) {
  const categories = store.get('categories') || [];
  const selectedCat = store.get('selectedCategory') || 'all';
  const products = filterAndSortProducts();
  const viewMode = store.get('viewMode') || 'grid';
  const sort = store.get('sort') || 'relevance';
  const filters = store.get('filters') || {};
  const vendors = store.get('vendors') || [];
  const resolvedCatId = resolveCategoryId(selectedCat);
  const activeCategory = selectedCat && selectedCat !== 'all' && resolvedCatId
    ? (categories.find(c => c.id === resolvedCatId) || null)
    : null;

  container.innerHTML = `
    <!-- Hero Banner -->
    <div class="store-hero">
      <div class="hero-content">
        <div class="hero-tag">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
          ${t('storefront.tag')}
        </div>
        <h1 class="hero-title">${t('storefront.title')}</h1>
        <p class="hero-subtitle">${t('storefront.subtitle')}</p>
        
        <div class="hero-features">
          <div class="hero-feature-item">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
            ${t('storefront.verifiedVendors')}
          </div>
          <div class="hero-feature-item">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="1" y="3" width="15" height="13"></rect><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"></polygon><circle cx="5.5" cy="18.5" r="2.5"></circle><circle cx="18.5" cy="18.5" r="2.5"></circle></svg>
            ${t('storefront.fastDelivery')}
          </div>
          <div class="hero-feature-item">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
            ${t('storefront.instantBooking')}
          </div>
        </div>
      </div>
    </div>

    <!-- Category Carousel -->
    ${categoryCarouselHtml({
      categories: (categories || []).filter(c => c.slug && c.slug !== 'all'),
      products: store.get('products') || [],
      showAll: true,
      title: t('storefront.categoryFilter'),
      description: t('storefront.categoryFilterDesc'),
      label: t('storefront.categoryFilter'),
      itemsKey: 'landing.categoryItems'
    })}

    <!-- Storefront Main Section -->
    <div class="store-layout">
      <!-- Filter Sidebar -->
      <aside class="filter-sidebar">
        <div class="filter-header">
          <h2 class="filter-title">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"></polygon></svg>
            ${t('common.filters')}
          </h2>
          <button class="btn btn-ghost btn-sm" id="btn-reset-filters" style="font-size: 11px;">${t('common.reset')}</button>
        </div>

        <!-- Listing Type Filter -->
        <div class="filter-section">
          <div class="filter-heading">${t('storefront.listingType')}</div>
          <div class="filter-option-list">
            <label class="filter-checkbox-label">
              <input type="radio" name="filter-type" value="all" ${filters.type === 'all' ? 'checked' : ''}>
              ${t('common.allListings')}
            </label>
            <label class="filter-checkbox-label">
              <input type="radio" name="filter-type" value="product" ${filters.type === 'product' ? 'checked' : ''}>
              ${t('storefront.physicalProducts')}
            </label>
            <label class="filter-checkbox-label">
              <input type="radio" name="filter-type" value="service" ${filters.type === 'service' ? 'checked' : ''}>
              ${t('storefront.bookableServices')}
            </label>
          </div>
        </div>

        <!-- Price Range Filter -->
        <div class="filter-section">
          <div class="filter-heading">${t('storefront.priceRange')}</div>
          <div class="filter-price-inputs">
            <input type="number" class="form-input form-input-sm" id="filter-min-price" placeholder="${t('storefront.min')}" value="${filters.minPrice || 0}" min="0">
            <span style="color: var(--text-subtle);">-</span>
            <input type="number" class="form-input form-input-sm" id="filter-max-price" placeholder="${t('storefront.max')}" value="${filters.maxPrice || 5000000}" min="0">
          </div>
        </div>

        <!-- Minimum Rating Filter -->
        <div class="filter-section">
          <div class="filter-heading">${t('storefront.customerRating')}</div>
          <div class="filter-option-list">
            <label class="filter-checkbox-label">
              <input type="radio" name="filter-rating" value="0" ${filters.rating === 0 ? 'checked' : ''}>
              ${t('common.allRatings')}
            </label>
            <label class="filter-checkbox-label">
              <input type="radio" name="filter-rating" value="4.5" ${filters.rating === 4.5 ? 'checked' : ''}>
              ${t('storefront.rating45')}
            </label>
            <label class="filter-checkbox-label">
              <input type="radio" name="filter-rating" value="4.0" ${filters.rating === 4.0 ? 'checked' : ''}>
              ${t('storefront.rating40')}
            </label>
          </div>
        </div>

        <!-- In Stock Only -->
        <div class="filter-section">
          <div class="filter-heading">${t('storefront.availability')}</div>
          <label class="filter-checkbox-label">
            <input type="checkbox" id="filter-instock" ${filters.inStockOnly ? 'checked' : ''}>
            ${t('storefront.inStockAvailable')}
          </label>
        </div>

        <!-- Verified Vendors Filter -->
        <div class="filter-section">
          <div class="filter-heading">${t('storefront.vendor')}</div>
          <select class="form-select" id="filter-vendor">
            <option value="all">${t('common.allVendors')}</option>
            ${vendors.map(v => `
              <option value="${v.id}" ${filters.vendorId === v.id ? 'selected' : ''}>${v.vendor_profile?.business_name || v.username}</option>
            `).join('')}
          </select>
        </div>
      </aside>

      <!-- Products & Services Grid -->
      <main class="store-main">
        <!-- Toolbar -->
        <div class="store-toolbar">
          <div class="results-count">
            ${store.get('searchQuery')
              ? t('common.showingResultsFor', { count: products.length, query: escapeHtml(store.get('searchQuery')) })
              : t('common.showingResults', { count: products.length })}
          </div>

          <div class="toolbar-controls">
            <label style="font-size: var(--text-xs); color: var(--text-muted); font-weight: var(--font-semibold);">${t('common.sortBy')}:</label>
            <select class="form-select sort-select" id="store-sort-select">
              <option value="relevance" ${sort === 'relevance' ? 'selected' : ''}>${t('common.relevance')}</option>
              <option value="price-asc" ${sort === 'price-asc' ? 'selected' : ''}>${t('common.priceLowHigh')}</option>
              <option value="price-desc" ${sort === 'price-desc' ? 'selected' : ''}>${t('common.priceHighLow')}</option>
              <option value="rating" ${sort === 'rating' ? 'selected' : ''}>${t('common.highestRated')}</option>
              <option value="popular" ${sort === 'popular' ? 'selected' : ''}>${t('common.mostPopular')}</option>
            </select>

            <div class="view-mode-toggle">
              <button class="view-mode-btn ${viewMode === 'grid' ? 'active' : ''}" id="btn-view-grid" title="${t('common.gridView')}">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>
              </button>
              <button class="view-mode-btn ${viewMode === 'list' ? 'active' : ''}" id="btn-view-list" title="${t('common.listView')}">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>
              </button>
            </div>
          </div>
        </div>

        <!-- Product Grid -->
        ${products.length === 0 ? `
          <div class="card" style="text-align: center; padding: var(--space-12) var(--space-6);">
            <div style="font-size: 40px; margin-bottom: var(--space-3);">🔍</div>
            <h3 style="font-size: var(--text-xl); font-weight: var(--font-bold); margin-bottom: var(--space-2);">${activeCategory ? t('storefront.noProductsInCategory') : t('storefront.noResultsTitle')}</h3>
            <p style="color: var(--text-muted); font-size: var(--text-sm); margin-bottom: var(--space-4);">${t('storefront.noResultsDesc')}</p>
            <button class="btn btn-primary btn-sm" id="btn-empty-reset">${activeCategory ? t('storefront.clearCategory') : t('common.resetAllFilters')}</button>
          </div>
        ` : `
          <div class="products-grid">
            ${products.map(p => renderProductCard(p)).join('')}
          </div>
        `}
      </main>
    </div>
  `;

  attachStorefrontEvents(container);
}

function resolveCategoryId(selectedCat) {
  if (!selectedCat || selectedCat === 'all') return null;
  const categories = store.get('categories') || [];
  const match = categories.find(c => c.slug === selectedCat) || categories.find(c => c.id === selectedCat);
  return match ? match.id : selectedCat;
}

function renderProductCard(p) {
  const isService = p.type === 'service';
  const badgeHtml = isService 
    ? `<span class="badge badge-info"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line></svg> ${t('common.service')}</span>`
    : p.stock_quantity < 10 
      ? `<span class="badge badge-warning">${t('common.onlyLeft', { count: p.stock_quantity })}</span>`
      : `<span class="badge badge-success">${t('common.inStock')}</span>`;

  return `
    <div class="product-card" data-product-id="${p.id}">
      <div class="product-thumb-wrap" onclick="window.marketplaceOpenDetail('${p.id}')">
        <img class="product-thumb" src="${p.images[0]}" alt="${escapeHtml(p.name)}" loading="lazy">
        <div class="product-badge-overlay">
          ${badgeHtml}
        </div>
        <button class="product-quick-view-btn" onclick="event.stopPropagation(); window.marketplaceOpenDetail('${p.id}')">
          ${t('common.quickView')}
        </button>
      </div>

      <div class="product-details">
        <div class="product-vendor-row">
          <span class="product-vendor-link">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
            ${escapeHtml(p.vendor_name)}
          </span>
          <span style="font-size: 11px; color: var(--text-subtle);">${escapeHtml(p.category_name)}</span>
        </div>

        <h3 class="product-title" onclick="window.marketplaceOpenDetail('${p.id}')" title="${escapeHtml(p.name)}">
          ${escapeHtml(p.name)}
        </h3>

        <div class="product-rating-row">
          <div class="star-rating">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
            <strong>${(p.rating || 0).toFixed(1)}</strong>
          </div>
          <span class="star-rating-count">(${p.reviews_count || 0} ${t('common.reviews')})</span>
        </div>

        <div class="product-footer-row">
          <div class="product-price-box">
            <div class="product-price">
              ${formatMoney(p.price)}
              <span class="price-unit">${p.pricing_type === 'hourly' ? t('common.perHour') : ''}</span>
            </div>
          </div>

          ${isService ? `
            <button class="btn btn-primary btn-sm" onclick="event.stopPropagation(); window.marketplaceOpenBooking('${p.id}')">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line></svg>
              ${t('common.bookNow')}
            </button>
          ` : `
            <button class="btn btn-outline btn-sm" onclick="event.stopPropagation(); window.marketplaceAddToCart('${p.id}')">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>
              ${t('common.addToCart')}
            </button>
          `}
        </div>
      </div>
    </div>
  `;
}

function filterAndSortProducts() {
  let list = [...(store.get('products') || [])];
  const query = (store.get('searchQuery') || '').toLowerCase().trim();
  const selectedCat = store.get('selectedCategory');
  const filters = store.get('filters') || {};
  const sort = store.get('sort') || 'relevance';

  // Category filter (resolved to the real category ID from the store's category data)
  const catId = resolveCategoryId(selectedCat);
  if (catId) {
    list = list.filter(p => p.category_id === catId);
  }

  // Keyword query
  if (query) {
    list = list.filter(p => 
      (p.name || '').toLowerCase().includes(query) ||
      (p.description || '').toLowerCase().includes(query) ||
      (p.vendor_name || '').toLowerCase().includes(query) ||
      (p.category_name || '').toLowerCase().includes(query)
    );
  }

  // Type filter
  if (filters.type && filters.type !== 'all') {
    list = list.filter(p => p.type === filters.type);
  }

  // Price range
  if (typeof filters.minPrice === 'number') {
    list = list.filter(p => p.price >= filters.minPrice);
  }
  if (typeof filters.maxPrice === 'number' && filters.maxPrice > 0) {
    list = list.filter(p => p.price <= filters.maxPrice);
  }

  // Minimum Rating
  if (filters.rating && filters.rating > 0) {
    list = list.filter(p => p.rating >= filters.rating);
  }

  // In stock
  if (filters.inStockOnly) {
    list = list.filter(p => p.stock_quantity > 0);
  }

  // Vendor
  if (filters.vendorId && filters.vendorId !== 'all') {
    list = list.filter(p => p.vendor_id === filters.vendorId);
  }

  // Sorting
  if (sort === 'price-asc') {
    list.sort((a, b) => a.price - b.price);
  } else if (sort === 'price-desc') {
    list.sort((a, b) => b.price - a.price);
  } else if (sort === 'rating') {
    list.sort((a, b) => b.rating - a.rating);
  } else if (sort === 'popular') {
    list.sort((a, b) => b.reviews_count - a.reviews_count);
  }

  return list;
}

function attachStorefrontEvents(container) {
  // Global window callbacks for inline card buttons
  window.marketplaceOpenDetail = (productId) => {
    const p = store.get('products').find(item => item.id === productId);
    if (p) openProductModal(p);
  };

  window.marketplaceOpenBooking = (productId) => {
    const p = store.get('products').find(item => item.id === productId);
    if (p) openBookingModal(p);
  };

  window.marketplaceAddToCart = async (productId) => {
    const p = store.get('products').find(item => item.id === productId);
    if (p) {
      const ok = await store.addToCart(p, 1);
      if (ok) showToast(t('toast.addedToCart'), t('toast.addedToCartMsg', { name: p.name }), 'success');
    }
  };

  // Sort change
  const sortSelect = container.querySelector('#store-sort-select');
  if (sortSelect) {
    sortSelect.addEventListener('change', (e) => {
      store.set('sort', e.target.value);
      renderStorefront(container);
    });
  }

  // View Mode
  const btnGrid = container.querySelector('#btn-view-grid');
  const btnList = container.querySelector('#btn-view-list');
  if (btnGrid && btnList) {
    btnGrid.addEventListener('click', () => {
      store.set('viewMode', 'grid');
      renderStorefront(container);
    });
    btnList.addEventListener('click', () => {
      store.set('viewMode', 'list');
      renderStorefront(container);
    });
  }

  // Filter Listeners
  const typeRadios = container.querySelectorAll('input[name="filter-type"]');
  typeRadios.forEach(r => {
    r.addEventListener('change', (e) => {
      const filters = { ...store.get('filters'), type: e.target.value };
      store.set('filters', filters);
      renderStorefront(container);
    });
  });

  const ratingRadios = container.querySelectorAll('input[name="filter-rating"]');
  ratingRadios.forEach(r => {
    r.addEventListener('change', (e) => {
      const filters = { ...store.get('filters'), rating: parseFloat(e.target.value) };
      store.set('filters', filters);
      renderStorefront(container);
    });
  });

  const inStockCheck = container.querySelector('#filter-instock');
  if (inStockCheck) {
    inStockCheck.addEventListener('change', (e) => {
      const filters = { ...store.get('filters'), inStockOnly: e.target.checked };
      store.set('filters', filters);
      renderStorefront(container);
    });
  }

  const vendorSelect = container.querySelector('#filter-vendor');
  if (vendorSelect) {
    vendorSelect.addEventListener('change', (e) => {
      const filters = { ...store.get('filters'), vendorId: e.target.value };
      store.set('filters', filters);
      renderStorefront(container);
    });
  }

  const minPriceInput = container.querySelector('#filter-min-price');
  const maxPriceInput = container.querySelector('#filter-max-price');
  const updatePrices = () => {
    const min = parseFloat(minPriceInput.value) || 0;
    const max = parseFloat(maxPriceInput.value) || 5000000;
    const filters = { ...store.get('filters'), minPrice: min, maxPrice: max };
    store.set('filters', filters);
    renderStorefront(container);
  };
  if (minPriceInput && maxPriceInput) {
    minPriceInput.addEventListener('change', updatePrices);
    maxPriceInput.addEventListener('change', updatePrices);
  }

  // Category carousel: selecting a category keeps every other active filter
  // (search, type, price, rating, stock, sort, view) in the URL.
  initCategoryCarousel(container, {
    initialSlug: store.get('selectedCategory') || null,
    onSelect: (slug) => {
      store.set('selectedCategory', slug);
      navigate(buildProductsUrl());
    }
  });

  // Reset filters
  const btnReset = container.querySelector('#btn-reset-filters');
  const btnEmptyReset = container.querySelector('#btn-empty-reset');
  const resetAction = () => {
    navigate('/products');
  };
  if (btnReset) btnReset.addEventListener('click', resetAction);
  if (btnEmptyReset) btnEmptyReset.addEventListener('click', resetAction);
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[m]);
}
