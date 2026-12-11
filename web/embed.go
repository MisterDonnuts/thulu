package web

import "embed"

// DistFS contains the built Astro dashboard (web/dist/).
//
//go:embed all:dist
var DistFS embed.FS
