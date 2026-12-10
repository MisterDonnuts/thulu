// Stands in for the parts of @pierre/diffs that cannot run under the daemon's CSP or that the
// Cambios tab never reaches: the WebAssembly backends (`highlights`, shiki's oniguruma engine) and
// the bundled theme catalogs (the tab registers its own CSS-variable theme, "thulu"). Without the
// stub, Vite emits ~2.5 MB of chunks into web/dist that no page ever loads. astro.config.mjs
// points those imports here; loading this module fails, so a wrong path shows up as an error
// instead of a silent download.
// i18n-ignore developer error, never shown in the UI
throw new Error("@pierre/diffs: this backend is not bundled in Thulu");
