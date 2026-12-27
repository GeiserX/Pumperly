(function () {
  "use strict";

  var REPO = "Pumperly";
  var REF_PARAMS = {
    tag: true,
    via: true,
    ref: true,
    ref_id: true,
    referral: true,
    referralcode: true,
    referral_code: true,
    aff: true,
    aff_id: true,
    affiliate: true,
    partner: true,
    rfsn: true,
    aid: true,
    psr: true,
    fpr: true,
    sca_ref: true,
  };

  function hasRefParam(searchParams) {
    var matched = false;
    searchParams.forEach(function (_value, key) {
      if (Object.prototype.hasOwnProperty.call(REF_PARAMS, key.toLowerCase())) {
        matched = true;
      }
    });
    return matched;
  }

  function hasPathPrefix(path, prefix) {
    return path === prefix || path.indexOf(prefix + "/") === 0;
  }

  function identifyProvider(url) {
    var host = url.hostname.toLowerCase().replace(/^www\./, "");
    var path = url.pathname.toLowerCase();

    if (host === "amazon.es") {
      return "amazon-es";
    }
    if (host === "hostinger.com" || host.endsWith(".hostinger.com")) {
      return "hostinger";
    }
    if (host === "railway.com" || host === "railway.app") {
      return "railway";
    }
    if (host === "webdock.io" || host.endsWith(".webdock.io")) {
      return "webdock";
    }
    if (host === "geiserx.github.io" && hasPathPrefix(path, "/referrals")) {
      return "referrals-hub";
    }
    if (host === "github.com" && hasPathPrefix(path, "/geiserx/cashpilot")) {
      return "cashpilot";
    }
    if (host === "github.com" && hasPathPrefix(path, "/sponsors/geiserx")) {
      return "github-sponsors";
    }
    if (host === "buymeacoffee.com") {
      return "buy-me-a-coffee";
    }

    if (hasRefParam(url.searchParams)) {
      return host;
    }
    return null;
  }

  function handleClick(event) {
    if (event.type === "auxclick" && event.button !== 1) {
      return;
    }
    var target = event.target;
    if (!target || typeof target.closest !== "function") {
      return;
    }
    var link = target.closest("a[href]");
    if (!link) {
      return;
    }

    var url;
    try {
      url = new URL(link.href, window.location.href);
    } catch (_err) {
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return;
    }

    var provider = identifyProvider(url);
    if (!provider) {
      return;
    }

    window.umami?.track("outbound-ref", {
      provider: provider,
      repo: REPO,
      path: window.location.pathname,
    });
  }

  document.addEventListener("click", handleClick, { passive: true });
  document.addEventListener("auxclick", handleClick, { passive: true });
})();
