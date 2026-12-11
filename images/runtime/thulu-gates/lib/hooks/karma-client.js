(function () {
  var karma = window.__karma__;
  var jasmineEnv = window.jasmine && window.jasmine.getEnv && window.jasmine.getEnv();
  if (!karma || !jasmineEnv || !jasmineEnv.addReporter) return;
  jasmineEnv.addReporter({
    specStarted: function (r) {
      karma.info({ thuluGates: { name: r.fullName } });
    },
  });
})();
