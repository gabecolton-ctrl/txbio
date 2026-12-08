// bogo.js — automatic "buy one, get one free" logic for specific products.
// Collection: /bogoProducts/{slug} => { active: boolean }
// Applies automatically at checkout — no promo code needed. For each
// eligible product in the cart, every complete pair (2, 4, 6...) gets one
// unit free. An odd unit at the end (5th, 7th...) is charged normally.
//
// TexasBench (the budget store) shares the product list but not "free": its
// second unit is a percent off (bogoProducts/_store { budgetPercent }, set on
// Admin → BOGO; 25% when unset, 0 turns BOGO off there). TXBio is always 100%.

var Bogo = (function () {
  var db = null;

  function ensureDb() {
    if (!db) {
      if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
      db = firebase.firestore();
    }
    return db;
  }

  var DEFAULT_BUDGET_PERCENT = 25;
  var storeCfg = null;
  function siteNow() { return typeof Sites !== 'undefined' ? Sites.current() : 'main'; }
  function getStoreConfig() {
    if (storeCfg) return Promise.resolve(storeCfg);
    return ensureDb().collection('bogoProducts').doc('_store').get().then(function (d) {
      var x = d.exists ? d.data() : {};
      var pct = Number(x.budgetPercent);
      storeCfg = { budgetPercent: isFinite(pct) && x.budgetPercent != null ? Math.max(0, Math.min(100, pct)) : DEFAULT_BUDGET_PERCENT };
      return storeCfg;
    }).catch(function () { return { budgetPercent: DEFAULT_BUDGET_PERCENT }; });
  }
  // Percent off the second unit for a store ('main' | 'budget').
  function percentFor(site, cfg) {
    if (site !== 'budget') return 100;
    return (cfg || storeCfg || { budgetPercent: DEFAULT_BUDGET_PERCENT }).budgetPercent;
  }
  function setBudgetPercent(pct) {
    storeCfg = null;
    return ensureDb().collection('bogoProducts').doc('_store').set({ budgetPercent: pct }, { merge: true });
  }

  // On TexasBench with BOGO at 0% the list is empty (no badges, no discount).
  function getEligibleSlugs() {
    return Promise.all([
      ensureDb().collection('bogoProducts').where('active', '==', true).get(),
      getStoreConfig()
    ]).then(function (r) {
      var slugs = [];
      r[0].forEach(function (doc) { if (doc.id !== '_store') slugs.push(doc.id); });
      return percentFor(siteNow(), r[1]) > 0 ? slugs : [];
    });
  }
  // Same list for a given store regardless of the page (admin order edits).
  function getEligibleFor(site) {
    return Promise.all([
      ensureDb().collection('bogoProducts').where('active', '==', true).get(),
      getStoreConfig()
    ]).then(function (r) {
      var slugs = [];
      r[0].forEach(function (doc) { if (doc.id !== '_store') slugs.push(doc.id); });
      return { slugs: percentFor(site, r[1]) > 0 ? slugs : [], percent: percentFor(site, r[1]) };
    });
  }

  function getAllBogoSettings() {
    return ensureDb().collection('bogoProducts').get().then(function (snapshot) {
      var settings = {};
      snapshot.forEach(function (doc) {
        settings[doc.id] = doc.data().active;
      });
      return settings;
    });
  }

  function setBogoEligibility(slug, active) {
    return ensureDb().collection('bogoProducts').doc(slug).set({ active: active });
  }

  // Given cart items and the set of eligible base-product slugs, returns:
  // { discountAmount: number, breakdown: [{ slug, name, freeUnits, discountAmount }] }
  // Matches by prefix since multi-dose products add cart items with dose-
  // suffixed slugs like "r-3-10mg", not the bare eligible slug "r-3".
  function isEligible(itemSlug, eligibleSlugs) {
    return eligibleSlugs.some(function (baseSlug) {
      return itemSlug === baseSlug || itemSlug.indexOf(baseSlug + '-') === 0;
    });
  }

  // percent: off the second unit; defaults to this page's store.
  function calculateDiscount(items, eligibleSlugs, percent) {
    var pct = percent != null ? percent : percentFor(siteNow());
    var breakdown = [];
    var totalDiscount = 0;

    items.forEach(function (item) {
      // Cases already carry their own bulk discount, so BOGO skips them.
      if (item.caseOf || item.quoteId || item.giftCard || item.bundleKey || /-case$/.test(item.slug)) return; // quotes, gift cards and bundles keep their price
      if (!isEligible(item.slug, eligibleSlugs)) return;
      var freeUnits = Math.floor(item.qty / 2);
      if (freeUnits <= 0) return;
      var itemDiscount = Math.round(freeUnits * item.price * pct) / 100;
      totalDiscount += itemDiscount;
      breakdown.push({
        slug: item.slug,
        name: item.name,
        freeUnits: freeUnits,
        percent: pct,
        discountAmount: itemDiscount
      });
    });

    return { discountAmount: Math.round(totalDiscount * 100) / 100, breakdown: breakdown, percent: pct };
  }

  // "1 free unit of X" or "1 unit 25% off: X" for summaries and admin.
  function lineText(b) {
    var n = b.freeUnits || 0;
    if (b.percent != null && b.percent < 100) return n + ' unit' + (n > 1 ? 's' : '') + ' ' + b.percent + '% off: ' + b.name;
    return n + ' free unit' + (n > 1 ? 's' : '') + ' of ' + b.name;
  }
  // Customer-facing offer, e.g. "Buy one, get one free" / "Buy one, get one 25% off".
  function offerText(pct) {
    if (pct == null) pct = percentFor(siteNow());
    return pct >= 100 ? 'Buy one, get one free' : 'Buy one, get one ' + pct + '% off';
  }

  function withTimeout(promise, ms, message) {
    var timeout = new Promise(function (resolve, reject) {
      setTimeout(function () { reject(new Error(message || 'Request timed out. Please try again.')); }, ms);
    });
    return Promise.race([promise, timeout]);
  }

  function withRetry(fn, args, firstMs, secondMs, message) {
    return withTimeout(fn.apply(null, args), firstMs, 'timeout').catch(function (err) {
      if (err.message === 'timeout') {
        return withTimeout(fn.apply(null, args), secondMs, message);
      }
      throw err;
    });
  }

  return {
    getEligibleSlugs: function () { return withRetry(getEligibleSlugs, [], 10000, 15000, 'Checking BOGO eligibility is taking too long. Please try again.'); },
    getAllBogoSettings: function () { return withRetry(getAllBogoSettings, [], 10000, 15000, 'Loading BOGO settings is taking too long. Please try again.'); },
    setBogoEligibility: function (slug, active) { return withRetry(setBogoEligibility, [slug, active], 10000, 15000, 'Saving BOGO setting is taking too long. Please try again.'); },
    getEligibleFor: getEligibleFor,
    getStoreConfig: getStoreConfig,
    setBudgetPercent: setBudgetPercent,
    percentFor: percentFor,
    lineText: lineText,
    offerText: offerText,
    calculateDiscount: calculateDiscount
  };
})();
