locals {
  name_prefix = "${var.project_name}-${var.env}"
  dist_dir    = "${path.module}/../../services/dist"

  ingest_route_key = "POST /v0/incident-events"
  ingest_path      = "v0/incident-events" # No leading slash: the $default stage invoke_url ends with "/".

  # M2 Detection Lambdas (services/). Timeouts and memory from docs/briefs/m2-escalation-adapter-infra.md.
  functions = {
    # Worst case: 2 attempts x 5 s + 1 s delay = 11 s, plus ~4 s for first credential resolution,
    # DNS/TLS and logging. Do not go below 12 s.
    "cloudwatch-adapter" = {
      description = "M2 adapter: CloudWatch alarm state change -> signed incident event -> core ingest."
      memory_mb   = 256
      timeout_s   = 15
    }
    ingest = {
      description = "M2 core ingest stub: validates an incident event, logs incident_event_received, returns 202."
      memory_mb   = 128
      timeout_s   = 5
    }
  }
}
