// GitHub Pages is a compatibility entry point only.
// Authentication must run on the Render origin so Safari treats the HttpOnly
// refresh cookie as first-party (SameSite=Lax). Keep every deep link, query,
// and hash when forwarding old GitHub Pages URLs to the production app.
(function (location) {
  var productionOrigin = 'https://gawjaay-api.onrender.com';
  var githubPagesHost = 'aydiarra-star.github.io';

  if (location.hostname.toLowerCase() === githubPagesHost) {
    var repositoryBase = '/Gawjaay';
    var pathname = location.pathname;
    var lowerPath = pathname.toLowerCase();
    var lowerBase = repositoryBase.toLowerCase();
    var appPath = '/';

    if (lowerPath === lowerBase || lowerPath.indexOf(lowerBase + '/') === 0) {
      appPath = pathname.slice(repositoryBase.length) || '/';
    }

    var destination = productionOrigin + appPath + location.search + location.hash;
    if (destination !== location.href) window.location.replace(destination);
    return;
  }

  // Backward-compatible restoration for old GitHub Pages links that were
  // already rewritten into the historical ?/route form.
  if (location.search[1] === '/') {
    var decoded = location.search
      .slice(1)
      .split('&')
      .map(function (part) {
        return part.replace(/~and~/g, '&');
      })
      .join('?');
    window.history.replaceState(null, null, location.pathname.slice(0, -1) + decoded + location.hash);
  }
})(window.location);
