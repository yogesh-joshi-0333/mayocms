import { describe, expect, it } from 'vitest';
import { buildProductJsonLd } from '../../src/shared/seo.js';
import { parsePluginPageSeo } from '../../src/server/services/plugins/plugin-pages.js';

// Phase 5 S4 (core half): a plugin page gives plain SEO/product fields; core builds the
// structured data, so a plugin can never inject raw JSON-LD script text.

describe('buildProductJsonLd', () => {
  const base = { name: 'Mug', url: 'https://example.com/shop/mug', price: '499.00', currency: 'INR', availability: 'in_stock' as const };

  it('builds Product + Offer from plain fields', () => {
    expect(buildProductJsonLd({ ...base, description: 'A mug', sku: 'MUG-1', brand: 'Mayo', image: 'https://example.com/uploads/mug.png' })).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'Mug',
      description: 'A mug',
      sku: 'MUG-1',
      brand: { '@type': 'Brand', name: 'Mayo' },
      image: ['https://example.com/uploads/mug.png'],
      offers: {
        '@type': 'Offer',
        url: 'https://example.com/shop/mug',
        price: '499.00',
        priceCurrency: 'INR',
        availability: 'https://schema.org/InStock',
      },
    });
  });

  it('maps sold-out and pre-order availability', () => {
    expect(buildProductJsonLd({ ...base, availability: 'out_of_stock' })).toMatchObject({
      offers: { availability: 'https://schema.org/OutOfStock' },
    });
    expect(buildProductJsonLd({ ...base, availability: 'preorder' })).toMatchObject({
      offers: { availability: 'https://schema.org/PreOrder' },
    });
  });

  it('refuses a bad price, currency or name instead of printing wrong data', () => {
    expect(buildProductJsonLd({ ...base, price: '-1' })).toBeNull();
    expect(buildProductJsonLd({ ...base, price: 'free' })).toBeNull();
    expect(buildProductJsonLd({ ...base, price: Number.NaN })).toBeNull();
    expect(buildProductJsonLd({ ...base, currency: 'rupees' })).toBeNull();
    expect(buildProductJsonLd({ ...base, name: '  ' })).toBeNull();
    expect(buildProductJsonLd({ ...base, url: 'javascript:alert(1)' })).toBeNull();
  });

  it('keeps a zero price and formats a numeric price to two decimals', () => {
    expect(buildProductJsonLd({ ...base, price: 0 })).toMatchObject({ offers: { price: '0.00' } });
    expect(buildProductJsonLd({ ...base, price: 12.5 })).toMatchObject({ offers: { price: '12.50' } });
  });

  it('adds an aggregate rating only when both numbers are sane', () => {
    expect(buildProductJsonLd({ ...base, ratingValue: 4.5, reviewCount: 12 })).toMatchObject({
      aggregateRating: { '@type': 'AggregateRating', ratingValue: 4.5, reviewCount: 12 },
    });
    const bad = buildProductJsonLd({ ...base, ratingValue: 9, reviewCount: 12 });
    expect(bad).not.toHaveProperty('aggregateRating');
    const none = buildProductJsonLd({ ...base, ratingValue: 4.5, reviewCount: 0 });
    expect(none).not.toHaveProperty('aggregateRating');
  });
});

describe('parsePluginPageSeo', () => {
  it('keeps plain title, description, image, canonical, product and breadcrumbs', () => {
    const seo = parsePluginPageSeo(
      {
        title: '<b>Mug</b>',
        description: 'A <i>nice</i> mug',
        image: '/uploads/mug.png',
        canonical: '/shop/mug',
        product: { name: 'Mug', price: '499', currency: 'inr', availability: 'out_of_stock', sku: 'MUG-1' },
        breadcrumbs: [
          { name: 'Home', path: '/' },
          { name: 'Shop', path: '/shop' },
          { name: 'Mug', path: '/shop/mug' },
        ],
      },
      '/shop/mug'
    );
    expect(seo.title).toBe('Mug');
    expect(seo.description).toBe('A nice mug');
    expect(seo.image).toBe('/uploads/mug.png');
    expect(seo.canonicalPath).toBe('/shop/mug');
    expect(seo.product).toMatchObject({ name: 'Mug', price: '499.00', currency: 'INR', availability: 'out_of_stock', sku: 'MUG-1' });
    expect(seo.breadcrumbs).toHaveLength(3);
  });

  it('drops unsafe images, off-site canonicals and raw structured data', () => {
    const seo = parsePluginPageSeo(
      {
        image: 'javascript:alert(1)',
        canonical: 'https://evil.test/shop/mug',
        product: { name: 'Mug', price: '499', currency: 'INR', availability: 'in_stock', '@type': 'Evil', offers: { price: '1' } },
        breadcrumbs: [{ name: 'Evil', path: '//evil.test/' }],
        jsonLd: '{"@type":"Product"}',
      },
      '/shop/mug'
    );
    expect(seo.image).toBeNull();
    expect(seo.canonicalPath).toBeNull();
    expect(seo.product).not.toHaveProperty('@type');
    expect(seo.product).not.toHaveProperty('offers');
    expect(seo.breadcrumbs).toEqual([]);
    expect(seo).not.toHaveProperty('jsonLd');
  });

  it('allows an https image and defaults the product name to the page title', () => {
    const seo = parsePluginPageSeo(
      { title: 'Mug', image: 'https://cdn.example.com/mug.png', product: { price: 10, currency: 'USD', availability: 'in_stock' } },
      '/shop/mug'
    );
    expect(seo.image).toBe('https://cdn.example.com/mug.png');
    expect(seo.product?.name).toBe('Mug');
  });

  it('returns empty SEO for junk and for a product with a bad price', () => {
    expect(parsePluginPageSeo(null, '/x')).toEqual({ title: null, description: null, image: null, canonicalPath: null, product: null, breadcrumbs: [] });
    expect(parsePluginPageSeo({ product: { name: 'Mug', price: 'free', currency: 'INR' } }, '/x').product).toBeNull();
  });
});
