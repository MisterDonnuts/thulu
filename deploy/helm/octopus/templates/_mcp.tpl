{{- define "octopus.mcpCatalog" -}}
servers:
  - key: octopusApi
    name: octopus-api
  - key: thuluGithub
    name: thulu-github
  - key: thuluBrowser
    name: thulu-browser
  - key: thuluCloud
    name: thulu-cloud
  - key: thuluFigma
    name: thulu-figma
{{- end -}}

{{- define "octopus.mcpFullname" -}}
{{- printf "%s-%s" (include "octopus.fullname" .root) .name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "octopus.mcpSelectorLabels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
{{- end -}}

{{- define "octopus.mcpLabels" -}}
helm.sh/chart: {{ printf "%s-%s" .root.Chart.Name .root.Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "octopus.mcpSelectorLabels" . }}
app.kubernetes.io/component: mcp
app.kubernetes.io/part-of: octopus-mcp
app.kubernetes.io/version: {{ .root.Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
{{- end -}}

{{- define "octopus.mcpImage" -}}
{{- $cfg := index .root.Values.mcp .key -}}
{{- $repo := default (printf "%s/octopus-mcp-%s" (trimSuffix "/" .root.Values.mcp.imageRegistry) (trimPrefix "thulu-" .name)) $cfg.image.repository -}}
{{- $tag := $cfg.image.tag | default .root.Values.mcp.imageTag | default .root.Chart.AppVersion -}}
{{- printf "%s:%s" $repo $tag -}}
{{- end -}}

{{- define "octopus.browserMode" -}}
{{- $mode := lower (trim (toString (.Values.extraEnv.OCTOPUS_BROWSER_MODE | default ""))) -}}
{{- $saas := lower (trim (toString (.Values.extraEnv.OCTOPUS_SAAS_MODE | default ""))) -}}
{{- if $mode -}}
{{- $mode -}}
{{- else if or (eq $saas "1") (eq $saas "true") -}}
per-run
{{- else -}}
shared
{{- end -}}
{{- end -}}

{{- define "octopus.mcpEnv" -}}
{{- $forward := list -}}
{{- range $s := (include "octopus.mcpCatalog" . | fromYaml).servers }}
{{- $cfg := index $.Values.mcp $s.key }}
{{- if $cfg.enabled }}
{{- $forward = append $forward $s.name }}
{{- $envKey := printf "MCP_%s_URL" ($s.name | upper | replace "-" "_") }}
{{- if not (hasKey $.Values.extraEnv $envKey) }}
- name: {{ $envKey }}
  value: {{ printf "http://%s.%s.svc:3000/sse" (include "octopus.mcpFullname" (dict "root" $ "name" $s.name)) $.Release.Namespace | quote }}
{{- end }}
{{- end }}
{{- end }}
{{- if and (eq (include "octopus.browserMode" .) "per-run") .Values.mcp.thuluBrowser.enabled (not (hasKey .Values.extraEnv "OCTOPUS_BROWSER_IMAGE")) }}
- name: OCTOPUS_BROWSER_IMAGE
  value: {{ include "octopus.mcpImage" (dict "root" $ "name" "thulu-browser" "key" "thuluBrowser") | quote }}
{{- end }}
{{- if and $forward (not (hasKey .Values.extraEnv "OCTOPUS_MCP_FORWARD_CREDENTIAL")) }}
- name: OCTOPUS_MCP_FORWARD_CREDENTIAL
  value: {{ join "," $forward | quote }}
{{- end }}
{{- end -}}
