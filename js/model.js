/* Shared by the site and the editor: the shape of the content and how it is read and written.
   The content itself lives in data/content.js and is edited in /admin. */
(function () {
  'use strict';

  var LISTS = ['stats', 'experience', 'services', 'reviews', 'plans', 'contacts', 'projects'];
  var TEXTS = ['name', 'role', 'city', 'hello', 'aboutTitle', 'aboutText', 'pillText', 'pillUrl', 'email'];
  var CASE_TEXTS = ['name', 'cat', 'year', 'about', 'role', 'cover', 'link', 'linkLabel'];
  var str = function (v) { return v == null ? '' : String(v); };

  /* Returns a safe, complete copy of the content: every list exists, every case has a unique address. */
  function normalize(data) {
    var n = data && typeof data === 'object' ? JSON.parse(JSON.stringify(data)) : {};
    TEXTS.forEach(function (k) { n[k] = str(n[k]); });
    LISTS.forEach(function (k) {
      n[k] = Array.isArray(n[k]) ? n[k].filter(function (x) { return x && typeof x === 'object'; }) : [];
    });
    var seen = {};
    n.projects.forEach(function (p, i) {
      var s = /^[a-z0-9-]{1,60}$/.test(p.slug || '') ? p.slug : 'case-' + (i + 1);
      while (seen[s]) s += '-2';
      seen[s] = 1;
      p.slug = s;
      CASE_TEXTS.forEach(function (k) { p[k] = str(p[k]); });
      ['done', 'team', 'shots'].forEach(function (k) { if (!Array.isArray(p[k])) p[k] = []; });
      p.home = p.home !== false;               // shown on the home page unless switched off
    });
    n.plans.forEach(function (p) { if (!Array.isArray(p.points)) p.points = []; });
    return n;
  }

  /* data/content.js is a script: `window.SITE_CONTENT = {...};` */
  function serialize(content) {
    return '/* Site content. Edit it in /admin, not by hand. */\nwindow.SITE_CONTENT = ' + JSON.stringify(content, null, 2) + ';\n';
  }
  function parse(text) {
    try {
      var a = text.indexOf('{'), b = text.lastIndexOf('}');
      return a < 0 || b < a ? null : JSON.parse(text.slice(a, b + 1));
    } catch (e) { return null; }
  }

  /* "Otto & Fig" -> "otto-fig" */
  function slugify(text) {
    return str(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  }

  window.SiteModel = { normalize: normalize, serialize: serialize, parse: parse, slugify: slugify, MIN_HOME: 5 };
})();
