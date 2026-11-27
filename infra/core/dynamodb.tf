# --- M3 table ------------------------------------------------------------------
# One table: incidents, timeline events, step markers, KEY# (dedupKey) and EVT# (eventId guard)
# items, ROSTER. Only EVT# items carry expiresAt (written by the engine).

resource "aws_dynamodb_table" "main" {
  #checkov:skip=CKV_AWS_28:PITR not needed (brief); incidents are re-creatable from fake events.
  #checkov:skip=CKV_AWS_119:No secrets or phone numbers in the table; AWS-owned key is enough.
  #checkov:skip=CKV2_AWS_16:On-demand billing, no capacity to autoscale.
  name         = "${local.name_prefix}-incidents"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  # M7: keys of the by-time index.
  attribute {
    name = "listPk"
    type = "S"
  }

  attribute {
    name = "listSk"
    type = "S"
  }

  # M7: lists incidents for web-read. Only INCIDENT items carry listPk/listSk, so it holds nothing else;
  # items written before M7 are not indexed.
  global_secondary_index {
    name            = local.incidents_gsi_name
    projection_type = "ALL"

    key_schema {
      attribute_name = "listPk"
      key_type       = "HASH"
    }

    key_schema {
      attribute_name = "listSk"
      key_type       = "RANGE"
    }
  }

  # M7: feeds ws-push (event source mapping in lambda.tf).
  stream_enabled   = true
  stream_view_type = "NEW_IMAGE"

  ttl {
    attribute_name = "expiresAt" # Epoch seconds.
    enabled        = true
  }

  tags = { Name = "${local.name_prefix}-incidents" }
}

# --- M7 Control room: web table (docs/briefs/m7-control-room-infra.md §3) ----------------------
# CONN, CTX#<incidentId> and MET#<incidentId> items (design "Data Models"). Separate from the core
# table, so there only EVT# items expire and the web side never writes incidents.

resource "aws_dynamodb_table" "web" {
  #checkov:skip=CKV_AWS_28:PITR not needed: connections and caches, all rebuildable.
  #checkov:skip=CKV_AWS_119:Connection ids and redacted context only; AWS-owned key is enough.
  #checkov:skip=CKV2_AWS_16:On-demand billing, no capacity to autoscale.
  name         = "${local.name_prefix}-web"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt" # Epoch seconds. Only cleans up; the Lambdas decide freshness.
    enabled        = true
  }

  tags = { Name = "${local.name_prefix}-web" }
}
