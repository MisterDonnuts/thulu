(function () {
  var root = document.documentElement;
  var path = window.location.pathname.replace(/\/$/, "");
  var settingsPaths = ["/settings", "/mcps", "/credentials", "/sandboxes", "/usage", "/infra"];
  root.dataset.sbMode = settingsPaths.indexOf(path) >= 0 ? "settings" : "app";
  if (window.matchMedia("(max-width: 900px)").matches) {
    root.dataset.sidebar = "closed";
    return;
  }
  try {
    root.dataset.sidebar = localStorage.getItem("octopus.sidebar.open") === "0" ? "closed" : "open";
  } catch (e) {
    root.dataset.sidebar = "open";
  }
})();
