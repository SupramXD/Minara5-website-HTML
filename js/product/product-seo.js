/* Product SEO — per-product meta tags, Open Graph and Product JSON-LD.
   product-core.js dispatches 'minara:product' with the rendered product object
   (see swapContent); this module turns that object into the head tags a crawler
   or an AI assistant reads, plus schema.org Product + BreadcrumbList.
   Everything here is idempotent: the same product can be re-applied safely. */
(function () {
  const SITE = 'https://studioextrait.co.za';
  const OG_FALLBACK = SITE + '/images/second-hero/left.jpg';
  const STORE_ID = SITE + '/#store';

  const RETURN_POLICY = {
    '@type': 'MerchantReturnPolicy',
    applicableCountry: 'ZA',
    returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
    merchantReturnDays: 7,
    returnMethod: 'https://schema.org/ReturnByMail',
    returnFees: 'https://schema.org/ReturnShippingFees',
    returnShippingFeesAmount: { '@type': 'MonetaryAmount', currency: 'ZAR', value: '120' }
  };

  const SHIPPING = {
    '@type': 'OfferShippingDetails',
    shippingRate: { '@type': 'MonetaryAmount', currency: 'ZAR', value: '85' },
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'ZA' },
    deliveryTime: {
      '@type': 'ShippingDeliveryTime',
      handlingTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 2, unitCode: 'DAY' },
      transitTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 5, unitCode: 'DAY' }
    }
  };

  const abs = (u) => (!u ? OG_FALLBACK : (/^https?:/i.test(u) ? u : SITE + '/' + String(u).replace(/^\/+/, '')));

  function meta(sel, attrs) {
    var el = document.head.querySelector(sel);
    if (!el) {
      el = document.createElement('meta');
      document.head.appendChild(el);
    }
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }

  function link(rel, href) {
    var el = document.head.querySelector('link[rel="' + rel + '"]');
    if (!el) {
      el = document.createElement('link');
      el.setAttribute('rel', rel);
      document.head.appendChild(el);
    }
    el.setAttribute('href', href);
    return el;
  }

  function setJsonLd(data) {
    var el = document.getElementById('productJsonLd');
    if (!el) {
      el = document.createElement('script');
      el.type = 'application/ld+json';
      el.id = 'productJsonLd';
      document.head.appendChild(el);
    }
    el.textContent = JSON.stringify(data);
  }

  function parseReference(rawName, nameShort) {
    var full = String(rawName || '').trim();
    var m = full.match(/Inspired\s+by\s+(.+)/i);
    if (!m) {
      // A short name that DIFFERS from `name` means `name` is the designer reference
      // itself - the admin product form lets an owner type just "YSL's Libre" there
      // (fixed 2026-12-11).
      var ownShort = String(nameShort || '').trim();
      if (!ownShort || !full || ownShort.toLowerCase() === full.toLowerCase()) return null;
      m = [full, full];
    }
    var ref = m[1].trim();
    var brandMatch = ref.match(/^(.+?)'s\s+(.+)$/);
    return brandMatch
      ? { full: ref, brand: brandMatch[1].trim(), scent: brandMatch[2].trim() }
      : { full: ref, brand: '', scent: ref };
  }

  function apply(p) {
    if (!p || !p.id) return;

    var id = p.id;
    var url = SITE + '/product.html?id=' + encodeURIComponent(id);
    var shortName = (p.nameShort || p.name || 'Fragrance').toString().trim();
    var isBundle = p.isBundle === true || p.isBundle === 'true';
    // Bundles never carry an "Inspired by" reference (owner request 2026-12-20).
    var ref = isBundle ? null : parseReference(p.name, p.nameShort);
    var price = Number(p.price || 0);
    var stock = Number(p.stock || 0);
    var inStock = stock > 0;
    var image = abs(p.image);
    var title = shortName + (ref ? ' — Inspired by ' + ref.full.replace(/^Inspired by\s+/i, '') : '') + ' | Studio Extrait';
    var description = (p.description ? String(p.description).trim() + ' ' : '') +
      (isBundle
        ? 'Extrait de parfum two-bottle set, 50ml each, blended in South Africa from fragrance oils supplied by the Robertet Group of Grasse, France.'
        : 'Extrait de parfum, 50ml, blended in South Africa at a dense 25%+ concentration from fragrance oils supplied by the Robertet Group of Grasse, France. 8-12 hours of wear.');

    document.title = title;
    meta('meta[name="description"]', { name: 'description', content: description });
    meta('meta[name="robots"]', { name: 'robots', content: 'index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1' });
    link('canonical', url);
    link('alternate', url);

    [
      ['og:type', 'product'],
      ['og:site_name', 'Studio Extrait'],
      ['og:title', title],
      ['og:description', description],
      ['og:url', url],
      ['og:image', image],
      ['og:locale', 'en_ZA']
    ].forEach(function (pair) {
      meta('meta[property="' + pair[0] + '"]', { property: pair[0], content: pair[1] });
    });
    [
      ['twitter:card', 'summary_large_image'],
      ['twitter:title', title],
      ['twitter:description', description],
      ['twitter:image', image]
    ].forEach(function (pair) {
      meta('meta[name="' + pair[0] + '"]', { name: pair[0], content: pair[1] });
    });

    var product = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      '@id': url + '#product',
      name: shortName,
      alternateName: p.name || shortName,
      sku: id,
      url: url,
      image: [image],
      description: description,
      brand: { '@type': 'Brand', name: 'Studio Extrait' },
      manufacturer: { '@id': STORE_ID },
      category: 'Extrait de Parfum',
      additionalProperty: isBundle
        ? [
            { '@type': 'PropertyValue', name: 'Bundle', value: 'Any two 50ml extraits' },
            { '@type': 'PropertyValue', name: 'Concentration', value: '25%+ Extrait de Parfum' }
          ]
        : [
            { '@type': 'PropertyValue', name: 'Concentration', value: '25%+ Extrait de Parfum' },
            { '@type': 'PropertyValue', name: 'Size', value: '50ml' },
            { '@type': 'PropertyValue', name: 'Longevity', value: '8-12 hours' }
          ],
      offers: {
        '@type': 'Offer',
        url: url,
        price: price.toFixed(2),
        priceCurrency: 'ZAR',
        availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        itemCondition: 'https://schema.org/NewCondition',
        seller: { '@id': STORE_ID },
        hasMerchantReturnPolicy: RETURN_POLICY,
        shippingDetails: SHIPPING
      }
    };

    if (ref) {
      product.isSimilarTo = {
        '@type': 'Product',
        name: ref.full,
        brand: { '@type': 'Brand', name: ref.brand || ref.full }
      };
      product.audience = {
        '@type': 'PeopleAudience',
        suggestedGender: p.flair === 'Feminine' ? 'female' : p.flair === 'Masculine' ? 'male' : 'unisex'
      };
    }

    setJsonLd({
      '@context': 'https://schema.org',
      '@graph': [
        product,
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: SITE + '/' },
            { '@type': 'ListItem', position: 2, name: 'Fragrances', item: SITE + '/catalog.html' },
            { '@type': 'ListItem', position: 3, name: shortName, item: url }
          ]
        }
      ]
    });
  }

  document.addEventListener('minara:product', function (e) { apply(e.detail); });
  if (window.product) apply(window.product);
})();
