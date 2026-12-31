package buildinfo

var Version = "dev"

func UserAgent() string { return "thulu/" + Version } //i18n:ignore HTTP user agent
