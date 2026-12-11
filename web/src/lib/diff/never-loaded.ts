// Stands in for the parts of @pierre/diffs that cannot run under the daemon's CSP or that the tab
// never reaches (WebAssembly backends, bundled theme catalogs); astro.config.mjs points those
// imports here. Loading it throws, so a wrong path shows up as an error instead of a silent
// download.
// i18n-ignore developer error, never shown in the UI
throw new Error("@pierre/diffs: this backend is not bundled in Thulu");
